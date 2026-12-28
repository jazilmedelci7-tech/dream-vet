import type { Request, Response } from 'express'
import { z } from 'zod'
import { Fiche } from './models.js'
import { ficheSchema } from './validation.js'

/** Texte comparable : majuscules, sans accents ni ponctuation, espaces simples. */
export const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
const chiffres = (s: string) => s.replace(/\D/g, '')

const lot = z.object({ fiches: z.array(ficheSchema).min(1).max(100) })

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
  const existantes = (await Fiche.find().select('nom prenom animal telephone adresse espece race naissance ageAnimal visites.id visites.date visites.note').lean()) as unknown as Existante[]
  const index = new Map<string, Existante[]>()
  const cle = (f: { nom: string; prenom: string; animal: string }) => `${norm(`${f.nom} ${f.prenom}`)}|${norm(f.animal)}`
  for (const e of existantes) {
    const k = cle(e)
    index.set(k, [...(index.get(k) ?? []), e])
  }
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
      await Fiche.updateOne({ _id: ex._id }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(manquantes.length ? { $push: { visites: { $each: manquantes } } } : {}) })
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
  if (aCreer.length) {
    await Fiche.insertMany(aCreer)
    crees = aCreer.length
    visitesAjoutees += aCreer.reduce((n, f) => n + f.visites.length, 0)
  }
  res.json({ crees, completes, inchangees, visitesAjoutees })
}
