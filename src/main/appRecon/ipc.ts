import { BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron'
import type { OutputService } from '../workspace/outputIpc'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { canShowWindow, findChrome } from './browser'
import { openSignInWindow, type SignInWindow } from './signInWindow'
import { videoPoster } from '../assets/probe'
import { join, resolve, sep } from 'node:path'
import { DECIDE_CHANNEL, type CapabilityReport, type DecisionAnswer, type DecisionRequest } from '../../shared/agentBrief'
import { brandSourceOf, isAppId, isRunId, stepText, validateApp, wantsWindow, type BlockedRequest, type RecordingRevision, type ReviewEdits, type RunEvent, type RunRecord } from '../../shared/appRecording'
import { BULLET } from './stepScript'
import { HEARTBEAT_MS } from './store'
import { registerAgentApi } from './agentApi'
import { runPreflight } from './preflight'
import { stepProblemNotes, stepResultsOf, strictFailure } from './stepResults'
import type { PlatformId } from '../../shared/spec'
import { PERSONAL_WORKSPACE_ID, isWorkspaceId, workspaceOf, type Workspace } from '../../shared/workspace'
import { mapToFlows } from '../../shared/productMapFlows'
import { registerSkillIpc } from './productMap/skillIpc'
import { liveCheckMap, loadMapFile, loadedMap } from './productMap/importer'
import type { LLMProvider, SpeechProvider } from '../providers/types'
import type { Deliver } from '../workspace/output'
import { applyReviewEdits, reviewBeats } from './planner'
import { readPreviousRecording, readRecordingRecord } from './recordingRecord'
import { describeVideo, platformOf } from './description'
import { ReviseCancelled, editIsEmpty, interpretRevision, needsRerecord, reviseRecording, revisionOf } from './revise'
import { readStyle, youtubeReadiness } from './style'
import { MAX_SAID, REHEARSAL_AGENT_TIMEOUT_MS, REHEARSAL_ANSWERS, REHEARSAL_TIMEOUT_MS, type RehearsalAnswer, type RehearsalBoard, type RehearsalPause } from '../../shared/rehearsal'
import { Pauser } from './rehearsal/pauser'
import { agentRecentlyActive, onAgentActive } from '../agent/activity'
import { makeVideo, REHEARSAL_DIR } from './rehearsal/make'
import { leftOutOf, PATH_FILE, readSavedPath } from './rehearsal/savedPath'
import { RunCancelled, runAppRecording, type MediaTools, type RunHooks, type RunInput, type RunOutput } from './run'
import { meter, readProjectUsage, type ProjectUsage } from '../usage/meter'
import type { AppReconStore } from './store'
import type { GeminiProvider } from '../providers/gemini'

export interface AppReconIpcDeps {
  store: AppReconStore
  /** copies a finished video into its project's output folder (never throws) */
  deliver?: Deliver
  /** remember a record's copies in the project folder; the result sends them to the Recycle Bin once the record is deleted */
  claimCopies?: OutputService['claim']
  emit: (channel: string, payload: unknown) => void
  window: () => BrowserWindow | null
  /** the app runs one heavy job at a time (shared with video generation and footage) */
  isBusy: () => boolean
  setBusy: (busy: boolean) => void
  /** whether the AI writer and voice may be used on this account, and if not, why */
  ai: () => { available: boolean; reason?: string }
  providers: () => { chat: LLMProvider | null; speech: SpeechProvider | null }
  /** runs work that calls AI models as one AI video of the person's plan */
  aiJob: <T>(projectKey: string, title: string, fn: () => Promise<T>) => Promise<T>
  /** the AI clip and music models for one run, or null when none is available (no Gemini key, or the plan has no AI media) */
  media?: (runId: string) => MediaTools | null
  /** a brand kit's accent colour (hex without #) and logo file, when it has them */
  brand?: (id: string) => { accent?: string; logo?: string } | null
  /** the AI that reads YouTube references by link; null when no Gemini account is connected */
  gemini?: () => Pick<GeminiProvider, 'readVideoUrl'> | null
  /** a recording was erased: keep only what it cost, and let go of the library clips made for it */
  forgetRun?: (runId: string, usage: ProjectUsage) => void
  /** what this account can use for each job (writer, voice, music, video, image, vision), read from Settings, the plan and the keys */
  capabilities?: () => CapabilityReport
  /** a project by id (its voice and pronunciations go to the narrator of every flow in it), and all of them (to check a move) */
  workspaces?: { get: (id: string) => Workspace | null; list: () => Workspace[] }
  /** replaceable for tests */
  runner?: (input: RunInput, hooks: RunHooks) => Promise<RunOutput>
  /** whether a browser window can be opened to check the steps in (replaceable for tests) */
  canRehearse?: () => boolean
  /** how roles are routed ('exclusive': no provider takes over when one fails), for the wording of a preflight failure */
  roleMode?: () => 'order' | 'exclusive'
}

interface StartOptions {
  /** run the saved steps of the last video instead of exploring */
  reuse?: boolean
  /** a typed change to an earlier video, added to the brief */
  extraContext?: string
  /** length and shape for this run only (the saved app is not changed) */
  targetSec?: number
  platform?: PlatformId
  /** the video this one changes, and the summary shown under it */
  parent?: { runId: string; revision: RecordingRevision }
  /** show the browser while the steps are checked (otherwise it only comes up when a step needs the person) */
  watch?: boolean
  /** "Open in rehearsal": an earlier video's check, to start from at one of its steps, and the plan its brief was read into */
  resume?: RunInput['resume']
  planned?: RunInput['planned']
}

const idList = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter(isAppId))]

const DOC_EXT =new Set(['.txt', '.md', '.markdown', '.csv', '.json'])
const MAX_DOC = 200 * 1024

