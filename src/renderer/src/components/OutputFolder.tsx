import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { OUTPUT_FOLDERS, OUTPUT_TOOLS, type OutputCopy, type OutputFileRow, type OutputListing, type OutputTool } from '@shared/output'

/** The managed project output folder, as the screens show it. */

/** what is really in the project's folder; follows changes made in Explorer */
export function useOutputListing(workspaceId: string, folderKey?: string): { listing: OutputListing | null; reload: () => void } {
  const [listing, setListing] = useState<OutputListing | null>(null)
  const reload = useCallback(() => {
    api.output
      .list(workspaceId)
      .then((l) => setListing(l))
      .catch(() => setListing(null))
  }, [workspaceId])
  useEffect(() => {
    reload()
    const off = api.output.onChange((l) => {
      if (l.workspaceId === workspaceId) setListing(l)
    })
    return off
  }, [reload, folderKey])
  return { listing, reload }
}

const kb = (n?: number): string => (n === undefined ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const when = (iso?: string): string => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '')

function LinkBadge({ row }: { row: OutputFileRow }) {
  if (row.link === 'linked') return <span className="rounded-full bg-mint-soft px-2 py-0.5 text-[11px] font-bold text-ink">✓ linked</span>
  if (row.link === 'added') return <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-bold text-ink/60">added by you</span>
  return null // a missing copy is shown once, as the "Missing — locate it?" link
}

/** whether the project's folder is gone or its drive is not there (nothing can be opened) */
export const folderUnusable = (l: OutputListing | null): boolean => !!l && (l.state === 'no-drive' || l.state === 'no-folder' || l.state === 'not-a-folder')

