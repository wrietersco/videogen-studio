import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OUTPUT_FOLDERS, OUTPUT_MARKER } from '../src/shared/output'
import type { Workspace } from '../src/shared/workspace'
import {
  canLink,
  checkRoot,
  copyFileName,
  copyFinished,
  freeName,
  isOwnedFile,
  OutputWatcher,
  ownedDir,
  prepareOwned,
  recreateRoot,
  safeFileName,
  scanOutput,
  stampName,
  trashCopy,
  type LinkedCopy
} from '../src/main/workspace/output'

let base = ''
let root = ''
let video = ''

const ws = (outputDir?: string, id = 'ws-aaaaaa111111'): Workspace => ({ id, name: 'Taaweel', createdAt: '', updatedAt: '', voicePersonality: '', pronunciations: [], ...(outputDir ? { outputDir } : {}) })
const lookup = (w: Workspace) => ({ get: (id: string) => (id === w.id ? w : null) })
const WHEN = new Date(2026, 10, 30, 14, 5)

/** a drive letter that does not exist on this machine (never C:) */
function fakeDrive(): string | null {
  if (process.platform !== 'win32') return null
  for (const l of 'ZYXWVUTSRQPONMLKJIHGFEDC') if (!existsSync(`${l}:\\`)) return `${l}:`
  return null
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'vg-out-'))
  root = join(base, 'My videos')
  mkdirSync(root)
  video = join(base, 'source.mp4')
  writeFileSync(video, 'video-bytes')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('file names', () => {
  it('makes a title safe for Windows', () => {
    expect(safeFileName('Sign up: step 1/2 "quick" <fast>?')).toBe('Sign up step 1 2 quick fast')
    expect(safeFileName('  ..trailing dots... ')).toBe('..trailing dots')
    expect(safeFileName('CON')).toBe('CON video')
    expect(safeFileName('')).toBe('Video')
    expect(safeFileName('a'.repeat(200)).length).toBeLessThanOrEqual(80)
    expect(safeFileName('..\\..\\evil')).not.toMatch(/[\\/]/)
  })
  it('stamps names as yyyy-mm-dd hh.mm without colons', () => {
    expect(stampName(WHEN)).toBe('2026-11-30 14.05')
    expect(copyFileName('Taaweel tour', WHEN)).toBe('Taaweel tour - 2026-11-30 14.05.mp4')
  })
  it('adds a suffix instead of overwriting', () => {
    const taken = new Set([join('d', 'a.mp4'), join('d', 'a (2).mp4')])
    expect(freeName('d', 'a.mp4', (p) => taken.has(p))).toBe('a (3).mp4')
    expect(freeName('d', 'b.mp4', (p) => taken.has(p))).toBe('b.mp4')
  })
})

