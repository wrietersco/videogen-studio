import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { installRegistry } from '../src/main/agent/registry'
import { recordEvent, waitForJob, getEventsCompact } from '../src/main/agent/events'
import { apprecTools, saveAppForAgent } from '../src/main/agent/appTools'
import { appInputSchema } from '../src/main/agent/appSchema'
import { shortcutTools } from '../src/main/agent/shortcuts'
import { buildTools } from '../src/main/agent/tools'
import { getBootId } from '../src/main/agent/engineApi'
import { registerAgentApi } from '../src/main/appRecon/agentApi'

let asked: string[] = []
let allow = true
const ctx = { window: () => null, confirm: async (q: string) => (asked.push(q), allow) }
const reg: Record<string, (e: unknown, ...a: unknown[]) => unknown> = {}
let apps: any[] = []
let runs: any[] = []
let current: any = null
let saves: any[] = []
let answers: unknown[][] = []

const tool = (n: string) => apprecTools().find((t) => t.name === n)!

beforeAll(() => {
  const ipc = { handle: (c: string, h: (e: unknown, ...a: unknown[]) => unknown) => void (reg[c] = h) }
  installRegistry(ipc as never)
  ipc.handle('apprec:state', () => ({ apps, runs, current, ai: { big: 'x'.repeat(5000) }, youtube: {} }))
  ipc.handle('apprec:save', (_e, raw: any) => {
    saves.push(raw)
    const known = ['id', 'name', 'url', 'context', 'checks', 'signIn', 'depth', 'styleNotes']
    const app = { ...Object.fromEntries(Object.entries(raw).filter(([k]) => known.includes(k))), id: raw.id ?? 'app-new' }
    const i = apps.findIndex((a) => a.id === app.id)
    if (i >= 0) apps[i] = app
    else apps.push(app)
    return { ok: true, app }
  })
  ipc.handle('apprec:rehearsalAnswer', (_e, ...a: unknown[]) => (answers.push(a), a[0] === 'p-1'))
  ipc.handle('apprec:start', () => ({ ok: true }))
  // the engine's side of the door: the saved runs (the real store reads them from disk; here they are the test's list)
  registerAgentApi({ store: { run: (id: string) => runs.find((r) => r.id === id) ?? null, sweepStale: () => [] } as never, providers: () => ({ chat: null, speech: null }), aiAvailable: () => false, cancel: () => true })
})

beforeEach(() => {
  asked = []
  allow = true
  saves = []
  answers = []
  current = null
  apps = [{ id: 'app-1', name: 'Mizan', url: 'https://x.test/', context: 'KEEP ME', checks: { readOnly: true, noDelete: true, stayOnSites: true }, signIn: 'none', styleImages: ['a'.repeat(100)] }]
  runs = []
})

