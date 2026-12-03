import { ProjectLabel, activeOf, useWorkspaces } from '../components/workspace'
import { CopyChoice, SavedTo, useCopyChoice } from '../components/OutputFolder'
import { FlowList } from '../components/FlowList'
import { SkillCard } from '../components/SkillCard'
import { ImportMapDialog } from '../components/ImportMapDialog'
import { STATUS_MARK, flowStatus, latestDoneRuns } from '@shared/flows'
import { inWorkspace } from '@shared/workspace'
import { STATUS_MARK as STEP_MARK } from '@shared/rehearsal'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PariEvent } from '@shared/agentBrief'
import { api, type AppInput, type ReviewBeat, type RunEvent, type RunRecord, type SavedApp } from '../api'
import { Section, fmtDur } from '../components/ui'
import { CostToggle } from '../components/CostReceipt'
import { VideoFeedback } from '../components/VideoFeedback'
import { VideoDescription } from '../components/VideoDescription'
import { ShapePicker } from '../components/PromptTools'
import { POST_APPS } from '@shared/shapes'
import type { PlatformId } from '@shared/spec'
import { MAX_STYLE_LINKS, parseYouTubeUrl } from '@shared/youtube'
import type { AgentMode, CapabilityReport, DecisionRequest, FilmPlan, PariReport, SegmentCheck } from '@shared/agentBrief'
import { DecisionPanel, PlanPanel, ReportPanel, autopilotLines } from './PariPanels'
import { ReviseBox, RevisionSummary } from './MarketPanels'
import { RehearsalPanel } from './RehearsalPanel'
import { nextView, resumedView, startView, type RehearsalView } from '@shared/rehearsalView'
import type { RehearsalBoard } from '@shared/rehearsal'
import { brandSourceOf, cleanTags, DEFAULT_CHECKS, DEPTH_LABELS, MAX_EXTRA_URLS, type AppChecks, type AppStep, type BrandSource, type BrowserMode, type Depth, type UnmatchedMode, type VoiceMode } from '@shared/appRecording'

/**
 * Record an app — one page: tell it where the app is and what the video should
 * show, press one button, and watch it explore, plan, record and produce.
 * Nothing is restricted unless you tick it or type a rule.
 */

type SignIn = 'saved' | 'self' | 'none' | 'profile'
interface Form {
  id?: string
  name: string
  url: string
  /** the extra addresses, one per row below the main one */
  urls: string[]
  context: string
  document: { name: string; text: string } | null
  signIn: SignIn
  username: string
  password: string
  hasPassword: boolean
  guardrailText: string
  checks: AppChecks
  depth: Depth
  revealUsername: boolean
  mode: 'walkthrough' | 'launch'
  feature: string
  tagline: string
  closing: string
  cta: string
  targetSec: number
  platform: PlatformId
  useAi: boolean
  aiMedia: boolean
  aiMusic: boolean
  reviewFirst: boolean
  agentMode: AgentMode
  brandId: string
  brandSource: BrandSource
  styleImages: string[]
  styleVideo: string
  styleLinks: string[]
  styleNotes: string
  area: string
  /** the tags, typed with commas between them */
  tags: string
  voiceMode: VoiceMode
  voiceNotes: string
  /** the flow is a draft made by a product-map import and not edited since */
  draft: boolean
  /** set by an agent or an import, kept as they are (the screen shows how many steps there are, it does not edit them) */
  steps: AppStep[]
  narration: string
  voiceDirection: string
  browser: BrowserMode
  onUnmatched: UnmatchedMode | ''
  strict: boolean
}

const blank = (): Form => ({
  name: '', url: '', urls: [], context: '', document: null, signIn: 'saved', username: '', password: '', hasPassword: false, guardrailText: '', checks: { ...DEFAULT_CHECKS }, depth: 'standard',
  revealUsername: false, mode: 'walkthrough', feature: '', tagline: 'Simple. Fast. Safe.', closing: 'Try it today', cta: 'Available now', targetSec: 44, platform: 'youtube', useAi: true, aiMedia: false, aiMusic: false, reviewFirst: false, agentMode: 'ask', brandId: '', brandSource: 'none', styleImages: [], styleVideo: '', styleLinks: [], styleNotes: '', area: '', tags: '', voiceMode: 'project', voiceNotes: '', draft: false, steps: [], narration: '', voiceDirection: '', browser: 'hidden', onUnmatched: '', strict: false
})

const fromApp = (a: SavedApp): Form => ({
  id: a.id, name: a.name, url: a.url, urls: a.urls ?? [], context: a.context, document: a.document ?? null, signIn: a.signIn, username: a.username ?? '', password: '', hasPassword: a.hasPassword, guardrailText: a.guardrailText,
  checks: a.checks, depth: a.depth, revealUsername: a.revealUsername, mode: a.mode, feature: a.launch?.feature ?? '', tagline: a.launch?.tagline ?? 'Simple. Fast. Safe.', closing: a.launch?.closing ?? 'Try it today',
  cta: a.launch?.cta ?? 'Available now', targetSec: a.targetSec, platform: a.platform ?? 'youtube', useAi: a.useAi, aiMedia: a.aiMedia === true, aiMusic: a.aiMusic === true, reviewFirst: a.reviewFirst, agentMode: a.agentMode === 'autopilot' ? 'autopilot' : 'ask', brandId: a.brandId ?? '', brandSource: brandSourceOf(a.brandSource, !!a.brandId), styleImages: a.styleImages ?? [], styleVideo: a.styleVideo ?? '', styleLinks: a.styleLinks ?? [], styleNotes: a.styleNotes ?? '', area: a.area ?? '', tags: (a.tags ?? []).join(', '), voiceMode: a.voiceMode ?? 'project', voiceNotes: a.voiceNotes ?? '', draft: a.draft === true,
  steps: a.steps ?? [], narration: a.narration ?? '', voiceDirection: a.voiceDirection ?? '', browser: a.browser ?? 'hidden', onUnmatched: a.onUnmatched ?? '', strict: a.strict === true
})

const toInput = (f: Form): AppInput => {
  // blank rows are skipped, and no urls key at all means the plain single-address app
  const urls = f.urls.map((u) => u.trim()).filter(Boolean)
  return {
    id: f.id, name: f.name, url: f.url, ...(urls.length ? { urls } : {}), context: f.context, document: f.document, signIn: f.signIn, username: f.username || undefined, password: f.password || undefined, guardrailText: f.guardrailText,
    checks: f.checks, depth: f.depth, revealUsername: f.revealUsername, mode: f.mode,
    launch: f.mode === 'launch' ? { feature: f.feature, tagline: f.tagline, closing: f.closing, cta: f.cta } : undefined, targetSec: f.targetSec, platform: f.platform, useAi: f.useAi, aiMedia: f.aiMedia, aiMusic: f.aiMusic, reviewFirst: f.reviewFirst, agentMode: f.agentMode, brandId: f.brandSource === 'kit' ? f.brandId || undefined : undefined, brandSource: f.brandSource === 'kit' && !f.brandId ? 'none' : f.brandSource, styleImages: f.styleImages, styleVideo: f.styleVideo || undefined, styleLinks: f.styleLinks, styleNotes: f.styleNotes,
    area: f.area.trim() || undefined, tags: cleanTags(f.tags.split(',')), voiceMode: f.voiceMode, voiceNotes: f.voiceNotes.trim() || undefined,
    ...(f.steps.length ? { steps: f.steps } : {}), ...(f.narration ? { narration: f.narration } : {}), ...(f.voiceDirection ? { voiceDirection: f.voiceDirection } : {}),
    ...(f.browser === 'window' ? { browser: 'window' as const } : {}), ...(f.onUnmatched ? { onUnmatched: f.onUnmatched } : {}), ...(f.strict ? { strict: true } : {})
  }
}

const STAGES: Array<{ id: string; label: string }> = [
  { id: 'explore', label: 'Exploring the app' },
  { id: 'plan', label: 'Choosing what to show' },
  { id: 'script', label: 'Writing and voicing' },
  { id: 'record', label: 'Recording' },
  { id: 'produce', label: 'Making the video' }
]
/** the same, when the steps are checked first and then recorded */
const CHECKED_STAGES: Array<{ id: string; label: string }> = [{ id: 'check', label: 'Checking your steps' }, ...STAGES.slice(2)]

