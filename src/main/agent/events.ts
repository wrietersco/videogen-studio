import { getBootId } from './engineApi'
import { summarizeEvents, summarizePersisted, type JobState, type JobSummary } from './jobStatus'

/** Ring buffer of everything the app pushes to its window, so agents can follow long jobs. */

export interface AgentEvent {
  seq: number
  at: number
  channel: string
  payload: unknown
}

const MAX = 1000
const buffer: AgentEvent[] = []
let seq = 0
let waiters: Array<() => void> = []
/** latest generation job list (gen:jobs) */
let genJobs: Array<{ id: string; projectId: string | null }> = []

/** things that wait for an answer (decisions, hand-offs), kept until the job moves on */
export interface OpenQuestion {
  key: string
  type: 'decision' | 'handoff'
  channel: string
  /** run / project / business the question belongs to */
  ref: string
  at: number
  payload: Record<string, unknown>
}
const open = new Map<string, OpenQuestion>()
export const openQuestions = (): OpenQuestion[] => [...open.values()]

function trackQuestions(channel: string, payload: unknown): void {
  if (!['apprec:event', 'footage:event', 'market:event'].includes(channel) || !payload || typeof payload !== 'object') return
  const p = payload as Record<string, unknown>
  const ref = String(p.runId ?? p.projectId ?? p.businessId ?? '')
  if (!ref) return
  const kind = p.kind
  if (kind === 'pari-decide' && p.auto !== true) {
    open.set(`decide:${channel}:${ref}`, { key: `decide:${channel}:${ref}`, type: 'decision', channel, ref, at: Date.now(), payload: p })
    return
  }
  if (kind === 'handoff') {
    open.set(`handoff:${ref}`, { key: `handoff:${ref}`, type: 'handoff', channel, ref, at: Date.now(), payload: p })
    return
  }
  // anything else from the same job means it moved on (an answer was given, or it ended)
  for (const k of [...open.keys()]) if (k.endsWith(`:${ref}`) && (kind !== 'log' || p.runId === undefined)) open.delete(k)
}

export function recordEvent(channel: string, payload: unknown): void {
  trackQuestions(channel, payload)
  if (channel === 'gen:jobs' && Array.isArray(payload)) genJobs = payload as typeof genJobs
  let safe: unknown = payload
  try {
    safe = JSON.parse(JSON.stringify(payload ?? null))
  } catch {
    safe = String(payload)
  }
  buffer.push({ seq: ++seq, at: Date.now(), channel, payload: safe })
  if (buffer.length > MAX) buffer.splice(0, buffer.length - MAX)
  const w = waiters
  waiters = []
  for (const f of w) f()
}

export const latestSeq = (): number => seq

export function getEvents(since = 0, limit = 200, channel?: string): { events: AgentEvent[]; latest: number; dropped: boolean } {
  const oldest = buffer[0]?.seq ?? seq + 1
  const events = buffer.filter((e) => e.seq > since && (!channel || e.channel === channel)).slice(0, limit)
  return { events, latest: seq, dropped: since > 0 && since + 1 < oldest }
}

/** the agent-facing version: boards and pictures stripped, at most `limit` (default 30), newest kept */
export function getEventsCompact(since = 0, limit = 30, channel?: string): { events: AgentEvent[]; latest: number; dropped: boolean; more?: number } {
  const r = getEvents(since, 1000, channel)
  const cut = r.events.length > limit ? r.events.slice(-limit) : r.events
  return { events: cut.map(slimEvent), latest: r.latest, dropped: r.dropped, ...(r.events.length > limit ? { more: r.events.length - limit } : {}) }
}

const idsOf = (p: unknown): string[] => {
  if (!p || typeof p !== 'object') return []
  const o = p as Record<string, unknown>
  return ['jobId', 'projectId', 'runId', 'businessId'].map((k) => o[k]).filter((v): v is string => typeof v === 'string')
}

/** does this event end a job (any of the app's long jobs)? */
export function isTerminal(e: AgentEvent): boolean {
  const p = e.payload as Record<string, unknown> | null
  if (!p || typeof p !== 'object') return false
  if (e.channel === 'gen:event') return p.stage === 'pipeline' && (p.status === 'failed' || p.status === 'cancelled' || p.status === 'done')
  if (e.channel === 'footage:event') return p.status === 'done' || p.status === 'failed' || p.status === 'cancelled'
  if (e.channel === 'market:event' || e.channel === 'apprec:event') return p.kind === 'done' || p.kind === 'failed' || p.kind === 'cancelled'
  return false
}