describe('wait_for_job', () => {
  it('falls back to the saved run after a restart: finished run keeps its error and video', async () => {
    runs = [{ id: 'run-old', appId: 'app-1', status: 'failed', stage: 'script', error: '[gemini] credits depleted', finishedAt: '2026-12-02T03:15:11Z', notes: [] }]
    const r = await waitForJob('run-old', 1)
    expect(r.done).toBe(true)
    expect(r.status).toBe('failed')
    expect(r.stage).toBe('script')
    expect(r.error).toContain('credits')
    expect(r.bootId).toBe(getBootId())
  })

  it('a run still marked running that is not live comes back failed at once (the app restarted)', async () => {
    runs = [{ id: 'run-stale', appId: 'app-1', status: 'running', stage: 'check', startedAt: '2026-12-02T03:20:16Z', notes: [] }]
    const t = Date.now()
    const r = await waitForJob('run-stale', 30)
    expect(Date.now() - t).toBeLessThan(3000)
    expect(r).toMatchObject({ done: true, status: 'failed', restarted: true })
    expect(r.error).toMatch(/closed during this run/)
    expect(r.message).toMatch(/restarted/)
  })

  it('an unknown id says so', async () => {
    const r = await waitForJob('nope-123', 1)
    expect(r).toMatchObject({ done: false, timedOut: true, status: 'unknown' })
    expect(r.message).toMatch(/unknown job id/)
  })

  it('stays small with a huge rehearsal board in the events, shows the pause, and verbose strips the board', async () => {
    const big = { steps: Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, n: i + 1, asked: 'click the thing '.repeat(20), status: 'pending', did: 'x'.repeat(200), parts: [] })), finished: false, report: [] }
    recordEvent('apprec:event', { kind: 'started', runId: 'run-live', appId: 'app-1' })
    recordEvent('apprec:event', { kind: 'rehearsal', runId: 'run-live', board: big })
    recordEvent('apprec:event', { kind: 'rehearsal-pause', runId: 'run-live', pause: { id: 'p-1', kind: 'problem', mode: 'asking', stepId: 's2', status: 'failed', message: 'This step needs you', deadline: Date.now() + 78_000, shot: 'data:image/png;base64,' + 'A'.repeat(50000) } })
    const r = await waitForJob('run-live', 1)
    const json = JSON.stringify(r)
    expect(json.length).toBeLessThan(2048)
    expect(json).not.toContain('"board"')
    expect(r.pause).toMatchObject({ id: 'p-1' })
    expect(r.pause?.autoSkipInSec).toBeGreaterThan(70)
    expect(r.message).toMatch(/PAUSED on step 3/)
    expect(r.message).toMatch(/apprec_rehearsal_skip/)
    const v = await waitForJob('run-live', 1, { verbose: true })
    const vj = JSON.stringify(v)
    expect(v.events?.length).toBeGreaterThan(0)
    expect(vj).not.toContain('AAAAAAAA')
    expect(vj).toContain('omitted')
    const ev = getEventsCompact(0, 30)
    expect(JSON.stringify(ev)).not.toContain('click the thing click the thing click')
  })

  it('a finished run returns its steps, blocked requests and video', async () => {
    recordEvent('apprec:event', { kind: 'done', runId: 'run-fin', appId: 'app-1', run: { id: 'run-fin', status: 'done', video: 'C:/v.mp4', steps: [{ n: 1, asked: 'type surah:55', did: 'typed', result: 'unverified' }], blocked: [{ method: 'POST', url: 'https://x/v1/compare', reason: 'readOnly' }], rehearsal: { steps: [{}] } } })
    const r = await waitForJob('run-fin', 1)
    expect(r).toMatchObject({ done: true, status: 'done', video: 'C:/v.mp4' })
    expect(r.steps?.[0].result).toBe('unverified')
    expect(r.blocked).toHaveLength(1)
  })
})

describe('apprec_state / apprec_run', () => {
  it('summary hides blobs, filters by app/run and lists runs as one-liners', async () => {
    apps.push({ id: 'app-2', name: 'Other', url: 'https://o.test/', styleImages: ['zzz'] })
    runs = Array.from({ length: 14 }, (_, i) => ({ id: `run-${i}`, appId: i % 2 ? 'app-1' : 'app-2', status: 'done', startedAt: `2026-12-0${(i % 9) + 1}T00:00:00Z`, video: 'v' }))
    const s: any = await tool('apprec_state').run({}, ctx)
    expect(s.apps).toHaveLength(2)
    expect(JSON.stringify(s)).not.toContain('styleImages')
    expect(JSON.stringify(s)).not.toContain('xxxxx')
    expect(s.runs).toHaveLength(10)
    expect(typeof s.runs[0]).toBe('string')
    const one: any = await tool('apprec_state').run({ app_id: 'app-1', limit: 3 }, ctx)
    expect(one.apps).toHaveLength(1)
    expect(one.apps[0].context).toBe('KEEP ME')
    expect(one.runs).toHaveLength(3)
    const run: any = await tool('apprec_state').run({ run_id: 'run-3' }, ctx)
    expect(run.id).toBe('run-3')
    const r2: any = await tool('apprec_run').run({ run_id: 'run-3' }, ctx)
    expect(JSON.stringify(r2).length).toBeLessThan(1500)
    expect(((await tool('apprec_run').run({ run_id: 'zzz' }, ctx)) as any).ok).toBe(false)
  })
})

