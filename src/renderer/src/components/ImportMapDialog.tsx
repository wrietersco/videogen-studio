import { useEffect, useMemo, useState } from 'react'
import type { SavedApp } from '@shared/appRecording'
import { api, type MapLoad } from '../api'

type LiveResult = Extract<Awaited<ReturnType<typeof api.appRec.mapLive>>, { ok: true }>
type Done = Extract<Awaited<ReturnType<typeof api.appRec.mapImport>>, { ok: true }>

const PAGE_WORDS: Record<string, string> = {
  'not-for-this-login': 'not for this login',
  'sign-in-required': 'needs a sign-in',
  redirected: 'went somewhere else',
  'browser-check': 'the site’s “checking your browser” page never let us through',
  'http-error': 'the site answered with an error',
  'navigation-failed': 'would not load',
  'needs-example': 'has no example address',
  'bad-route': 'its address could not be built'
}

/**
 * "Import product map": pick the file, see what it holds, optionally check it against the live app, then
 * make one draft flow per job. The file is read where it is; nothing is copied into the app.
 */
export function ImportMapDialog({ flows, testPath, onClose, onImported }: { flows: SavedApp[]; testPath?: string; onClose: () => void; onImported: () => void }) {
  const [load, setLoad] = useState<MapLoad | null>(null)
  const [busy, setBusy] = useState(true)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [priorities, setPriorities] = useState<Set<number>>(new Set([1, 2, 3]))
  const [login, setLogin] = useState('')
  const [signInFrom, setSignInFrom] = useState('')
  const [live, setLive] = useState<LiveResult | null>(null)
  const [liveError, setLiveError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ index: number; total: number } | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [error, setError] = useState<string | null>(null)

  const open = async () => {
    setBusy(true)
    setLive(null)
    setLiveError(null)
    setDone(null)
    setError(null)
    const r = await api.appRec.mapOpen(testPath)
    setBusy(false)
    if (!r.ok && r.cancelled) return onClose()
    setLoad(r)
    if (r.ok) {
      setPicked(new Set(r.summary.jobs.map((j) => j.id)))
      setPriorities(new Set([1, 2, 3]))
      setLogin(r.summary.logins.find((l) => !l.public)?.id ?? r.summary.logins[0]?.id ?? '')
    }
  }
  useEffect(() => {
    void open()
    return api.appRec.onMapEvent((e) => setProgress({ index: e.index, total: e.total }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const summary = load?.ok ? load.summary : null
  const jobs = useMemo(() => summary?.jobs.filter((j) => priorities.has(j.priority)) ?? [], [summary, priorities])
  const chosen = jobs.filter((j) => picked.has(j.id))
  const signable = flows.filter((f) => (f.signIn === 'saved' && f.hasPassword) || f.signIn === 'profile')
  const togglePriority = (n: number) => {
    const next = new Set(priorities)
    if (next.has(n)) next.delete(n)
    else next.add(n)
    setPriorities(next)
  }
  const toggleJob = (id: string) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }

  const check = async () => {
    if (!load?.ok) return
    setLive(null)
    setLiveError(null)
    setProgress({ index: 0, total: load.summary.counts.pages })
    const r = await api.appRec.mapLive(load.token, { login, signInFrom: signInFrom || undefined })
    setProgress(null)
    if (r.ok) setLive(r)
    else setLiveError(r.error)
  }

  const make = async () => {
    if (!load?.ok) return
    setBusy(true)
    setError(null)
    const r = await api.appRec.mapImport(load.token, { jobIds: chosen.map((j) => j.id), signInFrom: signInFrom || undefined })
    setBusy(false)
    if (r.ok) {
      setDone(r)
      onImported()
    } else setError(r.error)
  }

  const bad = load && !load.ok ? load : null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-6" role="dialog" aria-modal="true" aria-label="Import product map">
      <div className="card flex max-h-full w-full max-w-3xl flex-col overflow-hidden">
        <div className="flex items-center gap-3 border-b-2 border-ink/5 px-6 py-4">
          <div className="text-lg font-black">📥 Import a product map</div>
          <div className="flex-1" />
          <button onClick={onClose} className="btn-ghost !px-3 !py-1 !text-xs">{done ? 'Close' : 'Cancel'}</button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-sm">
          {busy && !load && <div className="text-ink/60">Opening the file…</div>}

          {bad && (
            <div>
              <div className="rounded-xl bg-coral-soft px-3 py-2 font-semibold text-coral">⚠️ “{bad.fileName}” could not be used as a product map. Nothing was imported.</div>
              <ul className="mt-3 list-disc space-y-1 pl-5 text-xs">
                {bad.errors.slice(0, 12).map((e, i) => <li key={i}>{e.path && <code className="font-bold">{e.path}</code>} {e.message}</li>)}
              </ul>
              {bad.errors.length > 12 && <div className="mt-1 text-xs text-ink/50">…and {bad.errors.length - 12} more.</div>}
              <button onClick={() => void open()} className="btn-ghost mt-3 !px-3 !py-1 !text-xs">Choose another file</button>
            </div>
          )}

          {summary && load?.ok && !done && (
            <div>
              <div className="text-base font-black">{summary.name} <span className="text-xs font-semibold text-ink/50">· {load.fileName}</span></div>
              <div className="mt-0.5 text-xs text-ink/60">{summary.summary}</div>
              <div className="mt-3 flex flex-wrap gap-2 text-xs font-bold" data-testid="map-counts">
                {([['areas', summary.counts.areas], ['pages', summary.counts.pages], ['controls', summary.counts.controls], ['jobs', summary.counts.jobs]] as const).map(([k, n]) => (
                  <span key={k} className="rounded-full bg-grape-soft px-3 py-1">{n} {k}</span>
                ))}
              </div>
              {load.warnings.length > 0 && (
                <details className="mt-3 rounded-xl bg-sunny-soft px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-bold">{load.warnings.length} thing{load.warnings.length === 1 ? '' : 's'} to be aware of</summary>
                  <ul className="mt-1 list-disc space-y-1 pl-5">{load.warnings.slice(0, 20).map((w, i) => <li key={i}>{w.path && <code className="font-bold">{w.path}</code>} {w.message}</li>)}</ul>
                </details>
              )}

              <div className="mt-5 text-sm font-black">Which login do the videos use?</div>
              <select aria-label="Login" value={login} onChange={(e) => setLogin(e.target.value)} className="field mt-1 px-3 py-2 text-sm">
                {summary.logins.map((l) => <option key={l.id} value={l.id}>{l.role} — {l.jobs} job{l.jobs === 1 ? '' : 's'}{l.public ? ' (no sign-in)' : ''}</option>)}
              </select>
              <div className="mt-1 text-xs text-ink/55">{summary.logins.find((l) => l.id === login)?.description}</div>
              <label className="mt-3 block text-xs font-bold uppercase tracking-wide text-ink/50">
                Sign in like this flow
                <select aria-label="Sign in like this flow" value={signInFrom} onChange={(e) => setSignInFrom(e.target.value)} className="field mt-1 w-full px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink">
                  <option value="">I’ll sign in myself each time</option>
                  {signable.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </label>
              <div className="mt-1 text-xs text-ink/55">Flows that need a sign-in reuse that flow’s saved login. It is copied for each flow; nothing is shown here.</div>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <div className="text-sm font-black">Which jobs?</div>
                {[1, 2, 3].map((n) => (
                  <label key={n} className="flex items-center gap-1.5 text-xs font-bold">
                    <input type="checkbox" checked={priorities.has(n)} onChange={() => togglePriority(n)} /> Priority {n} <span className="font-normal text-ink/50">({summary.counts[`priority${n}` as 'priority1']})</span>
                  </label>
                ))}
                <button onClick={() => setPicked(new Set(jobs.map((j) => j.id)))} className="text-xs font-bold text-grape underline">Pick all shown</button>
                <button onClick={() => setPicked(new Set())} className="text-xs font-bold text-grape underline">Pick none</button>
              </div>
              <ul className="mt-2 max-h-52 overflow-y-auto rounded-xl border-2 border-ink/5 bg-white" data-testid="map-jobs">
                {jobs.map((j) => (
                  <li key={j.id} className="flex items-center gap-2 border-b border-ink/5 px-3 py-1.5 text-xs last:border-0">
                    <input type="checkbox" aria-label={`Job ${j.title}`} checked={picked.has(j.id)} onChange={() => toggleJob(j.id)} />
                    <span className="min-w-0 flex-1 truncate font-semibold">{j.title}</span>
                    <span className="shrink-0 text-ink/50">{j.area}</span>
                    <span className="shrink-0 rounded-full bg-ink/5 px-2 py-0.5 font-bold">P{j.priority}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-5 rounded-xl border-2 border-sky/30 bg-sky-soft/40 px-4 py-3">
                <div className="text-sm font-black">Check against the live app <span className="text-xs font-semibold text-ink/50">(optional)</span></div>
                <div className="mt-0.5 text-xs text-ink/60">Opens each page of the app and looks for the controls by name. It only looks: nothing is clicked, typed or saved. {signInFrom ? 'It signs in with the flow chosen above.' : 'It is not signed in, so only the pages anyone can see are checked.'}</div>
                <div className="mt-2 flex items-center gap-2">
                  <button disabled={!!progress} onClick={() => void check()} className="btn-ghost !px-3 !py-1 !text-xs">🔎 Check the live app</button>
                  {progress && <button onClick={() => void api.appRec.mapLiveCancel()} className="btn-ghost !px-3 !py-1 !text-xs">⏹ Stop</button>}
                  {progress && <span className="text-xs font-semibold" aria-live="polite">Page {progress.index} of {progress.total}…</span>}
                </div>
                {liveError && <div className="mt-2 rounded-lg bg-coral-soft px-3 py-2 text-xs font-semibold text-coral">{liveError}</div>}
                {live && (
                  <div className="mt-3" data-testid="live-result">
                    <div className="text-xs font-bold">{live.report.summary}</div>
                    <ul className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-white text-xs">
                      {live.report.pages.map((pg) => {
                        const found = pg.controls.filter((c) => c.status === 'found' || c.status === 'found-by-selector').length
                        return (
                          <li key={pg.id} className="flex items-center gap-2 border-b border-ink/5 px-3 py-1 last:border-0">
                            <span className={pg.status === 'opened' ? (found === pg.controls.length ? 'text-mint' : 'text-coral') : 'text-ink/35'}>{pg.status === 'opened' ? (found === pg.controls.length ? '✓' : '⚠') : '○'}</span>
                            <span className="min-w-0 flex-1 truncate font-semibold">{pg.name}</span>
                            <span className="shrink-0 text-ink/55">{pg.status === 'opened' ? `${found} of ${pg.controls.length} controls found` : `not opened — ${PAGE_WORDS[pg.reason ?? ''] ?? pg.reason ?? ''}${pg.detail ? ` (${pg.detail})` : ''}`}</span>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}
              </div>
              {error && <div className="mt-3 rounded-xl bg-coral-soft px-3 py-2 text-sm font-semibold text-coral">⚠️ {error}</div>}
            </div>
          )}

          {done && (
            <div data-testid="import-done">
              <div className="rounded-xl bg-mint-soft px-4 py-3 font-semibold">✅ {done.created} new draft flow{done.created === 1 ? '' : 's'}{done.updated ? `, ${done.updated} refreshed` : ''}{done.skipped.length ? `, ${done.skipped.length} left alone` : ''}.</div>
              {done.skipped.length > 0 && (
                <div className="mt-3 text-xs">
                  <div className="font-bold">Left as they were, because you changed them:</div>
                  <ul className="mt-1 list-disc pl-5">{done.skipped.map((s, i) => <li key={i}>{s.name}</li>)}</ul>
                </div>
              )}
              {done.dropped.length > 0 && (
                <div className="mt-3 text-xs">
                  <div className="font-bold">Steps that could not be written down (they will be skipped):</div>
                  <ul className="mt-1 list-disc pl-5">{done.dropped.slice(0, 10).map((s, i) => <li key={i}>{s.name}: {s.steps.join(', ')}</li>)}</ul>
                </div>
              )}
              <div className="mt-3 text-xs text-ink/60">The drafts are in the list. Open one to read its steps, then make the video.</div>
            </div>
          )}
        </div>

        {summary && !done && (
          <div className="flex items-center gap-3 border-t-2 border-ink/5 px-6 py-3">
            <div className="text-xs text-ink/60">{chosen.length} of {summary.counts.jobs} jobs picked</div>
            <div className="flex-1" />
            <button disabled={busy || !chosen.length} onClick={() => void make()} className="btn-primary !px-5 !py-2 !text-sm">Create {chosen.length} draft flow{chosen.length === 1 ? '' : 's'}</button>
          </div>
        )}
      </div>
    </div>
  )
}
