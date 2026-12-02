import { z } from 'zod'
import { getEvents, openQuestions, recordWaiter } from './events'
import { capText, eventLine, readAppLog, redact } from './logs'
import { invokeChannel } from './registry'
import type { AgentContext, AgentTool } from './types'

const call = (ctx: AgentContext, channel: string, ...args: unknown[]): Promise<any> => invokeChannel(channel, args, ctx.window())

const SOURCES = ['app', 'recording', 'project', 'footage', 'market'] as const

const stamp = (iso?: string): string => (iso ? iso.replace('T', ' ').slice(0, 19) : '')

/** the newest run id mentioned by events of this channel */
function latestRef(channel: string, key: 'runId' | 'projectId'): string | undefined {
  const evs = getEvents(0, 1000, channel).events
  for (let i = evs.length - 1; i >= 0; i--) {
    const v = (evs[i].payload as Record<string, unknown> | null)?.[key]
    if (typeof v === 'string') return v
  }
  return undefined
}

function jobEvents(channel: string, id: string, since: number): string[] {
  return getEvents(since, 1000, channel)
    .events.filter((e) => {
      const p = (e.payload ?? {}) as Record<string, unknown>
      return [p.runId, p.projectId, p.businessId, p.jobId].includes(id)
    })
    .map(eventLine)
}

async function recordingLog(ctx: AgentContext, id: string | undefined, since: number): Promise<{ title: string; lines: string[] }> {
  const state = await call(ctx, 'apprec:state')
  const runId = id ?? state.current?.runId ?? latestRef('apprec:event', 'runId') ?? state.runs?.[state.runs.length - 1]?.id
  if (!runId) return { title: 'recording: no run yet', lines: [] }
  const rec = (state.runs ?? []).find((r: { id: string }) => r.id === runId)
  const lines: string[] = []
  if (rec) {
    lines.push(`run ${rec.id}: ${rec.status}${rec.stage ? ` (stage: ${rec.stage})` : ''}, started ${stamp(rec.startedAt)}${rec.finishedAt ? `, finished ${stamp(rec.finishedAt)}` : ''}`)
    if (rec.error) lines.push(`ERROR: ${rec.error}`)
    if (rec.stoppedBy) lines.push(`stopped by: ${rec.stoppedBy}`)
    for (const n of rec.notes ?? []) lines.push(`note: ${n}`)
    for (const l of rec.leftOut ?? []) lines.push(`left out: ${JSON.stringify(l).slice(0, 300)}`)
    const board = rec.rehearsal ?? state.current?.rehearsal?.board
    for (const st of board?.steps ?? []) lines.push(`step ${st.n} [${st.status}] "${String(st.asked).slice(0, 120)}"${st.did ? ` → ${st.did}` : ''}`)
    for (const r of board?.report ?? []) lines.push(`report: ${r}`)
  }
  const live = state.current?.runId === runId ? state.current?.rehearsal?.pause : null
  if (live) lines.push(`PAUSED NOW (pauseId ${live.id}, step ${live.stepId}, ${live.status}): ${live.message} — ${Math.max(0, Math.round((live.deadline - Date.now()) / 1000))} s left`)
  lines.push('--- events ---', ...jobEvents('apprec:event', runId, since))
  return { title: `recording ${runId}`, lines }
}

async function projectLog(ctx: AgentContext, id: string | undefined): Promise<{ title: string; lines: string[] }> {
  const pid = id ?? latestRef('gen:event', 'projectId')
  if (!pid) return { title: 'project: none yet', lines: [] }
  const lines: string[] = []
  try {
    const st = await call(ctx, 'project:state', pid)
    for (const [stage, v] of Object.entries<{ status: string; error?: string }>(st.stages ?? {})) lines.push(`stage ${stage}: ${v.status}${v.error ? ` — ${v.error}` : ''}`)
    lines.push('--- activity ---')
    for (const e of st.events ?? []) lines.push(`${stamp(e.at)} ${e.text}`)
  } catch (err) {
    lines.push(`no saved state for ${pid}: ${(err as Error).message}`)
  }
  lines.push('--- events ---', ...jobEvents('gen:event', pid, 0))
  return { title: `project ${pid}`, lines }
}

