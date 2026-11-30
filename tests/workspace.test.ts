import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { WorkspaceStore } from '../src/main/workspace/store'
import { inWorkspace, isWorkspaceId, PERSONAL_WORKSPACE_ID, recentFirst, stampWorkspace, workspaceOf } from '../src/shared/workspace'
import { ProjectStore } from '../src/main/store/projectStore'
import { AppReconStore } from '../src/main/appRecon/store'
import { FootageStore } from '../src/main/footage/store'
import { MarketingStore } from '../src/main/marketing/store'
import { validateApp, type AppInput } from '../src/shared/appRecording'
import type { BusinessProfile } from '../src/shared/marketing'

const dirs: string[] = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'vg-ws-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const OTHER = 'ws-abc123abc123'

describe('workspace ids and helpers', () => {
  it('accepts only workspace ids', () => {
    expect(isWorkspaceId(PERSONAL_WORKSPACE_ID)).toBe(true)
    expect(isWorkspaceId(OTHER)).toBe(true)
    for (const bad of ['', 'ws-', 'ws-AB12CD', 'app-abc123', 'ws-../../x', 'ws-abc', null, 4]) expect(isWorkspaceId(bad)).toBe(false)
  })

  it('reads a record without a usable id as Personal', () => {
    expect(workspaceOf({})).toBe(PERSONAL_WORKSPACE_ID)
    expect(workspaceOf({ workspaceId: 'nonsense' })).toBe(PERSONAL_WORKSPACE_ID)
    expect(workspaceOf({ workspaceId: OTHER })).toBe(OTHER)
    expect(workspaceOf({ workspaceId: OTHER }, [PERSONAL_WORKSPACE_ID])).toBe(PERSONAL_WORKSPACE_ID)
  })

  it('filters by workspace', () => {
    const records: Array<{ n: number; workspaceId?: string }> = [{ n: 1 }, { n: 2, workspaceId: OTHER }, { n: 3, workspaceId: PERSONAL_WORKSPACE_ID }]
    expect(inWorkspace(records, PERSONAL_WORKSPACE_ID).map((r) => r.n)).toEqual([1, 3])
    expect(inWorkspace(records, OTHER).map((r) => r.n)).toEqual([2])
    expect(inWorkspace(records, PERSONAL_WORKSPACE_ID, [PERSONAL_WORKSPACE_ID]).map((r) => r.n)).toEqual([1, 2, 3])
  })

  it('stamps only a record that names no workspace yet', () => {
    expect(stampWorkspace({}, OTHER)).toEqual({ workspaceId: OTHER })
    expect(stampWorkspace({ workspaceId: PERSONAL_WORKSPACE_ID }, OTHER).workspaceId).toBe(PERSONAL_WORKSPACE_ID)
    expect('workspaceId' in stampWorkspace({}, undefined)).toBe(false)
    expect('workspaceId' in stampWorkspace({}, 'junk')).toBe(false)
  })
})

