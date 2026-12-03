import { z } from 'zod'
import { MEDIA_MODELS } from '../../shared/pricing'
import { latestSeq } from './events'
import { APP_SHAPE, appInputSchema } from './appSchema'
import { dryParse, firstEvent, saveAppForAgent, startRecording } from './appTools'
import { invokeChannel } from './registry'
import type { AgentContext, AgentTool } from './types'

/**
 * Outcome tools: one call does what takes several screens. Each starts the work and returns a job id;
 * `wait_for_job` follows it. They go through the same handlers as the screen, so plans, credits and the
 * money guard apply exactly as for a person.
 */

const PLATFORMS = ['tiktok', 'youtube', 'youtube-shorts', 'instagram-reels', 'instagram-feed', 'facebook-feed', 'square'] as const
const STYLES = ['social', 'explainer', 'motion3d', 'cinematic', 'documentary', 'flat2d'] as const
const QUALITIES = ['draft', 'standard', 'delivery'] as const

const call = (ctx: AgentContext, channel: string, ...args: unknown[]): Promise<any> => invokeChannel(channel, args, ctx.window())

const trimVideo = (p: any) => ({
  id: p.id,
  title: p.title,
  status: p.status,
  updatedAt: p.updatedAt,
  platform: p.platform,
  workspaceId: p.workspaceId,
  file: Array.isArray(p.renders) && p.renders.length ? (p.renders[p.renders.length - 1] as { file?: string }).file : undefined
})

