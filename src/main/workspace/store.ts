import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  isWorkspaceId,
  PERSONAL_WORKSPACE_ID,
  PERSONAL_WORKSPACE_NAME,
  WORKSPACE_LIMITS,
  type Pronunciation,
  type Workspace,
  type WorkspacePatch
} from '../../shared/workspace'

/**
 * The person's projects (workspaces), on this computer: `<root>/workspaces.json`.
 *
 * Writes go to a temporary file that is then renamed, so a crash cannot leave half a file. Nothing is
 * ever deleted: a project can only be archived. Fields this version does not know are kept, a file
 * from a newer version is never written over, and a damaged file is copied aside before the first write.
 */

const VERSION = 1

interface Loaded {
  /** the file's other top-level fields, written back unchanged */
  extra: Record<string, unknown>
  list: Workspace[]
  /** the file exists but part of it could not be read */
  damaged: boolean
  /** written by a newer version of the app */
  newer: boolean
}

export class WorkspaceStore {
  constructor(readonly rootDir: string) {}

  get file(): string {
    return join(this.rootDir, 'workspaces.json')
  }

  /** every project, archived ones included: Personal first, then by name */
  list(): Workspace[] {
    return this.load().list.sort(
      (a, b) => Number(b.id === PERSONAL_WORKSPACE_ID) - Number(a.id === PERSONAL_WORKSPACE_ID) || a.name.localeCompare(b.name)
    )
  }

  get(id: string): Workspace | null {
    return this.load().list.find((w) => w.id === id) ?? null
  }

  /** the id to work in: the one asked for if it exists and is not archived, otherwise Personal */
  usable(id: string | undefined): string {
    const w = id ? this.get(id) : null
    return w && !w.archived ? w.id : PERSONAL_WORKSPACE_ID
  }

  create(name: string, patch: Omit<WorkspacePatch, 'name'> = {}): Workspace {
    const state = this.load()
    const now = new Date().toISOString()
    const base: Workspace = {
      id: `ws-${randomBytes(6).toString('hex')}`,
      name: checkName(name, state.list),
      createdAt: now,
      updatedAt: now,
      voicePersonality: '',
      pronunciations: []
    }
    const next = applyPatch(base, patch)
    this.write(state, [...state.list, next])
    return next
  }

  rename(id: string, name: string): Workspace {
    return this.update(id, { name })
  }

  update(id: string, patch: WorkspacePatch): Workspace {
    return this.change(id, (w, all) => {
      if (w.archived) throw new Error('Restore this project before changing it.')
      let next = w
      if (patch.name !== undefined && patch.name.trim() !== w.name) {
        if (w.id === PERSONAL_WORKSPACE_ID) throw new Error('The Personal project cannot be renamed.')
        next = { ...next, name: checkName(patch.name, all.filter((x) => x.id !== id)) }
      }
      return { ...applyPatch(next, patch), updatedAt: new Date().toISOString() }
    })
  }

  archive(id: string): Workspace {
    if (id === PERSONAL_WORKSPACE_ID) throw new Error('The Personal project is always kept.')
    return this.change(id, (w) => ({ ...w, archived: true, updatedAt: new Date().toISOString() }))
  }

  restore(id: string): Workspace {
    return this.change(id, (w) => {
      const { archived: _gone, ...rest } = w
      return { ...rest, updatedAt: new Date().toISOString() }
    })
  }

  /** note that the person switched to this project (not a change to its settings) */
  touch(id: string): Workspace {
    return this.change(id, (w) => ({ ...w, lastUsedAt: new Date().toISOString() }))
  }

  private change(id: string, make: (w: Workspace, all: Workspace[]) => Workspace): Workspace {
    const state = this.load()
    const current = state.list.find((w) => w.id === id)
    if (!current) throw new Error('That project no longer exists.')
    const next = make(current, state.list)
    this.write(state, state.list.map((w) => (w.id === id ? next : w)))
    return next
  }