interface Live {
  runId: string
  stage: string
  message: string
  logs: string[]
  handoff: string | null
  review: { beats: ReviewBeat[]; advisory: string[]; notes: string[] } | null
  result: RunRecord | null
  plan: { plan: FilmPlan; capabilities: CapabilityReport | null } | null
  checks: Record<string, SegmentCheck>
  decide: DecisionRequest[] | null
  report: PariReport | null
  /** the step list, the question it is waiting on, and whether it is on screen */
  rehearsal?: RehearsalView
  /** the steps were checked first, so the progress shows that stage */
  checked?: boolean
  /** the check's step list as it last stood (the recording starts a list of its own) */
  checkBoard?: RehearsalBoard
}

export default function RecordApp({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [apps, setApps] = useState<SavedApp[]>([])
  const [runs, setRuns] = useState<RunRecord[]>([])
  const [ai, setAi] = useState<{ available: boolean; reason?: string }>({ available: false })
  const [youtube, setYoutube] = useState<{ ready: boolean; action?: string }>({ ready: true })
  const [form, setForm] = useState<Form>(blank)
  const [live, setLive] = useState<Live | null>(null)
  const [kits, setKits] = useState<Array<{ id: string; name: string }>>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmRun, setConfirmRun] = useState<string | null>(null)
  const runCopy = useCopyChoice('record', confirmRun)
  const [signingIn, setSigningIn] = useState(false)
  const [tab, setTab] = useState<'setup' | 'route' | 'videos'>('setup')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [importing, setImporting] = useState(false)
  const [dupFor, setDupFor] = useState<string[] | null>(null)
  const [dupRoute, setDupRoute] = useState(false)
  const [deleteFor, setDeleteFor] = useState<string[] | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** flows waiting to be recorded one after another (re-record from the list) */
  const queue = useRef<string[]>([])
  const [queued, setQueued] = useState(0)
  const ws = useWorkspaces()
  const project = activeOf(ws)
  const known = ws?.workspaces.map((w) => w.id)
  const appsRef = useRef(apps)
  appsRef.current = apps
  const formRef = useRef(form)
  formRef.current = form

  const refresh = useCallback(async () => {
    const s = await api.appRec.state()
    setApps(s.apps)
    setRuns(s.runs)
    setAi(s.ai)
    setYoutube(s.youtube ?? { ready: true })
    if (s.current) {
      const r = s.current.rehearsal
      // (a screen opened in the middle of a run: the step list is shown when it was asked for, or is waiting)
      setLive((l) => l ?? { ...freshLive(s.current!.runId, 'Running…'), ...(r ? { rehearsal: resumedView(r), checked: true } : {}) })
    }
    return s
  }, [])

  useEffect(() => {
    void refresh()
    void api.brand.list().then((b) => setKits(b.kits.map((k) => ({ id: k.id, name: k.name })))).catch(() => undefined)
    return api.appRec.onEvent((e: RunEvent | PariEvent) => {
      if (e.kind === 'pari-plan') return setLive((l) => (l && l.runId === e.runId ? { ...l, plan: { plan: e.plan, capabilities: e.capabilities }, checks: {} } : l))
      if (e.kind === 'pari-check') return setLive((l) => (l && l.runId === e.runId ? { ...l, checks: { ...l.checks, [e.check.segment]: e.check } } : l))
      if (e.kind === 'pari-report') return setLive((l) => (l && l.runId === e.runId ? { ...l, report: e.report } : l))
      if (e.kind === 'pari-decide') {
        if (e.auto) return setLive((l) => (l && l.runId === e.runId ? { ...l, logs: [...l.logs.slice(-40), ...autopilotLines(e.requests)] } : l))
        return setLive((l) => (l && l.runId === e.runId ? { ...l, decide: e.requests } : l))
      }
      if (e.kind === 'started') setLive({ ...freshLive(e.runId, 'Starting…'), rehearsal: startView(!!e.watch) })
      else if (e.kind === 'rehearsal' || e.kind === 'rehearsal-pause' || e.kind === 'phase') setLive((l) => (l && l.runId === e.runId && l.rehearsal ? { ...l, rehearsal: nextView(l.rehearsal, e), ...(e.kind === 'rehearsal' && l.rehearsal.phase === 'check' ? { checkBoard: e.board } : {}) } : l))
      else if (e.kind === 'stage') setLive((l) => (l && l.runId === e.runId ? { ...l, stage: e.stage, message: e.message, ...(e.stage === 'check' ? { checked: true } : {}) } : l))
      else if (e.kind === 'log') setLive((l) => (l && l.runId === e.runId ? { ...l, logs: [...l.logs.slice(-40), e.message.trim()] } : l))
      else if (e.kind === 'handoff') setLive((l) => (l && l.runId === e.runId ? { ...l, handoff: e.message } : l))
      else if (e.kind === 'review') setLive((l) => (l && l.runId === e.runId ? { ...l, review: { beats: e.beats, advisory: e.advisory, notes: e.notes } } : l))
      else if (e.kind === 'done' || e.kind === 'failed' || e.kind === 'cancelled') {
        setLive((l) => (l && l.runId === e.runId ? { ...l, handoff: null, review: null, result: e.run } : l))
        void refresh().then(() => {
          // stopping a recording stops the queue too; otherwise the next flow in line is recorded
          if (e.kind === 'cancelled') {
            queue.current = []
            setQueued(0)
          } else void startNext()
        })
      }
    })
  }, [refresh])

  /** records the next flow waiting in the queue (a flow that cannot start is reported and the line moves on) */
  async function startNext(): Promise<void> {
    const id = queue.current.shift()
    setQueued(queue.current.length)
    if (!id) return
    const app = appsRef.current.find((a) => a.id === id)
    if (!app) return void startNext()
    setForm(fromApp(app))
    setTab('videos')
    setLive(null)
    const r = await api.appRec.start(id, { watch: false })
    if (!r.ok) {
      setError(`${app.name}: ${r.error}`)
      void startNext()
    }
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const setCheck = (k: Exclude<keyof AppChecks, 'allowPost'>, v: boolean) => setForm((f) => ({ ...f, checks: { ...f.checks, [k]: v } }))
  const setExtraUrl = (i: number, v: string) => setForm((f) => ({ ...f, urls: f.urls.map((x, j) => (j === i ? v : x)) }))
  const removeExtraUrl = (i: number) => setForm((f) => ({ ...f, urls: f.urls.filter((_, j) => j !== i) }))
  const addExtraUrl = () => setForm((f) => (f.urls.length >= MAX_EXTRA_URLS ? f : { ...f, urls: [...f.urls, ''] }))
  const running = !!live && !live.result
  const noRestrictions = !form.checks.readOnly && !form.checks.noDelete && !form.checks.noSpend && !form.checks.noSettings

  const save = async (): Promise<SavedApp | null> => {
    setError(null)
    setSaving(true)
    try {
      const r = await api.appRec.save(toInput(formRef.current))
      if (!r.ok) {
        setError(r.error)
        return null
      }
      setForm(fromApp(r.app))
      await refresh()
      return r.app
    } finally {
      setSaving(false)
    }
  }

  /** opens a normal browser window on this app's own profile, so a Google (or any single sign-on) login can be done once by hand */
  const signInOnce = async (): Promise<void> => {
    setError(null)
    const saved = await save()
    if (!saved) return
    setSigningIn(true)
    try {
      const r = await api.appRec.signInOnce(saved.id)
      if (!r.ok) setError(r.error)
    } finally {
      setSigningIn(false)
    }
  }

  /** change a finished video by typing what should be different (the earlier video is kept) */
  const revise = async (runId: string, request: string): Promise<boolean> => {
    setError(null)
    const r = await api.appRec.revise(runId, request)
    if (!r.ok) setError(r.error)
    return r.ok
  }

  const [linkText, setLinkText] = useState('')
  const [linkError, setLinkError] = useState<string | null>(null)
  const addLink = () => {
    const ref = parseYouTubeUrl(linkText)
    if (!linkText.trim()) return
    if (!ref) return setLinkError("That does not look like a YouTube link. Paste the video's address, for example https://www.youtube.com/watch?v=…")
    if (form.styleLinks.includes(ref.url)) return setLinkError('That link is already added.')
    if (form.styleLinks.length >= MAX_STYLE_LINKS) return setLinkError(`Up to ${MAX_STYLE_LINKS} links can be added.`)
    set('styleLinks', [...form.styleLinks, ref.url])
    setLinkText('')
    setLinkError(null)
  }

  /** a step a finished video left out, done again with the person */
  const reopen = async (runId: string, stepId: string): Promise<void> => {
    setError(null)
    const r = await api.appRec.reopen(runId, stepId)
    if (!r.ok) setError(r.error)
  }

  const [reuse, setReuse] = useState(false)
  const [watch, setWatch] = useState(false)
  const pickStyle = async (kind: 'images' | 'video') => {
    const r = await api.appRec.pickStyle(kind)
    if (!r.ok) return
    if (kind === 'images') set('styleImages', [...new Set([...form.styleImages, ...r.paths])].slice(0, 3))
    else set('styleVideo', r.paths[0] ?? '')
  }

  const make = async () => {
    // a flow nobody has changed is recorded as it is: making a video from a draft does not count as editing it
    const saved = apps.find((x) => x.id === formRef.current.id)
    const unchanged = !!saved && JSON.stringify(toInput(formRef.current)) === JSON.stringify(toInput(fromApp(saved)))
    const app = unchanged ? saved : await save()
    if (!app) return
    setLive(null)
    const r = await api.appRec.start(app.id, { reuse: reuse && !!app.hasPlan, watch })
    if (!r.ok) setError(r.error)
  }

  const attach = async () => {
    const r = await api.appRec.attach()
    if (r.ok) set('document', r.document)
    else if (!r.cancelled) setError(r.error)
  }

  const myRuns = runs.filter((r) => r.appId === form.id)
  const flows = useMemo(() => (ws ? inWorkspace(apps, ws.activeId, known) : []), [apps, ws]) // eslint-disable-line react-hooks/exhaustive-deps
  const lastRuns = useMemo(() => latestDoneRuns(runs), [runs])
  const currentApp = apps.find((a) => a.id === form.id)
  const lastRun = form.id ? lastRuns.get(form.id) : undefined
  const status = currentApp ? flowStatus(currentApp, lastRuns.get(currentApp.id)) : null
  const projectVoice = project?.voicePersonality.trim() ?? ''

  // following the project switcher: a flow of another project is no longer open, and picks of it are dropped
  useEffect(() => {
    if (!ws || running) return
    const ids = new Set(flows.map((a) => a.id))
    setChecked((c) => (c.size && [...c].some((id) => !ids.has(id)) ? new Set([...c].filter((id) => ids.has(id))) : c))
    if (form.id && !ids.has(form.id) && apps.some((a) => a.id === form.id)) {
      setForm(blank())
      setLive(null)
    }
  }, [ws?.activeId, flows]) // eslint-disable-line react-hooks/exhaustive-deps

  const duplicate = async (ids: string[]) => {
    setError(null)
    const r = await api.appRec.duplicate(ids, { copyRoute: dupRoute })
    setDupFor(null)
    if (!r.ok) return setError(r.error)
    await refresh()
    setNotice(r.apps.length === 1 ? `Made “${r.apps[0].name}”.` : `Made ${r.apps.length} copies.`)
    if (r.apps.length === 1) {
      setForm(fromApp(r.apps[0]))
      setTab('setup')
    }
    setChecked(new Set())
  }
  const moveTo = async (ids: string[], projectId: string) => {
    setError(null)
    const r = await api.appRec.move(ids, projectId)
    if (!r.ok) return setError(r.error)
    await refresh()
    setChecked(new Set())
    setNotice(`Moved ${r.moved} flow${r.moved === 1 ? '' : 's'} to ${ws?.workspaces.find((w) => w.id === projectId)?.name ?? 'the other project'}.`)
  }
  const removeThem = async (ids: string[]) => {
    setError(null)
    const r = await api.appRec.removeMany(ids)
    setDeleteFor(null)
    if (!r.ok) return setError(r.error)
    if (form.id && ids.includes(form.id)) setForm(blank())
    setChecked(new Set())
    await refresh()
    setNotice(`Deleted ${r.removed} flow${r.removed === 1 ? '' : 's'}.`)
  }
  const rerecord = (ids: string[]) => {
    if (running) return
    setError(null)
    queue.current = ids.filter((id) => flows.some((a) => a.id === id))
    setChecked(new Set())
    setNotice(`Recording ${queue.current.length} flow${queue.current.length === 1 ? '' : 's'}, one after another.`)
    void startNext()
  }

  return (
    <div className="page-bg flex h-full flex-col overflow-hidden">
      <div className="px-8 pt-6">
        <ProjectLabel className="mb-2" />
        <h1 className="text-3xl font-black tracking-tight">
          <span className="float inline-block">🖥️</span> Record an app
        </h1>
        <p className="mt-1 max-w-3xl text-[14px] text-ink/60">
          Each flow is one video of an app: where it starts and what it should show. We explore the app, choose the best moments, hide passwords and private details, and make the video. Nothing is held back unless you tick a restriction.
        </p>
      </div>

      <div className="flex min-h-0 flex-1 gap-5 px-8 pb-5 pt-4">
        <aside className="flex w-[22rem] shrink-0 flex-col" aria-label="Flows">
          <FlowList
            flows={flows}
            runs={runs}
            openId={form.id}
            checked={checked}
            onChecked={setChecked}
            onOpen={(a) => { setForm(fromApp(a)); setLive(null); setError(null); setNotice(null) }}
            onNew={() => { setForm(blank()); setLive(null); setError(null); setNotice(null); setTab('setup') }}
            onImport={() => setImporting(true)}
            disabled={running}
            projects={(ws?.workspaces ?? []).filter((w) => !w.archived && w.id !== ws?.activeId).map((w) => ({ id: w.id, name: w.name }))}
            onDuplicate={(ids) => setDupFor(ids)}
            onMove={(ids, pid) => void moveTo(ids, pid)}
            onRerecord={(ids) => rerecord(ids)}
            onDelete={(ids) => setDeleteFor(ids)}
            queued={queued}
          />
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto pb-16 pr-1" aria-label="Flow details">
        <SkillCard projectName={ws?.workspaces.find((w) => w.id === ws.activeId)?.name ?? ''} url={form.url.trim()} hasFlows={flows.length > 0} disabled={running} onImport={() => setImporting(true)} />
        {notice && <div className="mb-3 flex items-center gap-2 rounded-xl bg-mint-soft px-3 py-2 text-sm font-semibold">✅ {notice}<button onClick={() => setNotice(null)} aria-label="Dismiss" className="ml-auto text-ink/40">✕</button></div>}
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xl font-black">{form.id ? form.name || 'Untitled flow' : 'New flow'}</div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink/55">
              {status && <span className="font-bold">{STATUS_MARK[status].mark} {STATUS_MARK[status].label}</span>}
              {form.area && <span className="rounded-full bg-ink/5 px-2 py-0.5">{form.area}</span>}
              {form.draft && <span className="rounded-full bg-sunny-soft px-2 py-0.5 font-bold text-ink/70">Draft from a product map — read the steps, then make the video</span>}
            </div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button onClick={make} disabled={running || saving || !form.url.trim()} className="btn-primary !px-7 !py-3">
            🎥 Make my video
          </button>
          <button onClick={save} disabled={running || saving || !form.url.trim()} className="btn-ghost !py-3">
            💾 Save flow
          </button>
          {form.id && (
            <button disabled={running} onClick={() => setDupFor([form.id!])} className="btn-ghost !py-3">
              ⧉ Duplicate
            </button>
          )}
          {form.id && (
            <button disabled={running} onClick={() => setDeleteFor([form.id!])} className="btn-ghost !py-3 !text-coral">
              🗑️ Delete flow
            </button>
          )}
        </div>
        {error && <div className="mt-4 rounded-xl bg-coral-soft px-3 py-2 text-sm font-semibold text-coral">⚠️ {error}</div>}
        {live && <RunPanel live={live} onReopen={reopen} onRevise={revise} onClose={() => setLive(null)} onReviewAnswered={() => setLive((l) => (l ? { ...l, review: null } : l))} onDecided={() => setLive((l) => (l ? { ...l, decide: null } : l))} onHandoffDone={() => setLive((l) => (l ? { ...l, handoff: null } : l))} />}
        {live?.rehearsal?.open && !live.result && <RehearsalPanel rehearsal={live.rehearsal} />}
        <div className="mt-3 flex gap-1" role="tablist">
          {([['setup', 'Setup'], ['route', 'Route'], ['videos', `Videos${myRuns.length ? ` (${myRuns.length})` : ''}`]] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-full border-2 px-4 py-1 text-xs font-bold ${tab === id ? 'border-ink bg-ink text-white' : 'border-ink/10 bg-white text-ink/65 hover:border-ink/30'}`}>{label}</button>
          ))}
        </div>

        {tab === 'setup' && (
        <div className="mt-5 space-y-5">
          <Section icon="🌐" title="Your app" hint="The first address is where the video starts, usually its sign-in page. Any addresses you add are visited too.">
            <div className="grid gap-3 md:grid-cols-2">
              <input aria-label="App name" value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={80} placeholder="Name, e.g. Acme dashboard" className="field px-4 py-2.5 text-sm" />
              <input aria-label="App address" value={form.url} onChange={(e) => set('url', e.target.value)} placeholder="https://app.example.com/login" className="field px-4 py-2.5 text-sm" />
            </div>
            {form.urls.map((u, i) => (
              <div key={i} className="mt-3 flex gap-2">
                <input aria-label="Another app address" value={u} onChange={(e) => setExtraUrl(i, e.target.value)} placeholder="https://app.example.com/reports" className="field min-w-0 flex-1 px-4 py-2.5 text-sm" />
                <button onClick={() => removeExtraUrl(i)} aria-label={`Remove extra address ${i + 1}`} className="shrink-0 px-2 text-ink/40 hover:text-coral">✕</button>
              </div>
            ))}
            <button onClick={addExtraUrl} disabled={form.urls.length >= MAX_EXTRA_URLS || running} className="btn-ghost mt-3 !px-3 !py-1 !text-xs">➕ Add another address</button>
          </Section>

          <Section icon="📝" title="What should the video show?" hint="Type it in your own words, and attach notes if you have them. Notes are read as information only. Write a numbered list of steps (1. log in, 2. click “Ontology” in the left menu, 3. type “psychology” in the search bar ...) and they are done exactly as written, in order, with nothing else added; if one cannot be done it is skipped, the video carries on with the rest, and the notes tell you which step was left out. You can also ask for AI-made footage here, e.g. “add an AI video that illustrates the workflow as a beautiful motion diagram”: the engine makes that clip with your video model and cuts it in.">
            <textarea
              aria-label="What the video should show"
              value={form.context}
              onChange={(e) => set('context', e.target.value)}
              maxLength={20000}
              rows={5}
              placeholder={'e.g. Create a video on "secured application", focused around the login flow\n\nor exact steps:\n1. log into the app\n2. from the left menu, click ontology\n3. in the search bar, type "psychology"'}
              className="field w-full px-4 py-2.5 text-sm"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button onClick={attach} className="btn-ghost !px-3 !py-1 !text-xs">📎 Attach a document</button>
              {form.document && (
                <span className="inline-flex items-center gap-1.5 rounded-full border-2 border-sky/40 bg-sky-soft px-3 py-1 text-xs font-semibold">
                  {form.document.name}
                  <button onClick={() => set('document', null)} aria-label="Remove document" className="text-ink/40 hover:text-coral">✕</button>
                </span>
              )}
            </div>
          </Section>

          <Section icon="🔑" title="Signing in" hint="Your password is kept on this computer, sealed with your Windows account, and is never sent to an AI.">
            <div className="flex flex-wrap gap-2">
              {([['saved', 'Use a saved login'], ['profile', 'Sign in with Google (once)'], ['self', "I'll sign in myself"], ['none', 'No sign-in needed']] as const).map(([id, label]) => (
                <button key={id} onClick={() => set('signIn', id)} className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${form.signIn === id ? 'border-grape bg-grape text-white' : 'border-ink/10 bg-white text-ink/65 hover:border-grape/50'}`}>
                  {label}
                </button>
              ))}
            </div>
            {form.signIn === 'saved' && (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <input aria-label="Username" value={form.username} onChange={(e) => set('username', e.target.value)} placeholder="Username" autoComplete="off" className="field px-4 py-2.5 text-sm" />
                <input aria-label="Password" type="password" value={form.password} onChange={(e) => set('password', e.target.value)} placeholder={form.hasPassword ? '•••••••• (saved — type to change)' : 'Password'} autoComplete="new-password" className="field px-4 py-2.5 text-sm" />
                <label className="flex items-center gap-2 text-xs text-ink/70 md:col-span-2">
                  <input type="checkbox" checked={form.revealUsername} onChange={(e) => set('revealUsername', e.target.checked)} /> Show the username in the video (only for a public demo account)
                </label>
              </div>
            )}
            {form.signIn === 'profile' && (
              <div className="mt-3 text-xs text-ink/60">
                <div>Google, Microsoft and other single sign-on pages refuse a browser that is being remote-controlled. So you sign in once, by hand, in a normal browser window on this app's own saved profile: press the button, sign in in the window that opens (with Google or anything else), then close that window. Every recording after that opens the same profile and is already signed in. We never see what you type, and no password is stored.</div>
                <button onClick={() => void signInOnce()} disabled={signingIn || saving || !form.url.trim()} className="btn-ghost !px-3 !py-1 !text-xs mt-2">
                  {signingIn ? 'Sign in in the window that opened, then close it…' : '🔐 Sign in once'}
                </button>
                {signingIn && <div className="mt-1 text-[11px] text-ink/45">Recording cannot start while that window is open.</div>}
              </div>
            )}
            {form.signIn === 'self' && <div className="mt-3 text-xs text-ink/60">A browser window opens and waits while you sign in, including any one-time code. We never see what you type.</div>}
            <label className="mt-3 flex items-start gap-2 text-xs text-ink/70">
              <input type="checkbox" className="mt-0.5" checked={form.browser === 'window'} onChange={(e) => set('browser', e.target.checked ? 'window' : 'hidden')} />
              <span>
                <span className="font-bold">Show the browser window</span> while recording. This is not a sign-in: it is for sites whose “checking your browser” page only clears in a visible browser.
              </span>
            </label>
            {form.steps.length > 0 && <div className="mt-2 text-[11px] text-ink/50">This flow has a typed list of {form.steps.length} steps (made by an assistant). It is followed exactly; the text above is only background.</div>}
            <div className="mt-2 text-[11px] text-ink/45">Tip: a dedicated test account is safest, since the app really signs in twice (once to explore, once to record).</div>
          </Section>

          <Section icon="🧭" title="How much to explore" hint="Exploring is not the same as recording: the video shows the best moments. Steps you type are always shown in full, results included.">
            <div className="flex flex-wrap gap-2">
              {(Object.keys(DEPTH_LABELS) as Depth[]).map((d) => (
                <button key={d} onClick={() => set('depth', d)} title={DEPTH_LABELS[d].hint} className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${form.depth === d ? 'border-grape bg-grape text-white' : 'border-ink/10 bg-white text-ink/65 hover:border-grape/50'}`}>
                  {DEPTH_LABELS[d].label}
                </button>
              ))}
            </div>
            <div className="mt-2 text-xs text-ink/55">{DEPTH_LABELS[form.depth].hint}</div>
          </Section>

          <Section icon="🎬" title="Kind of video">
            <div className="flex flex-wrap gap-2">
              {([['walkthrough', 'Walkthrough'], ['launch', 'Launch film']] as const).map(([id, label]) => (
                <button key={id} onClick={() => set('mode', id)} className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${form.mode === id ? 'border-grape bg-grape text-white' : 'border-ink/10 bg-white text-ink/65 hover:border-grape/50'}`}>
                  {label}
                </button>
              ))}
              <select aria-label="Length" value={form.targetSec} onChange={(e) => set('targetSec', Number(e.target.value))} className="field !py-1 px-3 text-xs">
                {[30, 44, 60, 90].map((s) => <option key={s} value={s}>about {s}s</option>)}
              </select>
            </div>
            {form.mode === 'launch' && (
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <input aria-label="Feature name" value={form.feature} onChange={(e) => set('feature', e.target.value)} placeholder="Feature name, e.g. Secure sign-in" className="field px-4 py-2.5 text-sm" />
                <input aria-label="Tagline" value={form.tagline} onChange={(e) => set('tagline', e.target.value)} placeholder="Tagline" className="field px-4 py-2.5 text-sm" />
                <input aria-label="Closing line" value={form.closing} onChange={(e) => set('closing', e.target.value)} placeholder="Closing line" className="field px-4 py-2.5 text-sm" />
                <input aria-label="Call to action" value={form.cta} onChange={(e) => set('cta', e.target.value)} placeholder="Label, e.g. Available now" className="field px-4 py-2.5 text-sm" />
              </div>
            )}
          </Section>

          <Section icon="📐" title="Where will you post it?" hint="Sets the video's shape. For TikTok, Reels, Shorts and other tall videos the app is recorded as it looks on a phone; for wide and square videos it is recorded on a computer screen.">
            <ShapePicker platform={form.platform} apps={POST_APPS} onPlatform={(p) => set('platform', p)} />
          </Section>

          <Section icon="🏷️" title="Branding" hint="Whose logo and colours the video wears: the cards of a launch film and the backdrop around the app.">
            <div className="flex flex-wrap gap-2">
              {([['none', 'None'], ['site', "The website's own"], ['kit', 'One of my brand kits']] as const).map(([id, label]) => (
                <button key={id} onClick={() => set('brandSource', id)} className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${form.brandSource === id ? 'border-grape bg-grape text-white' : 'border-ink/10 bg-white text-ink/65 hover:border-grape/50'}`}>
                  {label}
                </button>
              ))}
            </div>
            {form.brandSource === 'site' && (
              <div className="mt-2 text-xs text-ink/55">The logo file is taken from the website (up to 3 tries). If it cannot be fetched, a picture of the logo is taken from the page. The colours come from the logo and the page.</div>
            )}
            {form.brandSource === 'kit' && (
              <label className="mt-3 flex flex-wrap items-center gap-2 text-xs text-ink/70">
                Brand kit
                <select aria-label="Brand kit" value={form.brandId} onChange={(e) => set('brandId', e.target.value)} className="field !py-1 px-3 text-xs">
                  <option value="">Choose a kit</option>
                  {kits.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                </select>
                <span className="text-ink/45">{kits.length ? 'Its logo and colour appear on the cards.' : 'Make a kit in Create → Brand to use a logo here.'}</span>
              </label>
            )}
          </Section>

          <Section icon="🎨" title="Look (optional)" hint="Reference pictures steer the colours of the backdrop and cards; a reference video steers the pace of the music. Pictures and video files are read on this computer and never uploaded. YouTube links are read by the AI.">
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={() => pickStyle('images')} disabled={form.styleImages.length >= 3} className="btn-ghost !px-3 !py-1 !text-xs">🖼️ Add pictures</button>
              <button onClick={() => pickStyle('video')} className="btn-ghost !px-3 !py-1 !text-xs">🎞️ Pick a video</button>
              {form.styleImages.map((f) => (
                <span key={f} className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-ink/70">
                  {f.split(/[\\/]/).pop()} <button aria-label={`Remove ${f}`} onClick={() => set('styleImages', form.styleImages.filter((x) => x !== f))} className="ml-1 text-ink/40">×</button>
                </span>
              ))}
              {form.styleVideo && (
                <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-ink/70">
                  🎞️ {form.styleVideo.split(/[\\/]/).pop()} <button aria-label="Remove the video" onClick={() => set('styleVideo', '')} className="ml-1 text-ink/40">×</button>
                </span>
              )}
            </div>

            <div className="mt-4 border-t-2 border-ink/5 pt-3">
              <div className="text-sm font-bold">▶️ YouTube references <span className="text-xs font-semibold text-ink/50">(up to {MAX_STYLE_LINKS})</span></div>
              <p className="mt-0.5 text-xs text-ink/55">The AI watches the opening minutes of each public video and learns its look and feel, motion graphics, music and narration style. Nothing is downloaded or copied: only the style is borrowed, never the footage, music or words.</p>
              <div className="mt-2 flex gap-2">
                <input
                  aria-label="YouTube link"
                  value={linkText}
                  onChange={(e) => { setLinkText(e.target.value); setLinkError(null) }}
                  onKeyDown={(e) => e.key === 'Enter' && addLink()}
                  disabled={form.styleLinks.length >= MAX_STYLE_LINKS}
                  placeholder={form.styleLinks.length >= MAX_STYLE_LINKS ? `${MAX_STYLE_LINKS} links added` : 'Paste a YouTube link'}
                  className="field min-w-0 flex-1 px-4 py-2 text-sm"
                />
                <button onClick={addLink} disabled={!linkText.trim() || form.styleLinks.length >= MAX_STYLE_LINKS} className="btn-ghost !px-3 !py-1 !text-xs">Add link</button>
              </div>
              {linkError && <div className="mt-1.5 text-xs font-bold text-berry">{linkError}</div>}
              {form.styleLinks.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {form.styleLinks.map((u, i) => (
                    <li key={u} className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-ink/70">
                      <span className="truncate" title={u}>{i + 1}. {u.replace('https://www.', '')}</span>
                      <button aria-label={`Remove link ${i + 1}`} onClick={() => set('styleLinks', form.styleLinks.filter((x) => x !== u))} className="shrink-0 text-ink/40 hover:text-berry">✕</button>
                    </li>
                  ))}
                </ul>
              )}
              {!youtube.ready && (
                <div className="mt-2 rounded-xl bg-sunny-soft px-3 py-2 text-xs font-semibold text-ink/80">
                  ⚙️ Action needed: {youtube.action}
                  <button onClick={onOpenSettings} className="ml-2 font-bold text-grape underline">Open settings</button>
                </div>
              )}
              {youtube.ready && form.styleLinks.length > 0 && !form.useAi && <div className="mt-2 rounded-xl bg-sunny-soft px-3 py-2 text-xs font-semibold text-ink/80">⚙️ Action needed: tick “Use the AI writer and voice” under Options, otherwise these links are skipped.</div>}
            </div>

            {(form.styleLinks.length > 0 || form.styleImages.length > 0 || !!form.styleVideo) && (
              <label className="mt-4 block text-xs font-bold uppercase tracking-wide text-ink/50">
                What do you like most about these references? (optional)
                <textarea
                  aria-label="What you like about the references"
                  value={form.styleNotes}
                  onChange={(e) => set('styleNotes', e.target.value)}
                  rows={3}
                  maxLength={1000}
                  placeholder="e.g. I love the snappy text animations and the calm, confident voice. Focus on the pacing and the music, not the colours."
                  className="field mt-1 w-full px-4 py-2.5 text-sm font-normal normal-case tracking-normal text-ink"
                />
              </label>
            )}
          </Section>

          <Section icon="🛡️" title="Restrictions (optional)" hint="Nothing is restricted unless you tick it or type a rule. Rules we cannot check automatically are shown back to you.">
            {noRestrictions && (
              <div className="mb-3 rounded-xl bg-sunny-soft px-3 py-2 text-xs font-semibold text-ink/80">
                ⚠️ This run will perform real actions in the app: it clicks and fills things in like a person would. Tick a restriction to hold it back, or use a test account.
              </div>
            )}
            <div className="grid gap-2 md:grid-cols-2">
              {([
                ['stayOnSites', "Stay on this app's sites", 'Leave the app only for the sign-in and API hosts it needs.'],
                ['readOnly', "Look only, don't change anything", 'Reads are allowed; anything that saves or changes data is blocked.'],
                ['noDelete', 'Never delete or remove anything', 'Delete, remove and cancel controls are never used.'],
                ['noSpend', 'Never spend money or send anything', 'Pay, buy, order, send and publish controls are never used.'],
                ['noSettings', "Don't change settings or passwords", 'Settings, passwords and accounts stay as they are.'],
                ['privacyMode', 'Hide personal data in tables and lists', 'Blurs table cells, fields, charts and emails or phone numbers on screen.']
              ] as Array<[Exclude<keyof AppChecks, 'allowPost'>, string, string]>).map(([k, label, hint]) => (
                <label key={k} className="flex items-start gap-2 rounded-xl border-2 border-ink/5 bg-white px-3 py-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={form.checks[k]} onChange={(e) => setCheck(k, e.target.checked)} />
                  <span>
                    <span className="font-bold">{label}</span>
                    <span className="block text-[11px] text-ink/50">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <textarea aria-label="Other rules" value={form.guardrailText} onChange={(e) => set('guardrailText', e.target.value)} rows={2} maxLength={4000} placeholder='Anything else, e.g. "Only record the customer01 customer in the ABC module"' className="field mt-3 w-full px-4 py-2.5 text-sm" />
          </Section>

          <Section icon="🗂️" title="Where it sits" hint="Flows are grouped by area in the list. Tags help you find them with the filter.">
            <div className="grid gap-3 md:grid-cols-2">
              <input aria-label="Area" value={form.area} onChange={(e) => set('area', e.target.value)} maxLength={80} placeholder="Area, e.g. Reading" className="field px-4 py-2.5 text-sm" />
              <input aria-label="Tags" value={form.tags} onChange={(e) => set('tags', e.target.value)} placeholder="Tags, with commas: priority 1, readers" className="field px-4 py-2.5 text-sm" />
            </div>
          </Section>

          <Section icon="🎙️" title="Narrator’s voice" hint="Whose direction the narrator follows. The project’s voice and its list of how to say names are used for every flow in it.">
            <div className="grid gap-2 md:grid-cols-3">
              {([['project', 'The project’s voice', projectVoice ? 'Follow the voice set for this project.' : 'This project has no voice yet; the narrator keeps its usual tone.'], ['project+notes', 'Project voice + my notes', 'The project’s voice, plus a few words just for this flow.'], ['own', 'This flow’s own voice', 'Only what you write about the voice under “What should the video show?”.']] as Array<[VoiceMode, string, string]>).map(([id, label, hint]) => (
                <button key={id} onClick={() => set('voiceMode', id)} aria-pressed={form.voiceMode === id} className={`rounded-xl border-2 px-3 py-2 text-left ${form.voiceMode === id ? 'border-grape bg-grape-soft' : 'border-ink/10 hover:border-grape/50'}`}>
                  <div className="text-sm font-bold">{form.voiceMode === id ? '●' : '○'} {label}</div>
                  <div className="ml-5 text-xs text-ink/55">{hint}</div>
                </button>
              ))}
            </div>
            {form.voiceMode !== 'own' && projectVoice && <div className="mt-3 rounded-xl bg-white px-3 py-2 text-xs text-ink/70"><span className="font-bold">Project voice: </span>{projectVoice.length > 280 ? `${projectVoice.slice(0, 280)}…` : projectVoice}</div>}
            {form.voiceMode === 'project+notes' && (
              <textarea aria-label="Voice notes for this flow" value={form.voiceNotes} onChange={(e) => set('voiceNotes', e.target.value)} rows={2} maxLength={2000} placeholder="e.g. A little slower here, and warmer." className="field mt-3 w-full px-4 py-2.5 text-sm" />
            )}
            {(project?.pronunciations.length ?? 0) > 0 && <div className="mt-2 text-[11px] text-ink/50">{project!.pronunciations.length} project name{project!.pronunciations.length === 1 ? '' : 's'} will be said the way the project says.</div>}
          </Section>
          <Section icon="⚙️" title="Options">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.useAi && ai.available} disabled={!ai.available} onChange={(e) => set('useAi', e.target.checked)} />
              Use the AI writer and voice <span className="text-xs text-ink/50">{ai.available ? '(counts as an AI video on your plan)' : `— ${ai.reason ?? 'not available'} The free engine writes the script instead.`}</span>
            </label>
            {!ai.available && <button onClick={onOpenSettings} className="mt-1 text-xs font-bold text-grape underline">Open settings</button>}
            <label className="mt-2 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.aiMedia && form.useAi && ai.available} disabled={!form.useAi || !ai.available} onChange={(e) => set('aiMedia', e.target.checked)} />
              <span>
                Add AI video clips <span className="text-xs text-ink/50">(a short AI-made cutaway that illustrates the idea, about $0.10 per second, so $0.30 to $0.60 per clip; each is labelled “AI-generated illustration”). Anything you ask for in “What should the video show?” is made even if this is off.</span>
              </span>
            </label>
            <label className="mt-2 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={form.aiMusic && form.useAi && ai.available} disabled={!form.useAi || !ai.available} onChange={(e) => set('aiMusic', e.target.checked)} />
              <span>
                Use Gemini AI music <span className="text-xs text-ink/50">(one track scored to this video, about $0.08; the engine picks the style, and the free built-in score plays if it fails)</span>
              </span>
            </label>
            <div className="mt-3 rounded-xl border-2 border-ink/5 bg-white px-3 py-2">
              <div className="text-sm font-bold">When the video needs a choice of AI models</div>
              <div className="mt-1.5 grid gap-2 md:grid-cols-2">
                {([['ask', 'Ask me before choosing models (recommended)', 'You see a few plain choices, with the best one picked for you.'], ['autopilot', 'Autopilot: decide for me and tell me after', 'It picks the best option itself and lists what it chose in the log.']] as const).map(([id, label, hint]) => (
                  <button key={id} onClick={() => set('agentMode', id)} aria-pressed={form.agentMode === id} className={`rounded-xl border-2 px-3 py-2 text-left ${form.agentMode === id ? 'border-grape bg-grape-soft' : 'border-ink/10 hover:border-grape/50'}`}>
                    <div className="text-sm font-bold">{form.agentMode === id ? '●' : '○'} {label}</div>
                    <div className="ml-5 text-xs text-ink/55">{hint}</div>
                  </button>
                ))}
              </div>
            </div>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.reviewFirst} onChange={(e) => set('reviewFirst', e.target.checked)} /> Let me review the steps before recording
            </label>
          </Section>
        </div>
        )}

        {tab === 'route' && (
          <div className="mt-5 space-y-5">
            <Section icon="🧭" title="Route" hint="The steps of the last video are kept, so the next one can follow them without exploring again.">
              {currentApp?.hasPlan ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.target.checked)} /> Reuse the steps from the last video{' '}
                  <span className="text-xs text-ink/50">(faster; only steps that no longer work are repaired, and the others are left alone)</span>
                </label>
              ) : (
                <div className="text-sm text-ink/60">No route is saved yet. It is kept after the first video is made.</div>
              )}
              <label className="mt-3 flex items-center gap-2 text-sm" title="Your steps are tried out first. Tick this to see that happen in a browser window. Without it, you are only asked for help when a step does not work.">
                <input type="checkbox" checked={watch} disabled={running || (reuse && !!currentApp?.hasPlan)} onChange={(e) => setWatch(e.target.checked)} /> Watch the rehearsal in a browser window
              </label>
            </Section>
            <Section icon="📋" title="Steps in the last video" hint="Each step you wrote, and what happened to it.">
              {lastRun?.rehearsal?.steps.length ? (
                <ol className="space-y-1.5 text-sm" data-testid="route-steps">
                  {lastRun.rehearsal.steps.map((st) => (
                    <li key={st.id} className="flex gap-2">
                      <span className={`w-4 shrink-0 text-center font-black ${st.status === 'done' ? 'text-mint' : st.status === 'pending' ? 'text-ink/35' : 'text-coral'}`}>{STEP_MARK[st.status]}</span>
                      <span className="min-w-0 flex-1"><span className="font-black">{st.n}.</span> {st.asked}{st.status !== 'done' && st.did ? <span className="text-ink/55"> — {st.did}</span> : null}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="text-sm text-ink/60">Nothing to show yet. Make a video, and each step appears here with what happened to it.</div>
              )}
              {!!lastRun?.leftOut?.length && <LeftOutSteps run={lastRun} disabled={running} onOpen={(runId, stepId) => void reopen(runId, stepId)} />}
            </Section>
          </div>
        )}

        {tab === 'videos' && (
          <div>
            {myRuns.length === 0 && <div className="card mt-5 p-6 text-sm text-ink/60">No videos from this flow yet.</div>}
            {myRuns.length > 0 && (
          <div className="mt-5">
            <div className="text-sm font-black">Earlier recordings</div>
            {/* a grid of cards, each with a small picture from its video */}
            <div className="mt-2 grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
              {myRuns.slice(0, 8).map((r) => (
                <div key={r.id} className="card overflow-hidden text-sm">
                <RunPreview run={r} />
                <div className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span>{r.status === 'done' ? (r.partial ? '◐' : '✅') : r.status === 'cancelled' ? '⏹️' : r.status === 'running' ? '⏳' : '⚠️'}</span>
                  <span className="min-w-0 flex-1 truncate" title={r.status === 'done' ? r.partial?.reason : (r.error ?? r.status)}>
                    {new Date(r.startedAt).toLocaleString()} · {r.status === 'done' ? `${fmtDur(r.durationSec)} · ${r.pages ?? 0} pages explored` : (r.error ?? r.status)}
                    {r.status === 'done' && r.partial && <span className="ml-1 rounded-full bg-sunny-soft px-2 py-0.5 text-[11px] font-bold text-ink">Partly done</span>}
                  </span>
                  {r.video && <button onClick={() => api.appRec.play(r.id)} className="btn-ghost !px-3 !py-1 !text-xs">▶ Play</button>}
                  {r.video && <button onClick={() => api.appRec.reveal(r.id)} className="btn-ghost !px-3 !py-1 !text-xs">📂 Show</button>}
                  {r.status !== 'running' && (confirmRun === r.id ? (
                    <span className="flex flex-wrap items-center gap-1">
                      <CopyChoice choice={runCopy} />
                      <button
                        onClick={async () => {
                          const res = await api.appRec.removeRun(r.id, runCopy.copies ? runCopy.remove : false)
                          setConfirmRun(null)
                          if (!res.ok) setError(res.error ?? 'Could not delete the recording')
                          else if (res.copyError) setError(`The recording is deleted, but ${res.copyError}`)
                          void refresh()
                        }}
                        title="Removes the video, its notes and its history from this computer. Only its cost stays in your totals."
                        className="rounded-xl bg-coral px-2.5 py-1 text-xs font-bold text-white"
                      >
                        Delete everything
                      </button>
                      <button onClick={() => setConfirmRun(null)} className="rounded-xl px-2 py-1 text-xs font-bold text-ink/60 hover:bg-ink/5">Keep</button>
                    </span>
                  ) : (
                    <button onClick={() => setConfirmRun(r.id)} title="Delete this recording and every file made for it" className="rounded-xl px-2 py-1 text-sm text-ink/40 transition-colors hover:bg-coral-soft hover:text-coral">🗑</button>
                  ))}
                </div>
                {r.status === 'done' && r.copy && <div className="mt-1"><SavedTo copy={r.copy} /></div>}
                {r.status === 'done' && <CostToggle runId={r.id} />}
                {r.status === 'done' && !!r.leftOut?.length && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-ink/40">⏭ Steps left out ({r.leftOut.length})</summary>
                    <LeftOutSteps run={r} disabled={running} onOpen={(runId, stepId) => void reopen(runId, stepId)} />
                  </details>
                )}
                {r.revision && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-ink/40">✏️ What was changed from the earlier video</summary>
                    <RevisionSummary revision={r.revision} />
                  </details>
                )}
                {r.status === 'done' && r.video && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-ink/40">✏️ Change this video</summary>
                    <ReviseBox disabled={running} onRevise={(text) => revise(r.id, text)} placeholder={REVISE_PLACEHOLDER} hint={reviseHint(r.editable)} />
                  </details>
                )}
                {r.status === 'done' && r.video && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-ink/40">✍️ Description for posting</summary>
                    <VideoDescription runId={r.id} />
                  </details>
                )}
                {r.status === 'done' && r.video && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wide text-ink/40">How did it turn out?</summary>
                    <VideoFeedback mode="app" videoId={r.id} />
                  </details>
                )}
                </div>
                </div>
              ))}
            </div>
          </div>
            )}
          </div>
        )}
        </main>
      </div>

      {importing && <ImportMapDialog flows={flows} testPath={(window as unknown as { __vgTestMap?: string }).__vgTestMap} onClose={() => setImporting(false)} onImported={() => { void refresh() }} />}
      {dupFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-6" role="dialog" aria-modal="true" aria-label="Duplicate">
          <div className="card w-full max-w-md p-6">
            <div className="text-lg font-black">Duplicate {dupFor.length === 1 ? 'this flow' : `${dupFor.length} flows`}</div>
            <div className="mt-1 text-sm text-ink/60">The copy keeps the settings and the saved sign-in, but none of the videos. It is named “… (copy)”.</div>
            <label className="mt-4 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={dupRoute} onChange={(e) => setDupRoute(e.target.checked)} /> Also copy the saved route <span className="text-xs text-ink/50">(the steps of the last video)</span>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setDupFor(null)} className="btn-ghost !py-2 !text-sm">Cancel</button>
              <button onClick={() => void duplicate(dupFor)} className="btn-primary !px-5 !py-2 !text-sm">Make {dupFor.length === 1 ? 'a copy' : 'copies'}</button>
            </div>
          </div>
        </div>
      )}
      {deleteFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-6" role="dialog" aria-modal="true" aria-label="Delete flows">
          <div className="card w-full max-w-md p-6">
            <div className="text-lg font-black">Delete {deleteFor.length === 1 ? `“${apps.find((a) => a.id === deleteFor[0])?.name ?? 'this flow'}”` : `${deleteFor.length} flows`}?</div>
            <div className="mt-1 text-sm text-ink/60">This removes the flow{deleteFor.length === 1 ? '' : 's'}, the saved login and every video made from {deleteFor.length === 1 ? 'it' : 'them'}. It cannot be undone.</div>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setDeleteFor(null)} className="btn-ghost !py-2 !text-sm">Keep {deleteFor.length === 1 ? 'it' : 'them'}</button>
              <button onClick={() => void removeThem(deleteFor)} className="rounded-xl bg-coral px-5 py-2 text-sm font-bold text-white">Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const freshLive = (runId: string, message: string): Live => ({ runId, stage: 'explore', message, logs: [], handoff: null, review: null, result: null, plan: null, checks: {}, decide: null, report: null })

/** the small picture at the top of an earlier recording's card; press it to play the video */
function RunPreview({ run }: { run: RunRecord }) {
  const [src, setSrc] = useState<string | null>(null)
  const playable = run.status === 'done' && !!run.video
  useEffect(() => {
    let alive = true
    if (playable) void api.appRec.poster(run.id).then((p) => alive && setSrc(p)).catch(() => undefined)
    return () => { alive = false }
  }, [run.id, playable])
  return (
    <button
      type="button"
      disabled={!playable}
      onClick={() => void api.appRec.play(run.id)}
      title={playable ? 'Play this video' : undefined}
      className="group relative block aspect-video w-full overflow-hidden bg-ink/10 disabled:cursor-default"
    >
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <span className="flex h-full w-full items-center justify-center text-3xl opacity-40">{playable ? '🎬' : run.status === 'running' ? '⏳' : '⚠️'}</span>}
      {playable && (
        <>
          <span className="absolute inset-0 flex items-center justify-center bg-ink/0 text-3xl text-white opacity-0 transition group-hover:bg-ink/30 group-hover:opacity-100">▶</span>
          {run.durationSec ? <span className="absolute bottom-1.5 right-1.5 rounded-md bg-ink/75 px-1.5 py-0.5 text-[11px] font-bold text-white">{fmtDur(run.durationSec)}</span> : null}
        </>
      )}
    </button>
  )
}

/** asks the engine to hand over the browser at the next page; it opens a window with the same session */
function TakeOver() {
  const [asked, setAsked] = useState(false)
  return (
    <button
      disabled={asked}
      title="Opens a browser window with the same session so you can open a page or sort something out yourself, then press Done"
      onClick={() => { setAsked(true); void api.appRec.takeover() }}
      className="btn-ghost !px-3 !py-1 !text-xs"
    >
      {asked ? '✋ Taking over after this page…' : '✋ Take over'}
    </button>
  )
}

/** under a finished video: say what should change, in your own words */
const REVISE_PLACEHOLDER = 'Anything, in your own words. For example: no music. Cut the second scene. Make the voice warmer. Say it in Urdu. Change the tagline to “Ready in minutes”. Make the cards green. Also show the reports page. Make it 30 seconds for TikTok.'
const reviseHint = (editable?: boolean): string =>
  editable
    ? 'Words, voice, language, cards, music, colours and cutting a part are changed on the video you already have: minutes, and the app is not opened. Changing what is filmed records the app again. Your earlier video is kept.'
    : 'This video was made before changes could be kept with it, so the app is recorded again with your change added. Your earlier video is kept.'

/** the steps a video left out, each with a way back to it */
function LeftOutSteps({ run, disabled, onOpen }: { run: RunRecord; disabled: boolean; onOpen: (runId: string, stepId: string) => void }) {
  if (!run.leftOut?.length) return null
  return (
    <div className="mt-2 rounded-xl border-2 border-coral/30 bg-white px-3 py-2 text-xs text-ink" aria-label="Steps left out">
      <div className="font-bold">Steps left out of this video</div>
      <ul className="mt-1 space-y-1.5">
        {run.leftOut.map((s) => (
          <li key={s.stepId} className="flex flex-wrap items-center gap-2" data-left-out={s.n}>
            <span className="min-w-0 flex-1">
              <span className="font-black">{s.n}.</span> {s.asked} <span className="text-ink/55">— {s.why.replace(/^Skipped: /, '')}</span>
            </span>
            {run.reopen && (
              <button
                disabled={disabled}
                onClick={() => onOpen(run.id, s.stepId)}
                title="Repeats the steps before this one, then waits on it so you can fix it. A new video is made; this one is kept."
                aria-label={`Open step ${s.n} in rehearsal`}
                className="btn-ghost shrink-0 !px-3 !py-1 !text-xs"
              >
                🎭 Open in rehearsal
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function RunPanel({ live, onReopen, onRevise, onClose, onReviewAnswered, onDecided, onHandoffDone }: { live: Live; onReopen: (runId: string, stepId: string) => void; onRevise: (runId: string, request: string) => Promise<boolean>; onClose: () => void; onReviewAnswered: () => void; onDecided: () => void; onHandoffDone: () => void }) {
  const stages = live.checked ? CHECKED_STAGES : STAGES
  const idx = stages.findIndex((s) => s.id === live.stage)
  const done = live.result
  const box = useRef<HTMLElement>(null)
  // the progress is below a long form: a run that starts is brought into view
  useEffect(() => {
    box.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [live.runId])
  return (
    <section ref={box} className="card slide-up mt-6 p-5" aria-label="Recording progress">
      <div className="flex items-center gap-3">
        <div className="text-base font-black">{done ? (done.status === 'done' ? (done.partial ? '◐ Your video is ready, with some steps left out' : '✅ Your video is ready') : done.status === 'cancelled' ? '⏹️ Stopped' : '⚠️ It did not finish') : '🤖 The app is driving a browser'}</div>
        <div className="flex-1" />
        {!done && (live.stage === 'explore' || live.stage === 'check') && !live.handoff && <TakeOver />}
        {!done && <button onClick={() => api.appRec.cancel()} className="btn-ghost !px-3 !py-1 !text-xs">⏹ Stop</button>}
        {done && <button onClick={onClose} className="btn-ghost !px-3 !py-1 !text-xs">Close</button>}
      </div>

      {!done && (
        <ol className="mt-3 space-y-1.5">
          {stages.map((s, i) => (
            <li key={s.id} className={`flex items-center gap-2 text-sm ${i < idx ? 'text-ink/50' : i === idx ? 'font-bold' : 'text-ink/35'}`}>
              <span>{i < idx ? '✔' : i === idx ? '⏳' : '○'}</span>
              {/* the check says where it is in its own words ("Checking your steps… 3 of 6"), in place of the name */}
              {i === idx && s.id === 'check' ? <span aria-live="polite">{live.message}</span> : s.label}
              {i === idx && s.id !== 'check' && <span className="text-xs font-normal text-ink/55">— {live.message}</span>}
            </li>
          ))}
        </ol>
      )}

      {live.handoff && (
        <div className="mt-4 rounded-xl bg-sunny-soft px-4 py-3">
          <div className="text-sm font-bold">👋 We need you</div>
          <div className="mt-1 text-sm">{live.handoff}</div>
          <button onClick={() => { void api.appRec.handoffDone(); onHandoffDone() }} className="btn-primary mt-3 !px-5 !py-2 !text-sm">✅ Done</button>
        </div>
      )}

      {live.plan && <PlanPanel plan={live.plan.plan} capabilities={live.plan.capabilities} checks={live.checks} board={done?.rehearsal ?? live.checkBoard} leftOut={done?.leftOut} />}
      {live.decide && !done && <DecisionPanel key={live.decide.map((d) => d.id).join('|')} requests={live.decide} onAnswered={onDecided} />}

      {live.review && <ReviewPanel beats={live.review.beats} advisory={live.review.advisory} notes={live.review.notes} onAnswered={onReviewAnswered} />}

      {!done && live.logs.length > 0 && (
        <details className="mt-3 text-xs text-ink/55">
          <summary className="cursor-pointer font-bold">What it is doing</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{live.logs.join('\n')}</pre>
        </details>
      )}

      {live.report && <ReportPanel report={live.report} />}

      {done && done.status === 'done' && (
        <div className="mt-3">
          <div className="text-sm">
            {fmtDur(done.durationSec)} · {done.pages} page{done.pages === 1 ? '' : 's'} visited{done.actions ? `, ${done.actions} action${done.actions === 1 ? '' : 's'} tried while exploring` : ''}
            {done.stoppedBy && done.stoppedBy !== 'done' ? ` · stopped by the ${done.stoppedBy} limit` : ''}
          </div>
          <div className="mt-3 flex gap-2">
            <button onClick={() => api.appRec.play(done.id)} className="btn-primary !px-5 !py-2 !text-sm">▶ Play</button>
            <button onClick={() => api.appRec.reveal(done.id)} className="btn-ghost !py-2 !text-sm">📂 Show in folder</button>
          </div>
          {done.partial && <div className="mt-3 rounded-xl bg-sunny-soft px-3 py-2 text-sm font-semibold text-ink">◐ Partly done: {done.partial.reason} The video carries on without them and does not claim them; the notes below say which steps were left out.</div>}
          {!!done.rehearsal?.report.length && (
            <div className="mt-2 rounded-xl bg-sunny-soft px-3 py-2 text-xs text-ink" aria-label="Step report">
              <div className="font-bold">About your steps</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">{done.rehearsal.report.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </div>
          )}
          <LeftOutSteps run={done} disabled={false} onOpen={onReopen} />
          {/* (what is already listed under "About your steps" is not said twice) */}
          {done.notes.length > 0 && <div className="mt-3 text-xs text-ink/55">{done.notes.filter((n) => !done.rehearsal?.report.includes(n)).join(' · ')}</div>}
          {!!done.advisory?.length && <div className="mt-2 text-xs text-ink/55">Not enforced automatically: {done.advisory.join(' | ')}</div>}
          {!!done.blockedHosts?.length && <div className="mt-2 text-xs text-ink/55">The app also tried to reach: {done.blockedHosts.map((h) => `${h.host} (${h.count}×)`).join(', ')}. Untick “Stay on this app's sites” to allow other hosts.</div>}
          <div className="mt-3 text-xs text-ink/50">Watch the video before you share it: we hide what we can recognize as private, and nothing else.</div>
          {done.revision && <RevisionSummary revision={done.revision} />}
          <VideoDescription key={`describe-${done.id}`} runId={done.id} />
          <ReviseBox key={`revise-${done.id}`} disabled={false} onRevise={(text) => onRevise(done.id, text)} placeholder={REVISE_PLACEHOLDER} hint={reviseHint(done.editable)} />
          <VideoFeedback mode="app" videoId={done.id} key={done.id} />
        </div>
      )}
      {done && done.status === 'failed' && <div className="mt-3 rounded-xl bg-coral-soft px-3 py-2 text-sm font-semibold text-coral">{done.error}</div>}
    </section>
  )
}

function ReviewPanel({ beats, advisory, notes, onAnswered }: { beats: ReviewBeat[]; advisory: string[]; notes: string[]; onAnswered: () => void }) {
  const [text, setText] = useState<Record<number, string>>(() => Object.fromEntries(beats.map((b) => [b.beat, b.text])))
  const [removed, setRemoved] = useState<number[]>([])
  return (
    <div className="mt-4 rounded-xl border-2 border-grape/30 bg-grape-soft/40 px-4 py-3">
      <div className="text-sm font-bold">📋 Review the steps</div>
      <div className="mt-1 text-xs text-ink/60">These are the moments the video will show, and the words said over each. Reword a line or drop a page, then approve.</div>
      {advisory.length > 0 && <div className="mt-2 rounded-lg bg-sunny-soft px-3 py-2 text-xs">These rules cannot be checked automatically, so please confirm each step stays in scope: {advisory.join(' | ')}</div>}
      <div className="mt-3 space-y-2">
        {beats.map((b) => (
          <div key={b.beat} className={`rounded-lg bg-white px-3 py-2 ${removed.includes(b.beat) ? 'opacity-40' : ''}`}>
            <div className="flex items-center gap-2">
              <span className="text-xs font-black">{b.chapter}</span>
              <span className="text-[10px] uppercase text-ink/40">{b.kind}</span>
              <div className="flex-1" />
              {b.removable && <button onClick={() => setRemoved((r) => (r.includes(b.beat) ? r.filter((x) => x !== b.beat) : [...r, b.beat]))} className="text-xs font-bold text-coral">{removed.includes(b.beat) ? 'Keep' : 'Drop'}</button>}
            </div>
            <textarea aria-label={`Narration for ${b.chapter}`} disabled={removed.includes(b.beat)} value={text[b.beat]} onChange={(e) => setText((t) => ({ ...t, [b.beat]: e.target.value }))} rows={2} className="field mt-1 w-full px-3 py-1.5 text-sm" />
          </div>
        ))}
      </div>
      {notes.length > 0 && <div className="mt-2 text-[11px] text-ink/50">{notes.join(' · ')}</div>}
      <div className="mt-3 flex gap-2">
        <button
          onClick={async () => {
            await api.appRec.review({ removeBeats: removed, lines: Object.fromEntries(beats.filter((b) => text[b.beat] !== b.text).map((b) => [b.beat, text[b.beat]])) })
            onAnswered()
          }}
          className="btn-primary !px-5 !py-2 !text-sm"
        >
          ✅ Approve and record
        </button>
        <button onClick={async () => { await api.appRec.review(null); onAnswered() }} className="btn-ghost !py-2 !text-sm">Cancel</button>
      </div>
    </div>
  )
}
