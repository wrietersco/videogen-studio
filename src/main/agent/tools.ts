import { z } from 'zod'
import { CHANNELS, type ChannelSpec } from './catalog'
import { getEventsCompact, waitForJob } from './events'
import { apprecTools } from './appTools'
import { hasChannel, invokeChannel } from './registry'
import { uiTools } from './uiTools'
import { shortcutTools } from './shortcuts'
import { logTools } from './logTools'
import type { AgentContext, AgentTool } from './types'

/** one file/folder-picker override at a time (a picker answers with the paths the agent gave) */
let pickLock: Promise<unknown> = Promise.resolve()

async function withPickedPaths<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const { dialog } = await import('electron')
    const openOrig = dialog.showOpenDialog
    const saveOrig = dialog.showSaveDialog
    const restore = (): void => {
      dialog.showOpenDialog = openOrig
      dialog.showSaveDialog = saveOrig
    }
    // one-shot: the first dialog the handler opens is answered with the agent's paths
    dialog.showOpenDialog = (async () => {
      restore()
      return { canceled: false, filePaths: paths }
    }) as typeof dialog.showOpenDialog
    dialog.showSaveDialog = (async () => {
      restore()
      return { canceled: false, filePath: paths[0] }
    }) as typeof dialog.showSaveDialog
    try {
      return await fn()
    } finally {
      restore()
    }
  }
  const next = pickLock.then(run, run)
  pickLock = next.catch(() => undefined)
  return next
}

/** big pictures and runaway text are replaced so a tool answer stays readable */
export function sanitize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > 2000) return `[${value.slice(5, value.indexOf(';'))} data omitted, ${value.length} characters]`
    return value.length > 200_000 ? `${value.slice(0, 200_000)}… [cut: ${value.length} characters]` : value
  }
  if (depth > 40 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1))
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, sanitize(v, depth + 1)]))
}

function channelTool(c: ChannelSpec): AgentTool {
  const keys = Object.keys(c.shape)
  const input = z.object(c.pick ? { ...c.shape, paths: z.array(z.string()).min(1).describe(`the ${c.pick.what} to use, as full paths on this computer`) } : c.shape)
  return {
    name: c.name,
    description: c.description,
    input,
    safety: c.safety,
    async run(args: Record<string, unknown>, ctx: AgentContext) {
      if (c.safety === 'confirm') {
        const allowed = await ctx.confirm(c.ask?.(args) ?? `An AI agent wants to run "${c.name}".`)
        if (!allowed) return { ok: false, denied: true, message: 'The person chose Deny. Nothing was changed.' }
      }
      const positional = keys.map((k) => args[k])
      while (positional.length && positional[positional.length - 1] === undefined) positional.pop()
      const call = () => invokeChannel(c.channel, positional, ctx.window())
      const out = c.pick ? await withPickedPaths((args.paths as string[]).slice(0, c.pick.max ?? 50), call) : await call()
      return out === undefined ? { ok: true } : out
    }
  }
}

const eventTools = (): AgentTool[] => [
  {
    name: 'get_events',
    description:
      'What the app has announced lately (progress of videos, recordings, edits, workspace changes, usage). Pass `since` = the `latest` number from your previous call (0 the first time) to get only new ones. Channels: gen:event, gen:jobs, footage:event, apprec:event, apprec:mapEvent, market:event, usage:entry, usage:run, workspace:changed, output:changed, account:changed, update:progress. Newest `limit` (default 30) events are returned, with big parts (rehearsal boards, page pictures) left out; `more` says how many older ones were not shown. Prefer wait_for_job / apprec_run / read_logs for following one job. The app keeps the last 1000.',
    input: z.object({ since: z.number().optional().describe('only events after this number'), limit: z.number().optional().describe('at most this many, newest (default 30)'), channel: z.string().optional().describe('only this channel'), verbose: z.boolean().optional().describe('true = default limit 200 instead of 30') }),
    safety: 'open',
    async run(a: { since?: number; limit?: number; channel?: string; verbose?: boolean }) {
      return getEventsCompact(a.since ?? 0, a.limit ?? (a.verbose ? 200 : 30), a.channel)
    }
  },
  {
    name: 'wait_for_job',
    description:
      'Wait until a long job ends, or until timeout_s seconds pass (max 55; just call it again). job_id can be a video job id or project id, an app-recording run id, a business id or run id from Market, or a footage project id. Returns a SMALL object: {done, timedOut, status (running|done|failed|cancelled|unknown), stage, pct, pause: {id, step, question, autoSkipInSec} | null, error, video, steps? (per-step results when done), blocked?, bootId, message (one sentence)}. If pause is set the rehearsal is waiting for YOU: apprec_rehearsal_say / _point / _answer / _skip. After the app restarts the saved record answers (an interrupted run comes back at once as failed, restarted:true); an id with no record is "unknown". Raw events only with verbose:true (the rehearsal board is never included: use apprec_run).',
    input: z.object({ job_id: z.string(), timeout_s: z.number().optional().describe('default 45'), verbose: z.boolean().optional().describe('also return the job\'s latest raw events') }),
    safety: 'open',
    async run(a: { job_id: string; timeout_s?: number; verbose?: boolean }) {
      return waitForJob(a.job_id, a.timeout_s ?? 45, { verbose: a.verbose })
    }
  }
]

/** every tool an agent can use right now (human-only channels are never included) */
export function buildTools(): AgentTool[] {
  // shortcuts first, then the live screen, then job following, then one tool per app action
  const tools = [...shortcutTools(), ...uiTools().filter((t) => t.safety !== 'human_only'), ...eventTools(), ...logTools(), ...apprecTools(), ...CHANNELS.filter((c) => c.safety !== 'human_only' && hasChannel(c.channel)).map(channelTool)]
  const seen = new Set<string>()
  return tools.filter((t) => (seen.has(t.name) ? false : (seen.add(t.name), true)))
}