export function shortcutTools(): AgentTool[] {
  return [
    {
      name: 'create_video',
      description:
        'Make a video from an idea (the Create tab). Returns {job_id, project_id} at once; follow with wait_for_job(job_id) (repeat while it says still working: a video takes 3–10 minutes), then get_video(project_id), which gives the file path. duration_sec is only a hint — the app may pick another length. Set free:true to use the free programmatic engine (no AI calls, no cost); otherwise it uses the person\'s plan or keys with the same credit and money checks as the screen.',
      input: z.object({
        prompt: z.string().describe('what the video is about — facts, names and wording to keep'),
        platform: z.enum(PLATFORMS).optional().describe('where it will be posted (decides shape and length)'),
        style: z.enum(STYLES).optional(),
        duration_sec: z.number().optional().describe('target length in seconds'),
        quality: z.enum(QUALITIES).optional().describe('draft is quickest'),
        free: z.boolean().optional().describe('true = free programmatic engine, no AI cost'),
        brand_kit_id: z.string().optional().describe('id from brand_list')
      }),
      safety: 'open',
      async run(a, ctx) {
        const before = new Set<string>(((await call(ctx, 'gen:jobs')) as Array<{ id: string }>).map((j) => j.id))
        const r = await call(ctx, 'gen:generate', {
          prompt: a.prompt,
          platform: a.platform ?? 'youtube',
          styleHint: a.style,
          durationHintSec: a.duration_sec,
          quality: a.quality,
          programmatic: a.free === true ? true : undefined,
          brandKitId: a.brand_kit_id
        })
        if (!r?.ok) return r
        const job = ((await call(ctx, 'gen:jobs')) as Array<{ id: string; projectId: string | null }>).find((j) => !before.has(j.id))
        return { ok: true, job_id: job?.id ?? null, project_id: job?.projectId ?? null, next: 'wait_for_job, then get_video' }
      }
    },
    {
      name: 'record_app',
      description:
        'Record a screen video of a web app (the Record an app tab). Give app_id of a saved app, or `app` (typed fields: name, url, steps, narration, voiceDirection, browser, signIn, checks…): it is MERGED into the saved app (app.id or app_id picks which; without one a new app is made) and then recorded. Returns {ok, job_id, run_id, app_id} (same as apprec_start); follow with wait_for_job(job_id), then apprec_run(run_id) for the video file. '
        + 'Options: dry_parse:true = do not start anything, just show how the steps will be read (action / narration / ignored); use it before a long run. watch:true = rehearse the steps first with pauses you can answer (apprec_rehearsal_say / _skip). reuse:true = skip exploring and re-recording and reuse the last saved route: pass it after a run failed at a late stage (e.g. "script", a provider problem) once that is fixed. Before starting, the providers are checked and the call fails at once with ready:false and the fix if one is not ready. '
        + 'Page actions go in `steps`, spoken text in `narration`. A site that shows "checking your browser" to the hidden browser needs browser:"window". Guardrails: turning any checks.* OFF makes the person click Allow in the app (refusal = {denied, fields, alternative}); for read-style POSTs use checks.allowPost.',
      input: z.object({
        app_id: z.string().optional().describe('id of a saved app'),
        app: appInputSchema.optional().describe('a new or changed saved app (merged into app_id / app.id)'),
        replace: z.boolean().optional().describe('true = `app` replaces the saved app instead of merging'),
        reuse: z.boolean().optional().describe('reuse the saved route instead of exploring/recording again (after a failure at a late stage)'),
        watch: z.boolean().optional().describe('rehearse (check) the steps first'),
        dry_parse: z.boolean().optional().describe('only show how the steps will be read; start nothing, save nothing'),
        steps: APP_SHAPE.steps.describe('shortcut for app.steps (the page actions)'),
        narration: APP_SHAPE.narration.describe('shortcut for app.narration'),
        context: APP_SHAPE.context.describe('shortcut for app.context (the brief)')
      }),
      safety: 'open',
      async run(input, ctx) {
        // `steps`, `narration` and `context` may sit beside `app` (agents often put them there): fold them in
        const { steps, narration, context, ...rest } = input
        const extra = Object.fromEntries(Object.entries({ steps, narration, context }).filter(([, v]) => v !== undefined))
        const a = Object.keys(extra).length ? { ...rest, app: { ...(rest.app ?? {}), ...extra } } : rest
        if (a.dry_parse === true) return dryParse(ctx, a)
        let id = a.app_id as string | undefined
        if (a.app) {
          const saved = await saveAppForAgent(ctx, a.app, { replace: a.replace, existingId: id })
          if (!saved.ok) return saved
          id = saved.app.id ?? id
          const r = await startRecording(ctx, id as string, { reuse: a.reuse, watch: a.watch })
          return { ...r, saved: { changed: saved.changed, ignored: saved.ignored } }
        }
        if (!id) return { ok: false, error: 'Give app_id or app.' }
        return startRecording(ctx, id, { reuse: a.reuse, watch: a.watch })
      }
    },
    {
      name: 'market_business',
      description:
        'Market a business (the Market my business tab). Step 1: pass `domain` (website address) — the site is read and video ideas are made; returns {job_id: business id}; follow with wait_for_job, then market_state to see the idea cards. Step 2: pass business_id and card_id to make the film for one idea; returns {job_id: run id}; when finished, market_state lists the run with its video file. Making a film uses AI like the screen does (counted against the plan).',
      input: z.object({ domain: z.string().optional(), business_id: z.string().optional(), card_id: z.string().optional() }),
      safety: 'open',
      async run(a, ctx) {
        const since = latestSeq()
        if (a.business_id && a.card_id) {
          const r = await call(ctx, 'market:start', a.business_id, a.card_id)
          if (r?.ok === false) return r
          const run = await firstEvent(since, (c, p) => (c === 'market:event' && p.kind === 'started' && typeof p.runId === 'string' ? p.runId : null))
          return { ok: true, job_id: run ?? a.business_id, business_id: a.business_id, next: 'wait_for_job, then market_state' }
        }
        if (!a.domain) return { ok: false, error: 'Give domain, or business_id with card_id.' }
        const r = await call(ctx, 'market:save', a.domain)
        if (r?.ok === false) return r
        const biz = await firstEvent(since, (c, p) => (c === 'market:event' && typeof p.businessId === 'string' ? p.businessId : null))
        return { ok: true, job_id: biz, business_id: biz, next: 'wait_for_job, then market_state' }
      }
    },
    {
      name: 'edit_footage',
      description:
        'Edit the person\'s own video clips with the editing agent (the Edit footage tab). Pass folders (and a name) to make a new footage project, or project_id for an existing one; plus a prompt describing the edit. Returns {job_id: project id}; follow with wait_for_job. May use AI to understand the clips (costs) unless the plan blocks it.',
      input: z.object({
        prompt: z.string().describe('what the finished video should be'),
        project_id: z.string().optional(),
        name: z.string().optional(),
        folders: z.array(z.string()).optional().describe('folders of clips on this computer'),
        shape: z.enum(['9:16', '16:9', '4:5', '1:1']).optional(),
        duration_sec: z.number().optional()
      }),
      safety: 'open',
      async run(a, ctx) {
        let id = a.project_id
        if (!id) {
          if (!a.folders?.length) return { ok: false, error: 'Give project_id, or folders to start a project.' }
          const c = await call(ctx, 'footage:create', a.name ?? 'My footage', a.folders)
          if (!c?.ok) return c
          id = c.project?.id as string
        }
        const r = await call(ctx, 'footage:run', id, { prompt: a.prompt, shape: a.shape ?? '9:16', durationSec: a.duration_sec, music: 'auto-mood' })
        if (r?.ok === false) return r
        return { ok: true, job_id: id, project_id: id, next: 'wait_for_job, then footage_get' }
      }
    },
    {
      name: 'revise_video',
      description:
        'Change a finished video with plain-words feedback. kind "video" (Create; give scene_id from project_get\'s spec, feedback changes that scene), "recording" (Record an app run) or "marketing" (Market run). Returns {job_id}; follow with wait_for_job.',
      input: z.object({
        kind: z.enum(['video', 'recording', 'marketing']),
        id: z.string().describe('project id (video) or run id (recording / marketing)'),
        feedback: z.string(),
        scene_id: z.string().optional().describe('required for kind "video"')
      }),
      safety: 'open',
      async run(a, ctx) {
        if (a.kind === 'video') {
          if (!a.scene_id) return { ok: false, error: 'kind "video" needs scene_id (see project_get → spec → scenes).' }
          const r = await call(ctx, 'gen:revise', a.id, a.scene_id, a.feedback)
          return r?.ok === false ? r : { ok: true, job_id: a.id, next: 'wait_for_job, then get_video' }
        }
        const since = latestSeq()
        const r = await call(ctx, a.kind === 'recording' ? 'apprec:revise' : 'market:revise', a.id, a.feedback)
        if (r?.ok === false) return r
        return { ok: true, job_id: a.id, since, next: 'wait_for_job' }
      }
    },
    {
      name: 'get_video',
      description: 'The state of a video made with Create: status (done, running, failed…), title and the full path of the finished video file once there is one. Use after wait_for_job.',
      input: z.object({ project_id: z.string() }),
      safety: 'open',
      async run(a, ctx) {
        const list = (await call(ctx, 'projects:list')) as any[]
        const p = list.find((x) => x.id === a.project_id)
        if (!p) return { ok: false, error: 'No video with that id. Use list_projects.' }
        const running = ((await call(ctx, 'gen:jobs')) as Array<{ projectId: string | null }>).some((j) => j.projectId === a.project_id)
        return { ok: true, running, ...trimVideo(p), renders: p.renders }
      }
    },
    {
      name: 'list_projects',
      description: 'The person\'s videos made with Create (id, title, status, file path of the latest render) and their footage projects. Newest first.',
      input: z.object({ limit: z.number().optional().describe('default 30') }),
      safety: 'open',
      async run(a, ctx) {
        const videos = ((await call(ctx, 'projects:list')) as any[]).map(trimVideo).sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt))).slice(0, a.limit ?? 30)
        const footage = ((await call(ctx, 'footage:list')) as any[]).map((f) => ({ id: f.id, name: f.name }))
        return { videos, footage, more: 'Recordings and marketing runs: apprec_state, market_state. Project folders: workspaces_state.' }
      }
    },
    {
      name: 'list_styles_and_voices',
      description: 'What choices exist for video_create / create_video: platforms, styles, qualities, and the picture, voice, music and clip engines with rough cost, plus the providers ready on this computer.',
      input: z.object({}),
      safety: 'open',
      async run(_a, ctx) {
        const engines: Record<string, unknown[]> = {}
        for (const m of MEDIA_MODELS) (engines[m.kind] ??= []).push({ id: `${m.provider}:${m.id}`, label: m.label, typical: m.typical, cost: m.cost, speed: m.speed, quality: m.quality })
        return {
          platforms: PLATFORMS,
          styles: STYLES,
          qualities: QUALITIES,
          shapes: ['9:16', '16:9', '4:5', '1:1'],
          engines,
          free_engine: 'create_video with free:true uses the programmatic engine: no AI calls, no cost.',
          providers: await call(ctx, 'providers:list')
        }
      }
    }
  ]
}