describe('apprec_save', () => {
  it('rejects unknown fields with a did-you-mean', () => {
    const r = appInputSchema.safeParse({ name: 'x', goals: 'a', visible: true, checks: { readonly: true } })
    expect(r.success).toBe(false)
    const msg = r.success ? '' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' | ')
    expect(msg).toContain('unknown field "goals"; did you mean "context"?')
    expect(msg).toContain('did you mean "browser"')
    expect(msg).toContain('checks.readonly')
    expect(appInputSchema.safeParse({ steps: ['a', { do: 'b', expectText: 'c' }], narration: 'n', voiceDirection: 'v', browser: 'window', onUnmatched: 'skip', strict: true, checks: { allowPost: ['/v1/compare'] } }).success).toBe(true)
  })

  it('merges by default: a partial save keeps context; replace overwrites', async () => {
    const r: any = await saveAppForAgent(ctx, { id: 'app-1', styleNotes: 'calm', steps: ['click compare'] })
    expect(r.ok).toBe(true)
    expect(saves[0].context).toBe('KEEP ME')
    expect(r.app.context).toBe('KEEP ME')
    expect(r.changed).toContain('styleNotes')
    expect(r.ignored).toEqual(['steps'])
    expect(asked).toHaveLength(0)
    const rep: any = await saveAppForAgent(ctx, { id: 'app-1', name: 'M2', url: 'https://x.test/' }, { replace: true })
    expect(rep.app.context).toBeUndefined()
  })

  it('turning a check off asks the person; Deny is a structured refusal; allowPost needs no approval', async () => {
    allow = false
    const d: any = await saveAppForAgent(ctx, { id: 'app-1', checks: { readOnly: false, noDelete: false } })
    expect(asked).toHaveLength(1)
    expect(d).toMatchObject({ ok: false, denied: true, fields: ['checks.readOnly', 'checks.noDelete'] })
    expect(d.alternative).toContain('checks.allowPost')
    expect(saves).toHaveLength(0)
    allow = true
    asked = []
    const ok: any = await saveAppForAgent(ctx, { id: 'app-1', checks: { readOnly: false } })
    expect(asked).toHaveLength(1)
    expect(ok.ok).toBe(true)
    expect(ok.app.checks.noDelete).toBe(true)
    asked = []
    const post: any = await saveAppForAgent(ctx, { id: 'app-1', checks: { allowPost: ['/v1/compare'] } })
    expect(post.ok).toBe(true)
    expect(asked).toHaveLength(0)
  })

  it('apprec_save through the tool schema refuses unknown keys', async () => {
    const t = tool('apprec_save')
    expect(t.input.safeParse({ app: { name: 'x', url: 'https://x.test', goals: 'g' } }).success).toBe(false)
    expect(t.input.safeParse({ app: { id: 'app-1', context: 'c' } }).success).toBe(true)
  })
})