async function footageLog(ctx: AgentContext, id: string | undefined, since: number): Promise<{ title: string; lines: string[] }> {
  const pid = id ?? latestRef('footage:event', 'projectId')
  if (!pid) return { title: 'footage: none yet', lines: [] }
  const lines: string[] = []
  try {
    const rep = await call(ctx, 'footage:pariReport', pid)
    if (rep) lines.push('editing agent report: ' + JSON.stringify(rep).slice(0, 4000))
  } catch {
    /* no report yet */
  }
  lines.push('--- events ---', ...jobEvents('footage:event', pid, since))
  return { title: `footage ${pid}`, lines }
}

async function marketLog(ctx: AgentContext, id: string | undefined, since: number): Promise<{ title: string; lines: string[] }> {
  const state = await call(ctx, 'market:state')
  const runId = id ?? state.current?.runId ?? latestRef('market:event', 'runId') ?? state.runs?.[state.runs.length - 1]?.id
  if (!runId) return { title: 'market: no run yet', lines: [] }
  const rec = (state.runs ?? []).find((r: { id: string }) => r.id === runId)
  const lines: string[] = []
  if (rec) {
    lines.push(`run ${rec.id}: ${rec.status}${rec.stage ? ` (stage: ${rec.stage})` : ''}, started ${stamp(rec.startedAt)}`)
    if (rec.error) lines.push(`ERROR: ${rec.error}`)
    for (const n of rec.notes ?? []) lines.push(`note: ${n}`)
    for (const n of rec.shortfalls ?? []) lines.push(`shortfall: ${n}`)
  }
  lines.push('--- events ---', ...jobEvents('market:event', runId, since), ...jobEvents('market:event', rec?.businessId ?? '', since).filter(() => false))
  return { title: `market ${runId}`, lines }
}

export function logTools(): AgentTool[] {
  return [
    {
      name: 'read_logs',
      description:
        'Read messages, errors and logs as text. source "app": the app\'s own log (engine output, crashes, and errors/warnings from the screen) — use level "error" to find what went wrong. "recording": a Record-an-app run (status, error, notes, every rehearsal step with what happened to it, the pause waiting for an answer, and the run\'s events) — id = run id, or the current/latest run if left out. "project": a video made with Create (stage states, activity log, events) — id = project id. "footage": a footage project (editing-agent report + events). "market": a Market run (status, notes, shortfalls, events). Use `since` = `latest` from your last read to get only new lines. Output is short text (about 30 KB at most); secrets such as API keys and tokens are hidden.',
      input: z.object({
        source: z.enum(SOURCES),
        id: z.string().optional().describe('run / project id; the current or latest one if left out'),
        since: z.number().optional().describe('only lines after this number (`latest` of a previous read)'),
        tail_lines: z.number().optional().describe('how many of the newest lines (default 200)'),
        level: z.enum(['error', 'warn', 'info', 'all']).optional().describe('app log only: the least serious level to show (default all)')
      }),
      safety: 'open',
      async run(a: { source: (typeof SOURCES)[number]; id?: string; since?: number; tail_lines?: number; level?: 'error' | 'warn' | 'info' | 'all' }, ctx) {
        const since = a.since ?? 0
        let title: string
        let lines: string[]
        let latest: number | undefined
        if (a.source === 'app') {
          const r = readAppLog({ since, level: a.level })
          title = 'app log'
          lines = r.lines
          latest = r.latest
        } else {
          const r = a.source === 'recording' ? await recordingLog(ctx, a.id, since) : a.source === 'project' ? await projectLog(ctx, a.id) : a.source === 'footage' ? await footageLog(ctx, a.id, since) : await marketLog(ctx, a.id, since)
          title = r.title
          lines = r.lines
          latest = getEvents(0, 1).latest
        }
        const { text, cut } = capText(lines.map(redact), a.tail_lines ?? 200)
        return redact(`${title}${cut ? ' (older lines cut)' : ''} — latest: ${latest}\n${text || '(nothing logged yet)'}`)
      }
    },
    {
      name: 'wait_for_attention',
      description:
        'Wait (up to timeout_s, max 55) until something in the app needs an answer, then return it: a Record-an-app step that is paused ("This step needs you"), a question the recording / editing / marketing agent asks (decisions), or a hand-off to the person. Each item says what failed, the pauseId or question, how long is left, and the exact tools to answer it. While an AI agent is around, a paused step waits 3 minutes instead of 90 seconds — but answer promptly. Returns {attention: []} when nothing needs you; call again.',
      input: z.object({ timeout_s: z.number().optional().describe('default 30, max 55') }),
      safety: 'open',
      async run(a: { timeout_s?: number }, ctx) {
        const end = Date.now() + Math.max(1, Math.min(a.timeout_s ?? 30, 55)) * 1000
        for (;;) {
          const items = await attentionNow(ctx)
          if (items.length || Date.now() >= end) return { attention: items, ...(items.length ? {} : { status: 'nothing needs an answer right now' }) }
          await recordWaiter(Math.min(1000, Math.max(100, end - Date.now())))
        }
      }
    }
  ]
}

