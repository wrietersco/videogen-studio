/**
 * Record an app — the things the screen, the main process and the engine all agree on.
 * Plain data only, so it can cross the bridge and be saved as JSON.
 */

import type { RehearsalBoard, RehearsalPause } from './rehearsal'
import { MAX_STYLE_LINKS, parseYouTubeUrl } from './youtube'
import { isPlatformId } from './shapes'
import type { PlatformId } from './spec'
import type { AgentMode } from './agentBrief'

export type SignInMode = 'saved' | 'self' | 'none' | 'profile'
export type Depth = 'quick' | 'standard' | 'thorough'
export type VideoMode = 'walkthrough' | 'launch'
/** whose voice direction a flow's narrator follows: the project's, the project's plus notes, or the flow's own */
export type VoiceMode = 'project' | 'project+notes' | 'own'
export const VOICE_MODES: VoiceMode[] = ['project', 'project+notes', 'own']

/** where a flow came from, when it was made by importing a product map */
export interface FlowSource {
  kind: 'product-map'
  jobId: string
  mapName: string
  importedAt: string
}

export const FLOW_LIMITS = { area: 80, tag: 30, tags: 12, voiceNotes: 2000 } as const

/** the ticks on the form; all off except staying on the app's own sites */
export interface AppChecks {
  stayOnSites: boolean
  readOnly: boolean
  noDelete: boolean
  noSpend: boolean
  noSettings: boolean
  privacyMode: boolean
  /** URL substrings or paths that may be sent with POST even while `readOnly` is on (a search or compare that uses POST) */
  allowPost?: string[]
}

/** one step typed as a list item: the action, and what must be true afterwards */
export type AppStep = string | { do: string; expectText?: string; expectUrl?: string }
export type BrowserMode = 'hidden' | 'window'
export type UnmatchedMode = 'pause' | 'skip' | 'fail'
export const STEP_LIMITS = { steps: 60, text: 600, allowPost: 20 } as const

export const DEFAULT_CHECKS: AppChecks = { stayOnSites: true, readOnly: false, noDelete: false, noSpend: false, noSettings: false, privacyMode: false }

export interface LaunchText {
  feature: string
  tagline: string
  closing: string
  cta: string
}

/** what the person fills in (the password is only ever sent here, never read back) */
export interface AppInput {
  id?: string
  name: string
  url: string
  /** more addresses of the same app; `url` is where the video starts */
  urls?: string[]
  /** what the video should show (background and goal text when `steps` is given) */
  context: string
  /** page actions only, one per item, never split on commas or "or". When present it is the step list and `context` is not parsed into steps. */
  steps?: AppStep[]
  /** the hook and the facts to say: goes to the script writer only, never to the step executor */
  narration?: string
  /** how the narrator should sound: goes to the voice stage */
  voiceDirection?: string
  /** 'hidden' (default) or 'window'. A window is also used for a site whose "checking your browser" page only clears in one. */
  browser?: BrowserMode
  /** a step that cannot be done: 'pause' asks (default), 'skip' leaves it out at once, 'fail' fails the run naming the step */
  onUnmatched?: UnmatchedMode
  /** any step that is not done and verified fails the run */
  strict?: boolean
  /** an attached document, read as text; treated as information, never as instructions */
  document?: { name: string; text: string } | null
  signIn: SignInMode
  username?: string
  /** set to change the stored password; leave out to keep it */
  password?: string
  guardrailText: string
  checks: AppChecks
  depth: Depth
  /** show the login name in the video (a public demo account); real accounts keep it blurred */
  revealUsername: boolean
  mode: VideoMode
  launch?: LaunchText
  targetSec: number
  /** where the film will be posted, which sets its shape (absent = wide YouTube 1920×1080); a tall or portrait one records the app on a phone screen */
  platform?: PlatformId
  /** use the AI writer and voice when the plan allows; off = the free engine */
  useAi: boolean
  /** allow AI-made video clips (a cutaway illustrating the idea). Sentences in "What should the video show?" that ask for an AI video are carried out whether or not this is ticked. Off by default: clips cost money. */
  aiMedia?: boolean
  /** use Gemini's AI music; the engine chooses the style itself. Off by default. */
  aiMusic?: boolean
  /** PARI agent: 'ask' (default when absent) pauses for the person on every model decision; 'autopilot' decides and reports */
  agentMode?: AgentMode
  reviewFirst: boolean
  /** a brand kit whose logo and colour go on a launch film's cards ('' = none) */
  brandId?: string
  /** where the video's branding comes from: none, one of the person's own brand kits, or the website being recorded (its logo and colours) */
  brandSource?: BrandSource
  /** reference pictures (up to 3) whose colours steer the backdrop and cards, and one reference video whose pace steers the music */
  styleImages: string[]
  styleVideo?: string
  /** up to 3 public YouTube links the AI reads for look, motion graphics, music and narration style (nothing is downloaded) */
  styleLinks?: string[]
  /** what the person likes most about the references, or what to focus on */
  styleNotes?: string
  /** the part of the app this flow belongs to ("Reading"); the flows list groups by it */
  area?: string
  tags?: string[]
  /** whose voice direction the narrator follows (absent = the project's, unless the flow already has its own voice text) */
  voiceMode?: VoiceMode
  /** extra voice notes added to the project's voice (only used with 'project+notes') */
  voiceNotes?: string
}

