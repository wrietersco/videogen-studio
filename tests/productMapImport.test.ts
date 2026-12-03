import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadMapFile, loadedMap } from '../src/main/appRecon/productMap/importer'
import { AppReconStore } from '../src/main/appRecon/store'
import { parseStepScript } from '../src/main/appRecon/stepScript'
import { accountFor, readBriefByRules } from '../src/main/appRecon/agent/brief'
import { parseProductMap, type ProductMap } from '../src/shared/productMap'
import { isPublicLogin, jobToFlow, mapToFlows, summarizeMap } from '../src/shared/productMapFlows'
import { validateApp } from '../src/shared/appRecording'

const SAMPLE = join(__dirname, '..', 'resources', 'skills', 'product-map', 'examples', 'sample.product-map.json')
const seal = { enc: (s: string) => `enc:${Buffer.from(s).toString('base64')}`, dec: (s: string) => Buffer.from(s.slice(4), 'base64').toString() }

const sample = (): ProductMap => {
  const r = parseProductMap(readFileSync(SAMPLE, 'utf8'))
  if (!r.map) throw new Error('sample map is invalid')
  return r.map
}

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'pmimport-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('reading a map file in place', () => {
  it('summarises a good map with counts, logins and jobs, and sends no controls', () => {
    const r = loadMapFile(SAMPLE)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.summary.counts).toMatchObject({ areas: 3, pages: 6, jobs: 8 })
    expect(r.summary.logins.map((l) => [l.role, l.public])).toEqual([['visitor', true], ['librarian', false], ['head librarian', false]].slice(0, r.summary.logins.length))
    expect(r.summary.jobs[0]).toMatchObject({ title: 'Find a book in seconds', priority: 1 })
    expect(loadedMap(r.token)?.path).toBe(SAMPLE)
  })
  it('says plainly what is wrong with a bad file, and imports nothing', () => {
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{ "schemaVersion": 1, "jobs": [] }')
    const r = loadMapFile(bad)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.length).toBeGreaterThan(0)
    expect(r.errors.every((e) => typeof e.message === 'string' && e.message.length > 0)).toBe(true)
    const notJson = join(dir, 'x.json')
    writeFileSync(notJson, 'this is not json')
    expect(loadMapFile(notJson).ok).toBe(false)
    expect(loadMapFile(join(dir, 'missing.json')).ok).toBe(false)
  })
})

describe('jobs become draft flows', () => {
  const opts = { mapName: 'Shelfmark', importedAt: '2026-11-30T00:00:00.000Z' }
  /** the typed step list written out as a numbered list, which is how the engine's own reader sees one */
  const listOf = (input: { steps?: Array<string | { do: string }> }): string => (input.steps ?? []).map((s, i) => `${i + 1}. ${typeof s === 'string' ? s : s.do}`).join('\n')
  it('one flow per job, area named, steps numbered in the engine’s own step format, nothing unreadable', () => {
    const map = sample()
    const flows = mapToFlows(map, opts)
    expect(flows).toHaveLength(map.jobs.length)
    const first = flows[0]
    expect(first.input.name).toBe('Find a book in seconds')
    expect(first.input.area).toBe('Catalogue')
    expect(first.input.tags).toEqual(['priority 1', 'Readers'])
    expect(first.source).toEqual({ kind: 'product-map', jobId: 'job.find-a-book', mapName: 'Shelfmark', importedAt: opts.importedAt })
    expect(first.input.signIn).toBe('none') // the visitor needs no sign-in
    expect(first.input.url).toBe('https://shelfmark.example.com/') // the first "open" is where it starts
    expect(first.input.steps![0]).toBe('type "Ibn Battuta" in the "Search by title or author" field')
    expect(first.input.context).toBe('Create a video on "Find a book in seconds".')
    for (const f of flows) {
      const script = parseStepScript(listOf(f.input))
      expect(script, f.input.name).not.toBeNull()
      expect(script!.items.every((i) => i.unread.length === 0), f.input.name).toBe(true)
      // what the engine really runs: not one sentence of the brief may be left over as an instruction it cannot place
      const plan = accountFor(listOf(f.input), readBriefByRules({ context: listOf(f.input), mode: 'walkthrough' } as never))
      expect(plan.unplaced, f.input.name).toEqual([])
      expect(f.dropped).toEqual([])
    }
  })
  it('what the video should make clear is the narration, so it can never be read as a step', () => {
    const first = mapToFlows(sample(), opts)[0]
    expect(first.input.steps).toHaveLength(2)
    expect(first.input.steps!.join(' ')).not.toMatch(/explain|make clear/i)
    expect(first.input.narration).toBe('Make clear that search that filters while you type; Every book the library owns, searchable by anyone')
  })
  it('a signed-in job starts with the engine’s own sign-in step and asks the person to sign in', () => {
    const flows = mapToFlows(sample(), opts)
    const add = flows.find((f) => f.input.name === 'Add a new book')!
    expect(add.input.signIn).toBe('self')
    expect(add.input.steps![0]).toBe('log into the app')
  })
  it('writes selects, scrolls and waits as plain steps, and only the picked jobs are made', () => {
    const map = sample()
    const only = mapToFlows(map, { ...opts, jobIds: ['job.browse-shelf'] })
    expect(only).toHaveLength(1)
    expect(only[0].input.steps).toContain('select "History" from the "Shelf" dropdown')
    expect(listOf(only[0].input)).toContain('scroll down')
  })
  it('a step on a control the map does not define is reported, not silently lost', () => {
    const map = sample()
    const job = { ...map.jobs[0], steps: [...map.jobs[0].steps, { action: 'click' as const, control: 'ctrl.nowhere' }] }
    expect(jobToFlow(map, job, opts).dropped).toEqual(['click ctrl.nowhere'])
  })
  it('leaves a "wait" out: the engine waits for the page itself, and a wait it cannot check would be skipped and reported', () => {
    const first = mapToFlows(sample(), opts)[0]
    expect(listOf(first.input)).not.toMatch(/wait/i)
    expect(first.dropped).toEqual([])
  })
  it('knows a public login from a signed-in one', () => {
    expect(isPublicLogin({ role: 'visitor', description: '' })).toBe(true)
    expect(isPublicLogin({ role: 'reader', description: 'Not signed in. Can browse.' })).toBe(true)
    expect(isPublicLogin({ role: 'admin', description: 'Signed-in staff' })).toBe(false)
    expect(summarizeMap(sample()).areas.reduce((n, a) => n + a.jobs, 0)).toBe(8)
  })
})

