import { z } from 'zod'
import { appInputSchema, checksSwitchedOff, diffApp, mergeApp } from './appSchema'
import { pauseInfoFrom, runLine, runSummary } from './jobStatus'
import { preflightRun, parseStepsPreview } from './engineApi'
import { getEvents, latestSeq } from './events'
import { invokeChannel } from './registry'
import type { AgentContext, AgentTool } from './types'

const call = (ctx: AgentContext, channel: string, ...args: unknown[]): Promise<any> => invokeChannel(channel, args, ctx.window())

const ALTERNATIVE = 'For a page that needs a read-style POST (a compare or search API) while readOnly is on, add the URL part to checks.allowPost instead: that needs no approval. Otherwise ask the person to change the check in the app.'

export type SaveResult =
  | { ok: true; app: Record<string, any>; changed: string[]; ignored: string[]; created: boolean }
  | { ok: false; error?: string; denied?: boolean; fields?: string[]; alternative?: string; message?: string }

/** the slim, agent-readable form of a saved app (no pictures or blobs) */
export function slimApp(a: Record<string, any>, full = false): Record<string, any> {
  const base: Record<string, any> = {
    id: a.id,
    name: a.name,
    url: a.url,
    mode: a.mode,
    depth: a.depth,
    signIn: a.signIn,
    browser: a.browser,
    checks: a.checks,
    targetSec: a.targetSec,
    updatedAt: a.updatedAt,
    lastRunAt: a.lastRunAt,
    hasPlan: a.hasPlan,
    workspaceId: a.workspaceId
  }
  if (!full) return Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined))
  const rest: Record<string, any> = { ...a }
  delete rest.styleImages
  delete rest.styleVideo
  if (rest.document?.text) rest.document = { name: rest.document.name, text: String(rest.document.text).slice(0, 300) + '…' }
  return rest
}

/**
 * Save an app the way agents should: merge into the saved one (replace:true overwrites), and switching
 * any guardrail OFF needs the person's Allow in the app. Returns what changed and what the engine ignored.
 */
export async function saveAppForAgent(ctx: AgentContext, patch: Record<string, any>, opts: { replace?: boolean; existingId?: string } = {}): Promise<SaveResult> {
  const id = (patch.id as string | undefined) ?? opts.existingId
  const state = await call(ctx, 'apprec:state')
  const existing: Record<string, any> | null = id ? ((state?.apps ?? []).find((a: { id: string }) => a.id === id) ?? null) : null
  if (id && !existing && patch.id) return { ok: false, error: `No saved app with id "${id}". Leave id out to create a new one (apprec_state lists the saved apps).` }
  const merged = mergeApp(existing, { ...patch, ...(id ? { id } : {}) }, opts.replace === true)
  const off = checksSwitchedOff(existing, merged)
  if (off.length) {
    const allowed = await ctx.confirm(`An AI agent wants to turn OFF the safety check${off.length > 1 ? 's' : ''} ${off.map((f) => f.replace('checks.', '')).join(', ')} for the saved app "${merged.name ?? existing?.name ?? 'new app'}". Allow it?`)
    if (!allowed) return { ok: false, denied: true, fields: off, message: 'The person chose Deny. Nothing was saved.', alternative: ALTERNATIVE }
  }
  const saved = await call(ctx, 'apprec:save', merged)
  if (!saved?.ok) return saved
  const app = saved.app as Record<string, any>
  const sent = Object.keys(patch).filter((k) => k !== 'id')
  const ignored: string[] = []
  for (const k of sent) {
    if (k === 'checks' && patch.checks && typeof patch.checks === 'object') {
      for (const ck of Object.keys(patch.checks)) if (!(ck in (app.checks ?? {}))) ignored.push(`checks.${ck}`)
    } else if (!(k in app) || app[k] === undefined) ignored.push(k)
  }
  return { ok: true, app, changed: diffApp(existing, app), ignored, created: !existing }
}

/** wait (a few seconds at most) for an event that names the job that just started */
export async function firstEvent(since: number, match: (channel: string, p: Record<string, unknown>) => string | null, waitMs = 6000): Promise<string | null> {
  const end = Date.now() + waitMs
  for (;;) {
    for (const e of getEvents(since, 500).events) {
      const id = match(e.channel, (e.payload ?? {}) as Record<string, unknown>)
      if (id) return id
    }
    if (Date.now() > end) return null
    await new Promise((r) => setTimeout(r, 200))
  }
}