export interface SavedApp extends Omit<AppInput, 'password'> {
  id: string
  hasPassword: boolean
  /** the steps of the last finished video are kept, so a later run can reuse them */
  hasPlan?: boolean
  createdAt: string
  updatedAt: string
  lastRunAt?: string
  /** the workspace ("Project" on screen) this app belongs to; absent = Personal */
  workspaceId?: string
  /** made by a product-map import and not edited since: a later import may refresh it */
  draft?: boolean
  source?: FlowSource
  /** the app changed since this flow was last recorded (set by a later phase's discovery) */
  changed?: boolean
  /** another flow whose saved browser sign-in this one shares */
  profileFrom?: string
}

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled'

/** a finished video made again with the changes the person typed */
export interface RecordingRevision {
  /** what the person typed, word for word */
  request: string
  /**
   * how it was made again: 'footage' = the kept screen recording was edited and produced again (minutes, no
   * browser); 'rerecord' = the request changes what is filmed, so the app was recorded again with it added to the brief
   */
  route: 'footage' | 'rerecord'
  /** what was changed, in plain words */
  changed: string[]
  /** what was used again from the earlier video */
  kept: string[]
  /** what was asked but could not be done, and why */
  cannot: string[]
  /** who read the request: the AI writer or the rules */
  source: 'ai' | 'rules'
}

/** a step a finished video left out */
export interface LeftOut {
  /** the step in the check's list ("s3") */
  stepId: string
  /** the number the person wrote */
  n: number
  asked: string
  why: string
  when: 'check' | 'filming'
}

/** how one asked-for step went (run.json `steps`) */
export interface StepResult {
  n: number
  asked: string
  did: string
  result: 'ok' | 'unverified' | 'skipped' | 'failed'
  evidence?: string
}

/** a request the guardrails stopped (run.json `blocked`) */
export interface BlockedRequest {
  method: string
  url: string
  reason: 'readOnly' | 'noDelete' | 'noSpend' | 'noSettings' | 'host' | string
}

export interface RunRecord {
  /** how each asked-for step went */
  steps?: StepResult[]
  /** requests the guardrails stopped while the app was open */
  blocked?: BlockedRequest[]
  /** why the run was cancelled, when it was said */
  cancelReason?: string
  /** written about every 20 s while running; a running run with none for 3 minutes is dead */
  heartbeatAt?: string
  /** the start of the app session that began this run */
  bootId?: string
  /** the copy made in the project's output folder (or why it could not be made) */
  copy?: import('./output').OutputCopy
  /** the steps the video left out */
  leftOut?: LeftOut[]
  /** the check's steps were kept, so a step can be opened in rehearsal */
  reopen?: boolean
  /** how the steps went when they were checked before recording */
  rehearsal?: RehearsalBoard
  id: string
  appId: string
  startedAt: string
  finishedAt?: string
  status: RunStatus
  stage?: string
  video?: string
  durationSec?: number
  pages?: number
  actions?: number
  stoppedBy?: string
  notes: string[]
  error?: string
  blockedHosts?: Array<{ host: string; count: number }>
  enforced?: string[]
  advisory?: string[]
  /** the screen recording and everything the video is made of were kept, so changes can be typed and applied without recording again */
  editable?: boolean
  /** the film is made, but most of the typed steps changed nothing: it is only partly what was asked (the notes say which) */
  partial?: { reason: string }
  /** the video this one was made from by typing changes (that video is kept) */
  parentRunId?: string
  revision?: RecordingRevision
}

