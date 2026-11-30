import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { recentFirst, WORKSPACE_LIMITS } from '@shared/workspace'
import { activeOf, useWorkspaces } from './workspace'

/** The project switcher at the top of the app: current project, search, recent first, new and manage. */
export default function ProjectSwitcher({ onManage }: { onManage: (id?: string) => void }) {
  const state = useWorkspaces()
  const current = activeOf(state)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const close = () => {
    setOpen(false)
    setSearch('')
    setNaming(false)
    setName('')
    setError('')
  }

  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close()
    }
    const escape = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('mousedown', outside)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', escape)
    }
  }, [open])

  if (!state || !current) return null
  const wanted = search.trim().toLowerCase()
  const found = recentFirst(state.workspaces).filter((w) => w.name.toLowerCase().includes(wanted))

  const pick = async (id: string) => {
    if (id === state.activeId) return close()
    const res = await api.workspace.setActive(id)
    if (res.ok) close()
    else setError(res.error)
  }

  const create = async () => {
    if (busy) return
    setBusy(true)
    const res = await api.workspace.create(name)
    setBusy(false)
    if (!res.ok) return setError(res.error)
    close()
    onManage(res.workspace.id)
  }

  return (
    <div ref={box} className="titlebar-nothing relative">
      <button
        data-testid="project-switcher"
        onClick={() => (open ? close() : setOpen(true))}
        aria-haspopup="true"
        aria-expanded={open}
        title="Switch project"
        className={`flex h-8 max-w-[22rem] items-center gap-2 rounded-xl border-2 bg-white px-3 text-xs font-bold transition-colors ${open ? 'border-grape' : 'border-ink/10 hover:border-grape/60'}`}
      >
        <span aria-hidden>📁</span>
        <span className="text-ink/45">Project</span>
        <span className="truncate text-ink">{current.name}</span>
        <span aria-hidden className="text-ink/40">▾</span>
      </button>

      {open && (
        <div data-testid="project-menu" className="card slide-up absolute left-0 top-10 z-50 w-80 overflow-hidden p-2">
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && found[0]) void pick(found[0].id)
            }}
            placeholder="Search projects…"
            aria-label="Search projects"
            className="field w-full px-3 py-2 text-sm"
          />
          <div className="mt-2 max-h-64 overflow-y-auto">
            {found.map((w) => (
              <button
                key={w.id}
                onClick={() => void pick(w.id)}
                className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold transition-colors ${w.id === state.activeId ? 'bg-grape-soft text-grape' : 'text-ink/75 hover:bg-ink/5'}`}
              >
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                {w.id === state.activeId && <span aria-label="Current project">✓</span>}
              </button>
            ))}
            {!found.length && <div className="px-3 py-3 text-xs text-ink/50">No project matches “{search.trim()}”.</div>}
          </div>
          <div className="mt-2 border-t-2 border-ink/5 pt-2">
            {naming ? (
              <div className="p-1">
                <div className="flex gap-2">
                  <input
                    autoFocus
                    data-testid="new-project-name"
                    value={name}
                    maxLength={WORKSPACE_LIMITS.name}
                    onChange={(e) => {
                      setName(e.target.value)
                      setError('')
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && void create()}
                    placeholder="Project name"
                    aria-label="Project name"
                    className="field min-w-0 flex-1 px-3 py-2 text-sm"
                  />
                  <button data-testid="create-project" onClick={() => void create()} disabled={!name.trim() || busy} className="btn-primary">
                    Create
                  </button>
                </div>
              </div>
            ) : (
              <button
                data-testid="new-project"
                onClick={() => {
                  setNaming(true)
                  setName(found.length ? '' : search.trim())
                }}
                className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold text-grape hover:bg-grape-soft"
              >
                ➕ New project…
              </button>
            )}
            <button
              data-testid="manage-projects"
              onClick={() => {
                close()
                onManage()
              }}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-bold text-ink/65 hover:bg-ink/5"
            >
              ⚙️ Manage projects
            </button>
            {error && <div className="px-3 pb-1 pt-1 text-xs font-bold text-coral">{error}</div>}
          </div>
        </div>
      )}
    </div>
  )
}