describe('copying a finished video in', () => {
  it('does nothing when the project has no folder', async () => {
    const w = ws()
    expect(await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x' })).toBeUndefined()
  })

  it('copies (never moves) into the tool subfolder, with a marker, and records the path', async () => {
    const w = ws(root)
    const log: string[] = []
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'record', video, title: 'Sign up flow', when: WHEN, log: (l) => log.push(l) })
    expect(c?.path).toBe(join(root, 'Record an app', 'Sign up flow - 2026-11-30 14.05.mp4'))
    expect(readFileSync(c!.path!, 'utf8')).toBe('video-bytes')
    expect(existsSync(video)).toBe(true) // the original stays
    expect(existsSync(join(root, 'Record an app', OUTPUT_MARKER))).toBe(true)
    expect(readdirSync(join(root, 'Record an app')).some((n) => n.endsWith('.part'))).toBe(false)
    expect(log.join(' ')).toContain('Copied to')
    // the other subfolders are not made until they are needed
    expect(existsSync(join(root, 'Create'))).toBe(false)
  })

  it('a record with no project goes to Personal', async () => {
    const w = ws(root, 'ws-personal')
    const c = await copyFinished({ workspaces: lookup(w), tool: 'create', video, title: 'x', when: WHEN })
    expect(c?.workspaceId).toBe('ws-personal')
    expect(c?.path).toContain('Create')
  })

  it('never overwrites: the same name twice gets a suffix, and a file the person put there stays', async () => {
    const w = ws(root)
    const first = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'Same', when: WHEN })
    const dir = join(root, 'Create')
    writeFileSync(join(dir, 'Same - 2026-11-30 14.05 (2).mp4'), 'mine')
    const second = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'Same', when: WHEN })
    const third = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'Same', when: WHEN })
    expect(first?.path).toMatch(/Same - 2026-11-30 14\.05\.mp4$/)
    expect(second?.path).toMatch(/\(3\)\.mp4$/)
    expect(third?.path).toMatch(/\(4\)\.mp4$/)
    expect(readFileSync(join(dir, 'Same - 2026-11-30 14.05 (2).mp4'), 'utf8')).toBe('mine')
  })

  it('a title with path tricks cannot leave the owned subfolder', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'market', video, title: '..\\..\\..\\escape', when: WHEN })
    expect(join(c!.path!, '..')).toBe(join(root, 'Market my business'))
    expect(readdirSync(base).sort()).toEqual(['My videos', 'source.mp4'])
  })

  it('writes nothing outside the four owned subfolders', async () => {
    const w = ws(root)
    writeFileSync(join(root, 'notes.txt'), 'keep')
    for (const tool of ['create', 'record', 'footage', 'market'] as const) await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool, video, title: tool, when: WHEN })
    expect(readdirSync(root).sort()).toEqual(['Create', 'Edit footage', 'Market my business', 'Record an app', 'notes.txt'])
    expect(readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('keep')
    expect(Object.values(OUTPUT_FOLDERS).sort()).toEqual(readdirSync(root).filter((n) => n !== 'notes.txt').sort())
  })

  it('leaves a folder of the same name that someone else made alone', async () => {
    const w = ws(root)
    mkdirSync(join(root, 'Create'))
    writeFileSync(join(root, 'Create', 'theirs.mp4'), 'theirs')
    const log: string[] = []
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', log: (l) => log.push(l) })
    expect(c?.path).toBeUndefined()
    expect(c?.note).toContain('left alone')
    expect(readdirSync(join(root, 'Create'))).toEqual(['theirs.mp4'])
    expect(log.length).toBe(1)
  })

  it('an empty folder of that name is adopted with the marker', async () => {
    const w = ws(root)
    mkdirSync(join(root, 'Create'))
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', when: WHEN })
    expect(c?.path).toBeTruthy()
    expect(existsSync(join(root, 'Create', OUTPUT_MARKER))).toBe(true)
  })

  it('a missing source video is a note, never a throw', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video: join(base, 'gone.mp4'), title: 'x' })
    expect(c?.path).toBeUndefined()
    expect(c?.note).toMatch(/could not be found/)
  })

  it('a log that throws never fails the copy', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', log: () => { throw new Error('boom') } })
    expect(c?.path).toBeTruthy()
  })
})

describe('a missing drive or folder', () => {
  it('warns on a drive that is not there, keeps the video, and creates nothing', async () => {
    const drive = fakeDrive()
    if (!drive) return
    const dir = `${drive}\\Videos\\Taaweel`
    const w = ws(dir)
    expect(checkRoot(dir)).toEqual({ state: 'no-drive', drive: false })
    const log: string[] = []
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', log: (l) => log.push(l) })
    expect(c?.path).toBeUndefined()
    expect(c?.note).toBe('The folder for project “Taaweel” can’t be found. Is the drive connected?')
    expect(existsSync(`${drive}\\`)).toBe(false)
    expect(log.join(' ')).toContain('kept in the app')
    expect(existsSync(video)).toBe(true)
  })

  it('never falls back to C: when the folder is missing', async () => {
    const drive = fakeDrive()
    if (!drive) return
    const before = readdirSync('C:\\').length
    const w = ws(`${drive}\\Anything`)
    await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'record', video, title: 'x' })
    expect(readdirSync('C:\\').length).toBe(before)
    await expect(recreateRoot(w)).resolves.toMatchObject({ ok: false })
    expect(existsSync(`${drive}\\Anything`)).toBe(false)
  })

  it('drive there, folder gone: warns, and only recreates when asked', async () => {
    const dir = join(base, 'Deleted folder')
    const w = ws(dir)
    expect(checkRoot(dir).state).toBe('no-folder')
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x' })
    expect(c?.path).toBeUndefined()
    expect(c?.note).toContain('has been moved or deleted')
    expect(existsSync(dir)).toBe(false) // not made behind the person's back
    expect((await recreateRoot(w)).ok).toBe(true)
    expect(existsSync(dir)).toBe(true)
    const again = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x' })
    expect(again?.path).toBeTruthy()
  })

  it('a file where the folder should be is reported', () => {
    const file = join(base, 'afile')
    writeFileSync(file, 'x')
    expect(checkRoot(file).state).toBe('not-a-folder')
    expect(scanOutput(ws(file), []).message).toContain('not a folder')
  })
})

