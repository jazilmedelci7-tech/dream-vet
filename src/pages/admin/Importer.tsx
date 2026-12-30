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
  const [avant, setAvant] = useState('2025-01-01')
  const [deces, setDeces] = useState(true)
  const [errants, setErrants] = useState(true)
  const [sansTel, setSansTel] = useState(true)
  const [net, setNet] = useState<{ nombre: number; exemples: string[]; fait: boolean } | null>(null)
  const [netErr, setNetErr] = useState('')
  const [netBusy, setNetBusy] = useState(false)
  const compter = async (confirmer: boolean) => {
    setNetBusy(true); setNetErr('')
    try { const r = await api.nettoyer(avant, deces, errants, sansTel, confirmer); setNet({ nombre: r.nombre, exemples: r.exemples, fait: r.supprimees }); if (confirmer) void reload() } catch (e) { setNetErr(errMsg(e)) } finally { setNetBusy(false) }
  }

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
      <div className="card mt-8 grid gap-3">
        <h2 className="text-lg font-bold">Supprimer les anciennes fiches</h2>
        <p className="text-sm text-brand-muted">Supprime les fiches des clients qui ne sont pas revenus depuis une date (aucune visite ni rappel après cette date), et, si tu le coches, celles des animaux décédés ou errants. Les fiches avec radios, dette, animal agressif ou produits de la pharmacie sont toujours gardées.</p>
        <label className="label" htmlFor="avant">Clients sans visite depuis le</label>
        <input id="avant" type="date" className="input w-auto" value={avant} onChange={(e) => { setAvant(e.target.value); setNet(null) }} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={deces} onChange={(e) => { setDeces(e.target.checked); setNet(null) }} /> Supprimer aussi les animaux décédés (mention « mort » ou « euthanasie »)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={errants} onChange={(e) => { setErrants(e.target.checked); setNet(null) }} /> Supprimer aussi les animaux errants</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sansTel} onChange={(e) => { setSansTel(e.target.checked); setNet(null) }} /> Supprimer aussi les fiches sans téléphone, avec une seule visite, de clients absents depuis plus de 15 mois</label>
        {netErr && <p role="alert" className="font-bold text-red-700">{netErr}</p>}
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn btn-ghost disabled:opacity-60" disabled={netBusy || !avant} onClick={() => void compter(false)}>Voir combien de fiches</button>
          {net && !net.fait && net.nombre > 0 && <button type="button" className="btn btn-danger disabled:opacity-60" disabled={netBusy} onClick={() => { if (window.confirm(`Supprimer définitivement ${net.nombre} fiches ? Fais d'abord une sauvegarde.`)) void compter(true) }}>Supprimer ces {net.nombre} fiches</button>}
        </div>
        {net && (net.fait
          ? <p role="status" className="rounded-xl bg-green-50 p-3 text-green-900">{net.nombre} fiches supprimées.</p>
          : <p className="text-sm">{net.nombre === 0 ? 'Aucune fiche à supprimer.' : <>{net.nombre} fiches seraient supprimées. Exemples : {net.exemples.join(' ; ')}.</>}</p>)}
      </div>
    </div>
  )
}
