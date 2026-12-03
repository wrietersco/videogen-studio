import { getBootId, readRun } from './engineApi'
import { invokeChannel } from './registry'
import type { AgentEvent } from './events'

/**
 * What an agent is told about a job: a small object (under ~2 KB), never the rehearsal board or raw events
 * unless it asks with verbose:true. Built from the live events, or (when the app restarted and the ring is
 * empty) from the saved record.
 */

export type JobState = 'running' | 'done' | 'failed' | 'cancelled' | 'unknown'

export interface PauseInfo {
  id: string
  step: string
  question: string
  autoSkipInSec: number
  candidates?: unknown[]
}

export interface StepOutcome {
  n: number
  asked: string
  result: string
  did?: string
}

export interface JobSummary {
  state: JobState
  stage?: string
  pct?: number
  pause: PauseInfo | null
  error?: string
  video?: string
  steps?: StepOutcome[]
  blocked?: unknown[]
  /** true when the app was restarted after this job started (it can not still be running) */
  restarted?: boolean
  cancelReason?: string
  message: string
}

const clip = (s: unknown, n: number): string => {
  const t = String(s ?? '')
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

const STEP_RESULT: Record<string, string> = { done: 'ok', unsure: 'unverified', skipped: 'skipped', failed: 'failed', pending: 'pending', running: 'running' }

/** per-step outcomes from a run record: the engine's `steps` list, else the rehearsal board's */
export function stepOutcomes(rec: Record<string, any> | null | undefined, max = 15): StepOutcome[] | undefined {
  const list: any[] | undefined = Array.isArray(rec?.steps) ? rec!.steps : Array.isArray(rec?.rehearsal?.steps) ? rec!.rehearsal.steps : undefined
  if (!list?.length) return undefined
  return list.slice(0, max).map((s) => ({
    n: Number(s.n ?? 0),
    asked: clip(s.asked, 80),
    result: String(s.result ?? STEP_RESULT[s.status] ?? s.status ?? ''),
    ...(s.did ? { did: clip(s.did, 100) } : {})
  }))
}

/** a one-line-ish summary of a run record (apprec_run, apprec_state lists, wait_for_job when done) */
export function runSummary(rec: Record<string, any>, extra: { pause?: PauseInfo | null } = {}): Record<string, unknown> {
  const steps = stepOutcomes(rec)
  return {
    id: rec.id,
    appId: rec.appId,
    status: rec.status,
    stage: rec.stage,
    startedAt: rec.startedAt,
    finishedAt: rec.finishedAt,
    durationSec: rec.durationSec,
    error: rec.error ? clip(rec.error, 400) : undefined,
    video: rec.video,
    cancelReason: rec.cancelReason,
    pause: extra.pause ?? null,
    notes: Array.isArray(rec.notes) && rec.notes.length ? rec.notes.slice(0, 5).map((n: unknown) => clip(n, 160)) : undefined,
    steps,
    blocked: Array.isArray(rec.blocked) && rec.blocked.length ? rec.blocked.slice(0, 5) : undefined,
    bootId: rec.bootId
  }
}

/** a run as one line, for lists */
export const runLine = (r: Record<string, any>): string =>
  `${r.id} ${r.status}${r.stage ? `@${r.stage}` : ''} app=${r.appId}${r.error ? ` error="${clip(r.error, 90)}"` : ''}${r.video ? ' video=yes' : ''}`

function pauseFrom(evs: AgentEvent[], now: number): PauseInfo | null {
  let pause: any = null
  let board: any = null
  for (const e of evs) {
    const p = (e.payload ?? {}) as Record<string, any>
    if (p.kind === 'rehearsal-pause') pause = p.pause
    else if (p.kind === 'rehearsal' && p.board) board = p.board
    else if (p.kind === 'phase' || p.kind === 'done' || p.kind === 'failed' || p.kind === 'cancelled') pause = null
  }
  return pause ? pauseInfoFrom(pause, board, now) : null
}

/** a raw rehearsal pause (+ the board it belongs to) as the compact thing an agent reads */
export function pauseInfoFrom(pause: any, board: any, now = Date.now()): PauseInfo | null {
  if (!pause) return null
  const left = Math.round((Number(pause.deadline) - now) / 1000)
  if (left < -5) return null
  const step = board?.steps?.find((s: any) => s.id === pause.stepId)
  const cand = pause.candidates ?? pause.elements ?? pause.headings
  return {
    id: String(pause.id),
    step: step ? `step ${step.n} "${clip(step.asked, 100)}"` : String(pause.stepId),
    question: clip(pause.message, 300),
    autoSkipInSec: Math.max(0, left),
    ...(Array.isArray(cand) && cand.length ? { candidates: cand.slice(0, 8) } : {})
  }
}

/** the sentence an agent reads first */
export function pauseSentence(p: PauseInfo): string {
  return `PAUSED on ${p.step}: ${p.question} — answer with apprec_rehearsal_say / apprec_rehearsal_point / apprec_rehearsal_answer, or apprec_rehearsal_skip(pause_id "${p.id}"); auto-skips in ${p.autoSkipInSec}s.`
}

/** from the job's live events */
export function summarizeEvents(evs: AgentEvent[], done: boolean, now = Date.now()): JobSummary {
  const last = evs[evs.length - 1]
  if (!last) return { state: done ? 'done' : 'unknown', pause: null, message: done ? 'finished' : 'no news about this job yet' }
  let stage: string | undefined
  let pct: number | undefined
  let terminal: Record<string, any> | undefined
  let state: JobState = 'running'
  for (const e of evs) {
    const p = (e.payload ?? {}) as Record<string, any>
    if (typeof p.stage === 'string') stage = p.stage
    if (typeof p.pct === 'number') pct = Math.round(p.pct)
    if (e.channel === 'apprec:event' || e.channel === 'market:event') {
      if (p.kind === 'done' || p.kind === 'failed' || p.kind === 'cancelled') {
        state = p.kind
        terminal = p.run
      }
    } else if (e.channel === 'footage:event' || e.channel === 'gen:event') {
      if (p.status === 'done' || p.status === 'failed' || p.status === 'cancelled') {
        if (e.channel === 'footage:event' || p.stage === 'pipeline') state = p.status
      }
      if (p.error && !terminal) terminal = { error: p.error }
    }
  }
  if (done && state === 'running') state = 'done'
  const pause = state === 'running' ? pauseFrom(evs, now) : null
  const lp = (last.payload ?? {}) as Record<string, any>
  const where = [lp.stage ?? lp.kind ?? lp.job, lp.status, lp.message ?? lp.phase ?? ''].filter((x) => x !== '' && x != null).join(' ')
  const ago = Math.round((now - last.at) / 1000)
  const message = pause ? pauseSentence(pause) : done ? `${state}${terminal?.error ? `: ${clip(terminal.error, 200)}` : ''}` : `still working — last news ${ago}s ago: ${clip(where, 160)}. Long videos take several minutes; keep calling wait_for_job.`
  return {
    state,
    stage: stage ?? terminal?.stage,
    pct,
    pause,
    error: terminal?.error ? clip(terminal.error, 400) : undefined,
    video: terminal?.video,
    steps: done ? stepOutcomes(terminal) : undefined,
    blocked: done && Array.isArray(terminal?.blocked) && terminal.blocked.length ? terminal.blocked.slice(0, 5) : undefined,
    cancelReason: terminal?.cancelReason,
    message
  }
}

const safe = async (channel: string, args: unknown[] = []): Promise<any> => {
  try {
    return await invokeChannel(channel, args, null)
  } catch {
    return null
  }
}

export const INTERRUPTED = 'The app was closed during this run (it restarted before the job finished), so it did not complete. Start it again; with record_app pass reuse:true to skip re-recording when the earlier stages finished.'

/** the saved record of a job whose events are gone (the app restarted); null = no such id */
export async function summarizePersisted(id: string): Promise<JobSummary | null> {
  // Record an app run
  const run = await readRun(id)
  if (run) {
    const st = run.status as string
    if (st === 'running') {
      const cur = await safe('apprec:state')
      if (cur?.current?.runId === id) return { state: 'running', stage: run.stage, pause: null, message: 'running (no events since the app started; check apprec_run)' }
      return { state: 'failed', stage: run.stage, pause: null, error: INTERRUPTED, restarted: true, steps: stepOutcomes(run), message: `the app restarted since this job started: ${INTERRUPTED}` }
    }
    const bootNote = run.bootId && run.bootId !== getBootId() ? ' (finished before the app restarted)' : ''
    return {
      state: st === 'done' || st === 'failed' || st === 'cancelled' ? st : 'unknown',
      stage: run.stage,
      pause: null,
      error: run.error ? clip(run.error, 400) : undefined,
      video: run.video,
      steps: stepOutcomes(run),
      blocked: Array.isArray(run.blocked) && run.blocked.length ? run.blocked.slice(0, 5) : undefined,
      cancelReason: run.cancelReason,
      message: `${st}${run.finishedAt ? ` at ${run.finishedAt}` : ''}${bootNote}${run.error ? `: ${clip(run.error, 200)}` : ''}`
    }
  }
  // Market run / business
  const mk = await safe('market:state')
  const mrun = (mk?.runs ?? []).find((r: any) => r.id === id)
  if (mrun) {
    if (mrun.status === 'running' && mk?.current?.runId !== id) return { state: 'failed', stage: mrun.stage, pause: null, error: INTERRUPTED, restarted: true, message: `the app restarted since this job started: ${INTERRUPTED}` }
    const st = mrun.status as string
    return { state: st === 'done' || st === 'failed' || st === 'cancelled' ? st : 'running', stage: mrun.stage, pause: null, error: mrun.error ? clip(mrun.error, 400) : undefined, video: mrun.video, message: `${st}${mrun.error ? `: ${clip(mrun.error, 200)}` : ''}` }
  }
  // a video made with Create
  const projects = await safe('projects:list')
  const proj = Array.isArray(projects) ? projects.find((p: any) => p.id === id) : null
  if (proj) {
    const jobs = await safe('gen:jobs')
    const live = Array.isArray(jobs) && jobs.some((j: any) => j.id === id || j.projectId === id)
    const file = Array.isArray(proj.renders) && proj.renders.length ? proj.renders[proj.renders.length - 1]?.file : undefined
    if (live) return { state: 'running', pause: null, message: 'running' }
    const failed = proj.status === 'failed'
    return { state: failed ? 'failed' : file || proj.status === 'done' ? 'done' : 'failed', pause: null, video: file, error: failed ? 'The video failed (see read_logs source "project").' : !file && proj.status !== 'done' ? INTERRUPTED : undefined, restarted: !file && proj.status !== 'done' && !failed, message: `video project is ${proj.status ?? 'saved'}${file ? ' with a finished file' : ''}` }
  }
  // footage project
  const fp = await safe('footage:get', [id])
  if (fp && typeof fp === 'object') return { state: 'done', pause: null, message: 'footage project exists; use footage_get for its edits (no live job for it in this app session)' }
  return null
}