describe('record_app, apprec_rehearsal_skip, tool list', () => {
  it('dry_parse starts and saves nothing, and shows how each line is read', async () => {
    const t = shortcutTools().find((x) => x.name === 'record_app')!
    const r: any = await t.run({ app_id: 'app-1', dry_parse: true }, ctx)
    expect(r).toMatchObject({ ok: true, dry_parse: true })
    expect(Array.isArray(r.preview)).toBe(true)
    expect(r.preview.map((p: { line: string; kind: string }) => [p.line, p.kind])).toEqual([['KEEP ME', 'ignored']])
    expect(r.note).toBeUndefined()
    expect(saves).toHaveLength(0)
  })

  it('record_app and apprec_start answer in the same shape', async () => {
    const fire = (id: string) => setTimeout(() => recordEvent('apprec:event', { kind: 'started', runId: id, appId: 'app-1' }), 150)
    fire('run-new')
    const a: any = await shortcutTools().find((x) => x.name === 'record_app')!.run({ app_id: 'app-1' }, ctx)
    fire('run-new2')
    const b: any = await tool('apprec_start').run({ id: 'app-1', opts: {} }, ctx)
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort())
    expect(a.job_id).toBeTruthy()
  })

  it('skip answers the pause with skip', async () => {
    expect(((await tool('apprec_rehearsal_skip').run({ pause_id: 'p-1' }, ctx)) as any).ok).toBe(true)
    expect(answers[0]).toEqual(['p-1', 'skip'])
    expect(((await tool('apprec_rehearsal_skip').run({ pause_id: 'zz' }, ctx)) as any).ok).toBe(false)
  })

  it('my tools win over the catalog entries of the same name', () => {
    const names = buildTools().map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
    const save = buildTools().find((t) => t.name === 'apprec_save')!
    expect(save.description).toMatch(/MERGES/)
    expect(names).toContain('apprec_rehearsal_skip')
    expect(names).toContain('apprec_run')
  })
})

describe('privacyMode is a guarded check', () => {
  it('switching privacyMode off asks the person', async () => {
    const { checksSwitchedOff } = await import('../src/main/agent/appSchema')
    expect(checksSwitchedOff({ checks: { privacyMode: true } }, { checks: { privacyMode: false } })).toEqual(['checks.privacyMode'])
    expect(checksSwitchedOff({ checks: { privacyMode: false } }, { checks: { privacyMode: true } })).toEqual([])
  })
})

describe('record_app dry_parse through the same path as an MCP client (schema parse, JSON text for objects)', () => {
  const run = async (args: Record<string, unknown>) => {
    const t = shortcutTools().find((x) => x.name === 'record_app')!
    const parsed = t.input.safeParse(args)
    expect(parsed.success, JSON.stringify(parsed)).toBe(true)
    return (await t.run((parsed as { data: never }).data, ctx)) as any
  }
  const kinds = (r: any) => r.preview.map((p: { line: string; kind: string }) => [p.line, p.kind])

  it('steps inside app', async () => {
    const r = await run({ dry_parse: true, app: { name: 'Demo', url: 'https://example.com', steps: ['click Sign in', 'type hello in the search box'] } })
    expect(r.preview.length).toBeGreaterThanOrEqual(2)
    expect(kinds(r).every(([, k]: string[]) => k === 'action')).toBe(true)
  })

  it('steps beside app (shortcut) are not dropped', async () => {
    const r = await run({ dry_parse: true, app: { name: 'Demo', url: 'https://example.com' }, steps: ['click Sign in', 'type hello in the search box'] })
    expect(r.preview.length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(r.preview)).toContain('Sign in')
  })

  it('numbered lines plus a Voiceover line in context: actions and narration', async () => {
    const r = await run({ dry_parse: true, app: { name: 'Demo', url: 'https://example.com', context: '1. click Sign in\n2. type hello in the search box\nVoiceover: Welcome to the demo.' } })
    const k = kinds(r)
    expect(k.length).toBeGreaterThanOrEqual(3)
    expect(k.some(([, kind]: string[]) => kind === 'action')).toBe(true)
    expect(k.some(([l, kind]: string[]) => /Welcome/.test(l) && kind === 'narration')).toBe(true)
  })

  it('top-level context shortcut works too', async () => {
    const r = await run({ dry_parse: true, app_id: 'app-1', context: '1. click Pricing\nVoiceover: Hello.' })
    expect(r.preview.length).toBeGreaterThanOrEqual(2)
  })
})