/** everything that is waiting for an answer right now */
export async function attentionNow(ctx: AgentContext): Promise<unknown[]> {
  const items: unknown[] = []
  try {
    const st = await call(ctx, 'apprec:state')
    const pause = st.current?.rehearsal?.pause
    if (pause) {
      const left = Math.max(0, Math.round((pause.deadline - Date.now()) / 1000))
      const board = st.current.rehearsal.board
      const step = board?.steps?.find((s: { id: string }) => s.id === pause.stepId)
      const how: string[] = []
      if (pause.mode === 'pointing') how.push(`apprec_rehearsal_point(pauseId, fx, fy) — click on the picture of the page (fx, fy are 0–1 across and down)`)
      else if (pause.kind === 'confirm') how.push(`apprec_rehearsal_answer(pauseId, "approve") to let it do this, or "skip"`)
      else {
        how.push(`apprec_rehearsal_say(pauseId, text) — say what the step means in clearer words; it tries again with your hint`)
        how.push(`apprec_rehearsal_answer(pauseId, "skip") to leave the step out (or "doit" if the person will do it by hand, "continue" to carry on as it is)`)
        how.push(`apprec_rehearsal_point(pauseId, fx, fy) to point at the right place (0–1)`)
        how.push(`apprec_rehearsal_edit(stepId) then apprec_reopen(runId, stepId) to rewrite the step and run it again`)
      }
      how.push(`apprec_rehearsal_touch(pauseId) if you need more time (starts the clock again)`)
      items.push({
        type: 'paused_step',
        runId: st.current.runId,
        pauseId: pause.id,
        stepId: pause.stepId,
        step: step ? `step ${step.n}: "${step.asked}"` : undefined,
        problem: pause.message,
        status: pause.status,
        mode: pause.mode,
        kind: pause.kind,
        secondsLeft: left,
        ifNobodyAnswers: 'the step is skipped and the recording carries on',
        answerWith: how
      })
    }
  } catch {
    /* no recording tool yet */
  }
  const now = Date.now()
  for (const q of openQuestions()) {
    if (q.type === 'decision') {
      const tool = q.channel === 'apprec:event' ? 'apprec_decide' : q.channel === 'footage:event' ? 'footage_decide' : 'market_decide'
      items.push({ type: 'decision', ref: q.ref, channel: q.channel, askedSecondsAgo: Math.round((now - q.at) / 1000), requests: q.payload.requests, answerWith: [`${tool}(answers) — one answer per request, or null to cancel`] })
    } else {
      items.push({ type: 'handoff', ref: q.ref, reason: q.payload.reason, message: q.payload.message, answerWith: ['the person finishes it by hand, then apprec_handoff_done; or apprec_cancel to stop the recording'] })
    }
  }
  return items
}
