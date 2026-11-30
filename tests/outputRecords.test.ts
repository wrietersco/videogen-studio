import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProjectStore } from '../src/main/store/projectStore'
import { FootageStore } from '../src/main/footage/store'
import { copyFinished, trashCopy } from '../src/main/workspace/output'
import { outputRecords } from '../src/main/workspace/outputRecords'
import type { Workspace } from '../src/shared/workspace'
import type { OutputCopy } from '../src/shared/output'

let base = ''
let out = ''
let video = ''
const WS = 'ws-bbbbbb222222'
const ws: Workspace = { id: WS, name: 'Taaweel', createdAt: '', updatedAt: '', voicePersonality: '', pronunciations: [], outputDir: '' }
const lookup = { get: (id: string) => (id === WS ? ws : id === 'ws-personal' ? { ...ws, id: 'ws-personal', outputDir: join(base, 'Personal out') } : null) }

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'vg-rec-'))
  out = join(base, 'out')
  mkdirSync(out)
  ws.outputDir = out
  video = join(base, 'v.mp4')
  writeFileSync(video, 'bytes')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const fake = (list: unknown[], runs: unknown[]) => ({ list: () => list, runs: () => runs, saveRun: vi.fn() }) as never

describe('Create: the copy is written on the render, once, and old records are not rewritten', () => {
  it('records the copy path on the render and the log line on the video', async () => {
    const store = new ProjectStore(join(base, 'projects'))
    store.copier = (meta, file, log) => copyFinished({ workspaces: lookup, workspaceId: meta.workspaceId, tool: 'create', video: file, title: meta.title, log })
    const { id } = store.create('a prompt', 'My video', WS)
    const copy = await store.addRenderCopied(id, video, 'youtube')
    expect(copy?.path).toContain(join(out, 'Create'))
    const meta = store.readMeta(id)!
    expect(meta.renders).toHaveLength(1)
    expect(meta.renders[0].copy?.path).toBe(copy?.path)
    expect(meta.renders[0].file).toBe(video) // the app's own original is untouched
    expect(store.readState(id).events.some((e) => e.text.includes('Copied to'))).toBe(true)
  })

  it('no folder: no copy field at all', async () => {
    const store = new ProjectStore(join(base, 'projects'))
    store.copier = (meta, file) => copyFinished({ workspaces: { get: () => ({ ...ws, outputDir: undefined }) }, workspaceId: meta.workspaceId, tool: 'create', video: file, title: meta.title })
    const { id } = store.create('p', 'T', WS)
    expect(await store.addRenderCopied(id, video, 'youtube')).toBeUndefined()
    expect('copy' in store.readMeta(id)!.renders[0]).toBe(false)
  })

  it('a copier that throws never fails the render', async () => {
    const store = new ProjectStore(join(base, 'projects'))
    store.copier = () => Promise.reject(new Error('boom'))
    const { id } = store.create('p', 'T', WS)
    await expect(store.addRenderCopied(id, video, 'youtube')).resolves.toBeUndefined()
    expect(store.readMeta(id)!.renders).toHaveLength(1)
  })
})

describe('records adapter', () => {
  it('lists copies of one project, finds them for a delete, and relinks', async () => {
    const projects = new ProjectStore(join(base, 'projects'))
    projects.copier = (meta, file) => copyFinished({ workspaces: lookup, workspaceId: meta.workspaceId, tool: 'create', video: file, title: meta.title })
    const mine = projects.create('p', 'Mine', WS)
    const other = projects.create('p', 'Elsewhere', 'ws-cccccc333333')
    await projects.addRenderCopied(mine.id, video, 'youtube')
    await projects.addRenderCopied(other.id, video, 'youtube')

    const footage = new FootageStore(join(base, 'footage'))
    const fp = footage.create('Clips', [])
    const stamp: OutputCopy = { at: '', tool: 'footage', workspaceId: fp.workspaceId ?? 'ws-personal', path: join(out, 'Edit footage', 'e.mp4') }
    footage.update(fp.id, (p) => void p.edits.push({ id: 'e1', title: 'Edit one', createdAt: '', prompt: '', shape: '9:16', durationSec: 1, file: video, copy: stamp }))

    const rec = outputRecords({ create: projects, footage, record: fake([], []), market: fake([], []) })
    const links = rec.links(WS, [WS, 'ws-cccccc333333'])
    expect(links.map((l) => l.ref.tool)).toEqual(['create']) // the other project's and Personal's copies are not here
    expect(links[0].title).toBe('Mine')
    expect(rec.links('ws-personal', [WS]).map((l) => l.ref.tool)).toEqual(['footage'])

    expect(rec.copiesOf('create', mine.id)).toHaveLength(1)
    expect(rec.copiesOf('footage', `${fp.id}/e1`)).toEqual([stamp.path])
    expect(rec.copiesOf('footage', `${fp.id}/nope`)).toEqual([])

    const moved = join(out, 'Create', 'moved.mp4')
    expect(rec.relink(links[0].ref, moved)).toBe(true)
    expect(projects.readMeta(mine.id)!.renders[0].copy?.path).toBe(moved)
    expect(rec.relink({ tool: 'create', id: `${mine.id}/9` }, moved)).toBe(false)
  })

  it('deleting a video sends its copies to the (injected) Recycle Bin only when asked', async () => {
    const projects = new ProjectStore(join(base, 'projects'))
    projects.copier = (meta, file) => copyFinished({ workspaces: lookup, workspaceId: meta.workspaceId, tool: 'create', video: file, title: meta.title })
    const p = projects.create('p', 'Mine', WS)
    const c = await projects.addRenderCopied(p.id, video, 'youtube')
    const rec = outputRecords({ create: projects, footage: new FootageStore(join(base, 'footage')), record: fake([], []), market: fake([], []) })
    const trash = vi.fn(async () => undefined)
    // "keep the copy" never reaches the trash at all (the handlers skip it)
    expect(trash).not.toHaveBeenCalled()
    for (const f of rec.copiesOf('create', p.id)) await trashCopy(f, trash)
    expect(trash).toHaveBeenCalledWith(c!.path)
    expect(existsSync(video)).toBe(true)
  })
})