describe('deleting goes to the Recycle Bin', () => {
  it('sends an owned copy through the injected trash, never a hard delete', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', when: WHEN })
    const trash = vi.fn(async () => undefined)
    const r = await trashCopy(c!.path, trash)
    expect(r).toEqual({ ok: true, trashed: true })
    expect(trash).toHaveBeenCalledWith(c!.path)
    expect(existsSync(c!.path!)).toBe(true) // only the injected trash would remove it
  })

  it('leaves a file outside our folders alone', async () => {
    const trash = vi.fn(async () => undefined)
    const r = await trashCopy(video, trash)
    expect(r.ok).toBe(false)
    expect(trash).not.toHaveBeenCalled()
    expect(existsSync(video)).toBe(true)
    expect(isOwnedFile(video)).toBe(false)
  })

  it('a copy already gone is fine; a trash that fails is reported, not thrown', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'x', when: WHEN })
    expect(await trashCopy(join(root, 'Create', 'nope.mp4'), vi.fn())).toEqual({ ok: true, trashed: false })
    expect(await trashCopy(undefined, vi.fn())).toEqual({ ok: true, trashed: false })
    const bad = await trashCopy(c!.path, async () => { throw new Error('locked') })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('Recycle Bin')
  })

  it('never trashes the marker file', async () => {
    const dir = (await prepareOwned(root, 'create')) as { ok: true; dir: string }
    expect(isOwnedFile(join(dir.dir, OUTPUT_MARKER))).toBe(false)
  })
})

describe('owned folders', () => {
  it('ownedDir always sits directly inside the project folder', () => {
    expect(ownedDir(root, 'footage')).toBe(join(root, 'Edit footage'))
  })
})

describe('mirroring what is really there', () => {
  const link = (path: string, id = 'r1', tool: LinkedCopy['ref']['tool'] = 'create'): LinkedCopy => ({ ref: { tool, id }, path, title: 'A video' })

  it('lists linked, added by you, and missing copies', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'Mine', when: WHEN })
    const dir = join(root, 'Create')
    writeFileSync(join(dir, 'from explorer.mp4'), 'added')
    const gone = join(dir, 'deleted later.mp4')
    const l = scanOutput(w, [link(c!.path!), link(gone, 'r2')])
    expect(l.state).toBe('ok')
    const tab = l.tools.find((t) => t.tool === 'create')!
    const by = Object.fromEntries(tab.files.map((f) => [f.name, f.link]))
    expect(by['Mine - 2026-11-30 14.05.mp4']).toBe('linked')
    expect(by['from explorer.mp4']).toBe('added')
    expect(by['deleted later.mp4']).toBe('missing')
    expect(tab.files.find((f) => f.link === 'missing')?.ref).toEqual({ tool: 'create', id: 'r2' })
    expect(tab.files.some((f) => f.name === OUTPUT_MARKER)).toBe(false)
    // listing never changes anything: the added file is untouched
    expect(readFileSync(join(dir, 'from explorer.mp4'), 'utf8')).toBe('added')
  })

  it('a rename in Explorer shows as missing plus added', async () => {
    const w = ws(root)
    const c = await copyFinished({ workspaces: lookup(w), workspaceId: w.id, tool: 'create', video, title: 'Mine', when: WHEN })
    const renamed = join(root, 'Create', 'renamed.mp4')
    renameSync(c!.path!, renamed)
    const tab = scanOutput(w, [link(c!.path!)]).tools.find((t) => t.tool === 'create')!
    expect(tab.files.map((f) => `${f.name}:${f.link}`).sort()).toEqual(['Mine - 2026-11-30 14.05.mp4:missing', 'renamed.mp4:added'])
    // locate: only a file inside the owned subfolder can be linked
    expect(await canLink(w, 'create', renamed)).toBe(true)
    expect(await canLink(w, 'create', video)).toBe(false)
    expect(await canLink(w, 'record', renamed)).toBe(false)
  })

  it('copies kept in an older folder are not shown as missing in the new one', async () => {
    const w = ws(root)
    const tab = scanOutput(w, [link(join(base, 'Old folder', 'Create', 'x.mp4'))]).tools.find((t) => t.tool === 'create')!
    expect(tab.files).toEqual([])
  })

  it('does not list files in other places, hidden files or half-copied files', async () => {
    const w = ws(root)
    await prepareOwned(root, 'create')
    const dir = join(root, 'Create')
    writeFileSync(join(dir, '.x.mp4.part'), 'p')
    writeFileSync(join(dir, '.hidden.mp4'), 'p')
    mkdirSync(join(dir, 'subfolder'))
    expect(scanOutput(w, []).tools.find((t) => t.tool === 'create')!.files).toEqual([])
  })

  it('reports a drive that is not there instead of listing', () => {
    const drive = fakeDrive()
    if (!drive) return
    const l = scanOutput(ws(`${drive}\\V`), [])
    expect(l.state).toBe('no-drive')
    expect(l.message).toContain('Is the drive connected?')
    expect(l.tools).toHaveLength(4)
    expect(l.tools.every((t) => !t.exists && t.files.length === 0)).toBe(true)
  })
})

