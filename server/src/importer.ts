import type { Request, Response } from 'express'
import { z } from 'zod'
import { invaliderFiches } from './cacheFiches.js'
import { Fiche } from './models.js'
import { ficheSchema } from './validation.js'

/** Texte comparable : majuscules, sans accents ni ponctuation, espaces simples. */
export const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
const chiffres = (s: string) => s.replace(/\D/g, '')
/** Les numéros d'un champ téléphone (jusqu'à deux, séparés par « / »). */
const numeros = (s: string) => s.split('/').map(chiffres).filter((x) => x.length >= 8)
/** Même client si un des deux n'a pas de téléphone, ou s'ils ont au moins un numéro en commun. */
const memeTel = (a: string, b: string) => {
  const x = numeros(a), y = numeros(b)
  return !x.length || !y.length || x.some((n) => y.includes(n))
}
/** Texte de note comparable : sans les intitulés du registre (Prix, Crédit…), qui ont changé d'une version à l'autre. */
const noteComparable = (n: string) => norm(n).replace(/\b(PRIX NOTES DU REGISTRE|PRIX|NOTE|CREDIT|VENTE)\b/g, ' ').replace(/\s+/g, ' ').trim()
/** Nom du client sans les chiffres égarés (un numéro collé au prénom ne change pas l'identité). */
const nomClient = (nom: string, prenom: string) => norm(`${nom} ${prenom}`).split(' ').filter((t) => !/^\d+$/.test(t)).join(' ')

const lot = z.object({ fiches: z.array(ficheSchema).min(1).max(100) })

let cache: { t: number; index: Map<string, Existante[]> } | null = null

interface Existante {
  _id: unknown
  nom: string
  prenom: string
  animal: string
  telephone: string
  adresse: string
  espece: string
  race: string
  naissance: string
  ageAnimal: string
  visites: { id: string; date: string; note: string }[]
}

/**
 * Importe des fiches (par lots) sans jamais créer de doublon :
 *  - même client (même nom, et même téléphone ou téléphone manquant) + même animal : on ajoute seulement les visites qui manquent ;
 *  - même client, autre animal : nouvelle fiche pour le même client ;
 *  - on peut relancer le même fichier plusieurs fois : rien n'est ajouté deux fois.
 */
export async function importerFiches(req: Request, res: Response): Promise<void> {
  const p = lot.safeParse(req.body)
  if (!p.success) {
    res.status(400).json({ error: p.error.issues[0]?.message ?? 'Fichier invalide' })
    return
  }
  const cle = (f: { nom: string; prenom: string; animal: string }) => `${nomClient(f.nom, f.prenom)}|${norm(f.animal)}`
  // L'index des fiches est gardé en mémoire pendant un import (lots successifs) : on ne relit pas toute la base à chaque lot.
  if (!cache || Date.now() - cache.t > 60_000) {
    const existantes = (await Fiche.find().select('nom prenom animal telephone adresse espece race naissance ageAnimal visites.id visites.date visites.note').lean()) as unknown as Existante[]
    const idx = new Map<string, Existante[]>()
    for (const e of existantes) {
      const k = cle(e)
      idx.set(k, [...(idx.get(k) ?? []), e])
    }
    cache = { t: Date.now(), index: idx }
  }
  cache.t = Date.now()
  const index = cache.index
  const ops: Parameters<typeof Fiche.bulkWrite>[0] = []
  let crees = 0, completes = 0, visitesAjoutees = 0, inchangees = 0
  const aCreer: (typeof p.data.fiches)[number][] = []
  const nouvelles = new Map<string, (typeof p.data.fiches)[number][]>()
  for (const f of p.data.fiches) {
    const k = cle(f)
    const meme = (g: { telephone: string }) => memeTel(g.telephone, f.telephone)
    const ex = (index.get(k) ?? []).find(meme)
    if (ex) {
      const connues = new Set(ex.visites.map((v) => v.id))
      const signature = new Set(ex.visites.map((v) => `${v.date}|${noteComparable(v.note)}`))
      const manquantes = f.visites.filter((v) => !connues.has(v.id) && !signature.has(`${v.date}|${noteComparable(v.note)}`))
      const set: Record<string, string> = {}
      // Fiche jamais modifiée à la main (que des visites importées) : l'import peut corriger espèce, race, âge et prénom.
      const intacte = ex.visites.every((v) => v.id.startsWith('imp-'))
      for (const c of ['telephone', 'adresse', 'espece', 'race', 'naissance', 'ageAnimal'] as const) if ((!ex[c] || (intacte && c !== 'telephone')) && f[c] && f[c] !== ex[c]) set[c] = f[c]
      if (intacte && /\d{3}/.test(ex.prenom) && !/\d{3}/.test(f.prenom)) set.prenom = f.prenom
      // deuxième numéro de téléphone : on l'ajoute s'il manque (deux numéros au plus)
      const tels = numeros(ex.telephone)
      const plus = numeros(f.telephone).filter((n) => !tels.includes(n))
      if (ex.telephone && plus.length && tels.length < 2) set.telephone = f.telephone
      if (!manquantes.length && !Object.keys(set).length) { inchangees++; continue }
      ops.push({ updateOne: { filter: { _id: ex._id }, update: { ...(Object.keys(set).length ? { $set: set } : {}), ...(manquantes.length ? { $push: { visites: { $each: manquantes } } } : {}) } } } as never)
      for (const v of manquantes) ex.visites.push({ id: v.id, date: v.date, note: v.note })
      Object.assign(ex, set)
      completes++
      visitesAjoutees += manquantes.length
      continue
    }
    // pas encore en base : peut-être déjà vu plus haut dans ce même lot
    const vu = (nouvelles.get(k) ?? []).find(meme)
    if (vu) {
      const ids = new Set(vu.visites.map((v) => v.id))
      const plus = f.visites.filter((v) => !ids.has(v.id))
      vu.visites.push(...plus)
      for (const c of ['telephone', 'adresse', 'espece', 'race', 'naissance', 'ageAnimal'] as const) if (!vu[c] && f[c]) vu[c] = f[c]
      visitesAjoutees += plus.length
      continue
    }
    nouvelles.set(k, [...(nouvelles.get(k) ?? []), f])
    aCreer.push(f)
  }
  if (ops.length) await Fiche.bulkWrite(ops, { ordered: false })
  if (aCreer.length) {
    const docs = await Fiche.insertMany(aCreer)
    for (const d of docs) {
      const k = cle(d)
      index.set(k, [...(index.get(k) ?? []), { _id: d._id, nom: d.nom, prenom: d.prenom, animal: d.animal, telephone: d.telephone, adresse: d.adresse, espece: d.espece, race: d.race, naissance: d.naissance, ageAnimal: d.ageAnimal, visites: d.visites.map((v) => ({ id: v.id, date: v.date, note: v.note })) }])
    }
    crees = aCreer.length
    visitesAjoutees += aCreer.reduce((n, f) => n + f.visites.length, 0)
  }
  res.json({ crees, completes, inchangees, visitesAjoutees })
}