describe('WorkspaceStore', () => {
  it('always has Personal, without writing anything to read it', () => {
    const root = join(temp(), 'workspaces')
    const store = new WorkspaceStore(root)
    expect(store.list().map((w) => [w.id, w.name])).toEqual([[PERSONAL_WORKSPACE_ID, 'Personal']])
    expect(existsSync(root)).toBe(false)
  })

  it('creates a project and keeps it on disk', () => {
    const root = temp()
    const folder = temp()
    const made = new WorkspaceStore(root).create('  Taaweel  ')
    expect(isWorkspaceId(made.id)).toBe(true)
    new WorkspaceStore(root).update(made.id, {
      voicePersonality: ' A calm British narrator. ',
      pronunciations: [{ term: ' Taaweel ', sayAs: 'tah-weel', meaning: '' }, { term: '', sayAs: 'dropped' }],
      outputDir: folder
    })
    const read = new WorkspaceStore(root).get(made.id)!
    expect(read.name).toBe('Taaweel')
    expect(read.voicePersonality).toBe('A calm British narrator.')
    expect(read.pronunciations).toEqual([{ term: 'Taaweel', sayAs: 'tah-weel' }])
    expect(read.outputDir).toBe(resolve(folder))
    const file = JSON.parse(readFileSync(join(root, 'workspaces.json'), 'utf8'))
    expect(file.version).toBe(1)
    expect(file.workspaces).toHaveLength(2)
    expect(readdirSync(root)).toEqual(['workspaces.json'])
    expect(new WorkspaceStore(root).list().map((w) => w.name)).toEqual(['Personal', 'Taaweel'])
  })

  it('clears the folder and refuses one that is not a full path', () => {
    const store = new WorkspaceStore(temp())
    const w = store.create('A', { outputDir: temp() })
    expect(() => store.update(w.id, { outputDir: 'videos' })).toThrow(/folder/i)
    expect(store.update(w.id, { outputDir: null }).outputDir).toBeUndefined()
  })

  it('refuses empty, repeated and over-long names', () => {
    const store = new WorkspaceStore(temp())
    const a = store.create('Alpha')
    expect(() => store.create('   ')).toThrow(/name/i)
    expect(() => store.create('alpha')).toThrow(/already/i)
    expect(() => store.create('personal')).toThrow(/already/i)
    expect(() => store.create('x'.repeat(61))).toThrow(/under/i)
    expect(store.rename(a.id, 'ALPHA').name).toBe('ALPHA')
    store.archive(a.id)
    expect(() => store.create('Alpha')).toThrow(/archived/i)
  })

  it('keeps Personal: no rename, no archive, but settings can change', () => {
    const store = new WorkspaceStore(temp())
    expect(() => store.rename(PERSONAL_WORKSPACE_ID, 'Mine')).toThrow()
    expect(() => store.archive(PERSONAL_WORKSPACE_ID)).toThrow()
    expect(store.update(PERSONAL_WORKSPACE_ID, { name: 'Personal', voicePersonality: 'Cheerful' }).voicePersonality).toBe('Cheerful')
    expect(store.get(PERSONAL_WORKSPACE_ID)?.name).toBe('Personal')
    expect('remove' in store || 'delete' in store).toBe(false)
  })

  it('archives and restores; an archived project is not usable or editable', () => {
    const store = new WorkspaceStore(temp())
    const w = store.create('Old')
    expect(store.usable(w.id)).toBe(w.id)
    expect(store.archive(w.id).archived).toBe(true)
    expect(store.usable(w.id)).toBe(PERSONAL_WORKSPACE_ID)
    expect(() => store.update(w.id, { voicePersonality: 'x' })).toThrow(/restore/i)
    expect(store.restore(w.id).archived).toBeUndefined()
    expect(store.usable(w.id)).toBe(w.id)
    expect(store.usable('ws-missing000000')).toBe(PERSONAL_WORKSPACE_ID)
    expect(store.usable(undefined)).toBe(PERSONAL_WORKSPACE_ID)
    expect(() => store.update('ws-missing000000', {})).toThrow(/no longer/i)
  })

  it('lists recently used projects first', async () => {
    const store = new WorkspaceStore(temp())
    const a = store.create('Aaa')
    await new Promise((r) => setTimeout(r, 5))
    const b = store.create('Bbb')
    expect(recentFirst(store.list()).map((w) => w.id)).toEqual([b.id, a.id, PERSONAL_WORKSPACE_ID])
    await new Promise((r) => setTimeout(r, 5))
    const touched = store.touch(a.id)
    expect(touched.updatedAt).toBe(a.updatedAt)
    expect(recentFirst(store.list())[0].id).toBe(a.id)
  })

  it('keeps fields it does not know', () => {
    const root = temp()
    writeFileSync(join(root, 'workspaces.json'), JSON.stringify({ version: 1, later: { x: 1 }, workspaces: [{ id: OTHER, name: 'Kept', createdAt: 'a', updatedAt: 'b', brandKitId: 'brand-1' }] }))
    const store = new WorkspaceStore(root)
    store.update(OTHER, { voicePersonality: 'Deep' })
    const file = JSON.parse(readFileSync(join(root, 'workspaces.json'), 'utf8'))
    expect(file.later).toEqual({ x: 1 })
    expect(file.workspaces.find((w: { id: string }) => w.id === OTHER).brandKitId).toBe('brand-1')
  })

  it('never writes over a file from a newer version', () => {
    const root = temp()
    const text = JSON.stringify({ version: 2, workspaces: [{ id: OTHER, name: 'Future', createdAt: 'a', updatedAt: 'b' }] })
    writeFileSync(join(root, 'workspaces.json'), text)
    const store = new WorkspaceStore(root)
    expect(store.list().map((w) => w.name)).toEqual(['Personal', 'Future'])
    expect(() => store.create('New')).toThrow(/newer/i)
    expect(readFileSync(join(root, 'workspaces.json'), 'utf8')).toBe(text)
  })

  it('copies a damaged file aside before writing', () => {
    const root = temp()
    writeFileSync(join(root, 'workspaces.json'), '{ half a file')
    const store = new WorkspaceStore(root)
    expect(store.list().map((w) => w.name)).toEqual(['Personal'])
    store.create('Fresh')
    const aside = readdirSync(root).find((f) => f.includes('.damaged-'))!
    expect(readFileSync(join(root, aside), 'utf8')).toBe('{ half a file')
    expect(store.list().map((w) => w.name)).toEqual(['Personal', 'Fresh'])
  })

  it('does not treat a file it cannot open as empty', () => {
    const root = temp()
    mkdirSync(join(root, 'workspaces.json'))
    expect(() => new WorkspaceStore(root).create('X')).toThrow(/could not be opened/i)
  })
})

