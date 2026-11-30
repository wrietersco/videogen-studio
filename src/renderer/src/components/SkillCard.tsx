import { useEffect, useState } from 'react'
import { api, type SkillInstall } from '../api'

type Note = { tone: 'good' | 'bad'; text: string; path?: string; hint?: string }

const USE_IT = 'In Claude Code, open your app’s code and ask: make a product map'

/**
 * "Let your coding assistant map your app": hands out the product-map skill. A coding assistant that has the
 * app's code writes the map; importing it turns the app's jobs into ready-made flows.
 */
export function SkillCard({ projectName, url, hasFlows, disabled, onImport }: { projectName: string; url: string; hasFlows: boolean; disabled: boolean; onImport: () => void }) {
  const [open, setOpen] = useState(!hasFlows)
  const [version, setVersion] = useState<number | null>(null)
  const [broken, setBroken] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<Note | null>(null)
  const [ask, setAsk] = useState<Extract<SkillInstall, { status: 'needs-replace' }> | null>(null)

  useEffect(() => {
    void api.appRec.skillInfo().then((r) => (r.ok ? setVersion(r.version) : setBroken(r.error)))
  }, [])
  // an empty project shows the card open; a project with flows keeps it as one quiet line
  useEffect(() => { setOpen(!hasFlows) }, [hasFlows])

  const shown = (r: Exclude<SkillInstall, { status: 'needs-replace' }>): Note => {
    const v = r.version != null ? ` (version ${r.version})` : ''
    if (r.status === 'identical') return { tone: 'good', text: `Already installed${v}. Nothing to change.`, path: r.path, hint: USE_IT }
    if (r.status === 'replaced') return { tone: 'good', text: `Updated${v}. Your old copy is kept as ${r.backup}.`, path: r.path, hint: USE_IT }
    return { tone: 'good', text: `Installed${v}.`, path: r.path, hint: USE_IT }
  }
  const install = async (replace: boolean) => {
    setBusy('install')
    setNote(null)
    setAsk(null)
    const r = await api.appRec.skillInstall(replace)
    setBusy(null)
    if (!r.ok) return setNote({ tone: 'bad', text: r.error })
    if (r.result.status === 'needs-replace') return setAsk(r.result)
    setNote(shown(r.result))
  }
  const zip = async () => {
    setBusy('zip')
    setNote(null)
    setAsk(null)
    const r = await api.appRec.skillZip((window as unknown as { __vgTestZip?: string }).__vgTestZip)
    setBusy(null)
    if (r.ok) return setNote({ tone: 'good', text: 'Saved the zip.', path: r.path, hint: 'Unzip it into your app’s folder, then ask Codex: make a product map' })
    if (!r.cancelled) setNote({ tone: 'bad', text: r.error })
  }
  const copy = async () => {
    setBusy('copy')
    setNote(null)
    setAsk(null)
    const r = await api.appRec.skillPrompt({ projectName, url })
    setBusy(null)
    setNote(r.ok ? { tone: 'good', text: 'Copied. Paste it into any coding assistant that has your app’s code open.' } : { tone: 'bad', text: r.error })
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} data-testid="skill-card" className="mb-3 flex w-full items-center gap-2 rounded-xl bg-ink/5 px-3 py-2 text-left text-[13px] font-bold text-ink/70 hover:bg-ink/10">
        🧭 Let your coding assistant map your app <span className="ml-auto text-ink/40">Show ▾</span>
      </button>
    )
  }
  return (
    <section data-testid="skill-card" aria-label="Let your coding assistant map your app" className="card mb-4 !p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-black">🧭 Let your coding assistant map your app</h2>
          <p className="mt-1 max-w-2xl text-[13px] leading-snug text-ink/65">
            A product map is a list of your app’s pages, buttons and the jobs people do in it. An assistant that has your app’s code can write it exactly, and importing it here turns those jobs into ready-made flows, so we don’t have to guess.
          </p>
        </div>
        {hasFlows && <button onClick={() => setOpen(false)} aria-label="Hide" className="text-ink/40">✕</button>}
      </div>
      {broken ? (
        <div className="mt-3 rounded-xl bg-rose-soft px-3 py-2 text-sm font-semibold">{broken}</div>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <button disabled={!!busy} onClick={() => void install(false)} className="btn-primary !px-4 !py-2 !text-xs">⬇️ Install for Claude Code</button>
            <button disabled={!!busy} onClick={() => void zip()} className="btn-ghost !px-4 !py-2 !text-xs">📦 Download for Codex</button>
            <button disabled={!!busy} onClick={() => void copy()} className="btn-ghost !px-4 !py-2 !text-xs">📋 Copy prompt</button>
            <button disabled={disabled || !!busy} onClick={onImport} className="btn-ghost !px-4 !py-2 !text-xs">📥 Import map</button>
            {version != null && <span className="ml-auto self-center text-[11px] font-bold text-ink/40">Skill version {version}</span>}
          </div>
          {ask && (
            <div role="alertdialog" aria-label="Replace the installed skill" className="mt-3 rounded-xl bg-sunny-soft px-3 py-2 text-sm">
              <div className="font-bold">A different version is already installed{ask.installedVersion != null ? ` (version ${ask.installedVersion})` : ''}. Replace it with version {ask.version ?? '?'}?</div>
              <div className="mt-0.5 text-xs text-ink/60">Your current copy is kept first as product-map.bak-(today’s date), so nothing is lost.</div>
              <div className="mt-2 flex gap-2">
                <button disabled={!!busy} onClick={() => void install(true)} className="btn-primary !px-3 !py-1 !text-xs">Replace it</button>
                <button onClick={() => setAsk(null)} className="btn-ghost !px-3 !py-1 !text-xs">Keep my copy</button>
              </div>
            </div>
          )}
          {note && (
            <div role="status" data-testid="skill-note" className={`mt-3 rounded-xl px-3 py-2 text-sm ${note.tone === 'good' ? 'bg-mint-soft' : 'bg-rose-soft'}`}>
              <div className="font-semibold">{note.tone === 'good' ? '✅' : '⚠️'} {note.text}</div>
              {note.path && <div className="mt-0.5 break-all font-mono text-xs text-ink/60">{note.path}</div>}
              {note.hint && <div className="mt-1 text-xs text-ink/65">{note.hint}</div>}
            </div>
          )}
        </>
      )}
    </section>
  )
}
