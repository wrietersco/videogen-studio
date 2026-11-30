import { copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { existsSync, mkdirSync, readdirSync, statSync, watch as fsWatch, writeFileSync, type FSWatcher } from 'node:fs'
import { basename, dirname, extname, join, parse, resolve } from 'node:path'
import {
  missingFolderMessage,
  OUTPUT_FOLDERS,
  OUTPUT_MARKER,
  OUTPUT_TOOLS,
  type OutputCopy,
  type OutputFileRow,
  type OutputFolderState,
  type OutputListing,
  type OutputRecordRef,
  type OutputTool
} from '../../shared/output'
import { PERSONAL_WORKSPACE_ID, type Workspace } from '../../shared/workspace'

/**
 * The managed project output folder.
 *
 * Rules this file keeps:
 *  - only the four subfolders the app owns (OUTPUT_FOLDERS) inside the project's folder are ever written to;
 *  - finished videos are COPIED in, never moved, never over an existing file;
 *  - a missing folder or drive never falls back to another place, and never fails a video;
 *  - deletes go through `trash` (the Recycle Bin), and only for files in a subfolder that carries our marker.
 */

/** the part of the projects store this file needs */
export interface WorkspaceLookup {
  get(id: string): Workspace | null
}

export type TrashFn = (path: string) => Promise<void>

// ------------------------------------------------------------------ names

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** a title made safe as a Windows file name (no forbidden characters, no trailing dots or spaces, no reserved names) */
export function safeFileName(title: string, max = 80): string {
  let s = String(title ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > max) s = s.slice(0, max).trim()
  s = s.replace(/[. ]+$/g, '')
  if (!s || RESERVED.test(s)) s = s ? `${s} video` : 'Video'
  return s
}

const two = (n: number) => String(n).padStart(2, '0')

/** `2026-11-30 14.05` — colons are not allowed in Windows names */
export function stampName(d: Date): string {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`
}

/** `<title> - <date time>.mp4` */
export function copyFileName(title: string, when: Date, ext = '.mp4'): string {
  return `${safeFileName(title)} - ${stampName(when)}${ext}`
}

/** the first free name in `dir`: `name.mp4`, `name (2).mp4`, `name (3).mp4` … */
export function freeName(dir: string, name: string, exists: (p: string) => boolean = existsSync): string {
  if (!exists(join(dir, name))) return name
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 2; n < 10000; n++) {
    const next = `${stem} (${n})${ext}`
    if (!exists(join(dir, next))) return next
  }
  return `${stem} (${Date.now()})${ext}`
}

// ------------------------------------------------------------------ the folder

export interface RootCheck {
  state: OutputFolderState
  /** the drive (or share) the path lives on is there */
  drive: boolean
}

/** whether the project's folder can be used right now. Never creates anything. */
export function checkRoot(outputDir: string | undefined): RootCheck {
  if (!outputDir) return { state: 'none', drive: true }
  const root = parse(resolve(outputDir)).root
  const drive = !root || existsSync(root)
  if (!drive) return { state: 'no-drive', drive: false }
  try {
    return { state: statSync(outputDir).isDirectory() ? 'ok' : 'not-a-folder', drive: true }
  } catch {
    return { state: 'no-folder', drive: true }
  }
}

const sameFolder = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

/** the owned subfolder for a tool; throws if it would not sit directly inside the project's folder */
export function ownedDir(outputDir: string, tool: OutputTool): string {
  const dir = join(resolve(outputDir), OUTPUT_FOLDERS[tool])
  if (!sameFolder(dirname(dir), outputDir) || basename(dir) !== OUTPUT_FOLDERS[tool]) throw new Error('That folder is not one VideoGen Studio owns.')
  return dir
}

const MARKER_TEXT =
  'This folder is managed by VideoGen Studio.\r\n' +
  'Finished videos are copied here for you. You can open, rename, move or delete them.\r\n' +
  'Files you add yourself are listed in the app but never changed.\r\n'

const isVideoish = (n: string) => !n.startsWith('.') && !n.endsWith('.part') && n !== OUTPUT_MARKER

function hasMarker(dir: string): boolean {
  return existsSync(join(dir, OUTPUT_MARKER))
}

/**
 * The tool's subfolder, made on first use with the marker file. A folder of that name that someone else
 * made (has files, no marker) is left alone.
 */
export async function prepareOwned(outputDir: string, tool: OutputTool): Promise<{ ok: true; dir: string } | { ok: false; message: string }> {
  const dir = ownedDir(outputDir, tool)
  try {
    if (!existsSync(dir)) await mkdir(dir) // not recursive: the project's folder itself must already be there
    else if (!statSync(dir).isDirectory()) return { ok: false, message: `There is a file called “${OUTPUT_FOLDERS[tool]}” in the project folder, so the video could not be copied there.` }
    if (!hasMarker(dir)) {
      const others = readdirSync(dir).filter((n) => n !== OUTPUT_MARKER)
      if (others.length) return { ok: false, message: `A folder called “${OUTPUT_FOLDERS[tool]}” was already in the project folder and was not made by VideoGen Studio, so it was left alone.` }
      writeFileSync(join(dir, OUTPUT_MARKER), MARKER_TEXT, { flag: 'wx' })
    }
    return { ok: true, dir }
  } catch (err) {
    return { ok: false, message: `The project folder could not be written to (${shortError(err)}).` }
  }
}

function shortError(err: unknown): string {
  const e = err as NodeJS.ErrnoException
  const code = e?.code ? `${e.code}: ` : ''
  return (code + String(e?.message ?? err)).slice(0, 140)
}

// ------------------------------------------------------------------ copying in

/** what a tool's finish point calls (the app binds the projects store into it) */
export type Deliver = (input: Omit<CopyInput, 'workspaces'>) => Promise<OutputCopy | undefined>

export interface CopyInput {
  workspaces: WorkspaceLookup
  /** the record's own project; absent means Personal */
  workspaceId?: string
  tool: OutputTool
  /** the finished video in the app's own data (never moved) */
  video: string
  /** the title or flow name the file is called after */
  title: string
  when?: Date
  /** the job log */
  log?: (line: string) => void
}

/**
 * Copy a finished video into its project's folder. Resolves to nothing when the project has no folder,
 * and never throws: a copy that cannot be made comes back as a record with a plain-words `note`.
 */
export async function copyFinished(inp: CopyInput): Promise<OutputCopy | undefined> {
  const said = (s: string) => {
    try {
      inp.log?.(s)
    } catch {
      /* a log line never fails a video */
    }
  }
  try {
    const workspaceId = inp.workspaceId || PERSONAL_WORKSPACE_ID
    const ws = inp.workspaces.get(workspaceId) ?? inp.workspaces.get(PERSONAL_WORKSPACE_ID)
    if (!ws?.outputDir) return undefined
    const at = (inp.when ?? new Date()).toISOString()
    const problem = (note: string): OutputCopy => {
      said(`The video was kept in the app, but not copied to the project folder: ${note}`)
      return { at, tool: inp.tool, workspaceId: ws.id, note }
    }
    const root = checkRoot(ws.outputDir)
    if (root.state === 'no-drive' || root.state === 'no-folder') return problem(missingFolderMessage(ws.name, !root.drive))
    if (root.state === 'not-a-folder') return problem(`The project folder for “${ws.name}” is not a folder any more.`)
    if (!inp.video || !existsSync(inp.video)) return problem('The finished video could not be found to copy.')
    const owned = await prepareOwned(ws.outputDir, inp.tool)
    if (!owned.ok) return problem(owned.message)

    const ext = extname(inp.video) || '.mp4'
    const base = copyFileName(inp.title, inp.when ?? new Date(), ext)
    // never over an existing file: COPYFILE_EXCL fails if the name is taken, so the next free name is tried
    let name = freeName(owned.dir, base)
    for (let tries = 0; tries < 50; tries++) {
      const part = join(owned.dir, `.${name}.part`)
      try {
        await copyFile(inp.video, part, 1 /* COPYFILE_EXCL */)
        const target = join(owned.dir, name)
        if (existsSync(target)) {
          await rm(part, { force: true })
          name = freeName(owned.dir, base)
          continue
        }
        await rename(part, target)
        said(`Copied to ${target}`)
        return { path: target, at, tool: inp.tool, workspaceId: ws.id }
      } catch (err) {
        await rm(part, { force: true }).catch(() => undefined)
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          name = freeName(owned.dir, base)
          continue
        }
        throw err
      }
    }
    return problem('No free file name could be found in the project folder.')
  } catch (err) {
    const note = `The copy to the project folder failed (${shortError(err)}).`
    said(`The video was kept in the app, but not copied to the project folder: ${note}`)
    return { at: new Date().toISOString(), tool: inp.tool, workspaceId: inp.workspaceId || PERSONAL_WORKSPACE_ID, note }
  }
}

// ------------------------------------------------------------------ deleting a copy

/** a path that sits directly in one of the app's own subfolders (the marker is there) */
export function isOwnedFile(file: string): boolean {
  const p = resolve(file)
  const dir = dirname(p)
  return Object.values(OUTPUT_FOLDERS).includes(basename(dir)) && hasMarker(dir) && basename(p) !== OUTPUT_MARKER
}

/** send one copy to the Recycle Bin. A copy that is already gone is fine; a path we do not own is never touched. */
export async function trashCopy(file: string | undefined, trash: TrashFn): Promise<{ ok: boolean; error?: string; trashed: boolean }> {
  if (!file) return { ok: true, trashed: false }
  try {
    if (!existsSync(file)) return { ok: true, trashed: false }
    if (!isOwnedFile(file)) return { ok: false, trashed: false, error: 'That file is not in a folder VideoGen Studio manages, so it was left alone.' }
    await trash(resolve(file))
    return { ok: true, trashed: true }
  } catch (err) {
    return { ok: false, trashed: false, error: `The copy could not be moved to the Recycle Bin (${shortError(err)}).` }
  }
}

// ------------------------------------------------------------------ what is really there

/** a record's copy, as the screen mirrors it */
export interface LinkedCopy {
  ref: OutputRecordRef
  path: string
  title: string
}

const norm = (p: string) => resolve(p).toLowerCase()

/** What is in the project's folder, set against what the app's records say. Never writes. */
export function scanOutput(ws: Workspace, links: LinkedCopy[]): OutputListing {
  const check = checkRoot(ws.outputDir)
  const listing: OutputListing = { workspaceId: ws.id, outputDir: ws.outputDir, state: check.state, tools: [] }
  if (check.state === 'no-drive' || check.state === 'no-folder') listing.message = missingFolderMessage(ws.name, !check.drive)
  if (check.state === 'not-a-folder') listing.message = `The project folder for “${ws.name}” is not a folder any more.`
  if (!ws.outputDir || check.state === 'none') return listing
  for (const tool of OUTPUT_TOOLS) {
    const dir = join(resolve(ws.outputDir), OUTPUT_FOLDERS[tool])
    const tab = { tool, folder: dir, exists: false, files: [] as OutputFileRow[] }
    listing.tools.push(tab)
    if (check.state !== 'ok') continue
    const mine = links.filter((l) => l.ref.tool === tool && sameFolder(dirname(l.path), dir))
    const seen = new Set<string>()
    try {
      const entries = readdirSync(dir, { withFileTypes: true })
      tab.exists = true
      for (const e of entries) {
        if (!e.isFile() || !isVideoish(e.name)) continue
        const path = join(dir, e.name)
        let st
        try {
          st = statSync(path)
        } catch {
          continue
        }
        const link = mine.find((l) => norm(l.path) === norm(path))
        if (link) seen.add(norm(path))
        tab.files.push({ name: e.name, path, sizeBytes: st.size, modifiedAt: st.mtime.toISOString(), link: link ? 'linked' : 'added', ...(link ? { ref: link.ref, title: link.title } : {}) })
      }
    } catch {
      /* the subfolder is not there yet (first use) */
    }
    for (const l of mine) if (!seen.has(norm(l.path))) tab.files.push({ name: basename(l.path), path: l.path, link: 'missing', ref: l.ref, title: l.title })
    tab.files.sort((a, b) => (b.modifiedAt ?? '').localeCompare(a.modifiedAt ?? '') || a.name.localeCompare(b.name))
  }
  return listing
}

/**
 * Make the project's own folder again, but only on the person's say-so, and only when its drive is there.
 * Never creates parents on another drive and never falls back to anywhere else.
 */
export async function recreateRoot(ws: Workspace): Promise<{ ok: boolean; error?: string }> {
  if (!ws.outputDir) return { ok: false, error: 'No folder is chosen for this project.' }
  const check = checkRoot(ws.outputDir)
  if (check.state === 'ok') return { ok: true }
  if (check.state === 'no-drive') return { ok: false, error: missingFolderMessage(ws.name, false) }
  if (check.state === 'not-a-folder') return { ok: false, error: 'A file with that name is in the way. Choose another folder.' }
  try {
    mkdirSync(ws.outputDir, { recursive: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `The folder could not be made (${shortError(err)}).` }
  }
}

/** whether a picked file may be linked: it must sit in an owned subfolder of this project's folder, and be a file */
export async function canLink(ws: Workspace, tool: OutputTool, file: string): Promise<boolean> {
  if (!ws.outputDir) return false
  try {
    const st = await stat(file)
    return st.isFile() && sameFolder(dirname(file), join(resolve(ws.outputDir), OUTPUT_FOLDERS[tool])) && basename(file) !== OUTPUT_MARKER
  } catch {
    return false
  }
}

// ------------------------------------------------------------------ watching

export interface WatcherOptions {
  /** folders to watch right now (the project's folder and its owned subfolders) */
  dirs: () => string[]
  /** a short text that changes whenever what is on screen would change */
  snapshot: () => string
  onChange: () => void
  debounceMs?: number
  /** a slow check as well, for drives that do not report changes */
  pollMs?: number
  watch?: typeof fsWatch
}

/**
 * Watches the folders and says when something changed. Events are debounced; a slow poll covers drives
 * that do not send events. Nothing here writes.
 */
export class OutputWatcher {
  private watchers = new Map<string, FSWatcher>()
  private timer: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  private last = ''
  private stopped = true

  constructor(private readonly o: WatcherOptions) {}

  /** (re)start on the folders asked for now */
  start(): void {
    this.stopped = false
    this.retarget()
    if (!this.poll) {
      this.poll = setInterval(() => this.check(true), this.o.pollMs ?? 5000)
      this.poll.unref?.()
    }
  }

  /** open watchers for new folders, close the ones no longer wanted, and say if the view differs */
  retarget(): void {
    if (this.stopped) return
    const wanted = new Set(this.o.dirs().map((x) => resolve(x)))
    for (const [dir, w] of this.watchers) {
      if (!wanted.has(dir)) {
        w.close()
        this.watchers.delete(dir)
      }
    }
    for (const dir of wanted) {
      if (this.watchers.has(dir) || !existsSync(dir)) continue
      try {
        const w = (this.o.watch ?? fsWatch)(dir, { persistent: false }, () => this.kick())
        w.on('error', () => {
          w.close()
          this.watchers.delete(dir)
        })
        this.watchers.set(dir, w)
      } catch {
        /* the poll will notice instead */
      }
    }
    this.kick()
  }

  private kick(): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.check(false), this.o.debounceMs ?? 400)
    this.timer.unref?.()
  }

  private check(fromPoll: boolean): void {
    if (this.stopped) return
    this.timer = null
    let now = ''
    try {
      now = this.o.snapshot()
    } catch {
      return
    }
    // a folder that came back, or a new subfolder, needs a watcher of its own
    if (now !== this.last) {
      this.last = now
      this.o.onChange()
      this.retargetQuietly()
    } else if (fromPoll) this.retargetQuietly()
  }

  private retargetQuietly(): void {
    const wanted = new Set(this.o.dirs().map((x) => resolve(x)))
    let changed = false
    for (const d of wanted) if (!this.watchers.has(d) && existsSync(d)) changed = true
    for (const d of this.watchers.keys()) if (!wanted.has(d)) changed = true
    if (changed) {
      const keep = this.timer
      this.retarget()
      if (!keep && this.timer) {
        clearTimeout(this.timer)
        this.timer = null
      }
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    if (this.poll) clearInterval(this.poll)
    this.timer = null
    this.poll = null
    for (const w of this.watchers.values()) w.close()
    this.watchers.clear()
  }

  /** the folders being watched (for tests) */
  get watching(): string[] {
    return [...this.watchers.keys()]
  }
}
