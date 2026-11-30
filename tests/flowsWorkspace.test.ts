import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppReconStore } from '../src/main/appRecon/store'
import { voiceTone } from '../src/main/appRecon/narrate'
import { validateApp, type AppInput, type RunRecord, type SavedApp } from '../src/shared/appRecording'
import { EMPTY_QUERY, copyName, filterFlows, flowRows, flowStatus, groupByArea, latestDoneRuns, pronunciationNote, visibleRange, voiceDirection, voiceModeOf } from '../src/shared/flows'
import { PERSONAL_WORKSPACE_ID, inWorkspace } from '../src/shared/workspace'

const seal = { enc: (s: string) => `enc:${Buffer.from(s).toString('base64')}`, dec: (s: string) => Buffer.from(s.slice(4), 'base64').toString() }

const input = (over: Partial<Record<string, unknown>> = {}): AppInput => {
  const v = validateApp({ name: 'Demo', url: 'https://app.example.com/login', signIn: 'saved', username: 'alice', password: 'Hunter-22-secret', ...over })
  if (!v.ok) throw new Error(v.error)
  return v.value
}

let dir: string
let current = 'ws-aaaaaaaa'
let store: AppReconStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'flows-'))
  current = 'ws-aaaaaaaa'
  store = new AppReconStore(dir, seal, () => current)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('voice: whose direction the narrator follows', () => {
  const project = 'A deep, commanding documentary narrator'
  it('the project voice is the default; the flow’s own words only fill in when the project has none', () => {
    expect(voiceDirection({ mode: 'project', personality: project, own: 'cheerful' })).toBe(project)
    expect(voiceDirection({ mode: 'project', personality: '', own: 'cheerful' })).toBe('cheerful')
    expect(voiceDirection({ mode: 'project', personality: '' })).toBeUndefined()
  })
  it('project + notes appends the flow’s notes to the project voice', () => {
    expect(voiceDirection({ mode: 'project+notes', personality: `${project}.`, notes: 'a little slower' })).toBe(`${project}. a little slower`)
    expect(voiceDirection({ mode: 'project+notes', personality: project, notes: '  ' })).toBe(project)
  })
  it('own ignores the project entirely', () => {
    expect(voiceDirection({ mode: 'own', personality: project, notes: 'x', own: 'warm and quick' })).toBe('warm and quick')
    expect(voiceDirection({ mode: 'own', personality: project })).toBeUndefined()
  })
  it('an old flow reads as its own voice when its brief already says how it should sound, otherwise as the project’s', () => {
    expect(voiceModeOf({}, true)).toBe('own')
    expect(voiceModeOf({}, false)).toBe('project')
    expect(voiceModeOf({ voiceMode: 'project+notes' }, true)).toBe('project+notes')
  })
  it('the store gives that read-time answer without rewriting the file', () => {
    const file = join(dir, 'apps.json')
    const old = { id: 'app-oldold', name: 'Old', url: 'https://o.example.com/', context: 'Show the dashboard. A dominating BBC-like voiceover please.', signIn: 'none', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    const plain = { ...old, id: 'app-plain1', name: 'Plain', context: 'Show the dashboard.' }
    writeFileSync(file, JSON.stringify([old, plain]))
    const before = readFileSync(file, 'utf8')
    const byName = Object.fromEntries(store.list().map((a) => [a.name, a.voiceMode]))
    expect(byName).toEqual({ Old: 'own', Plain: 'project' })
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
  it('the project’s pronunciations reach the voice instructions and the writer’s note', () => {
    const list = [{ term: 'Taaweel', sayAs: 'tah-weel', meaning: 'Quran interpretation' }, { term: 'Burhan' }]
    expect(pronunciationNote(list)).toContain('Taaweel: say it “tah-weel” (Quran interpretation)')
    expect(pronunciationNote(list)).toContain('Burhan: say it as written')
    expect(voiceTone(false, 'Deep and calm', list)).toMatch(/^Deep and calm\. Speak every line.*Pronunciations to get right: Taaweel/)
    expect(voiceTone(false, undefined, list)).toContain('Pronunciations to get right')
    expect(voiceTone(false, undefined, [])).toBe(voiceTone(false))
  })
})

describe('what a flow remembers', () => {
  it('keeps area, tags and voice, and leaves them out entirely when empty', () => {
    expect(validateApp({ url: 'https://a.example.com', signIn: 'none' }).ok && Object.keys((validateApp({ url: 'https://a.example.com', signIn: 'none' }) as { value: object }).value)).not.toContain('area')
    const v = validateApp({ url: 'https://a.example.com', signIn: 'none', area: ' Reading ', tags: ['a', 'A', ' ', 'b'], voiceMode: 'project+notes', voiceNotes: ' slower ' })
    expect(v.ok && v.value).toMatchObject({ area: 'Reading', tags: ['a', 'b'], voiceMode: 'project+notes', voiceNotes: 'slower' })
    expect(validateApp({ url: 'https://a.example.com', signIn: 'none', voiceMode: 'loud' }).ok && 'voiceMode' in (validateApp({ url: 'https://a.example.com', signIn: 'none', voiceMode: 'loud' }) as { value: object }).value).toBe(false)
  })
  it('saving again never moves a flow to the current project, and a person’s save ends its draft state', () => {
    const a = store.save(input({ area: 'Reading' }))
    expect(a.workspaceId).toBe('ws-aaaaaaaa')
    current = 'ws-bbbbbbbb'
    const again = store.save({ ...input(), id: a.id, password: undefined })
    expect(again.workspaceId).toBe('ws-aaaaaaaa')
    expect(again.area).toBeUndefined() // (the form sent none: what is typed is what is kept)
  })
})

describe('duplicate', () => {
  it('copies settings and the saved sign-in, but no runs, and names it “(copy)”', () => {
    const a = store.save(input({ area: 'Reading', tags: ['x'] }))
    const run = store.newRun(a.id)
    store.saveRun({ ...run, status: 'done', finishedAt: new Date().toISOString(), video: 'v.mp4' })
    const [copy] = store.duplicate([a.id])
    expect(copy.name).toBe('Demo (copy)')
    expect(copy.id).not.toBe(a.id)
    expect(copy).toMatchObject({ area: 'Reading', tags: ['x'], signIn: 'saved', username: 'alice', hasPassword: true, workspaceId: 'ws-aaaaaaaa' })
    expect(copy.lastRunAt).toBeUndefined()
    expect(store.runs(copy.id)).toHaveLength(0)
    expect(store.secrets(copy.id)).toEqual({ username: 'alice', password: 'Hunter-22-secret' })
    expect(store.duplicate([a.id])[0].name).toBe('Demo (copy 2)')
  })
  it('copies the saved route only when asked', () => {
    const a = store.save(input())
    store.savePlan(a.id, { steps: ['x'] } as never)
    const without = store.duplicate([a.id])[0]
    const withRoute = store.duplicate([a.id], { copyRoute: true })[0]
    expect(store.get(without.id)?.hasPlan).toBe(false)
    expect(store.get(withRoute.id)?.hasPlan).toBe(true)
    expect(store.plan(withRoute.id)).toEqual({ steps: ['x'] })
  })
  it('a copy of a "sign in once" flow shares that flow’s browser profile, which outlives either until neither is left', () => {
    const a = store.save(input({ signIn: 'profile', username: undefined, password: undefined }))
    mkdirSync(store.profileDir(a.id), { recursive: true })
    writeFileSync(join(store.profileDir(a.id), 'Cookies'), 'x')
    const [copy] = store.duplicate([a.id])
    expect(copy.profileFrom).toBe(a.id)
    expect(store.profileDir(copy.id)).toBe(store.profileDir(a.id))
    store.remove(a.id)
    expect(existsSync(join(dir, 'profiles', a.id))).toBe(true)
    store.remove(copy.id)
    expect(existsSync(join(dir, 'profiles', a.id))).toBe(false)
  })
})

describe('move', () => {
  it('moves only what was asked, and Personal means no project id', () => {
    const a = store.save(input())
    const b = store.save(input({ name: 'Two' }))
    expect(store.move([a.id], 'ws-cccccccc', PERSONAL_WORKSPACE_ID)).toBe(1)
    expect(store.get(a.id)?.workspaceId).toBe('ws-cccccccc')
    expect(store.get(b.id)?.workspaceId).toBe('ws-aaaaaaaa')
    store.move([a.id], PERSONAL_WORKSPACE_ID, PERSONAL_WORKSPACE_ID)
    expect(store.get(a.id)?.workspaceId).toBeUndefined()
    expect(inWorkspace(store.list(), PERSONAL_WORKSPACE_ID).map((x) => x.id)).toEqual([a.id])
  })
})

describe('the list: status, search, groups, rows on screen', () => {
  const run = (over: Partial<RunRecord>): RunRecord => ({ id: 'run-aaaaaaaa', appId: 'app-aaaaaa', startedAt: '2026-01-01T00:00:00Z', status: 'done', video: 'v.mp4', notes: [], ...over })
  it('reads status from the newest finished video; ↻ only when the flag says so', () => {
    const runs = [run({ id: 'run-old00001', startedAt: '2026-01-01T00:00:00Z', leftOut: [{ stepId: 's1', n: 1, asked: 'x', why: 'y', when: 'filming' }] }), run({ id: 'run-new00001', startedAt: '2026-02-01T00:00:00Z' }), run({ id: 'run-failed01', startedAt: '2026-03-01T00:00:00Z', status: 'failed', video: undefined })]
    const last = latestDoneRuns(runs).get('app-aaaaaa')
    expect(flowStatus({}, last)).toBe('current')
    expect(flowStatus({}, run({ partial: { reason: 'r' } }))).toBe('skipped')
    expect(flowStatus({}, run({ leftOut: [{ stepId: 's1', n: 1, asked: 'x', why: 'y', when: 'check' }] }))).toBe('skipped')
    expect(flowStatus({}, undefined)).toBe('never')
    expect(flowStatus({ changed: true }, last)).toBe('changed')
  })
  const flow = (n: number, area?: string, tags?: string[]): SavedApp => ({ ...(input({ name: `Flow ${n}`, signIn: 'none' }) as unknown as SavedApp), id: `app-f${String(n).padStart(5, '0')}`, hasPassword: false, createdAt: '', updatedAt: '', area, tags })
  it('searches every word over name, area, tags and address, and filters by status and tag', () => {
    const flows = [flow(1, 'Reading', ['priority 1']), flow(2, 'Search', ['priority 2']), flow(3)]
    const st = (a: SavedApp) => (a.id === flows[0].id ? 'current' : 'never') as 'current' | 'never'
    expect(filterFlows(flows, { ...EMPTY_QUERY, text: 'reading flow' }, st).map((f) => f.name)).toEqual(['Flow 1'])
    expect(filterFlows(flows, { ...EMPTY_QUERY, tag: 'PRIORITY 2' }, st).map((f) => f.name)).toEqual(['Flow 2'])
    expect(filterFlows(flows, { ...EMPTY_QUERY, status: 'never' }, st)).toHaveLength(2)
  })
  it('groups by area (A to Z, "No area" last) and a closed area hides its flows', () => {
    const groups = groupByArea([flow(1, 'Zed'), flow(2), flow(3, 'Alpha'), flow(10, 'Alpha'), flow(9, 'Alpha')])
    expect(groups.map((g) => g.area)).toEqual(['Alpha', 'Zed', 'No area'])
    expect(groups[0].flows.map((f) => f.name)).toEqual(['Flow 3', 'Flow 9', 'Flow 10'])
    const rows = flowRows(groups, new Set(['Alpha']))
    expect(rows.map((r) => r.kind)).toEqual(['area', 'area', 'flow', 'area', 'flow'])
  })
  it('draws only the rows on screen, even with 500 flows', () => {
    const flows = Array.from({ length: 500 }, (_, i) => flow(i, `Area ${i % 16}`))
    const rows = flowRows(groupByArea(flows), new Set())
    expect(rows).toHaveLength(516)
    const top = visibleRange(rows.length, 0, 600, 40)
    expect(top.start).toBe(0)
    expect(top.end - top.start).toBeLessThan(25)
    const mid = visibleRange(rows.length, 40 * 300, 600, 40)
    expect(mid.start).toBeGreaterThan(280)
    expect(mid.end - mid.start).toBeLessThan(30)
    expect(visibleRange(rows.length, 40 * 10000, 600, 40).end).toBe(rows.length)
    expect(visibleRange(0, 0, 600, 40)).toEqual({ start: 0, end: 0 })
  })
  it('finds a free copy name', () => {
    expect(copyName('A', ['A'])).toBe('A (copy)')
    expect(copyName('A (copy)', ['A', 'A (copy)'])).toBe('A (copy 2)')
    expect(copyName('A', ['A (copy)', 'a (copy 2)'])).toBe('A (copy 3)')
  })
  it('lists 500 saved flows in the store quickly', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({ id: `app-m${String(i).padStart(5, '0')}`, name: `Flow ${i}`, url: 'https://a.example.com/', context: 'Show it.', signIn: 'none', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }))
    writeFileSync(join(dir, 'apps.json'), JSON.stringify(many))
    const t = Date.now()
    expect(store.list()).toHaveLength(500)
    expect(Date.now() - t).toBeLessThan(2000)
  })
})

describe('delete several at once', () => {
  it('forgets many flows in one pass, with their videos and logins, and keeps the others', () => {
    const keep = store.save(input({ name: 'Keep', signIn: 'none', username: undefined, password: undefined }))
    const many = Array.from({ length: 300 }, (_, i) => store.save(input({ name: `F${i}` })))
    const run = store.newRun(many[0].id)
    store.saveRun({ ...run, status: 'done', finishedAt: new Date().toISOString() })
    const keepRun = store.newRun(keep.id)
    const t = Date.now()
    store.removeMany(many.map((a) => a.id))
    expect(Date.now() - t).toBeLessThan(5000)
    expect(store.list().map((a) => a.id)).toEqual([keep.id])
    expect(store.secrets(many[0].id)).toBeNull()
    expect(store.runs().map((r) => r.id)).toEqual([keepRun.id])
  })
})
