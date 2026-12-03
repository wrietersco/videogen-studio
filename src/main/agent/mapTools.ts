import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { getEvents } from './events'
import { withPickedPaths } from './pick'
import { invokeChannel } from './registry'
import type { AgentContext, AgentTool } from './types'

const call = (ctx: AgentContext, channel: string, ...args: unknown[]): Promise<any> => invokeChannel(channel, args, ctx.window())

interface Issue {
  path?: string
  message: string
}
const lines = (list: Issue[] | undefined, max = 30): string[] => (list ?? []).slice(0, max).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))

/**
 * Open a product map from a file path or from JSON the agent holds (written to a temp file that is
 * removed again; the app reads maps in place and keeps only the parsed result under a token).
 * The app's own handler opens a picker; the agent's choice answers it.
 */
export async function openProductMap(ctx: AgentContext, a: { path?: string; map_json?: unknown }): Promise<Record<string, any>> {
  let file = a.path
  let temp: string | null = null
  if (!file) {
    if (a.map_json === undefined || a.map_json === null || a.map_json === '') return { ok: false, stage: 'open', errors: ['Give path (a product-map .json file) or map_json (the map as an object or a JSON string).'] }
    let text: string
    try {
      text = typeof a.map_json === 'string' ? a.map_json : JSON.stringify(a.map_json)
    } catch {
      return { ok: false, stage: 'open', errors: ['map_json could not be turned into JSON.'] }
    }
    const dir = join(tmpdir(), 'videogen-agent-maps')
    mkdirSync(dir, { recursive: true })
    temp = join(dir, `map-${randomBytes(6).toString('hex')}.json`)
    writeFileSync(temp, text)
    file = temp
  }
  try {
    const r: any = await withPickedPaths([file], () => invokeChannel('apprec:mapOpen', [], ctx.window()))
    if (!r?.ok) return { ok: false, stage: 'open', cancelled: r?.cancelled === true || undefined, fileName: r?.fileName, errors: lines(r?.errors), warnings: lines(r?.warnings, 10), hint: 'The map is not valid. apprec_skill_prompt gives text that tells an AI how to write a valid product map; apprec_skill_info describes the skill.' }
    return { ok: true, token: r.token, fileName: temp ? '(inline map_json)' : r.fileName, summary: r.summary, warnings: lines(r.warnings, 10) }
  } finally {
    if (temp) rmSync(temp, { force: true })
  }
}

/** live checks running or finished, by map token (a check can take longer than one tool call) */
const live = new Map<string, { promise: Promise<any>; result?: any }>()

const pagesChecked = (token: string): string => {
  const evs = getEvents(0, 1000, 'apprec:mapEvent').events.filter((e) => (e.payload as any)?.token === token)
  const last = evs[evs.length - 1]?.payload as any
  return last ? `${last.index}/${last.total} pages` : 'starting'
}

const waitLive = async (token: string, ms: number): Promise<any | null> => {
  const entry = live.get(token)!
  if (entry.result) return entry.result
  const r = await Promise.race([entry.promise.then((x) => x), new Promise((res) => setTimeout(() => res(null), ms))])
  return r as any
}