const nettoyage = z.object({
  avant: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'),
  deces: z.boolean().default(false),
  errants: z.boolean().default(false),
  sansTel: z.boolean().default(false),
  confirmer: z.boolean().default(false),
})
const MORT = /euthan|\bmorte?\b|d[ée]c[ée]d|d[ée]c[èe]s/i
const ERRANT = /err?ant/i

/**
 * Supprime les fiches des clients qui ne sont pas revenus depuis une date (aucune visite, aucun rappel à venir après cette date).
 * Sécurités : on garde les fiches avec radios, avec une dette, marquées « agressif », avec des produits de la pharmacie,
 * ou sans aucune visite datée (fiches créées à la main). Sans « confirmer », on compte seulement.
 */
export async function nettoyerAnciennes(req: Request, res: Response): Promise<void> {
  const p = nettoyage.safeParse(req.body)
  if (!p.success) {
    res.status(400).json({ error: p.error.issues[0]?.message ?? 'Demande invalide' })
    return
  }
  const il_y_a_15_mois = new Date()
  il_y_a_15_mois.setMonth(il_y_a_15_mois.getMonth() - 15)
  const limite = il_y_a_15_mois.toISOString().slice(0, 10)
  if (p.data.avant > limite) {
    res.status(400).json({ error: 'Par sécurité, on ne supprime que les clients absents depuis plus de 15 mois.' })
    return
  }
  const fiches = (await Fiche.find()
    .select('nom prenom animal race telephone dus paye agressif images.id visites.date visites.note visites.rappel visites.rappels visites.produits.produitId')
    .lean()) as unknown as {
    _id: unknown; nom: string; prenom: string; animal: string; race?: string; telephone?: string; dus: string; paye: string; agressif: boolean; images?: unknown[]
    visites: { date: string; note?: string; rappel?: string; rappels?: { date: string }[]; produits?: unknown[] }[]
  }[]
  const mort = (f: (typeof fiches)[number]) => f.visites.some((v) => MORT.test(v.note ?? ''))
  const errant = (f: (typeof fiches)[number]) => ERRANT.test(`${f.animal} ${f.race ?? ''} ${f.nom} ${f.prenom}`)
  const dernier = new Map<string, string>()
  for (const f of fiches) {
    if ((p.data.deces && mort(f)) || (p.data.errants && errant(f))) continue // ces fiches partent de toute façon : elles ne comptent pas comme « venu récemment »
    const k = norm(`${f.nom} ${f.prenom}`)
    let d = dernier.get(k) ?? ''
    for (const v of f.visites) {
      if (v.date > d) d = v.date
      if ((v.rappel ?? '') > d) d = v.rappel ?? ''
      for (const r of v.rappels ?? []) if (r.date > d) d = r.date
    }
    dernier.set(k, d)
  }
  // fiche sans téléphone, une seule visite, client absent depuis plus de 15 mois : impossible à rappeler
  const inutile = (f: (typeof fiches)[number], d: string) => !(f.telephone ?? '').trim() && f.visites.length === 1 && !!d && d < limite
  const nombre = (s: string) => parseFloat(s.replace(',', '.')) || 0
  const cibles = fiches.filter((f) => {
    const d = dernier.get(norm(`${f.nom} ${f.prenom}`)) ?? ''
    const voulue = (p.data.deces && mort(f)) || (p.data.errants && errant(f)) || (!!d && d < p.data.avant) || (p.data.sansTel && inutile(f, d))
    if (!voulue) return false
    if ((f.images ?? []).length || f.agressif || nombre(f.dus) > nombre(f.paye)) return false
    if (f.visites.some((v) => (v.produits ?? []).length)) return false
    return true
  })
  if (p.data.confirmer && cibles.length) await Fiche.deleteMany({ _id: { $in: cibles.map((f) => f._id) } })
  if (p.data.confirmer) {
    cache = null
    invaliderFiches() // la liste en mémoire doit être refaite
  }
  res.json({ nombre: cibles.length, supprimees: p.data.confirmer, exemples: cibles.slice(0, 5).map((f) => `${f.nom} ${f.prenom} · ${f.animal}`) })
}