export interface ReviewBeat {
  beat: number
  kind: string
  chapter: string
  text: string
  /** a sign-in beat cannot be removed (the sign-in would break) */
  removable: boolean
}

export interface ReviewEdits {
  removeBeats: number[]
  lines: Record<number, string>
}

export type RunEvent =
  | { kind: 'started'; runId: string; appId: string; /** show the step check from the start */ watch?: boolean }
  /** the steps have been checked and the recording begins */
  | { kind: 'phase'; runId: string; phase: 'record' }
  /** the step list (of the check, then of the recording), each time a status changes */
  | { kind: 'rehearsal'; runId: string; board: RehearsalBoard }
  /** a step is waiting for the person (null: it no longer is) */
  | { kind: 'rehearsal-pause'; runId: string; pause: RehearsalPause | null }
  /** requests a restriction stopped (every one so far), for example a POST the "look only" check blocked */
  | { kind: 'blocked'; runId: string; blocked: BlockedRequest[] }
  | { kind: 'stage'; runId: string; stage: string; message: string }
  | { kind: 'log'; runId: string; message: string }
  | { kind: 'handoff'; runId: string; reason: string; message: string }
  | { kind: 'review'; runId: string; beats: ReviewBeat[]; advisory: string[]; notes: string[] }
  | { kind: 'done'; runId: string; run: RunRecord }
  | { kind: 'failed'; runId: string; run: RunRecord }
  | { kind: 'cancelled'; runId: string; run: RunRecord }

export const DEPTH_LABELS: Record<Depth, { label: string; hint: string }> = {
  quick: { label: 'Quick', hint: 'The main pages only. Up to 8 pages, about 4 minutes.' },
  standard: { label: 'Standard', hint: 'Pages, searches and view buttons. Up to 25 pages, about 15 minutes.' },
  thorough: { label: 'Thorough', hint: 'Also fills in and submits forms with sample data. Up to 60 pages, about 40 minutes.' }
}

const DEPTHS: Depth[] = ['quick', 'standard', 'thorough']

export type BrandSource = 'none' | 'kit' | 'site'
/** an app saved before the choice existed keeps working: a chosen kit means "my kit" */
export function brandSourceOf(v: unknown, hasKit: boolean): BrandSource {
  if (v === 'site') return 'site'
  if (v === 'kit') return hasKit ? 'kit' : 'none'
  if (v === 'none') return 'none'
  return hasKit ? 'kit' : 'none'
}
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** tags typed on a flow: trimmed, no empties, no repeats (any case), a few of them */
export function cleanTags(v: unknown): string[] {
  const out: string[] = []
  for (const t of Array.isArray(v) ? v : []) {
    const s = typeof t === 'string' ? t.trim().slice(0, FLOW_LIMITS.tag) : ''
    if (s && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s)
  }
  return out.slice(0, FLOW_LIMITS.tags)
}

/** how many addresses beyond the first one a single app may carry */
export const MAX_EXTRA_URLS = 6