  private load(): Loaded {
    let text: string | null = null
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (err) {
      // a file that is there but cannot be opened must not be treated as empty and written over
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Your projects could not be opened. Close other programs using the file and try again.')
    }
    const out: Loaded = { extra: {}, list: [], damaged: false, newer: false }
    if (text !== null) {
      let raw: unknown = null
      try {
        raw = JSON.parse(text)
      } catch {
        /* reported as damaged below */
      }
      if (isObject(raw) && Array.isArray(raw.workspaces)) {
        const { workspaces, version, ...extra } = raw
        out.extra = extra
        out.newer = typeof version === 'number' && version > VERSION
        for (const entry of workspaces as unknown[]) {
          const w = readEntry(entry)
          if (w && !out.list.some((x) => x.id === w.id)) out.list.push(w)
          else out.damaged = true
        }
      } else out.damaged = true
    }
    if (!out.list.some((w) => w.id === PERSONAL_WORKSPACE_ID)) out.list.unshift(personal())
    return out
  }

  private write(state: Loaded, list: Workspace[]): void {
    if (state.newer) throw new Error('These projects were saved by a newer version of VideoGen Studio. Update the app to change them.')
    mkdirSync(this.rootDir, { recursive: true })
    if (state.damaged) copyFileSync(this.file, `${this.file}.damaged-${Date.now()}`)
    const tmp = `${this.file}.${process.pid}.tmp`
    try {
      writeFileSync(tmp, JSON.stringify({ ...state.extra, version: VERSION, workspaces: list }, null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      rmSync(tmp, { force: true })
      throw err
    }
  }
}

function personal(): Workspace {
  const start = new Date(0).toISOString()
  return { id: PERSONAL_WORKSPACE_ID, name: PERSONAL_WORKSPACE_NAME, createdAt: start, updatedAt: start, voicePersonality: '', pronunciations: [] }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** one stored project, unknown fields kept; null when it cannot be used at all */
function readEntry(entry: unknown): Workspace | null {
  if (!isObject(entry) || !isWorkspaceId(entry.id) || typeof entry.name !== 'string') return null
  const isPersonal = entry.id === PERSONAL_WORKSPACE_ID
  const date = (v: unknown) => (typeof v === 'string' ? v : new Date(0).toISOString())
  const w: Workspace = {
    ...(entry as Partial<Workspace>),
    id: entry.id,
    name: isPersonal ? PERSONAL_WORKSPACE_NAME : entry.name,
    createdAt: date(entry.createdAt),
    updatedAt: date(entry.updatedAt),
    voicePersonality: typeof entry.voicePersonality === 'string' ? entry.voicePersonality : '',
    pronunciations: cleanPronunciations(entry.pronunciations)
  }
  if (isPersonal) delete w.archived
  return w
}

function checkName(name: unknown, others: Workspace[]): string {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) throw new Error('Give the project a name.')
  if (clean.length > WORKSPACE_LIMITS.name) throw new Error(`Keep the name under ${WORKSPACE_LIMITS.name} characters.`)
  const same = others.find((w) => w.name.toLowerCase() === clean.toLowerCase())
  if (same) throw new Error(same.archived ? `An archived project is already called “${same.name}”. Restore it, or pick another name.` : `You already have a project called “${same.name}”.`)
  return clean
}

/** rows without a word are dropped; empty optional parts are left out */
export function cleanPronunciations(raw: unknown): Pronunciation[] {
  if (!Array.isArray(raw)) return []
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const out: Pronunciation[] = []
  for (const row of raw as unknown[]) {
    if (!isObject(row)) continue
    const term = text(row.term, WORKSPACE_LIMITS.term)
    if (!term) continue
    const sayAs = text(row.sayAs, WORKSPACE_LIMITS.sayAs)
    const meaning = text(row.meaning, WORKSPACE_LIMITS.meaning)
    out.push({ ...row, term, sayAs: sayAs || undefined, meaning: meaning || undefined })
    if (out.length >= WORKSPACE_LIMITS.pronunciations) break
  }
  return out
}

function applyPatch(w: Workspace, patch: Omit<WorkspacePatch, 'name'>): Workspace {
  const next: Workspace = { ...w }
  if (patch.voicePersonality !== undefined) next.voicePersonality = String(patch.voicePersonality).trim().slice(0, WORKSPACE_LIMITS.voicePersonality)
  if (patch.pronunciations !== undefined) next.pronunciations = cleanPronunciations(patch.pronunciations)
  if (patch.outputDir !== undefined) {
    const dir = typeof patch.outputDir === 'string' ? patch.outputDir.trim() : ''
    if (!dir) delete next.outputDir
    else {
      if (!isAbsolute(dir) || dir.length > WORKSPACE_LIMITS.outputDir) throw new Error('Choose a folder on your computer.')
      next.outputDir = resolve(dir)
    }
  }
  return next
}