export function registerAppReconIpc(d: AppReconIpcDeps): void {
  const runner = d.runner ?? runAppRecording
  let current: { runId: string; appId: string; cancelReason?: string; abort: AbortController; handoff?: () => void; review?: (edits: ReviewEdits | null) => void; decide?: (answers: DecisionAnswer[] | null) => void; control: { takeover: boolean }; rehearsal?: { pauser: Pauser; board: RehearsalBoard | null; pause: RehearsalPause | null; phase: 'check' | 'record'; watch: boolean } } | null = null
  const fail = (err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err) })
  const send = (e: RunEvent) => d.emit('apprec:event', e)
  registerSkillIpc({ window: d.window })
  const notify = (title: string, body: string) => {
    try {
      if (Notification.isSupported()) new Notification({ title, body }).show()
    } catch {
      /* no notifications here */
    }
  }

  /** stops the run being made (when `runId` is given, only if it is that one) and keeps why */
  function cancelCurrent(runId: string | undefined, reason: string | undefined): boolean {
    if (!current || (runId && current.runId !== runId)) return false
    current.cancelReason = (reason ?? '').trim().slice(0, 500) || undefined
    current.abort.abort()
    return true
  }
  /** a running run writes itself to disk now and then, so one that nothing writes to any more is known to be dead */
  const beating = (rec: RunRecord): (() => void) => {
    const t = setInterval(() => {
      try {
        d.store.saveRun({ ...rec, heartbeatAt: new Date().toISOString() })
      } catch {
        /* the next beat tries again */
      }
    }, HEARTBEAT_MS)
    t.unref?.()
    return () => clearInterval(t)
  }
  registerAgentApi({
    store: d.store,
    providers: d.providers,
    aiAvailable: () => d.ai().available,
    cancel: (runId, reason) => cancelCurrent(runId, reason ?? 'Stopped by an agent (no reason given).'),
    musicKey: () => !!d.gemini?.()
  })

  // an AI agent that shows up while a step is paused gets the longer wait at once
  onAgentActive(() => current?.rehearsal?.pauser.extend())

  ipcMain.handle('apprec:state', () => ({
    apps: d.store.list(),
    runs: d.store.runs(),
    ai: d.ai(),
    youtube: youtubeReadiness(d.ai(), !!d.gemini?.()),
    current: current ? { runId: current.runId, appId: current.appId, ...(current.rehearsal ? { rehearsal: { board: current.rehearsal.board, pause: current.rehearsal.pause, phase: current.rehearsal.phase, watch: current.rehearsal.watch } } : {}) } : null
  }))

  ipcMain.handle('apprec:save', (_e, raw: unknown) => {
    const v = validateApp(raw)
    if (!v.ok) return v
    try {
      return { ok: true as const, app: d.store.save(v.value) }
    } catch (err) {
      return fail(err)
    }
  })

  /** copies of flows (form settings and sign-in, no videos); the saved route only when asked */
  ipcMain.handle('apprec:duplicate', (_e, ids: unknown, opts?: unknown) => {
    const list = idList(ids)
    if (!list.length) return fail('Pick at least one flow')
    try {
      return { ok: true as const, apps: d.store.duplicate(list, { copyRoute: (opts as { copyRoute?: unknown } | undefined)?.copyRoute === true }) }
    } catch (err) {
      return fail(err)
    }
  })

  /** moves flows to another project: only ever done here, on the person's say-so */
  ipcMain.handle('apprec:move', (_e, ids: unknown, workspaceId: unknown) => {
    const list = idList(ids)
    if (!list.length) return fail('Pick at least one flow')
    const target = typeof workspaceId === 'string' && (workspaceId === PERSONAL_WORKSPACE_ID || isWorkspaceId(workspaceId)) ? workspaceId : null
    const known = d.workspaces?.get(target ?? '')
    if (!target || (target !== PERSONAL_WORKSPACE_ID && (!known || known.archived))) return fail('That project is not available')
    if (current && list.includes(current.appId)) return fail('One of these flows is being recorded. Stop it first.')
    try {
      return { ok: true as const, moved: d.store.move(list, target, PERSONAL_WORKSPACE_ID) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:removeMany', (_e, ids: unknown) => {
    const list = idList(ids)
    if (current && list.includes(current.appId)) return fail('One of these flows is being recorded. Stop it first.')
    try {
      d.store.removeMany(list)
      return { ok: true as const, removed: list.length }
    } catch (err) {
      return fail(err)
    }
  })

  // ---- product map: read in place, checked, optionally compared with the live app, then turned into draft flows
  ipcMain.handle('apprec:mapOpen', async (_e, testPath?: unknown) => {
    // (a test drives the real app without the native file dialog)
    if (typeof testPath === 'string' && process.env.VIDEOGEN_TEST_HOOKS === '1') return loadMapFile(testPath)
    const w = d.window()
    const opts = { properties: ['openFile' as const], filters: [{ name: 'Product map', extensions: ['json'] }] }
    const res = await (w ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts))
    if (res.canceled || !res.filePaths[0]) return { ok: false as const, cancelled: true as const, fileName: '', errors: [], warnings: [] }
    return loadMapFile(res.filePaths[0])
  })

  let liveAbort: AbortController | null = null
  ipcMain.handle('apprec:mapLive', async (_e, token: unknown, opts?: unknown) => {
    const entry = loadedMap(token)
    if (!entry) return fail('Open the product map again first')
    if (liveAbort) return fail('A live check is already running')
    if (current || d.isBusy()) return fail('Another job is running. Wait for it to finish, then try again.')
    const o = (opts && typeof opts === 'object' ? opts : {}) as { login?: unknown; signInFrom?: unknown }
    const from = isAppId(o.signInFrom) ? d.store.get(o.signInFrom) : null
    let login = typeof o.login === 'string' && entry.map.product.logins.some((l) => l.id === o.login) ? o.login : undefined
    const creds = from?.signIn === 'saved' ? d.store.secrets(from.id) : null
    const profile = from?.signIn === 'profile' && existsSync(d.store.profileDir(from.id)) ? d.store.profileDir(from.id) : undefined
    const signed = !!creds || !!profile
    // not signed in: only what the public login sees is opened, so nothing is tried that needs a sign-in
    if (!signed) login = entry.summary.logins.find((l) => l.public)?.id
    liveAbort = new AbortController()
    d.setBusy(true)
    try {
      const report = await liveCheckMap(entry, {
        login,
        credentials: creds ?? undefined,
        profileDir: profile,
        signal: liveAbort.signal,
        onPage: (page, index, total) => d.emit('apprec:mapEvent', { kind: 'page', token: entry.token, index, total, name: page.name, status: page.status })
      })
      return { ok: true as const, report, signedIn: signed, login: login ?? null }
    } catch (err) {
      return fail(liveAbort.signal.aborted ? 'The check was stopped.' : err)
    } finally {
      liveAbort = null
      d.setBusy(false)
    }
  })
  ipcMain.handle('apprec:mapLiveCancel', () => {
    liveAbort?.abort()
    return !!liveAbort
  })

  /** one draft flow per chosen job; the same map imported again refreshes drafts nobody edited and leaves the rest */
  ipcMain.handle('apprec:mapImport', (_e, token: unknown, opts?: unknown) => {
    const entry = loadedMap(token)
    if (!entry) return fail('Open the product map again first')
    const o = (opts && typeof opts === 'object' ? opts : {}) as { jobIds?: unknown; signInFrom?: unknown }
    const jobIds = Array.isArray(o.jobIds) ? o.jobIds.filter((x): x is string => typeof x === 'string') : undefined
    if (jobIds && !jobIds.length) return fail('Choose at least one job')
    try {
      const drafts = mapToFlows(entry.map, { mapName: entry.map.product.name, importedAt: new Date().toISOString(), jobIds })
      const r = d.store.importDrafts(drafts.map((x) => ({ input: x.input, source: x.source })), { signInFrom: isAppId(o.signInFrom) ? o.signInFrom : undefined })
      return { ok: true as const, created: r.created.length, updated: r.updated.length, skipped: r.skipped, dropped: drafts.filter((x) => x.dropped.length).map((x) => ({ name: x.input.name, steps: x.dropped })) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:remove', (_e, id: unknown) => {
    if (!isAppId(id)) return fail('Invalid app')
    if (current?.appId === id) return fail('This app is being recorded. Stop it first.')
    try {
      d.store.remove(id)
      return { ok: true as const }
    } catch (err) {
      return fail(err)
    }
  })

  /** attach a document: read as plain text, size-limited; its words are information for the writer, never instructions */
  ipcMain.handle('apprec:attach', async () => {
    const w = d.window()
    const res = await (w ? dialog.showOpenDialog(w, { properties: ['openFile'], filters: [{ name: 'Notes', extensions: ['txt', 'md', 'markdown', 'csv', 'json'] }] }) : dialog.showOpenDialog({ properties: ['openFile'] }))
    if (res.canceled || !res.filePaths[0]) return { ok: false as const, cancelled: true, error: 'Cancelled' }
    const file = resolve(res.filePaths[0])
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
    if (!DOC_EXT.has(ext)) return fail('Only plain-text notes can be attached (.txt, .md, .csv, .json)')
    try {
      if (statSync(file).size > MAX_DOC) return fail('That file is too big (200 KB at most)')
      const text = readFileSync(file, 'utf8')
      if (text.includes('\u0000')) return fail('That does not look like a text file')
      return { ok: true as const, document: { name: file.split(sep).pop() ?? 'document', text: text.slice(0, 40000) } }
    } catch (err) {
      return fail(err)
    }
  })

  /** pick reference pictures or one reference video; only the paths are kept (the files stay where they are) */
  ipcMain.handle('apprec:pickStyle', async (_e, kind: unknown) => {
    const w = d.window()
    const images = kind !== 'video'
    const opts = {
      properties: images ? (['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>) : (['openFile'] as Array<'openFile'>),
      filters: images ? [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] : [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'] }]
    }
    const res = await (w ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts))
    if (res.canceled || !res.filePaths.length) return { ok: false as const, cancelled: true }
    return { ok: true as const, paths: res.filePaths.map((p) => resolve(p)).slice(0, images ? 3 : 1) }
  })

  /** the plain browser window of "Sign in once" (one at a time) */
  let signInWin: SignInWindow | null = null
  ipcMain.handle('apprec:signInOnce', async (_e, id: unknown) => {
    if (!isAppId(id)) return fail('Invalid app')
    const app = d.store.get(id)
    if (!app) return fail('Save the app first, then sign in once')
    if (current || d.isBusy()) return fail('Another job is running. Wait for it to finish, then try again.')
    if (signInWin) return fail('The sign-in window is already open. Sign in there and close it.')
    const exe = findChrome()
    if (!exe || !canShowWindow(exe)) return fail('Signing in once needs Edge or Chrome installed, because it opens a normal window for you.')
    try {
      signInWin = openSignInWindow(exe, d.store.profileDir(id), app.url)
      await signInWin.closed
      return { ok: true as const }
    } catch (err) {
      return fail(err)
    } finally {
      signInWin = null
    }
  })

  ipcMain.handle('apprec:takeover', () => {
    if (!current) return false
    current.control.takeover = true
    return true
  })

  ipcMain.handle('apprec:start', (_e, id: unknown, opts?: unknown) => {
    const o = (opts && typeof opts === 'object' ? opts : {}) as { reuse?: unknown; watch?: unknown }
    return startRun(id, { reuse: o.reuse === true, watch: o.watch === true })
  })

  /** Point on the picture of the page a recording is paused on (0..1 across and down) */
  ipcMain.handle('apprec:rehearsalPoint', (_e, pauseId: unknown, fx: unknown, fy: unknown) => {
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
    if (typeof pauseId !== 'string' || !ok(fx) || !ok(fy)) return false
    return current?.rehearsal?.pauser.place(pauseId, { fx, fy }) ?? false
  })

  ipcMain.handle('apprec:rehearsalAnswer', (_e, pauseId: unknown, answer: unknown) => {
    if (typeof pauseId !== 'string' || !REHEARSAL_ANSWERS.includes(answer as RehearsalAnswer)) return false
    return current?.rehearsal?.pauser.answer(pauseId, answer as RehearsalAnswer) ?? false
  })

  /** "Say" on a paused step (a hint), or the new words of a step being changed */
  ipcMain.handle('apprec:rehearsalSay', (_e, pauseId: unknown, text: unknown) => {
    if (typeof pauseId !== 'string' || typeof text !== 'string') return false
    return current?.rehearsal?.pauser.say(pauseId, text.slice(0, MAX_SAID)) ?? false
  })

  /** the person is typing: the pause's time starts again */
  ipcMain.handle('apprec:rehearsalTouch', (_e, pauseId: unknown) => (typeof pauseId === 'string' ? (current?.rehearsal?.pauser.touch(pauseId) ?? false) : false))

  /** "Edit" on a step that has run (only while the steps are being checked) */
  ipcMain.handle('apprec:rehearsalEdit', (_e, stepId: unknown) => {
    if (typeof stepId !== 'string' || !/^s\d{1,3}$/.test(stepId) || current?.rehearsal?.phase !== 'check') return false
    current.rehearsal.pauser.requestEdit(stepId)
    return true
  })

  /**
   * "Open in rehearsal" on a step a finished video left out: the check of that video is repeated up to the step, which waits
   * for the person; the steps after it are done again, and a new video is made (the earlier one is kept).
   */
  ipcMain.handle('apprec:reopen', async (_e, runId: unknown, stepId: unknown) => {
    if (!isRunId(runId) || typeof stepId !== 'string') return fail('Invalid recording')
    const parent = d.store.runs().find((r) => r.id === runId)
    if (!parent || parent.status !== 'done' || !parent.video) return fail('Only a finished video can be opened in rehearsal.')
    const dir = d.store.runDir(runId)
    const saved = readSavedPath(join(dir, REHEARSAL_DIR, PATH_FILE))
    const step = saved?.board.steps.find((s) => s.id === stepId)
    if (!saved || !step) return fail('The steps of this video were not kept, so it cannot be opened in rehearsal. Make the video again.')
    if (!(d.canRehearse?.() ?? canShowWindow())) return fail('Opening a step in rehearsal needs Edge or Chrome installed, because you help in a browser window.')
    // the brief is not read (or paid for) a second time
    let planned: RunInput['planned']
    try {
      planned = JSON.parse(readFileSync(join(dir, 'film-plan.json'), 'utf8')) as RunInput['planned']
    } catch {
      planned = undefined
    }
    const revision: RecordingRevision = { request: `Open step ${step.n} in rehearsal`, route: 'rerecord', source: 'rules', changed: [`The steps before step ${step.n} were repeated as saved, and it was done again with you.`], kept: ['The app, its login and your other settings'], cannot: [] }
    return startRun(parent.appId, { watch: true, resume: { ...saved, stepId }, planned, parent: { runId, revision } })
  })

  /** one full run: check the steps, record, produce. Also how a typed change that alters what is filmed is made (the change is added to the brief). */
  async function startRun(id: unknown, o: StartOptions) {
    if (!isAppId(id)) return fail('Invalid app')
    const app = d.store.get(id)
    if (!app) return fail('That app no longer exists')
    const reuse = o.reuse === true
    const savedPlan = reuse ? d.store.plan(id) : null
    if (reuse && !savedPlan) return fail('There are no saved steps for this app yet. Make a video first.')
    if (current || d.isBusy()) return fail('Another job is running. Wait for it to finish, then try again.')
    const login = d.store.secrets(id)
    if (app.signIn === 'saved' && !login) return fail('Add the username and password first')
    const ai0 = d.ai()
    if (app.useAi && ai0.available) {
      // the writer and the voice are tried with one word each before anything is opened, so a key with no credit stops the run here
      try {
        const p0 = d.providers()
        const pf = await runPreflight({ useAi: true, chat: p0.chat, speech: p0.speech, roleMode: d.roleMode?.(), music: app.aiMusic && d.gemini?.() ? { providerId: 'gemini' } : null })
        if (!pf.ready) return fail(`${pf.reason ?? 'A provider this video needs cannot be used.'} ${pf.fix ?? ''}`.trim())
      } catch {
        /* a probe that cannot be made never stops a run */
      }
      if (current || d.isBusy()) return fail('Another job is running. Wait for it to finish, then try again.')
    }
    if (app.signIn === 'profile') {
      if (signInWin) return fail('The sign-in window is still open. Sign in there, close it, then start the recording.')
      if (!existsSync(d.store.profileDir(id))) return fail('Press “Sign in once” first: sign in to the app in the window that opens, close it, then start the recording.')
    }
    const ai = d.ai()
    const useAi = app.useAi && ai.available
    // (a window the person asked for is shown from the start)
    const watch = o.watch === true || wantsWindow(app)

    const rec = d.store.newRun(id)
    if (o.parent) {
      rec.parentRunId = o.parent.runId
      d.store.saveRun(rec)
    }
    const abort = new AbortController()
    const control = { takeover: false }
    // a step that did not work waits for an answer, unless the app says it is run without anyone: then it is left out at once
    const pauser = new Pauser({ signal: abort.signal, timeoutMs: () => (agentRecentlyActive() ? REHEARSAL_AGENT_TIMEOUT_MS : REHEARSAL_TIMEOUT_MS), problemMs: () => (app.onUnmatched === 'skip' ? 0 : undefined) })
    let checkBoard: RehearsalBoard | null = null
    let failWith: string | null = null
    let blockedAll: BlockedRequest[] = []
    const stopBeating = beating(rec)
    // reused steps are not rehearsed: the recording checks and repairs them itself
    current = { runId: rec.id, appId: id, abort, control, ...(reuse ? {} : { rehearsal: { pauser, board: null, pause: null, phase: 'check' as const, watch } }) }
    d.setBusy(true)
    send({ kind: 'started', runId: rec.id, appId: id, ...(watch && !reuse ? { watch: true } : {}) })

    const hooks: RunHooks = {
      progress: (stage, message) => {
        rec.stage = stage
        send({ kind: 'stage', runId: rec.id, stage, message })
      },
      log: (message) => send({ kind: 'log', runId: rec.id, message }),
      blocked: (list) => {
        // the check and the recording each keep their own list: this is every request stopped so far, once each
        blockedAll = [...blockedAll, ...list.filter((b) => !blockedAll.some((x) => x.method === b.method && x.url === b.url))]
        rec.blocked = blockedAll
        send({ kind: 'blocked', runId: rec.id, blocked: blockedAll })
      },
      handoff: (info) =>
        new Promise<void>((resolveHandoff, reject) => {
          if (!current) return reject(new RunCancelled())
          current.handoff = resolveHandoff
          send({ kind: 'handoff', runId: rec.id, reason: info.reason, message: info.message })
          notify('VideoGen Studio needs you', info.message)
          abort.signal.addEventListener('abort', () => reject(new RunCancelled()), { once: true })
        }),
      review: (plan, advisory) =>
        new Promise((resolveReview) => {
          if (!current) return resolveReview(null)
          current.review = (edits) => resolveReview(edits ? applyReviewEdits(plan, edits) : null)
          send({ kind: 'review', runId: rec.id, beats: reviewBeats(plan, app.mode === 'launch'), advisory, notes: plan.notes })
          notify('VideoGen Studio', 'The steps are ready for your review.')
          abort.signal.addEventListener('abort', () => resolveReview(null), { once: true })
        })
    }

    const view: NonNullable<RunInput['rehearse']> = {
      pauser,
      board: (board) => {
        if (current?.rehearsal) current.rehearsal.board = board
        if (current?.rehearsal?.phase === 'check') {
          checkBoard = board
          rec.steps = stepResultsOf(board)
        }
        send({ kind: 'rehearsal', runId: rec.id, board })
      },
      pause: (pause) => {
        // onUnmatched "fail": a step that did not work ends the run, naming the step
        if (pause && pause.kind === 'problem' && app.onUnmatched === 'fail' && !failWith) {
          const st = (current?.rehearsal?.board ?? checkBoard)?.steps.find((s) => s.id === pause.stepId)
          failWith = `Step ${st?.n ?? '?'}${st ? ` ("${st.asked.slice(0, 100)}")` : ''} could not be done and the app is set to fail on a step it cannot do (onUnmatched: "fail"): ${pause.message}`
          abort.abort()
          return
        }
        const before = current?.rehearsal?.pause?.id
        if (current?.rehearsal) current.rehearsal.pause = pause
        send({ kind: 'rehearsal-pause', runId: rec.id, pause })
        // told once per question, not each time its countdown starts again
        // (a change the person asked for themselves needs no telling)
        if (pause && pause.id !== before && pause.mode !== 'pointing' && pause.kind !== 'edit') notify('Your video needs you', pause.message)
      }
    }

    // PARI: the agent asks the person about models and misses (or decides on autopilot), and reports every part it checks
    const pari: RunInput['pari'] = reuse
      ? undefined
      : {
          mode: app.agentMode === 'autopilot' ? 'autopilot' : 'ask',
          capabilities: d.capabilities?.() ?? { access: useAi ? 'plan' : 'programmatic', jobs: [], limits: [] },
          emit: (e) => d.emit('apprec:event', { ...e, runId: rec.id }),
          decide: (requests: DecisionRequest[]) =>
            new Promise<DecisionAnswer[] | null>((resolveDecide) => {
              if (!current) return resolveDecide(null)
              current.decide = resolveDecide
              notify('VideoGen Studio needs a choice', requests[0]?.question ?? 'A few choices are waiting for you.')
              abort.signal.addEventListener('abort', () => resolveDecide(null), { once: true })
            })
        }
    const changes = o.extraContext ? `\n\nChanges to make to the earlier video of this app (they win wherever they differ from the above):\n${o.extraContext}` : ''
    // a typed step list is the script and the context is only background: its own list marks are taken off so they cannot be read as steps
    const typed = app.steps?.length ? app.steps : undefined
    const background = (typed ? app.context.split('\n').map((l) => l.replace(BULLET, '$2')).join('\n') : app.context)
    const context = (typed ? `${typed.map((s) => stepText(s)).join('\n')}\n\n` : '') + background + (app.document ? `\n\nAttached notes (information only):\n${app.document.text}` : '') + changes
    const targetSec = o.targetSec ?? app.targetSec
    const base: Omit<RunInput, 'chat' | 'speech'> = {
      runDir: d.store.runDir(rec.id),
      startUrl: app.url,
      startUrls: [app.url, ...(app.urls ?? [])],
      context,
      ...(typed ? { steps: typed } : {}),
      ...(app.narration ? { narration: app.narration } : {}),
      ...(app.voiceDirection ? { voiceDirection: app.voiceDirection } : {}),
      ...(app.browser ? { browser: app.browser } : {}),
      mode: app.mode,
      launch: app.mode === 'launch' && app.launch ? { ...app.launch, targetSec } : undefined,
      signIn: app.signIn,
      profileDir: app.signIn === 'profile' ? d.store.profileDir(id) : undefined,
      vault: app.signIn === 'saved' ? (login ?? undefined) : undefined,
      revealUsername: app.revealUsername,
      guardrailText: app.guardrailText,
      checks: app.checks,
      depth: app.depth,
      targetSec,
      platform: o.platform ?? app.platform,
      reviewFirst: app.reviewFirst,
      brand: brandSourceOf(app.brandSource, !!app.brandId) === 'kit' && app.brandId ? (d.brand?.(app.brandId) ?? undefined) : undefined,
      siteBrand: brandSourceOf(app.brandSource, !!app.brandId) === 'site',
      signal: abort.signal,
      reuse: savedPlan ?? undefined,
      ...(o.resume ? { resume: o.resume, planned: o.planned } : {}),
      control,
      voice: ((): RunInput['voice'] => {
        const known = d.workspaces?.list().map((w) => w.id)
        const ws = d.workspaces?.get(workspaceOf(app, known))
        return { mode: app.voiceMode ?? 'project', personality: ws?.voicePersonality, notes: app.voiceNotes, pronunciations: ws?.pronunciations }
      })(),
      media: { tools: useAi ? (d.media?.(rec.id) ?? null) : null, clips: app.aiMedia === true, music: app.aiMusic === true },
      pari
    }
    let styleNotes: string[] = []
    const exec = async () => {
      const p = useAi ? d.providers() : { chat: null, speech: null }
      // reference pictures and a reference video steer the colours and the music; a reading that fails never stops the run
      let look: RunInput['look']
      let musicMood: RunInput['musicMood']
      let styleDirection: RunInput['styleDirection']
      if (app.styleImages.length || app.styleVideo || app.styleLinks?.length) {
        try {
          // a YouTube link is read by the AI, so it only runs when the AI is on for this video
          const st = await readStyle(app.styleImages, app.styleVideo, { links: app.styleLinks, guidance: app.styleNotes, gemini: useAi ? (d.gemini?.() ?? null) : null })
          look = st.look
          musicMood = st.musicMood
          styleDirection = st.direction
          styleNotes = st.notes
        } catch (err) {
          styleNotes = [`The reference could not be used: ${String((err as Error)?.message ?? err)}`]
        }
      }
      // checking the steps and recording them are one video: one AI job covers both
      return makeVideo({ ...base, chat: p.chat, speech: p.speech, look, musicMood, styleDirection }, hooks, {
        runner,
        canRehearse: d.canRehearse?.() ?? canShowWindow(),
        watch,
        view,
        afterCheck: (checked) => {
          const f = app.strict ? strictFailure(stepResultsOf(checked.rehearsal?.board)) : null
          if (f) throw new Error(f)
        },
        onRecording: () => {
          if (current?.rehearsal) Object.assign(current.rehearsal, { board: null, pause: null, phase: 'record' })
          send({ kind: 'phase', runId: rec.id, phase: 'record' })
        }
      })
    }

    void (async () => {
      meter.begin('app-recording')
      let record: RunRecord
      try {
        const out = useAi ? await d.aiJob(`ar-${rec.id}`, app.name, exec) : await exec()
        const board = out.rehearsal?.board
        record = {
          ...rec,
          status: 'done',
          finishedAt: new Date().toISOString(),
          ...(board ? { rehearsal: board } : {}),
          ...(board && leftOutOf(board, out.filmSkips).length ? { leftOut: leftOutOf(board, out.filmSkips) } : {}),
          ...(out.video && existsSync(join(d.store.runDir(rec.id), REHEARSAL_DIR, PATH_FILE)) ? { reopen: true } : {}),
          video: out.video,
          durationSec: out.durationSec,
          pages: out.pages,
          actions: out.actions,
          stoppedBy: out.stoppedBy,
          notes: out.plan.notes,
          blockedHosts: out.blockedHosts,
          enforced: out.enforced,
          ...((): Partial<RunRecord> => {
            const steps = stepResultsOf(board ?? checkBoard)
            const blocked = [...blockedAll, ...(out.blocked ?? []).filter((b) => !blockedAll.some((x) => x.method === b.method && x.url === b.url))]
            return { ...(steps.length ? { steps } : {}), ...(blocked.length ? { blocked } : {}) }
          })(),
          heartbeatAt: new Date().toISOString(),
          advisory: out.advisory,
          editable: out.editable,
          ...(out.partial ? { partial: out.partial } : {}),
          ...(o.parent ? { parentRunId: o.parent.runId, revision: o.parent.revision } : {})
        }
        if (out.video) d.store.savePlan(id, out.keep ?? out.plan)
        record.notes = [...record.notes, ...(out.brandNotes ?? []), ...(out.mediaNotes ?? []), ...styleNotes, ...stepProblemNotes(record.steps ?? [])]
        const copy = out.video ? await d.deliver?.({ tool: 'record', workspaceId: app.workspaceId, title: app.name, video: out.video, log: (message) => send({ kind: 'log', runId: rec.id, message }) }) : undefined
        if (copy) record.copy = copy
        d.store.saveRun(record)
        send({ kind: 'done', runId: rec.id, run: record })
        notify('Your app video is ready', app.name)
      } catch (err) {
        const cancelled = (err instanceof RunCancelled || abort.signal.aborted) && !failWith
        const reason = current?.cancelReason
        const steps = stepResultsOf(checkBoard)
        record = {
          ...rec,
          status: cancelled ? 'cancelled' : 'failed',
          finishedAt: new Date().toISOString(),
          error: cancelled ? undefined : (failWith ?? String((err as Error)?.message ?? err)),
          ...(cancelled ? { cancelReason: reason ?? 'Stopped in the app.' } : {}),
          ...(steps.length ? { steps } : {}),
          ...(blockedAll.length ? { blocked: blockedAll } : {})
        }
        d.store.saveRun(record)
        send({ kind: cancelled ? 'cancelled' : 'failed', runId: rec.id, run: record })
      } finally {
        stopBeating()
        meter.end(d.store.runDir(rec.id))
        current = null
        d.setBusy(false)
      }
    })()
    return { ok: true as const, runId: rec.id }
  }

  /**
   * Change a finished video by typing what should be different. The request is read, then:
   *   - it changes what is FILMED (another page, a different click, another shape or length): the app is recorded again with the change added to the brief;
   *   - anything else (words, voice, language, cards, music, colours, a part cut out): the kept screen recording is edited and produced again,
   *     only the voice lines whose words changed are said again, and the app is not opened.
   * Either way the earlier video is kept, and the new one says what was changed, what was kept and what could not be done.
   */
  let reviseBusy = false
  ipcMain.handle('apprec:revise', async (_e, runId: unknown, rawRequest: unknown) => {
    if (!isRunId(runId)) return fail('Invalid recording')
    const request = String(rawRequest ?? '').trim().slice(0, 2000)
    if (!request) return fail('Type what should change first.')
    if (current || reviseBusy || d.isBusy()) return fail('Another job is running. Wait for it to finish, then try again.')
    const parent = d.store.runs().find((r) => r.id === runId)
    if (!parent || parent.status !== 'done' || !parent.video) return fail('Only a finished video can be changed.')
    const app = d.store.get(parent.appId)
    if (!app) return fail('That app no longer exists')
    reviseBusy = true
    try {
      const useAi = app.useAi && d.ai().available
      const login = d.store.secrets(app.id)
      const secrets = login ? [login.password, login.username] : []
      const prev = readPreviousRecording(parent.id, d.store.runDir(parent.id))
      const chat = useAi ? d.providers().chat : null
      const edit = prev ? await interpretRevision(request, prev, { chat, secrets }) : null
      if (edit && editIsEmpty(edit) && !edit.cannot.length) return fail('I could not find anything to change in that. Try, for example: “no music”, “cut the second scene”, “make the voice warmer”, “say it in Urdu”, “change the tagline to …”.')

      // a change to what is filmed, or a video made before its pieces were kept: the app is recorded again
      if (!prev || !edit || needsRerecord(edit)) {
        const why = !prev ? 'This video was made before its pieces could be kept, so the app is recorded again with your change added to the brief.' : 'Your change alters what is filmed in the app, so the app is recorded again with it added to the brief.'
        const revision: RecordingRevision = { request, route: 'rerecord', source: edit?.source ?? 'rules', changed: [why, ...(edit?.platform ? [`The video is made for ${edit.platform}.`] : []), ...(edit?.targetSec ? [`The video is aimed at ${edit.targetSec} seconds.`] : [])], kept: ['The app, its login and your other settings'], cannot: edit?.cannot ?? [] }
        const platform: PlatformId | undefined = edit?.platform
        return await startRun(app.id, { extraContext: request, targetSec: edit?.targetSec, platform, parent: { runId: parent.id, revision } })
      }

      // everything else: the kept recording is edited and produced again
      const rec = d.store.newRun(app.id)
      rec.parentRunId = parent.id
      d.store.saveRun(rec)
      const abort = new AbortController()
      const stopBeating = beating(rec)
      current = { runId: rec.id, appId: app.id, abort, control: { takeover: false } }
      d.setBusy(true)
      send({ kind: 'started', runId: rec.id, appId: app.id })
      void (async () => {
        meter.begin('app-recording')
        let record: RunRecord
        try {
          const speech = useAi ? d.providers().speech : null
          const tools = useAi ? (d.media?.(rec.id) ?? null) : null
          const make = () =>
            reviseRecording({
              prev,
              edit,
              runDir: d.store.runDir(rec.id),
              chat,
              speech,
              tools,
              secrets,
              signal: abort.signal,
              progress: (stage, message) => {
                rec.stage = stage
                send({ kind: 'stage', runId: rec.id, stage, message })
              },
              log: (message) => send({ kind: 'log', runId: rec.id, message })
            })
          const out = useAi ? await d.aiJob(`ar-${rec.id}`, `${app.name} (changed)`, make) : await make()
          record = {
            ...rec,
            status: 'done',
            finishedAt: new Date().toISOString(),
            video: out.video,
            durationSec: out.durationSec,
            pages: parent.pages,
            actions: parent.actions,
            notes: [],
            editable: true,
            revision: revisionOf(request, 'footage', edit.source, out)
          }
          const copy = out.video ? await d.deliver?.({ tool: 'record', workspaceId: app.workspaceId, title: app.name, video: out.video, log: (message) => send({ kind: 'log', runId: rec.id, message }) }) : undefined
          if (copy) record.copy = copy
          d.store.saveRun(record)
          send({ kind: 'done', runId: rec.id, run: record })
          notify('Your changed video is ready', app.name)
        } catch (err) {
          const cancelled = err instanceof ReviseCancelled || err instanceof RunCancelled || abort.signal.aborted
          record = { ...rec, status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), error: cancelled ? undefined : String((err as Error)?.message ?? err), ...(cancelled ? { cancelReason: current?.cancelReason ?? 'Stopped in the app.' } : {}) }
          d.store.saveRun(record)
          send({ kind: cancelled ? 'cancelled' : 'failed', runId: rec.id, run: record })
        } finally {
          stopBeating()
          meter.end(d.store.runDir(rec.id))
          current = null
          d.setBusy(false)
        }
      })()
      return { ok: true as const, runId: rec.id }
    } catch (err) {
      return fail(err)
    } finally {
      reviseBusy = false
    }
  })

  ipcMain.handle('apprec:cancel', (_e, reason?: unknown) => cancelCurrent(undefined, typeof reason === 'string' ? reason : 'Stopped in the app.'))

  ipcMain.handle('apprec:handoffDone', () => {
    const h = current?.handoff
    if (!h) return false
    current!.handoff = undefined
    h()
    return true
  })

  ipcMain.handle(DECIDE_CHANNEL, (_e, answers: unknown) => {
    const r = current?.decide
    if (!r) return false
    current!.decide = undefined
    const list = Array.isArray(answers)
      ? answers.filter((a): a is DecisionAnswer => !!a && typeof a === 'object' && typeof (a as DecisionAnswer).id === 'string' && typeof (a as DecisionAnswer).option === 'string').map((a) => ({ id: a.id, option: a.option, auto: false }))
      : null
    r(list)
    return true
  })

  ipcMain.handle('apprec:review', (_e, edits: unknown) => {
    const r = current?.review
    if (!r) return false
    current!.review = undefined
    if (edits === null) r(null)
    else {
      const e = (edits ?? {}) as Partial<ReviewEdits>
      const lines: Record<number, string> = {}
      for (const [k, v] of Object.entries(e.lines ?? {})) if (typeof v === 'string' && Number.isInteger(Number(k))) lines[Number(k)] = v.slice(0, 400)
      r({ removeBeats: (Array.isArray(e.removeBeats) ? e.removeBeats : []).filter((n): n is number => Number.isInteger(n)), lines })
    }
    return true
  })

  /** the run's video, only from inside that run's own folder */
  const videoOf = (runId: unknown): string | null => {
    if (!isRunId(runId)) return null
    const rec = d.store.runs().find((r) => r.id === runId)
    if (!rec?.video) return null
    const file = resolve(rec.video)
    const base = resolve(d.store.runDir(runId))
    return file.startsWith(base + sep) && existsSync(file) ? file : null
  }
  ipcMain.handle('apprec:play', async (_e, runId: unknown) => {
    const f = videoOf(runId)
    return f ? (await shell.openPath(f)) === '' : false
  })
  ipcMain.handle('apprec:reveal', (_e, runId: unknown) => {
    const f = videoOf(runId)
    if (!f) return false
    shell.showItemInFolder(f)
    return true
  })
  /** a small picture from the video for the grid of earlier recordings: taken once from the screen part of the film and kept in the run's folder */
  ipcMain.handle('apprec:poster', (_e, runId: unknown): string | null => {
    const f = videoOf(runId)
    if (!f || !isRunId(runId)) return null
    const cached = join(d.store.runDir(runId), 'poster.jpg')
    try {
      if (!existsSync(cached)) {
        const rec = d.store.runs().find((r) => r.id === runId)
        const buf = videoPoster(f, Math.max(1, (rec?.durationSec ?? 10) * 0.55))
        if (!buf) return null
        writeFileSync(cached, buf)
      }
      return `data:image/jpeg;base64,${readFileSync(cached).toString('base64')}`
    } catch {
      return null
    }
  })
  /** the text to post with a finished video, written for the platform the person chose (any name can be typed) */
  ipcMain.handle('apprec:describe', async (_e, runId: unknown, platformId: unknown, custom?: unknown, extra?: unknown) => {
    if (!isRunId(runId)) return fail('Invalid recording')
    const platform = platformOf(platformId, custom)
    if (!platform) return fail('Pick a platform, or type the name of one.')
    const run = d.store.runs().find((r) => r.id === runId)
    if (!run || run.status !== 'done') return fail('Only a finished video can be described.')
    const rec = readRecordingRecord(d.store.runDir(runId))
    if (!rec) return fail('This video was made before its words could be kept, so it cannot be described. Make it again, or change it once, and try again.')
    const app = d.store.get(run.appId)
    const useAi = !!app?.useAi && d.ai().available
    const login = app ? d.store.secrets(app.id) : null
    try {
      const description = await describeVideo({ record: rec, platform, chat: useAi ? d.providers().chat : null, secrets: login ? [login.password, login.username] : [], extra: typeof extra === 'string' ? extra : undefined })
      return { ok: true as const, description }
    } catch (err) {
      return fail(err)
    }
  })
  /** what one recording cost: the receipt filed in its own folder */
  ipcMain.handle('apprec:runUsage', (_e, runId: unknown) => (isRunId(runId) ? readProjectUsage(d.store.runDir(runId)) : { runs: [], totalUsd: 0, savedUsd: 0 }))

  /** erase one recording from this PC: its video, notes, playbook and receipts; only the cost stays in the totals */
  ipcMain.handle('apprec:removeRun', async (_e, runId: unknown, removeCopy?: unknown) => {
    if (!isRunId(runId)) return fail('Invalid recording')
    if (current?.runId === runId) return fail('This recording is still being made. Stop it first.')
    try {
      const dir = d.store.runDir(runId)
      if (!existsSync(join(dir, 'run.json'))) return fail('This recording is already gone')
      const usage = readProjectUsage(dir)
      const release = d.claimCopies?.('record', runId)
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      if (existsSync(dir)) return fail('Some files are still in use. Close any player showing this video and try again.')
      d.forgetRun?.(runId, usage)
      const gone = await release?.(removeCopy !== false)
      return { ok: true as const, ...(gone?.error ? { copyError: gone.error } : {}), ...(gone?.trashed ? { trashed: gone.trashed } : {}) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:revealRun', (_e, runId: unknown) => {
    if (!isRunId(runId)) return false
    const dir = d.store.runDir(runId)
    if (!existsSync(join(dir, 'run.json'))) return false
    void shell.openPath(dir)
    return true
  })
}