describe('importing into the store', () => {
  const drafts = (map: ProductMap, at: string) => mapToFlows(map, { mapName: 'Shelfmark', importedAt: at }).map((d) => ({ input: d.input, source: d.source }))
  it('creates drafts in the current project, then a second import refreshes them instead of duplicating', () => {
    const store = new AppReconStore(dir, seal, () => 'ws-aaaaaaaa')
    const map = sample()
    const first = store.importDrafts(drafts(map, 'x'))
    expect(first.created).toHaveLength(8)
    expect(first.created.every((a) => a.draft && a.workspaceId === 'ws-aaaaaaaa' && a.source?.kind === 'product-map')).toBe(true)
    const again = store.importDrafts(drafts(map, 'x'))
    expect(again.created).toHaveLength(0)
    expect(again.updated).toHaveLength(8)
    expect(store.list()).toHaveLength(8)
  })
  it('never overwrites a flow the person edited, and says which it left alone', () => {
    const store = new AppReconStore(dir, seal, () => 'ws-aaaaaaaa')
    const map = sample()
    const made = store.importDrafts(drafts(map, 'x')).created
    const mine = made.find((a) => a.name === 'Find a book in seconds')!
    const v = validateApp({ ...mine, name: 'Find a book (my version)', password: undefined })
    if (!v.ok) throw new Error(v.error)
    store.save({ ...v.value, id: mine.id })
    const r = store.importDrafts(drafts(map, 'x'))
    expect(r.skipped).toEqual([{ name: 'Find a book (my version)', why: expect.stringContaining('changed') }])
    expect(r.updated).toHaveLength(7)
    expect(store.get(mine.id)?.name).toBe('Find a book (my version)')
    expect(store.get(mine.id)?.draft).toBeUndefined()
  })
  it('a refresh keeps the flow’s own settings and changes only what the map decides', () => {
    const store = new AppReconStore(dir, seal, () => 'ws-aaaaaaaa')
    const map = sample()
    const [d] = store.importDrafts(drafts(map, 'x')).created
    const changed = structuredClone(map)
    changed.jobs[0].title = 'Find a book fast'
    const r = store.importDrafts(drafts(changed, 'x'))
    expect(r.updated.find((a) => a.id === d.id)?.name).toBe('Find a book fast')
    expect(store.get(d.id)).toMatchObject({ depth: 'quick', draft: true, workspaceId: 'ws-aaaaaaaa' })
  })
  it('the same map in two projects makes two sets', () => {
    let ws = 'ws-aaaaaaaa'
    const store = new AppReconStore(dir, seal, () => ws)
    store.importDrafts(drafts(sample(), 'x'))
    ws = 'ws-bbbbbbbb'
    expect(store.importDrafts(drafts(sample(), 'x')).created).toHaveLength(8)
    expect(store.list()).toHaveLength(16)
  })
  it('new flows that need a login reuse the saved sign-in of the flow picked, without it ever being shown', () => {
    const store = new AppReconStore(dir, seal, () => 'ws-aaaaaaaa')
    const v = validateApp({ name: 'Staff', url: 'https://shelfmark.example.com/signin', signIn: 'saved', username: 'amina', password: 'Secret-pass-99' })
    if (!v.ok) throw new Error(v.error)
    const staff = store.save(v.value)
    const r = store.importDrafts(drafts(sample(), 'x'), { signInFrom: staff.id })
    const signed = r.created.find((a) => a.name === 'Add a new book')!
    expect(signed).toMatchObject({ signIn: 'saved', username: 'amina', hasPassword: true })
    expect(store.secrets(signed.id)).toEqual({ username: 'amina', password: 'Secret-pass-99' })
    expect(r.created.find((a) => a.name === 'Find a book in seconds')!.signIn).toBe('none')
    expect(JSON.stringify(r)).not.toContain('Secret-pass-99')
  })
})
