import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dlg = vi.hoisted(() => ({ dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] as string[] }), showSaveDialog: async () => ({ canceled: true }) } }))
vi.mock('electron', () => ({ dialog: dlg.dialog, default: { dialog: dlg.dialog } }))

import { installRegistry } from '../src/main/agent/registry'
import { mapTools } from '../src/main/agent/mapTools'
import { loadMapFile, loadedMap } from '../src/main/appRecon/productMap/importer'
import { AppReconStore } from '../src/main/appRecon/store'
import { mapToFlows } from '../src/shared/productMapFlows'

const SAMPLE = join(__dirname, '..', 'resources', 'skills', 'product-map', 'examples', 'sample.product-map.json')
const seal = { enc: (s: string) => `enc:${Buffer.from(s).toString('base64')}`, dec: (s: string) => Buffer.from(s.slice(4), 'base64').toString() }
const ctx = { window: () => null, confirm: async () => true }
const run = (a: any): Promise<any> => mapTools().find((t) => t.name === 'import_product_map')!.run(a, ctx)

let dir: string
let store: AppReconStore

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentmap-'))
  store = new AppReconStore(dir, seal as never, () => 'ws-personal')
  const reg: Record<string, any> = {}
  const ipc = { handle: (c: string, h: any) => void (reg[c] = h) }
  installRegistry(ipc as never)
  // the same shapes as the app's handlers (appRecon/ipc.ts), over the real importer and store
  ipc.handle('apprec:mapOpen', async () => {
    const r = await dlg.dialog.showOpenDialog()
    return r.canceled ? { ok: false, cancelled: true, fileName: '', errors: [], warnings: [] } : loadMapFile(r.filePaths[0])
  })
  ipc.handle('apprec:mapImport', (_e, token: unknown, opts?: any) => {
    const entry = loadedMap(token)
    if (!entry) return { ok: false, error: 'Open the product map again first' }
    const drafts = mapToFlows(entry.map, { mapName: entry.map.product.name, importedAt: new Date().toISOString(), jobIds: opts?.jobIds })
    const r = store.importDrafts(drafts.map((x) => ({ input: x.input, source: x.source })), {})
    return { ok: true, created: r.created.length, updated: r.updated.length, skipped: r.skipped, dropped: [] }
  })
  ipc.handle('apprec:state', () => ({ apps: store.list(), runs: [], current: null }))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('import_product_map', () => {
  it('imports from inline JSON (object) with no dialog and removes its temp file', async () => {
    const map = JSON.parse(readFileSync(SAMPLE, 'utf8'))
    const before = existsSync(join(tmpdir(), 'videogen-agent-maps')) ? readdirSync(join(tmpdir(), 'videogen-agent-maps')).length : 0
    const r = await run({ map_json: map })
    expect(r.ok).toBe(true)
    expect(r.token).toBeTruthy()
    expect(r.product).toBe(map.product.name)
    expect(r.jobs.length).toBe(map.jobs.length)
    expect(r.created).toBe(map.jobs.length)
    expect(r.appIds).toHaveLength(map.jobs.length)
    expect(JSON.stringify(r).length).toBeLessThan(4000)
    const after = readdirSync(join(tmpdir(), 'videogen-agent-maps')).length
    expect(after).toBe(before)
  })

  it('re-import refreshes untouched drafts instead of duplicating them', async () => {
    const text = readFileSync(SAMPLE, 'utf8')
    const r = await run({ map_json: text })
    expect(r.ok).toBe(true)
    expect(r.created).toBe(0)
    expect(r.updated + r.skipped.length).toBe(r.jobs.length)
    expect(store.list().length).toBe(r.jobs.length)
  })

  it('job_ids limits the flows', async () => {
    const text = readFileSync(SAMPLE, 'utf8')
    const first = JSON.parse(text).jobs[0].id
    const r = await run({ map_json: text, job_ids: [first] })
    expect(r.ok).toBe(true)
    expect(r.jobs).toHaveLength(1)
    expect(r.appIds).toHaveLength(1)
  })

  it('an invalid map comes back as a readable list, not a blob', async () => {
    const r = await run({ map_json: '{ "schemaVersion": 1, "jobs": [] }' })
    expect(r.ok).toBe(false)
    expect(r.stage).toBe('open')
    expect(Array.isArray(r.errors)).toBe(true)
    expect(r.errors.length).toBeGreaterThan(0)
    expect(typeof r.errors[0]).toBe('string')
    expect(r.hint).toMatch(/apprec_skill_prompt/)
    const none = await run({})
    expect(none.ok).toBe(false)
    expect(none.errors[0]).toMatch(/path .* or map_json/)
  })

  it('works from a file path too, and apprec_map_open takes map_json', async () => {
    const r = await run({ path: SAMPLE })
    expect(r.ok).toBe(true)
    const open: any = await mapTools().find((t) => t.name === 'apprec_map_open')!.run({ map_json: readFileSync(SAMPLE, 'utf8') }, ctx)
    expect(open.ok).toBe(true)
    expect(open.summary.counts.jobs).toBeGreaterThan(0)
  })
})
