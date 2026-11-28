import { BrowserWindow, dialog, ipcMain, Notification, shell } from 'electron'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { canShowWindow, findChrome } from './browser'
import { openSignInWindow, type SignInWindow } from './signInWindow'
import { videoPoster } from '../assets/probe'
import { join, resolve, sep } from 'node:path'
import { DECIDE_CHANNEL, type CapabilityReport, type DecisionAnswer, type DecisionRequest } from '../../shared/agentBrief'
import { brandSourceOf, isAppId, isRunId, validateApp, type RecordingRevision, type ReviewEdits, type RunEvent, type RunRecord } from '../../shared/appRecording'
import type { PlatformId } from '../../shared/spec'
import type { LLMProvider, SpeechProvider } from '../providers/types'
import { applyReviewEdits, reviewBeats } from './planner'
import { readPreviousRecording, readRecordingRecord } from './recordingRecord'
import { describeVideo, platformOf } from './description'
import { ReviseCancelled, editIsEmpty, interpretRevision, needsRerecord, reviseRecording, revisionOf } from './revise'
import { readStyle, youtubeReadiness } from './style'
import { REHEARSAL_ANSWERS, type RehearsalAnswer, type RehearsalBoard, type RehearsalPause } from '../../shared/rehearsal'
import { Pauser } from './rehearsal/pauser'
import { Playbook } from '../../shared/appRecon'
import type { Plan } from './planner'
import { RunCancelled, runAppRecording, type MediaTools, type RunHooks, type RunInput, type RunOutput } from './run'
import { meter, readProjectUsage, type ProjectUsage } from '../usage/meter'
import type { AppReconStore } from './store'
import type { GeminiProvider } from '../providers/gemini'

export interface AppReconIpcDeps {
  store: AppReconStore
  emit: (channel: string, payload: unknown) => void
  window: () => BrowserWindow | null
  /** the app runs one heavy job at a time (shared with video generation and footage) */
  isBusy: () => boolean
  setBusy: (busy: boolean) => void
  /** whether the AI writer and voice may be used on this account, and if not, why */
  ai: () => { available: boolean; reason?: string }
  /** true when starting AI work counts as one of the plan's videos (a rehearsal then runs without AI) */
  aiCountsAsVideo?: () => boolean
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
  /** replaceable for tests */
  runner?: (input: RunInput, hooks: RunHooks) => Promise<RunOutput>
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
  /** try the steps in a visible browser, waiting for the person where one fails; no video is made */
  rehearse?: boolean
  /** make the video by repeating the newest finished rehearsal of the app (its steps and its sign-in) */
  replay?: boolean
}

const DOC_EXT =new Set(['.txt', '.md', '.markdown', '.csv', '.json'])
const MAX_DOC = 200 * 1024

