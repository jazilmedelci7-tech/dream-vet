import type { Request, Response } from 'express'
import { z } from 'zod'
import { Fiche } from './models.js'
import { ficheSchema } from './validation.js'

/** Texte comparable : majuscules, sans accents ni ponctuation, espaces simples. */
export const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
const chiffres = (s: string) => s.replace(/\D/g, '')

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
  const cle = (f: { nom: string; prenom: string; animal: string }) => `${norm(`${f.nom} ${f.prenom}`)}|${norm(f.animal)}`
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
    const tel = chiffres(f.telephone)
    const meme = (g: { telephone: string }) => !tel || !chiffres(g.telephone) || chiffres(g.telephone) === tel
    const ex = (index.get(k) ?? []).find(meme)
    if (ex) {
      const connues = new Set(ex.visites.map((v) => v.id))
      const signature = new Set(ex.visites.map((v) => `${v.date}|${v.note}`))
      const manquantes = f.visites.filter((v) => !connues.has(v.id) && !signature.has(`${v.date}|${v.note}`))
      const set: Record<string, string> = {}
      for (const c of ['telephone', 'adresse', 'espece', 'race', 'naissance', 'ageAnimal'] as const) if (!ex[c] && f[c]) set[c] = f[c]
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

const nettoyage = z.object({ avant: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide'), confirmer: z.boolean().default(false) })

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
  const limite = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10)
  if (p.data.avant > limite) {
    res.status(400).json({ error: 'Par sécurité, on ne supprime que les clients absents depuis plus de 6 mois.' })
    return
  }
  const fiches = (await Fiche.find()
    .select('nom prenom animal dus paye agressif images.id visites.date visites.rappel visites.rappels visites.produits.produitId')
    .lean()) as unknown as {
    _id: unknown; nom: string; prenom: string; animal: string; dus: string; paye: string; agressif: boolean; images?: unknown[]
    visites: { date: string; rappel?: string; rappels?: { date: string }[]; produits?: unknown[] }[]
  }[]
  const dernier = new Map<string, string>()
  for (const f of fiches) {
    const k = norm(`${f.nom} ${f.prenom}`)
    let d = dernier.get(k) ?? ''
    for (const v of f.visites) {
      if (v.date > d) d = v.date
      if ((v.rappel ?? '') > d) d = v.rappel ?? ''
      for (const r of v.rappels ?? []) if (r.date > d) d = r.date
    }
    dernier.set(k, d)
  }
  const nombre = (s: string) => parseFloat(s.replace(',', '.')) || 0
  const cibles = fiches.filter((f) => {
    const d = dernier.get(norm(`${f.nom} ${f.prenom}`)) ?? ''
    if (!d || d >= p.data.avant) return false
    if ((f.images ?? []).length || f.agressif || nombre(f.dus) > nombre(f.paye)) return false
    if (f.visites.some((v) => (v.produits ?? []).length)) return false
    return true
  })
  if (p.data.confirmer && cibles.length) await Fiche.deleteMany({ _id: { $in: cibles.map((f) => f._id) } })
  if (p.data.confirmer) cache = null
  res.json({ nombre: cibles.length, supprimees: p.data.confirmer, exemples: cibles.slice(0, 5).map((f) => `${f.nom} ${f.prenom} · ${f.animal}`) })
}