describe('new records join the current workspace; old ones are left alone', () => {
  const app = (name: string, url: string): AppInput => {
    const v = validateApp({ name, url, signIn: 'none' })
    if (!v.ok) throw new Error(v.error)
    return v.value
  }
  const seal = { enc: (s: string) => s, dec: (s: string) => s }

  it('Create videos', () => {
    let current = PERSONAL_WORKSPACE_ID
    const root = temp()
    const store = new ProjectStore(root, () => current)
    current = OTHER
    const a = store.create('p', 'one')
    expect(store.readMeta(a.id)?.workspaceId).toBe(OTHER)
    // the workspace current when the person clicked wins over the one current now
    const b = store.create('p', 'two', PERSONAL_WORKSPACE_ID)
    expect(store.readMeta(b.id)?.workspaceId).toBe(PERSONAL_WORKSPACE_ID)
    store.setStatus(a.id, 'done')
    expect(store.readMeta(a.id)?.workspaceId).toBe(OTHER)
    const plain = new ProjectStore(root)
    expect(plain.readMeta(plain.create('p', 'three').id)?.workspaceId).toBeUndefined()
  })

  it('recorded apps', () => {
    const root = temp()
    const old = new AppReconStore(root, seal).save(app('Old', 'https://old.example.com'))
    expect(old.workspaceId).toBeUndefined()
    let current = OTHER
    const store = new AppReconStore(root, seal, () => current)
    // saving an old app again does not move it
    expect(store.save({ ...app('Old', 'https://old.example.com'), id: old.id }).workspaceId).toBeUndefined()
    const made = store.save(app('New', 'https://new.example.com'))
    expect(made.workspaceId).toBe(OTHER)
    current = PERSONAL_WORKSPACE_ID
    expect(store.save({ ...app('New', 'https://new.example.com'), id: made.id }).workspaceId).toBe(OTHER)
    store.saveRun({ ...store.newRun(made.id), finishedAt: new Date().toISOString() })
    expect(store.get(made.id)?.workspaceId).toBe(OTHER)
    expect(inWorkspace(store.list(), PERSONAL_WORKSPACE_ID).map((a) => a.id)).toEqual([old.id])
  })

  it('footage projects', () => {
    const root = temp()
    const old = new FootageStore(root).create('Old', [])
    const store = new FootageStore(root, () => OTHER)
    const made = store.create('New', [])
    expect(made.workspaceId).toBe(OTHER)
    store.update(old.id, (p) => { p.name = 'Old again' })
    expect(store.read(old.id)?.workspaceId).toBeUndefined()
    expect(inWorkspace(store.list(), OTHER).map((p) => p.id)).toEqual([made.id])
  })

  it('business profiles', () => {
    const root = temp()
    const profile = (id: string, domain: string): BusinessProfile => ({ id, domain, name: domain, tagline: '', about: '', services: [], brand: { colors: [] }, cards: [], siteMd: 'site.md', notes: [], createdAt: 'a', updatedAt: 'a' })
    new MarketingStore(root).save(profile('biz-aaaaaaaaaaaa', 'old.com'))
    let current = OTHER
    const store = new MarketingStore(root, () => current)
    expect(store.save(profile('biz-aaaaaaaaaaaa', 'old.com')).workspaceId).toBeUndefined()
    expect(store.save(profile('biz-bbbbbbbbbbbb', 'new.com')).workspaceId).toBe(OTHER)
    current = PERSONAL_WORKSPACE_ID
    // the background read saves again with the object it started from
    expect(store.save(profile('biz-bbbbbbbbbbbb', 'new.com')).workspaceId).toBe(OTHER)
    expect(store.get('biz-bbbbbbbbbbbb')?.workspaceId).toBe(OTHER)
  })
})
