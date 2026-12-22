import { useState } from 'react'
import type { Workspace } from '../api'

/**
 * "Move to project…": the person picks where one video, footage project or business should live from now on.
 * Only they ever move things; nothing is rewritten or moved by the app on its own.
 */
export function MoveToProjectDialog({
  what,
  name,
  projects,
  fromId,
  onMove,
  onClose
}: {
  /** "video", "footage project" or "business" */
  what: string
  name: string
  projects: Workspace[]
  /** the project it is in now */
  fromId: string
  /** returns an error in plain words, or null when it moved */
  onMove: (projectId: string) => Promise<string | null>
  onClose: () => void
}) {
  const choices = projects.filter((p) => !p.archived && p.id !== fromId)
  const [picked, setPicked] = useState(choices[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    const e = await onMove(picked)
    setBusy(false)
    if (e) setError(e)
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6" role="dialog" aria-modal="true" aria-label="Move to project" data-testid="move-dialog">
      <div className="card pop-in w-full max-w-md p-5">
        <div className="text-lg font-black">Move to project</div>
        <div className="mt-1 truncate text-sm text-ink/70" title={name}>
          “{name}”
        </div>
        {choices.length === 0 ? (
          <p className="mt-4 text-sm text-ink/60">There is no other project to move it to. Make one on the Projects screen first.</p>
        ) : (
          <div className="mt-4 grid gap-2" role="radiogroup" aria-label="Project">
            {choices.map((p) => (
              <label key={p.id} className={`flex cursor-pointer items-center gap-2 rounded-xl border-2 px-3 py-2 text-sm font-semibold ${picked === p.id ? 'border-grape bg-grape-soft' : 'border-ink/10 hover:border-grape/50'}`}>
                <input type="radio" name="move-target" checked={picked === p.id} onChange={() => setPicked(p.id)} />
                <span aria-hidden>📁</span>
                <span className="truncate">{p.name}</span>
              </label>
            ))}
          </div>
        )}
        <p className="mt-3 text-xs text-ink/55">
          Moving changes only where this {what} is listed. Copies already saved in a project’s output folder stay exactly where they are, and nothing is deleted.
        </p>
        {error && <div className="mt-3 rounded-xl bg-coral-soft px-3 py-2 text-xs font-semibold text-coral">⚠️ {error}</div>}
        <div className="mt-4 flex gap-2">
          <button onClick={go} disabled={busy || !picked} className="btn-primary !px-5 !py-2 !text-sm">
            {busy ? 'Moving…' : 'Move'}
          </button>
          <button onClick={onClose} disabled={busy} className="btn-ghost !py-2 !text-sm">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