describe('the watcher', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('notices files added, renamed and deleted in Explorer', async () => {
    const w = ws(root)
    await prepareOwned(root, 'create')
    const dir = join(root, 'Create')
    const names = () => scanOutput(w, []).tools.find((t) => t.tool === 'create')!.files.map((f) => f.name).sort()
    const seen: string[][] = []
    const watcher = new OutputWatcher({
      dirs: () => [root, join(root, 'Create')],
      snapshot: () => JSON.stringify(scanOutput(w, [])),
      onChange: () => seen.push(names()),
      debounceMs: 40,
      pollMs: 120
    })
    watcher.start()
    try {
      await wait(150)
      seen.length = 0
      writeFileSync(join(dir, 'a.mp4'), 'a')
      await wait(400)
      expect(seen.at(-1)).toEqual(['a.mp4'])
      renameSync(join(dir, 'a.mp4'), join(dir, 'b.mp4'))
      await wait(400)
      expect(seen.at(-1)).toEqual(['b.mp4'])
      rmSync(join(dir, 'b.mp4'))
      await wait(400)
      expect(seen.at(-1)).toEqual([])
      expect(watcher.watching.length).toBeGreaterThan(0)
    } finally {
      watcher.stop()
    }
    expect(watcher.watching).toEqual([])
  })

  it('a poll alone still notices changes when no events arrive', async () => {
    const w = ws(root)
    await prepareOwned(root, 'create')
    const onChange = vi.fn()
    const quiet = (() => ({ close() {}, on() {} })) as unknown as typeof import('node:fs').watch
    const watcher = new OutputWatcher({
      dirs: () => [join(root, 'Create')],
      snapshot: () => JSON.stringify(scanOutput(w, [])),
      onChange,
      debounceMs: 20,
      pollMs: 60,
      watch: quiet
    })
    watcher.start()
    try {
      await wait(150)
      onChange.mockClear()
      writeFileSync(join(root, 'Create', 'c.mp4'), 'c')
      await wait(300)
      expect(onChange).toHaveBeenCalled()
    } finally {
      watcher.stop()
    }
  })

  it('a folder that appears later (first use) is picked up', async () => {
    const w = ws(root)
    const onChange = vi.fn()
    const watcher = new OutputWatcher({
      dirs: () => [root, join(root, 'Create')],
      snapshot: () => JSON.stringify(scanOutput(w, [])),
      onChange,
      debounceMs: 30,
      pollMs: 100
    })
    watcher.start()
    try {
      await wait(150)
      await prepareOwned(root, 'create')
      await wait(400)
      writeFileSync(join(root, 'Create', 'late.mp4'), 'x')
      await wait(400)
      expect(watcher.watching.some((p) => p.endsWith('Create'))).toBe(true)
      expect(onChange.mock.calls.length).toBeGreaterThan(1)
    } finally {
      watcher.stop()
    }
  })
})