/** the events that name a job, newest last (verbose callers only; the rehearsal board is always stripped) */
export function eventsOfJob(jobId: string): AgentEvent[] {
  return buffer.filter((e) => idsOf(e.payload).includes(jobId))
}

/** an event without the heavy parts (the rehearsal board, pictures of the page) */
export function slimEvent(e: AgentEvent): AgentEvent {
  const p = e.payload
  if (!p || typeof p !== 'object' || Array.isArray(p)) return e
  const o = { ...(p as Record<string, unknown>) }
  if ('board' in o) o.board = '[omitted: use apprec_run / read_logs]'
  const pause = o.pause as Record<string, unknown> | null | undefined
  if (pause && typeof pause === 'object' && 'shot' in pause) o.pause = { ...pause, shot: '[picture omitted]' }
  const run = o.run as Record<string, unknown> | undefined
  if (run && typeof run === 'object' && 'rehearsal' in run) o.run = { ...run, rehearsal: '[omitted]' }
  return { ...e, payload: o }
}

export interface WaitResult extends JobSummary {
  done: boolean
  timedOut: boolean
  /** machine status: running | done | failed | cancelled | unknown */
  status: JobState
  bootId: string
  latest: number
  /** only with verbose:true */
  events?: AgentEvent[]
}

/**
 * Wait until a job ends. `jobId` may be a generation job id, a project id, an
 * app-recording/market run id, a business id or a footage project id.
 * The answer is compact; `verbose` adds the job's latest raw events (board stripped).
 * When the app restarted and nothing in memory names the job, the saved record decides.
 */
export async function waitForJob(jobId: string, timeoutS: number, opts: { verbose?: boolean } = {}): Promise<WaitResult> {
  const deadline = Date.now() + Math.max(1, Math.min(timeoutS, 55)) * 1000
  const mine = (e: AgentEvent) => idsOf(e.payload).includes(jobId)
  const genActive = () => genJobs.some((j) => j.id === jobId || j.projectId === jobId)
  const finished = () => {
    if (genActive()) return false
    const last = [...buffer].reverse().find(mine)
    if (!last) return false
    return isTerminal(last) || last.channel === 'gen:event'
  }
  let persisted: JobSummary | null = null
  let checkedPersisted = false
  for (;;) {
    if (finished()) break
    if (!checkedPersisted && !buffer.some(mine)) {
      checkedPersisted = true
      persisted = await summarizePersisted(jobId)
      // a record that has ended (or an interrupted run) answers at once
      if (persisted && persisted.state !== 'running') break
    }
    const left = deadline - Date.now()
    if (left <= 0) break
    await new Promise<void>((res) => {
      const t = setTimeout(res, Math.min(left, 2000))
      waiters.push(() => {
        clearTimeout(t)
        res()
      })
    })
  }
  const all = buffer.filter(mine)
  const base = { bootId: getBootId(), latest: seq }
  if (!all.length) {
    const rec = persisted ?? (await summarizePersisted(jobId))
    if (rec) {
      const done = rec.state !== 'running' && rec.state !== 'unknown'
      return { ...rec, done, timedOut: !done, status: rec.state, ...base }
    }
    return { state: 'unknown', status: 'unknown', done: false, timedOut: true, pause: null, message: `unknown job id "${jobId}": no news in this app session (app boot ${base.bootId}) and no saved record has that id. Check the id (start tools return job_id; apprec_state / list_projects list ids). If it was started before the app restarted it was not saved.`, ...base }
  }
  const done = finished()
  const sum = summarizeEvents(all, done)
  return { ...sum, done, timedOut: !done, status: sum.state, ...base, ...(opts.verbose ? { events: all.slice(done ? -50 : -6).map(slimEvent) } : {}) }
}

/** resolves at the next event, or after `ms` */
export function recordWaiter(ms: number): Promise<void> {
  return new Promise((res) => {
    const t = setTimeout(res, ms)
    waiters.push(() => {
      clearTimeout(t)
      res()
    })
  })
}

export const activeGenJobs = (): typeof genJobs => genJobs
