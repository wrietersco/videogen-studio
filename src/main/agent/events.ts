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

/**
 * Wait until a job ends. `jobId` may be a generation job id, a project id, an
 * app-recording/market run id, a business id or a footage project id.
 */
export async function waitForJob(jobId: string, timeoutS: number): Promise<{ done: boolean; timedOut: boolean; status: string; events: AgentEvent[]; latest: number }> {
  const deadline = Date.now() + Math.max(1, Math.min(timeoutS, 55)) * 1000
  const mine = (e: AgentEvent) => idsOf(e.payload).includes(jobId)
  const genActive = () => genJobs.some((j) => j.id === jobId || j.projectId === jobId)
  const finished = () => {
    if (genActive()) return false
    const last = [...buffer].reverse().find(mine)
    if (!last) return false
    return isTerminal(last) || last.channel === 'gen:event'
  }
  for (;;) {
    if (finished()) break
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
  const done = finished()
  const all = buffer.filter(mine)
  const events = all.slice(done ? -50 : -6)
  return { done, timedOut: !done, status: describeProgress(all, done), events, latest: seq }
}

/** one plain sentence on where a job is, so an agent can tell "still working" from "stuck" */
function describeProgress(evs: AgentEvent[], done: boolean): string {
  const last = evs[evs.length - 1]
  if (!last) return done ? 'finished' : 'no news about this job yet (it may not have started, or the id is wrong)'
  const p = (last.payload ?? {}) as Record<string, unknown>
  const where = [p.stage ?? p.kind ?? p.job, p.status, typeof p.pct === 'number' ? `${Math.round(p.pct)}%` : '', p.message ?? p.phase ?? ''].filter((x) => x !== '' && x != null).join(' ')
  const ago = Math.round((Date.now() - last.at) / 1000)
  return done ? `finished (last: ${where})` : `still working — last news ${ago}s ago: ${where}. Long videos take several minutes; keep calling wait_for_job.`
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
