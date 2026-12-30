import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'

/**
 * Copie en mémoire de la liste des fiches, déjà compressée.
 * Sans elle, chaque ouverture de l'espace vétérinaire relit toute la base, la convertit en texte et la compresse
 * (lent sur l'offre gratuite). Avec elle, la liste est servie tout de suite, et le navigateur n'a rien à retélécharger
 * tant qu'aucune fiche n'a changé (réponse « 304 »).
 */
interface Copie { json: string; gz: Buffer; etag: string }
let version = 0
let copie: Copie | null = null
let enCours: Promise<Copie> | null = null

/** À appeler dès qu'une fiche est créée, modifiée ou supprimée. */
export const invaliderFiches = () => {
  version++
  copie = null
}

export async function listeFiches(construire: () => Promise<string>): Promise<Copie> {
  if (copie) return copie
  if (enCours) return enCours
  const v = version
  enCours = (async () => {
    const json = await construire()
    const c: Copie = { json, gz: gzipSync(json, { level: 6 }), etag: `"${createHash('sha1').update(json).digest('hex').slice(0, 20)}"` }
    if (v === version) copie = c // si une fiche a changé pendant la lecture, on ne garde pas cette copie
    return c
  })().finally(() => { enCours = null })
  return enCours
}