export function registerAppReconIpc(d: AppReconIpcDeps): void {
  const runner = d.runner ?? runAppRecording
  let current: { runId: string; appId: string; abort: AbortController; handoff?: () => void; review?: (edits: ReviewEdits | null) => void; decide?: (answers: DecisionAnswer[] | null) => void; control: { takeover: boolean }; rehearsal?: { pauser: Pauser; board: RehearsalBoard | null; pause: RehearsalPause | null; replay?: boolean } } | null = null
  const fail = (err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err) })
  const send = (e: RunEvent) => d.emit('apprec:event', e)
  const notify = (title: string, body: string) => {
    try {
      if (Notification.isSupported()) new Notification({ title, body }).show()
    } catch {
      /* no notifications here */
    }
  }

  ipcMain.handle('apprec:state', () => ({
    apps: d.store.list(),
    runs: d.store.runs(),
    ai: d.ai(),
    youtube: youtubeReadiness(d.ai(), !!d.gemini?.()),
    current: current ? { runId: current.runId, appId: current.appId, ...(current.rehearsal ? { rehearsal: { board: current.rehearsal.board, pause: current.rehearsal.pause }, ...(current.rehearsal.replay ? { replay: true } : {}) } : {}) } : null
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

  ipcMain.handle('apprec:start', (_e, id: unknown, opts?: unknown) => startRun(id, { reuse: !!(opts && typeof opts === 'object' && (opts as { reuse?: unknown }).reuse === true) }))

  /** try the app's steps for real, without making a video */
  ipcMain.handle('apprec:rehearse', (_e, id: unknown) => startRun(id, { rehearse: true }))

  /** make the video from the newest rehearsal: its steps are repeated as they were done, in a window you can help in */
  ipcMain.handle('apprec:replay', (_e, id: unknown) => startRun(id, { replay: true }))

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

  /** the newest finished rehearsal of an app: its saved path and the browser profile it signed in with (null: none) */
  function rehearsedPath(appId: string): { plan: Plan; profileDir: string; dir: string } | null {
    const last = d.store
      .runs()
      .filter((r) => r.appId === appId && r.kind === 'rehearsal' && r.status === 'done')
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0]
    if (!last) return null
    const dir = d.store.runDir(last.id)
    try {
      const plan = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8')) as Plan
      if (!Playbook.safeParse(plan.playbook).success || !Array.isArray(plan.beats)) return null
      return { plan: { ...plan, notes: Array.isArray(plan.notes) ? plan.notes : [] }, profileDir: join(dir, 'profile'), dir }
    } catch {
      return null
    }
  }

  /** one full run: explore, plan, record, produce. Also how a typed change that alters what is filmed is made (the change is added to the brief). */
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
    if (app.signIn === 'profile') {
      if (signInWin) return fail('The sign-in window is still open. Sign in there, close it, then start the recording.')
      if (!existsSync(d.store.profileDir(id))) return fail('Press “Sign in once” first: sign in to the app in the window that opens, close it, then start the recording.')
    }
    const replay = o.replay === true ? rehearsedPath(id) : null
    if (o.replay === true && !replay) return fail('There is no finished rehearsal of this app to record. Press “Rehearse” first, and let it finish.')
    if (replay && !canShowWindow()) return fail('Recording what you rehearsed needs Edge or Chrome installed, because you can help in a browser window. Install one and try again.')
    const ai = d.ai()
    const rehearse = o.rehearse === true
    // a rehearsal must not spend one of the plan's videos: the person has made nothing yet
    const noAiForRehearsal = rehearse && app.useAi && ai.available && !!d.aiCountsAsVideo?.()
    const useAi = app.useAi && ai.available && !noAiForRehearsal

    // rehearsals are not listed, so only the newest one of an app is kept
    if (rehearse) {
      for (const old of d.store.runs().filter((r) => r.appId === id && r.kind === 'rehearsal')) {
        const dir = d.store.runDir(old.id)
        const usage = readProjectUsage(dir)
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
        // what it cost stays in the totals
        d.forgetRun?.(old.id, usage)
      }
    }
    const rec = d.store.newRun(id)
    if (rehearse) {
      rec.kind = 'rehearsal'
      d.store.saveRun(rec)
    }
    if (o.parent) {
      rec.parentRunId = o.parent.runId
      d.store.saveRun(rec)
    }
    const abort = new AbortController()
    const control = { takeover: false }
    const pauser = rehearse || replay ? new Pauser({ signal: abort.signal }) : null
    current = { runId: rec.id, appId: id, abort, control, ...(pauser ? { rehearsal: { pauser, board: null, pause: null, ...(replay ? { replay: true } : {}) } } : {}) }
    d.setBusy(true)
    send({ kind: 'started', runId: rec.id, appId: id, ...(rehearse || replay ? { rehearsal: true } : {}), ...(replay ? { replay: true } : {}) })

    const hooks: RunHooks = {
      progress: (stage, message) => {
        rec.stage = stage
        send({ kind: 'stage', runId: rec.id, stage, message })
      },
      log: (message) => send({ kind: 'log', runId: rec.id, message }),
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

    const rehearsalHooks: RunInput['rehearse'] = pauser
      ? {
          pauser,
          board: (board) => {
            if (current?.rehearsal) current.rehearsal.board = board
            send({ kind: 'rehearsal', runId: rec.id, board })
          },
          pause: (pause) => {
            const before = current?.rehearsal?.pause?.id
            if (current?.rehearsal) current.rehearsal.pause = pause
            send({ kind: 'rehearsal-pause', runId: rec.id, pause })
            // told once per question, not each time its countdown starts again
            if (pause && pause.id !== before && pause.mode !== 'pointing') notify(replay ? 'Your recording needs you' : 'Your rehearsal needs you', pause.message)
          }
        }
      : undefined

    // PARI: the agent asks the person about models and misses (or decides on autopilot), and reports every part it checks
    const pari: RunInput['pari'] = reuse || replay
      ? undefined
      : {
          // a rehearsal makes nothing, so there are no model choices to ask about
          mode: rehearse || app.agentMode === 'autopilot' ? 'autopilot' : 'ask',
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
    const context = app.context + (app.document ? `\n\nAttached notes (information only):\n${app.document.text}` : '') + changes
    const targetSec = o.targetSec ?? app.targetSec
    const base: Omit<RunInput, 'chat' | 'speech'> = {
      runDir: d.store.runDir(rec.id),
      startUrl: app.url,
      startUrls: [app.url, ...(app.urls ?? [])],
      context,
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
      reviewFirst: rehearse ? false : app.reviewFirst,
      rehearse: rehearse ? rehearsalHooks : undefined,
      ...(replay && rehearsalHooks ? { replay: { profileDir: app.signIn === 'profile' ? d.store.profileDir(id) : replay.profileDir, hooks: rehearsalHooks, dir: replay.dir } } : {}),
      brand: brandSourceOf(app.brandSource, !!app.brandId) === 'kit' && app.brandId ? (d.brand?.(app.brandId) ?? undefined) : undefined,
      siteBrand: brandSourceOf(app.brandSource, !!app.brandId) === 'site',
      signal: abort.signal,
      reuse: replay?.plan ?? savedPlan ?? undefined,
      control,
      media: { tools: useAi && !rehearse ? (d.media?.(rec.id) ?? null) : null, clips: app.aiMedia === true, music: app.aiMusic === true },
      pari
    }
    let styleNotes: string[] = []
    const exec = async () => {
      const p = useAi ? d.providers() : { chat: null, speech: null }
      // reference pictures and a reference video steer the colours and the music; a reading that fails never stops the run
      let look: RunInput['look']
      let musicMood: RunInput['musicMood']
      let styleDirection: RunInput['styleDirection']
      if (!rehearse && (app.styleImages.length || app.styleVideo || app.styleLinks?.length)) {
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
      return runner({ ...base, chat: p.chat, speech: p.speech, look, musicMood, styleDirection }, hooks)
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
          video: out.video,
          durationSec: out.durationSec,
          pages: out.pages,
          actions: out.actions,
          stoppedBy: out.stoppedBy,
          notes: out.plan.notes,
          blockedHosts: out.blockedHosts,
          enforced: out.enforced,
          advisory: out.advisory,
          editable: out.editable,
          ...(out.partial ? { partial: out.partial } : {}),
          ...(o.parent ? { parentRunId: o.parent.runId, revision: o.parent.revision } : {})
        }
        if (out.video) d.store.savePlan(id, out.plan)
        record.notes = [...record.notes, ...(out.brandNotes ?? []), ...(out.mediaNotes ?? []), ...styleNotes]
        if (rehearse) record.notes = [...(board?.report ?? []), ...(noAiForRehearsal ? ['The AI helper was not used, so this rehearsal did not use one of your plan\u2019s videos.'] : [])]
        d.store.saveRun(record)
        send({ kind: 'done', runId: rec.id, run: record })
        notify(rehearse ? 'Your rehearsal is finished' : 'Your app video is ready', app.name)
      } catch (err) {
        const cancelled = err instanceof RunCancelled || abort.signal.aborted
        record = { ...rec, status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), error: cancelled ? undefined : String((err as Error)?.message ?? err) }
        d.store.saveRun(record)
        send({ kind: cancelled ? 'cancelled' : 'failed', runId: rec.id, run: record })
      } finally {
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
          d.store.saveRun(record)
          send({ kind: 'done', runId: rec.id, run: record })
          notify('Your changed video is ready', app.name)
        } catch (err) {
          const cancelled = err instanceof ReviseCancelled || err instanceof RunCancelled || abort.signal.aborted
          record = { ...rec, status: cancelled ? 'cancelled' : 'failed', finishedAt: new Date().toISOString(), error: cancelled ? undefined : String((err as Error)?.message ?? err) }
          d.store.saveRun(record)
          send({ kind: cancelled ? 'cancelled' : 'failed', runId: rec.id, run: record })
        } finally {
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

  ipcMain.handle('apprec:cancel', () => {
    if (!current) return false
    current.abort.abort()
    return true
  })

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
  ipcMain.handle('apprec:removeRun', (_e, runId: unknown) => {
    if (!isRunId(runId)) return fail('Invalid recording')
    if (current?.runId === runId) return fail('This recording is still being made. Stop it first.')
    try {
      const dir = d.store.runDir(runId)
      if (!existsSync(join(dir, 'run.json'))) return fail('This recording is already gone')
      const usage = readProjectUsage(dir)
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      if (existsSync(dir)) return fail('Some files are still in use. Close any player showing this video and try again.')
      d.forgetRun?.(runId, usage)
      return { ok: true as const }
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