export function mapTools(): AgentTool[] {
  return [
    {
      name: 'import_product_map',
      description:
        'Turn a product map (the JSON an AI makes of an app: product, areas, pages, controls, jobs) into draft "Record an app" flows, one per job, without any file dialog. Give EITHER `path` (a .json file on this computer) OR `map_json` (the map as an object or JSON string, which you can just write inline). The call does open → (optional live check) → import and returns {ok, token, product, jobs:[{id,name}], created, updated, skipped, dropped, appIds}. Re-importing the same map refreshes drafts nobody edited and leaves edited ones ("skipped"). An invalid map returns {ok:false, stage:"open", errors:[…]} as readable lines; apprec_skill_prompt gives the text that teaches an AI to write a valid map. live_check:true also opens the map\'s pages in the recorder\'s browser to see which controls really exist; this can take minutes, so the call may return {stage:"live_check", running:true, token} — call again with that `token` to keep waiting and finish. job_ids limits which jobs become flows; login picks the map login the live check sees; sign_in_from is a saved app id whose sign-in the new flows (and the live check) reuse. The drafts\' steps are written into each flow\'s `context`.',
      input: z.object({
        path: z.string().optional().describe('full path of a product-map .json file'),
        map_json: z.any().optional().describe('the product map itself (object or JSON string), instead of a file'),
        token: z.string().optional().describe('continue a call that returned running:true (or import a map opened earlier)'),
        live_check: z.boolean().optional().describe('also compare the map with the live app first (slow)'),
        login: z.string().optional().describe('map login id the live check sees (default: the public one)'),
        job_ids: z.array(z.string()).optional().describe('only make flows for these job ids (default all)'),
        sign_in_from: z.string().optional().describe('id of a saved app whose sign-in to reuse')
      }),
      safety: 'open',
      async run(a: { path?: string; map_json?: unknown; token?: string; live_check?: boolean; login?: string; job_ids?: string[]; sign_in_from?: string }, ctx) {
        let token = a.token
        let summary: any
        let warnings: string[] = []
        if (!token) {
          const o = await openProductMap(ctx, a)
          if (!o.ok) return o
          token = o.token as string
          summary = o.summary
          warnings = o.warnings as string[]
        }
        let liveReport: Record<string, unknown> | undefined
        if (a.live_check === true || (token && live.has(token))) {
          if (!live.has(token!)) {
            const entry: { promise: Promise<any>; result?: any } = { promise: call(ctx, 'apprec:mapLive', token, { login: a.login, signInFrom: a.sign_in_from }).then((r) => (entry.result = r)) }
            entry.promise.catch(() => undefined)
            live.set(token!, entry)
          }
          const r = await waitLive(token!, 50_000)
          if (!r) return { ok: true, stage: 'live_check', running: true, token, progress: pagesChecked(token!), next: 'call import_product_map again with this token to keep waiting, then it imports' }
          live.delete(token!)
          if (r.ok === false) return { ok: false, stage: 'live_check', token, error: r.error, next: 'call again without live_check to import without it' }
          const rep = r.report ?? {}
          liveReport = {
            summary: rep.summary,
            totals: rep.totals,
            signedIn: r.signedIn,
            login: r.login,
            notOpened: (rep.pages ?? []).filter((p: any) => p.status !== 'opened').slice(0, 15).map((p: any) => ({ page: p.name, route: p.route, why: p.detail ?? p.reason }))
          }
        }
        const imp = await call(ctx, 'apprec:mapImport', token, { jobIds: a.job_ids, signInFrom: a.sign_in_from })
        if (!imp?.ok) return { ok: false, stage: 'import', token, error: imp?.error ?? 'import failed' }
        const st = await call(ctx, 'apprec:state')
        const product = summary?.name
        const mapped = ((st?.apps ?? []) as any[]).filter((x) => x.source?.kind === 'product-map' && (!product || x.source.mapName === product))
        const jobs = (summary?.jobs ?? []).map((j: any) => ({ id: j.id, name: j.title }))
        const wanted = a.job_ids?.length ? new Set(a.job_ids) : null
        return {
          ok: true,
          token,
          product,
          jobs: wanted ? jobs.filter((j: any) => wanted.has(j.id)) : jobs,
          created: imp.created,
          updated: imp.updated,
          skipped: imp.skipped,
          dropped: imp.dropped,
          appIds: mapped.filter((x) => !wanted || wanted.has(x.source.jobId)).map((x) => x.id),
          ...(liveReport ? { live: liveReport } : {}),
          ...(warnings.length ? { warnings } : {}),
          next: 'apprec_state lists the new flows; record_app({app_id}) records one (the steps are in its context).'
        }
      }
    },
    {
      name: 'apprec_map_open',
      description:
        'Read and check a product map (the JSON file or inline JSON an AI wrote about an app) and get a token plus a summary (logins, areas, jobs). Give `paths` (one .json file) or `map_json` (object or JSON string, no file needed). Invalid maps return {ok:false, errors:[readable lines]}. Next: optionally apprec_map_live(token) to compare with the live app, then apprec_map_import(token) to make draft flows. import_product_map does all three in one call. apprec_skill_prompt gives text that teaches an AI to write a valid map.',
      input: z.object({ paths: z.array(z.string()).optional().describe('one product-map .json file, full path'), map_json: z.any().optional().describe('the map as an object or JSON string') }),
      safety: 'open',
      async run(a: { paths?: string[]; map_json?: unknown }, ctx) {
        return openProductMap(ctx, { path: a.paths?.[0], map_json: a.map_json })
      }
    }
  ]
}
