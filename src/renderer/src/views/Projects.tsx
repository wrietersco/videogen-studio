import { useEffect, useRef, useState } from 'react'
import { folderUnusable, OutputFolderPanel, useOutputListing } from '../components/OutputFolder'
import { api, type Workspace, type WorkspacePatch } from '../api'
import { PERSONAL_WORKSPACE_ID, recentFirst, WORKSPACE_LIMITS } from '@shared/workspace'
import { useWorkspaces } from '../components/workspace'

/** Manage projects: the list on the left, one project's settings on the right. Changes save by themselves. */
export default function Projects({ initialId }: { initialId?: string }) {
  const state = useWorkspaces()
  const [chosen, setChosen] = useState<string | undefined>(initialId)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  useEffect(() => setChosen(initialId), [initialId])
  // stay on the project being looked at, even when another becomes the current one (archiving it does that)
  useEffect(() => {
    if (state && !chosen) setChosen(state.activeId)
  }, [state, chosen])

  if (!state) return <div className="page-bg h-full" />
  const live = recentFirst(state.workspaces)
  const archived = state.workspaces.filter((w) => w.archived)
  const selected = state.workspaces.find((w) => w.id === (chosen ?? state.activeId)) ?? live[0]

  const create = async () => {
    const res = await api.workspace.create(name)
    if (!res.ok) return setError(res.error)
    setAdding(false)
    setName('')
    setError('')
    setChosen(res.workspace.id)
  }

  const row = (w: Workspace) => (
    <button
      key={w.id}
      data-testid="project-row"
      onClick={() => setChosen(w.id)}
      className={`flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-bold transition-colors ${selected?.id === w.id ? 'bg-grape-soft text-grape' : 'text-ink/70 hover:bg-ink/5'}`}
    >
      <span aria-hidden>{w.archived ? '🗄️' : '📁'}</span>
      <span className="min-w-0 flex-1 truncate">{w.name}</span>
      {w.id === state.activeId && <span className="rounded-full bg-mint-soft px-2 py-0.5 text-[10px] font-black text-mint">In use</span>}
    </button>
  )

  return (
    <div className="page-bg h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-8 pb-20 pt-8">
        <h1 className="text-3xl font-black tracking-tight">
          <span className="float inline-block">📁</span> Projects
        </h1>
        <p className="mt-1 max-w-3xl text-[15px] text-ink/60">
          Keep each product or client in its own project, with its own narrator voice, pronunciations and folder. Whatever you make joins the project you are using.
        </p>

        <div className="mt-6 flex flex-col items-start gap-5 md:flex-row">
          <aside className="card w-full shrink-0 p-3 md:w-64">
            {adding ? (
              <div className="p-1">
                <input
                  autoFocus
                  value={name}
                  maxLength={WORKSPACE_LIMITS.name}
                  onChange={(e) => {
                    setName(e.target.value)
                    setError('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void create()
                    if (e.key === 'Escape') setAdding(false)
                  }}
                  placeholder="Project name"
                  aria-label="Project name"
                  className="field w-full px-3 py-2 text-sm"
                />
                <div className="mt-2 flex gap-2">
                  <button onClick={() => void create()} disabled={!name.trim()} className="btn-primary">
                    Create
                  </button>
                  <button onClick={() => setAdding(false)} className="btn-ghost">
                    Cancel
                  </button>
                </div>
                {error && <div className="mt-2 text-xs font-bold text-coral">{error}</div>}
              </div>
            ) : (
              <button
                onClick={() => {
                  setAdding(true)
                  setName('')
                  setError('')
                }}
                className="btn-primary w-full"
              >
                ➕ New project
              </button>
            )}
            <div className="mt-3 flex flex-col gap-0.5">{live.map(row)}</div>
            {archived.length > 0 && (
              <div className="mt-3 border-t-2 border-ink/5 pt-3">
                <div className="px-3 pb-1 text-[11px] font-black uppercase tracking-wide text-ink/40">Archived</div>
                <div className="flex flex-col gap-0.5">{archived.map(row)}</div>
              </div>
            )}
          </aside>

          <div className="w-full min-w-0 flex-1">
            {selected && <ProjectSettings key={`${selected.id}${selected.archived ? ':archived' : ''}`} project={selected} inUse={selected.id === state.activeId} />}
          </div>
        </div>
      </div>
    </div>
  )
}

interface Row {
  key: number
  term: string
  sayAs: string
  meaning: string
}

const SAVE_AFTER_MS = 600

function ProjectSettings({ project, inUse }: { project: Workspace; inUse: boolean }) {
  const personal = project.id === PERSONAL_WORKSPACE_ID
  const [name, setName] = useState(project.name)
  const [voice, setVoice] = useState(project.voicePersonality)
  const [rows, setRows] = useState<Row[]>(() => project.pronunciations.map((p, i) => ({ key: i, term: p.term, sayAs: p.sayAs ?? '', meaning: p.meaning ?? '' })))
  const nextKey = useRef(project.pronunciations.length)
  const [status, setStatus] = useState<'' | 'saving' | 'saved'>('')
  const [nameError, setNameError] = useState('')
  const [error, setError] = useState('')
  const [folderError, setFolderError] = useState('')
  const { listing: folderListing } = useOutputListing(project.id, project.outputDir)
  const waiting = useRef<WorkspacePatch>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** send what is waiting now; the name goes on its own so a refused name never holds back the rest */
  const flush = useRef(async () => {})
  flush.current = async () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const { name: newName, ...rest } = waiting.current
    waiting.current = {}
    if (newName === undefined && !Object.keys(rest).length) return
    let failed = false
    if (newName !== undefined) {
      const res = await api.workspace.rename(project.id, newName)
      setNameError(res.ok ? '' : res.error)
      failed = !res.ok
    }
    if (Object.keys(rest).length) {
      const res = await api.workspace.update(project.id, rest)
      setError(res.ok ? '' : res.error)
      failed = failed || !res.ok
    }
    setStatus(failed ? '' : 'saved')
  }
  // leaving the screen, switching project or closing the window must not lose the last words typed
  useEffect(() => {
    const leave = () => void flush.current()
    window.addEventListener('beforeunload', leave)
    return () => {
      window.removeEventListener('beforeunload', leave)
      leave()
    }
  }, [])

  const save = (patch: WorkspacePatch) => {
    waiting.current = { ...waiting.current, ...patch }
    setStatus('saving')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void flush.current(), SAVE_AFTER_MS)
  }

  const changeRows = (next: Row[]) => {
    setRows(next)
    save({ pronunciations: next.map(({ term, sayAs, meaning }) => ({ term, sayAs, meaning })) })
  }
  const editRow = (key: number, part: Partial<Row>) => changeRows(rows.map((r) => (r.key === key ? { ...r, ...part } : r)))

  const setFolder = async (outputDir: string | null) => {
    const res = await api.workspace.update(project.id, { outputDir })
    setFolderError(res.ok ? '' : res.error)
    if (res.ok) setStatus('saved')
  }
  const chooseFolder = async () => {
    const dir = await api.workspace.pickFolder(project.outputDir)
    if (dir) await setFolder(dir)
  }
  const showFolder = async () => {
    const res = await api.workspace.revealFolder(project.id)
    setFolderError(res.ok ? '' : res.error)
  }

  const act = async (run: () => Promise<{ ok: boolean; error?: string }>) => {
    await flush.current()
    const res = await run()
    setError(res.ok ? '' : (res.error ?? ''))
  }

  if (project.archived)
    return (
      <section className="card slide-up p-6">
        <h2 className="text-xl font-black">{project.name}</h2>
        <p className="mt-2 text-sm text-ink/60">This project is archived. It is hidden from the switcher, and nothing in it was deleted.</p>
        <button data-testid="restore-project" onClick={() => void act(() => api.workspace.restore(project.id))} className="btn-primary mt-4">
          Restore project
        </button>
        {error && <div className="mt-2 text-xs font-bold text-coral">{error}</div>}
      </section>
    )

  const unnamed = rows.some((r) => !r.term.trim() && (r.sayAs.trim() || r.meaning.trim()))

  return (
    <section className="card slide-up p-6" data-testid="project-settings">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-xl font-black">{project.name}</h2>
        <span aria-live="polite" className="text-xs font-bold text-ink/45">
          {status === 'saving' ? 'Saving…' : status === 'saved' ? '✓ Saved' : ''}
        </span>
        {inUse ? (
          <span className="rounded-full bg-mint-soft px-3 py-1 text-xs font-black text-mint">In use</span>
        ) : (
          <button onClick={() => void act(() => api.workspace.setActive(project.id))} className="btn-primary">
            Use this project
          </button>
        )}
      </div>

      <label className="mt-5 block">
        <span className="block text-sm font-black">Name</span>
        <input
          data-testid="project-name"
          spellCheck={false}
          value={name}
          disabled={personal}
          maxLength={WORKSPACE_LIMITS.name}
          onChange={(e) => {
            setName(e.target.value)
            setNameError('')
            save({ name: e.target.value })
          }}
          onBlur={() => {
            // an emptied name goes back to the saved one
            if (!name.trim()) {
              delete waiting.current.name
              setName(project.name)
              setNameError('')
              setStatus('')
            }
            void flush.current()
          }}
          className="field mt-1.5 w-full max-w-md px-4 py-2.5 text-sm disabled:bg-ink/5 disabled:text-ink/50"
        />
      </label>
      {personal && <p className="mt-1 text-xs text-ink/50">Personal is your everyday project. It is always here, so its name stays the same.</p>}
      {nameError && <p className="mt-1 text-xs font-bold text-coral">{nameError}</p>}

      <div className="mt-6 border-t-2 border-ink/5 pt-5">
        <label className="block text-sm font-black" htmlFor="project-voice">
          AI voice personality
        </label>
        <p className="mt-0.5 text-[13px] text-ink/60">Used for every video in this project unless a video sets its own. Create, Record an app and Market my business all follow it. Edit footage keeps the voices in your own videos, so it has nothing to narrate.</p>
        <textarea
          id="project-voice"
          data-testid="project-voice"
          value={voice}
          maxLength={WORKSPACE_LIMITS.voicePersonality}
          onChange={(e) => {
            setVoice(e.target.value)
            save({ voicePersonality: e.target.value })
          }}
          onBlur={() => void flush.current()}
          placeholder="e.g. A warm, confident narrator who speaks slowly and clearly, like a friendly guide showing a new colleague around."
          className="field mt-2 h-36 w-full resize-y p-4 text-sm leading-relaxed"
        />
      </div>

      <div className="mt-6 border-t-2 border-ink/5 pt-5">
        <div className="text-sm font-black">Pronunciations</div>
        <p className="mt-0.5 text-[13px] text-ink/60">Names and words the narrator should get right. Write “How to say it” the way it sounds. Used by the narrator of every video in Create, Record an app and Market my business.</p>
        {rows.length > 0 && (
          <div className="mt-3 grid grid-cols-[1fr_1fr_1.4fr_auto] items-center gap-2">
            <span className="text-[11px] font-black uppercase tracking-wide text-ink/40">Word or name</span>
            <span className="text-[11px] font-black uppercase tracking-wide text-ink/40">How to say it</span>
            <span className="text-[11px] font-black uppercase tracking-wide text-ink/40">What it means</span>
            <span />
            {rows.map((r) => (
              <div key={r.key} className="contents" data-testid="pronunciation-row">
                <input aria-label="Word or name" value={r.term} maxLength={WORKSPACE_LIMITS.term} onChange={(e) => editRow(r.key, { term: e.target.value })} onBlur={() => void flush.current()} placeholder="Nginx" className="field min-w-0 px-3 py-2 text-sm" />
                <input aria-label="How to say it" value={r.sayAs} maxLength={WORKSPACE_LIMITS.sayAs} onChange={(e) => editRow(r.key, { sayAs: e.target.value })} onBlur={() => void flush.current()} placeholder="engine-x" className="field min-w-0 px-3 py-2 text-sm" />
                <input aria-label="What it means" value={r.meaning} maxLength={WORKSPACE_LIMITS.meaning} onChange={(e) => editRow(r.key, { meaning: e.target.value })} onBlur={() => void flush.current()} placeholder="Optional" className="field min-w-0 px-3 py-2 text-sm" />
                <button onClick={() => changeRows(rows.filter((x) => x.key !== r.key))} title="Remove this word" aria-label="Remove this word" className="flex h-8 w-8 items-center justify-center rounded-lg text-ink/40 hover:bg-coral-soft hover:text-coral">
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        {unnamed && <p className="mt-2 text-xs font-bold text-coral">A row is kept once it has a word or name.</p>}
        <button
          data-testid="add-pronunciation"
          onClick={() => changeRows([...rows, { key: nextKey.current++, term: '', sayAs: '', meaning: '' }])}
          disabled={rows.length >= WORKSPACE_LIMITS.pronunciations}
          className="btn-ghost mt-3"
        >
          ➕ Add a word
        </button>
      </div>

      <div className="mt-6 border-t-2 border-ink/5 pt-5">
        <div className="text-sm font-black">Output folder</div>
        <p className="mt-0.5 text-[13px] text-ink/60">Finished videos are copied into this folder, in one folder for each tool. VideoGen Studio only touches those folders, and your originals stay safe in the app.</p>
        <p data-testid="folder-change-note" className="mt-1 text-xs text-ink/50">If you pick a different folder later, the videos already saved stay where they are. Only new videos go to the new folder.</p>
        <div data-testid="project-folder" className={`mt-2 break-all rounded-xl bg-ink/5 px-4 py-2.5 text-sm ${project.outputDir ? 'font-semibold' : 'text-ink/45'}`}>
          {project.outputDir ?? 'No folder chosen'}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button data-testid="choose-folder" onClick={() => void chooseFolder()} className="btn-ghost">
            📂 Choose folder…
          </button>
          {project.outputDir && (
            <>
              {!folderUnusable(folderListing) && (
                <button data-testid="show-folder" onClick={() => void showFolder()} className="btn-ghost">
                  Show in Explorer
                </button>
              )}
              <button data-testid="clear-folder" onClick={() => void setFolder(null)} className="btn-ghost">
                Clear
              </button>
            </>
          )}
        </div>
        {folderError && <p className="mt-2 text-xs font-bold text-coral">{folderError}</p>}
        <OutputFolderPanel workspaceId={project.id} folder={project.outputDir} />
      </div>

      {error && <p className="mt-4 text-xs font-bold text-coral">{error}</p>}

      {!personal && (
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t-2 border-ink/5 pt-5">
          <button data-testid="archive-project" onClick={() => void act(() => api.workspace.archive(project.id))} className="btn-ghost">
            🗄️ Archive project
          </button>
          <span className="text-xs text-ink/50">Hides it from the switcher. Nothing is deleted, and you can restore it any time.</span>
        </div>
      )}
    </section>
  )
}