/** the Projects screen's folder section: each subfolder with what is really in it */
export function OutputFolderPanel({ workspaceId, folder }: { workspaceId: string; folder?: string }) {
  const { listing, reload } = useOutputListing(workspaceId, folder)
  const [tool, setTool] = useState<OutputTool>('create')
  const [error, setError] = useState('')
  if (!folder) return null
  const problem = folderUnusable(listing)
  const tab = listing?.tools.find((t) => t.tool === tool)
  const missing = listing?.tools.reduce((n, t) => n + t.files.filter((f) => f.link === 'missing').length, 0) ?? 0

  const open = async (t?: OutputTool) => {
    const r = await api.output.open(workspaceId, t)
    setError(r.ok ? '' : r.error)
  }
  const locate = async (row: OutputFileRow) => {
    if (!row.ref) return
    const r = await api.output.locate(workspaceId, row.ref)
    if (!r.ok && !r.cancelled) setError(r.error ?? 'That video could not be linked.')
    else setError('')
    reload()
  }
  const recreate = async () => {
    const r = await api.output.recreate(workspaceId)
    setError(r.ok ? '' : r.error)
    reload()
  }

  return (
    <div data-testid="output-panel" className="mt-4">
      {problem && listing && (
        <div data-testid="output-warning" className="rounded-xl border-2 border-coral/30 bg-coral/5 px-4 py-3 text-[13px]">
          <div className="font-bold text-coral">⚠️ {listing.message}</div>
          <p className="mt-1 text-ink/65">Your videos are safe in the app. New ones are kept there and are not copied anywhere else until the folder is back.</p>
          {listing.state === 'no-folder' && (
            <button data-testid="recreate-folder" onClick={() => void recreate()} className="btn-ghost mt-2">
              Make this folder again
            </button>
          )}
        </div>
      )}
      {listing?.state === 'ok' && (
        <>
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {OUTPUT_TOOLS.map((t) => {
              const info = listing.tools.find((x) => x.tool === t)
              const n = info?.files.length ?? 0
              return (
                <button
                  key={t}
                  role="tab"
                  data-testid={`output-tab-${t}`}
                  aria-selected={tool === t}
                  onClick={() => setTool(t)}
                  className={`rounded-full px-3 py-1 text-xs font-bold ${tool === t ? 'bg-grape text-white' : 'bg-ink/5 text-ink/70 hover:bg-ink/10'}`}
                >
                  {OUTPUT_FOLDERS[t]}
                  {n > 0 && <span className="ml-1 opacity-70">{n}</span>}
                </button>
              )
            })}
          </div>
          <div className="mt-2 rounded-xl border-2 border-ink/5">
            {!tab?.exists && <p className="px-4 py-3 text-[13px] text-ink/55">Nothing here yet. This folder is made the first time a video is saved.</p>}
            {tab?.exists && tab.files.length === 0 && <p className="px-4 py-3 text-[13px] text-ink/55">This folder is empty.</p>}
            {tab?.files.map((f) => (
              <div key={f.path} data-testid="output-file" data-link={f.link} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ink/5 px-4 py-2 text-[13px] last:border-b-0">
                <span className="min-w-0 flex-1 truncate font-semibold" title={f.path}>{f.name}</span>
                <span className="text-xs text-ink/50">{kb(f.sizeBytes)}</span>
                <span className="text-xs text-ink/50">{when(f.modifiedAt)}</span>
                <LinkBadge row={f} />
                {f.link === 'missing' && (
                  <button data-testid="locate-copy" onClick={() => void locate(f)} className="rounded-full bg-coral/10 px-2.5 py-0.5 text-[11px] font-bold text-coral underline">
                    Missing — locate it?
                  </button>
                )}
              </div>
            ))}
          </div>
          {missing > 0 && <p className="mt-1 text-xs text-ink/55">A video that was moved or deleted in Explorer is still kept in the app. Locate it to link it again.</p>}
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button data-testid="open-output-root" onClick={() => void open()} disabled={!!problem} className="btn-ghost">
          📂 Open project folder
        </button>
        {listing?.state === 'ok' && (
          <button data-testid="open-output-tool" onClick={() => void open(tool)} className="btn-ghost">
            📂 Open “{OUTPUT_FOLDERS[tool]}”
          </button>
        )}
      </div>
      {error && <p className="mt-2 text-xs font-bold text-coral">{error}</p>}
    </div>
  )
}

/** a tool's finished state: where the copy went, or why there is none */
export function SavedTo({ copy }: { copy?: OutputCopy }) {
  if (!copy) return null
  if (!copy.path) {
    return (
      <p data-testid="saved-to-problem" className="text-xs font-bold text-coral" role="status">
        ⚠️ Not copied to your project folder. {copy.note} Your video is safe in the app.
      </p>
    )
  }
  const folder = copy.path.replace(/[\\/][^\\/]*$/, '')
  return (
    <p data-testid="saved-to" className="flex flex-wrap items-center gap-2 text-xs text-ink/65" role="status">
      <span className="min-w-0 break-all">✓ Saved to {folder}</span>
      <button onClick={() => void api.output.show(copy.path as string)} className="font-bold text-grape underline">
        Show in folder
      </button>
    </p>
  )
}

/**
 * The question before a delete. With no copy in the project's folder it is the plain confirm box; with
 * one it is a box that also asks about the copy (move it to the Recycle Bin, ticked by default).
 */
export async function confirmDelete(tool: OutputTool, id: string, message: string): Promise<{ yes: boolean; removeCopy: boolean }> {
  let copies = 0
  try {
    copies = await api.output.copiesFor(tool, id)
  } catch {
    copies = 0
  }
  if (!copies) return { yes: window.confirm(message), removeCopy: false }
  return api.output.confirmDelete(message, copies)
}

/** for a delete question drawn inline: how many copies the video has in the project folder, and the person's choice (ticked by default) */
export function useCopyChoice(tool: OutputTool, id: string | null): { copies: number; remove: boolean; setRemove: (v: boolean) => void } {
  const [copies, setCopies] = useState(0)
  const [remove, setRemove] = useState(true)
  useEffect(() => {
    setRemove(true)
    setCopies(0)
    if (!id) return
    let live = true
    api.output
      .copiesFor(tool, id)
      .then((n) => live && setCopies(n))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [tool, id])
  return { copies, remove, setRemove }
}

/** the tick box that goes with an inline delete question (nothing when there is no copy) */
export function CopyChoice({ choice }: { choice: { copies: number; remove: boolean; setRemove: (v: boolean) => void } }) {
  if (!choice.copies) return null
  return (
    <label data-testid="remove-copy" className="flex w-full cursor-pointer items-center gap-2 text-xs text-ink/70">
      <input type="checkbox" checked={choice.remove} onChange={(e) => choice.setRemove(e.target.checked)} />
      Also move the {choice.copies > 1 ? 'copies' : 'copy'} in my project folder to the Recycle Bin
    </label>
  )
}