/** start a run of a saved app: preflight first (fail fast), then the same answer shape for every entry point */
export async function startRecording(ctx: AgentContext, appId: string, opts: { reuse?: boolean; watch?: boolean }): Promise<Record<string, any>> {
  const state = await call(ctx, 'apprec:state')
  const app = (state?.apps ?? []).find((x: { id: string }) => x.id === appId)
  if (!app) return { ok: false, error: `No saved app with id "${appId}". apprec_state lists them.` }
  const pf = await preflightRun(app)
  if (!('unavailable' in pf) && pf.ready === false) return { ok: false, stage: 'preflight', ready: false, needs: pf.needs, reason: pf.reason, fix: pf.fix, message: 'Nothing was started: a provider the run needs is not ready. Fix it (or change the setting), then call again.' }
  const since = latestSeq()
  const r = await call(ctx, 'apprec:start', appId, { reuse: opts.reuse === true, watch: opts.watch === true })
  if (r?.ok === false) return r
  const run = await firstEvent(since, (c, p) => (c === 'apprec:event' && p.kind === 'started' && typeof p.runId === 'string' ? p.runId : null))
  return { ok: true, job_id: run, run_id: run, app_id: appId, preflight: 'unavailable' in pf ? 'not checked' : 'ready', next: 'wait_for_job(job_id) until done; on a pause use apprec_rehearsal_say / apprec_rehearsal_skip; then apprec_run(run_id) for the video file.' }
}

/** how the engine will read the app's step lines, without starting anything */
export async function dryParse(ctx: AgentContext, a: { app_id?: string; app?: Record<string, any> }): Promise<Record<string, any>> {
  const state = await call(ctx, 'apprec:state')
  const id = (a.app?.id as string | undefined) ?? a.app_id
  const existing = id ? ((state?.apps ?? []).find((x: { id: string }) => x.id === id) ?? null) : null
  if (id && !existing) return { ok: false, error: `No saved app with id "${id}".` }
  const preview = await parseStepsPreview(mergeApp(existing, { ...(a.app ?? {}) }))
  return { ok: true, dry_parse: true, app_id: id ?? null, preview, ...('unavailable' in preview ? { note: 'This version of the app cannot preview how steps are read yet. Put page actions in `steps` (one per item) and keep narration in `narration`.' } : {}) }
}

const pauseOf = (st: any, runId: string) => (st?.current?.runId === runId && st.current.rehearsal?.pause ? pauseInfoFrom(st.current.rehearsal.pause, st.current.rehearsal.board) : null)