/** one typed address, cleaned the same way everywhere: trimmed, https assumed when no scheme is typed, http/https only */
const parseAddress = (v: unknown): { ok: true; url: string } | { ok: false; why: 'shape' | 'scheme' } => {
  const s = typeof v === 'string' ? v.trim().slice(0, 2000) : ''
  try {
    const p = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`)
    if (p.protocol !== 'http:' && p.protocol !== 'https:') return { ok: false, why: 'scheme' }
    return { ok: true, url: p.toString() }
  } catch {
    return { ok: false, why: 'shape' }
  }
}

/** the typed step list: strings and {do, expectText?, expectUrl?}; anything else is an error (never silently dropped) */
export function cleanSteps(v: unknown): { ok: true; steps: AppStep[] } | { ok: false; error: string } {
  if (v === undefined || v === null) return { ok: true, steps: [] }
  if (!Array.isArray(v)) return { ok: false, error: 'steps must be a list of page actions, one per item' }
  const out: AppStep[] = []
  for (const [i, raw] of v.entries()) {
    if (typeof raw === 'string') {
      const t = raw.trim().slice(0, STEP_LIMITS.text)
      if (t) out.push(t)
      continue
    }
    if (raw && typeof raw === 'object') {
      const o = raw as Record<string, unknown>
      const d = str(o.do, STEP_LIMITS.text)
      if (!d) return { ok: false, error: `steps[${i}] needs a "do" text` }
      const expectText = str(o.expectText, 300)
      const expectUrl = str(o.expectUrl, 500)
      out.push(expectText || expectUrl ? { do: d, ...(expectText ? { expectText } : {}), ...(expectUrl ? { expectUrl } : {}) } : d)
      continue
    }
    return { ok: false, error: `steps[${i}] must be a text or {do, expectText?, expectUrl?}` }
  }
  if (out.length > STEP_LIMITS.steps) return { ok: false, error: `Up to ${STEP_LIMITS.steps} steps can be saved` }
  return { ok: true, steps: out }
}

/** the text of a step, whichever way it was typed */
export const stepText = (s: AppStep): string => (typeof s === 'string' ? s : s.do)

/** whether the browser shows a window: asked for, or the old "I'll sign in myself" */
export const wantsWindow = (a: { browser?: BrowserMode; signIn?: string }): boolean => a.browser === 'window' || a.signIn === 'self'

/** the single place a screen's input becomes something the main process will store and run */
export function validateApp(raw: unknown): { ok: true; value: AppInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Nothing to save' }
  const r = raw as Record<string, unknown>
  const primary = parseAddress(r.url)
  if (!primary.ok) return { ok: false, error: primary.why === 'scheme' ? 'Only web addresses (http or https) can be recorded' : 'That does not look like a web address' }
  const url = primary.url
  // the extra addresses of the same app, cleaned exactly like the main one; repeats collapse, and only up to MAX_EXTRA_URLS may stay
  const urls: string[] = []
  for (const raw of Array.isArray(r.urls) ? r.urls : []) {
    const s = typeof raw === 'string' ? raw.trim() : ''
    if (!s) continue
    const extra = parseAddress(s)
    if (!extra.ok) return { ok: false, error: extra.why === 'scheme' ? `“${s}” is not a web address — only http or https can be recorded` : `“${s}” does not look like a web address` }
    if (extra.url === url || urls.includes(extra.url)) continue
    if (urls.length >= MAX_EXTRA_URLS) return { ok: false, error: `Up to ${MAX_EXTRA_URLS} extra addresses can be added` }
    urls.push(extra.url)
  }
  const name = str(r.name, 80) || new URL(url).hostname
  const signIn: SignInMode = r.signIn === 'self' || r.signIn === 'none' || r.signIn === 'profile' ? r.signIn : 'saved'
  const depth: Depth = DEPTHS.includes(r.depth as Depth) ? (r.depth as Depth) : 'standard'
  const c = (r.checks && typeof r.checks === 'object' ? r.checks : {}) as Record<string, unknown>
  const allowPost = [...new Set((Array.isArray(c.allowPost) ? c.allowPost : []).map((x) => str(x, 300)).filter(Boolean))].slice(0, STEP_LIMITS.allowPost)
  const stepsRead = cleanSteps(r.steps)
  if (!stepsRead.ok) return stepsRead
  const browser: BrowserMode | undefined = r.browser === 'window' ? 'window' : r.browser === 'hidden' ? 'hidden' : undefined
  if (r.browser !== undefined && !browser) return { ok: false, error: 'browser must be "hidden" or "window"' }
  const onUnmatched: UnmatchedMode | undefined = r.onUnmatched === 'skip' || r.onUnmatched === 'fail' || r.onUnmatched === 'pause' ? r.onUnmatched : undefined
  if (r.onUnmatched !== undefined && !onUnmatched) return { ok: false, error: 'onUnmatched must be "pause", "skip" or "fail"' }
  const checks: AppChecks = {
    stayOnSites: c.stayOnSites !== false,
    readOnly: c.readOnly === true,
    noDelete: c.noDelete === true,
    noSpend: c.noSpend === true,
    noSettings: c.noSettings === true,
    privacyMode: c.privacyMode === true,
    ...(allowPost.length ? { allowPost } : {})
  }
  const mode: VideoMode = r.mode === 'launch' ? 'launch' : 'walkthrough'
  const l = (r.launch && typeof r.launch === 'object' ? r.launch : {}) as Record<string, unknown>
  const launch: LaunchText | undefined =
    mode === 'launch'
      ? { feature: str(l.feature, 60) || name, tagline: str(l.tagline, 80) || 'Simple. Fast. Safe.', closing: str(l.closing, 60) || 'Try it today', cta: str(l.cta, 30) || 'Available now' }
      : undefined
  const d = r.document && typeof r.document === 'object' ? (r.document as Record<string, unknown>) : null
  const document = d && typeof d.text === 'string' && d.text.trim() ? { name: str(d.name, 120) || 'document', text: d.text.slice(0, 40000) } : null
  const target = Number(r.targetSec)
  const username = str(r.username, 200)
  if (signIn === 'saved' && !r.id && !username) return { ok: false, error: 'Enter the username to sign in with, or choose “I’ll sign in myself”' }
  return {
    ok: true,
    value: {
      id: typeof r.id === 'string' ? r.id : undefined,
      name,
      url,
      // left out entirely when there are none, so a saved app from before this existed stays byte-for-byte the same
      ...(urls.length ? { urls } : {}),
      context: str(r.context, 20000),
      // each of these is left out when not given, so a saved app from before they existed stays byte-for-byte the same
      ...(stepsRead.steps.length ? { steps: stepsRead.steps } : {}),
      ...(str(r.narration, 6000) ? { narration: str(r.narration, 6000) } : {}),
      ...(str(r.voiceDirection, 1500) ? { voiceDirection: str(r.voiceDirection, 1500) } : {}),
      ...(browser ? { browser } : {}),
      ...(onUnmatched ? { onUnmatched } : {}),
      ...(r.strict === true ? { strict: true } : {}),
      document,
      signIn,
      username: username || undefined,
      password: typeof r.password === 'string' && r.password.length ? r.password.slice(0, 500) : undefined,
      guardrailText: str(r.guardrailText, 4000),
      checks,
      depth,
      revealUsername: r.revealUsername === true,
      mode,
      launch,
      targetSec: Number.isFinite(target) ? Math.max(20, Math.min(120, Math.round(target))) : 44,
      platform: isPlatformId(r.platform) ? r.platform : undefined,
      useAi: r.useAi !== false,
      aiMedia: r.aiMedia === true,
      aiMusic: r.aiMusic === true,
      agentMode: r.agentMode === 'autopilot' ? 'autopilot' : 'ask',
      reviewFirst: r.reviewFirst === true,
      brandId: typeof r.brandId === 'string' && /^[\w-]{1,60}$/.test(r.brandId) ? r.brandId : undefined,
      brandSource: brandSourceOf(r.brandSource, typeof r.brandId === 'string' && /^[\w-]{1,60}$/.test(r.brandId)),
      styleImages: (Array.isArray(r.styleImages) ? r.styleImages : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 600).slice(0, 3),
      styleVideo: typeof r.styleVideo === 'string' && r.styleVideo.length > 0 && r.styleVideo.length < 600 ? r.styleVideo : undefined,
      styleLinks: [...new Set((Array.isArray(r.styleLinks) ? r.styleLinks : []).map((x) => (typeof x === 'string' ? parseYouTubeUrl(x)?.url : undefined)).filter((x): x is string => !!x))].slice(0, MAX_STYLE_LINKS),
      styleNotes: str(r.styleNotes, 1000),
      // left out entirely when empty, so a saved app from before flows existed stays byte-for-byte the same
      ...(str(r.area, FLOW_LIMITS.area) ? { area: str(r.area, FLOW_LIMITS.area) } : {}),
      ...(cleanTags(r.tags).length ? { tags: cleanTags(r.tags) } : {}),
      ...(VOICE_MODES.includes(r.voiceMode as VoiceMode) ? { voiceMode: r.voiceMode as VoiceMode } : {}),
      ...(str(r.voiceNotes, FLOW_LIMITS.voiceNotes) ? { voiceNotes: str(r.voiceNotes, FLOW_LIMITS.voiceNotes) } : {})
    }
  }
}

export const isAppId = (s: unknown): s is string => typeof s === 'string' && /^app-[a-z0-9]{6,24}$/.test(s)
export const isRunId = (s: unknown): s is string => typeof s === 'string' && /^run-[a-z0-9-]{6,40}$/.test(s)
