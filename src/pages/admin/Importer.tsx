import { ChangeEvent, useState } from 'react'
import { api, errMsg } from '../../api'
import { useStore } from '../../store'

interface Resume { crees: number; completes: number; inchangees: number; visitesAjoutees: number }

/** Importe un fichier de fiches préparé à partir du registre Excel. Sans doublon, et on peut le relancer sans risque. */
export default function Importer() {
  const { reload } = useStore()
  const [fiches, setFiches] = useState<unknown[] | null>(null)
  const [nom, setNom] = useState('')
  const [err, setErr] = useState('')
  const [fait, setFait] = useState(0)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Resume | null>(null)

  const choisir = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    setRes(null); setErr(''); setFiches(null); setFait(0)
    if (!f) return
    try {
      const j: unknown = JSON.parse(await f.text())
      if (!Array.isArray(j) || !j.length) throw new Error()
      setFiches(j); setNom(f.name)
    } catch { setErr("Ce fichier n'est pas valide. Choisis le fichier .json préparé pour toi.") }
  }

  const lancer = async () => {
    if (!fiches) return
    setBusy(true); setErr(''); setFait(0)
    const total: Resume = { crees: 0, completes: 0, inchangees: 0, visitesAjoutees: 0 }
    try {
      for (let i = 0; i < fiches.length; i += 50) {
        const r = await api.importer(fiches.slice(i, i + 50))
        total.crees += r.crees; total.completes += r.completes; total.inchangees += r.inchangees; total.visitesAjoutees += r.visitesAjoutees
        setFait(Math.min(i + 50, fiches.length))
      }
      setRes(total)
    } catch (e) {
      setErr(`${errMsg(e)} (tu peux relancer : ce qui est déjà importé ne sera pas refait)`)
    } finally { setBusy(false); void reload() }
  }

  return (
    <div className="animate-fade-in max-w-2xl">
      <h1 className="mb-2 text-2xl font-extrabold md:text-3xl">Importer des fiches</h1>
      <p className="mb-6 text-brand-muted">Ajoute d'un coup les fiches de l'ancien registre. Un même client n'est jamais en double : ses animaux et ses visites sont rangés dans ses fiches. Tu peux relancer un fichier sans risque.</p>
      <div className="card grid gap-4">
        <p className="rounded-lg bg-brand-light p-3 text-sm"><b>Avant :</b> fais une sauvegarde dans la page « Sauvegardes ».</p>
        <label className="label" htmlFor="fichier">Fichier de fiches (.json)</label>
        <input id="fichier" type="file" accept=".json,application/json" className="input" onChange={choisir} disabled={busy} />
        {fiches && <p className="text-sm"><b>{nom}</b> : {fiches.length} fiches prêtes à importer.</p>}
        {err && <p role="alert" className="font-bold text-red-700">{err}</p>}
        <button className="btn btn-primary disabled:opacity-60" disabled={!fiches || busy} onClick={lancer}>
          {busy ? `Import en cours… ${fait} / ${fiches?.length ?? 0}` : "Lancer l'import"}
        </button>
        {res && (
          <div role="status" className="rounded-xl bg-green-50 p-4 text-green-900">
            <p className="font-bold">Import terminé</p>
            <ul className="mt-1 text-sm">
              <li>{res.crees} nouvelles fiches créées</li>
              <li>{res.completes} fiches existantes complétées</li>
              <li>{res.visitesAjoutees} visites ajoutées</li>
              <li>{res.inchangees} fiches déjà à jour (rien à faire)</li>
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