export function apprecTools(): AgentTool[] {
  return [
    {
      name: 'apprec_state',
      description:
        'Saved apps and runs of "Record an app", small by default. No arguments: summary = the apps (id, name, url, checks… no pictures) and the last 10 runs as one line each, plus the current run. app_id: that one app in full and its runs. run_id: that run (same as apprec_run). limit: how many runs (default 10). summary:false: everything (large, board stripped). For a run\'s video file and error use apprec_run.',
      input: z.object({
        app_id: z.string().optional().describe('only this saved app (full) and its runs'),
        run_id: z.string().optional().describe('only this run, summarised'),
        limit: z.number().optional().describe('how many runs to list (default 10)'),
        summary: z.boolean().optional().describe('default true. false = the whole state (large)')
      }),
      safety: 'open',
      async run(a: { app_id?: string; run_id?: string; limit?: number; summary?: boolean }, ctx) {
        const st = await call(ctx, 'apprec:state')
        if (a.run_id) {
          const rec = (st.runs ?? []).find((r: { id: string }) => r.id === a.run_id)
          return rec ? runSummary(rec, { pause: pauseOf(st, a.run_id) }) : { ok: false, error: `No run "${a.run_id}". apprec_state lists run ids.` }
        }
        const current = st.current ? { runId: st.current.runId, appId: st.current.appId, phase: st.current.rehearsal?.phase, pause: pauseOf(st, st.current.runId) } : null
        const limit = Math.max(1, a.limit ?? 10)
        const runs = ([...(st.runs ?? [])] as Array<Record<string, any>>).filter((r) => !a.app_id || r.appId === a.app_id).sort((x, y) => String(y.startedAt).localeCompare(String(x.startedAt)))
        if (a.summary === false) {
          const cur = st.current ? { ...st.current, ...(st.current.rehearsal ? { rehearsal: { ...st.current.rehearsal, board: st.current.rehearsal.board ? '[omitted: apprec_run / read_logs]' : null } } : {}) } : null
          return { apps: (st.apps ?? []).map((x: any) => slimApp(x, true)), runs: runs.slice(0, limit).map((r) => runSummary(r)), current: cur, ai: st.ai, youtube: st.youtube }
        }
        const apps = ((st.apps ?? []) as Array<Record<string, any>>).filter((x) => !a.app_id || x.id === a.app_id)
        return {
          apps: apps.map((x) => slimApp(x, !!a.app_id)),
          runs: runs.slice(0, limit).map(runLine),
          moreRuns: Math.max(0, runs.length - limit),
          current,
          next: 'apprec_run({run_id}) for one run (status, error, video, steps); apprec_state({app_id}) for one app in full.'
        }
      }
    },
    {
      name: 'apprec_run',
      description: 'One Record-an-app run in about 1 KB: status, stage, error, video file path, duration, notes, per-step outcomes (steps: n, asked, result ok|unverified|skipped|failed), blocked requests, why it was cancelled, and the pause waiting for an answer. Works after the app restarted.',
      input: z.object({ run_id: z.string() }),
      safety: 'open',
      async run(a: { run_id: string }, ctx) {
        const st = await call(ctx, 'apprec:state')
        const rec = (st.runs ?? []).find((r: { id: string }) => r.id === a.run_id)
        if (!rec) return { ok: false, error: `No run "${a.run_id}". apprec_state lists run ids.` }
        return runSummary(rec, { pause: pauseOf(st, a.run_id) })
      }
    },
    {
      name: 'apprec_save',
      description:
        'Create or update a saved app (a flow to record). Fields are typed and described below; an unknown field is refused with a "did you mean". By DEFAULT this MERGES into the saved app (only the fields you send change; checks merge key by key), so a partial save never wipes `context`; pass replace:true to overwrite the whole app. Returns {app, changed:[…], ignored:[…]} (ignored = fields sent that the app did not keep). Switching any guardrail (checks.stayOnSites/readOnly/noDelete/noSpend/noSettings) OFF makes the person click Allow in the app; if they Deny you get {denied, fields, alternative}: use checks.allowPost for read-style POSTs instead. Put page actions in `steps`, what to say in `narration`, how it sounds in `voiceDirection`.',
      input: z.object({ app: appInputSchema.describe('the saved app; for an existing one give app.id (or app_id) and only the fields to change'), app_id: z.string().optional().describe('id of the saved app to update (same as app.id)'), replace: z.boolean().optional().describe('true = overwrite the whole app with `app` instead of merging') }),
      safety: 'open',
      async run(a: { app: Record<string, any>; app_id?: string; replace?: boolean }, ctx) {
        return saveAppForAgent(ctx, a.app, { replace: a.replace, existingId: a.app_id })
      }
    },
    {
      name: 'apprec_start',
      description: 'Start recording a saved app (same as record_app with app_id, and the same answer: {ok, job_id, run_id, app_id}). opts {reuse?, watch?}: reuse = skip exploring/recording again and reuse the last saved route (use it after a run failed at a late stage such as "script"); watch = check the steps in a rehearsal first. Checks the providers first and refuses at once (ready:false) when one is not ready. Follow with wait_for_job(job_id).',
      input: z.object({ id: z.string().describe('id of the saved app'), opts: z.object({ reuse: z.boolean().optional(), watch: z.boolean().optional() }).optional() }),
      safety: 'open',
      async run(a: { id: string; opts?: { reuse?: boolean; watch?: boolean } }, ctx) {
        return startRecording(ctx, a.id, a.opts ?? {})
      }
    },
    {
      name: 'apprec_rehearsal_skip',
      description: 'Skip the step a rehearsal is paused on (the video carries on without it; the skipped step is listed in the run\'s steps). pause_id comes from wait_for_job / wait_for_attention. If nobody answers a pause the step is skipped anyway after its countdown.',
      input: z.object({ pause_id: z.string() }),
      safety: 'open',
      async run(a: { pause_id: string }, ctx) {
        const r = await call(ctx, 'apprec:rehearsalAnswer', a.pause_id, 'skip')
        return r === true ? { ok: true, message: 'The step was skipped; the rehearsal carries on. Call wait_for_job to follow it.' } : { ok: false, error: 'No such pause (it may have been answered, timed out, or belong to another step). wait_for_attention shows the current one.' }
      }
    }
  ]
}
