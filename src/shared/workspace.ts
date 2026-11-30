/**
 * A workspace is what the screen calls a "Project": one place that every tool works inside, with its
 * own narrator voice, pronunciations and output folder. It is called `workspace` in code because
 * `project` already means one video made on the Create screen.
 *
 * Records of every tool carry an optional `workspaceId`. A record without one belongs to Personal,
 * so work made before workspaces existed needs no rewriting.
 */

export const PERSONAL_WORKSPACE_ID = 'ws-personal'
export const PERSONAL_WORKSPACE_NAME = 'Personal'

export const WORKSPACE_LIMITS = {
  name: 60,
  voicePersonality: 4000,
  pronunciations: 500,
  term: 80,
  sayAs: 160,
  meaning: 400,
  outputDir: 500
} as const

/** one word or phrase the narrator should get right */
export interface Pronunciation {
  term: string
  /** how to say it, written the way it sounds ("tah-weel") */
  sayAs?: string
  /** what it means, so the writer uses it correctly */
  meaning?: string
}

/**
 * Later phases add fields here (brand kit id, shared sign-in, defaults). New fields must be optional:
 * the store keeps fields it does not know, so older and newer files stay readable.
 */
export interface Workspace {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  /** when it was last switched to; the switcher lists recent ones first */
  lastUsedAt?: string
  /** the narrator direction in the person's own words ('' = none) */
  voicePersonality: string
  pronunciations: Pronunciation[]
  /** a folder on the person's drive for this project's videos */
  outputDir?: string
  archived?: boolean
}

/** what can be changed; `outputDir: null` clears the folder */
export interface WorkspacePatch {
  name?: string
  voicePersonality?: string
  pronunciations?: Pronunciation[]
  outputDir?: string | null
}

export interface WorkspaceState {
  activeId: string
  /** every project, archived ones included; Personal is always there */
  workspaces: Workspace[]
}

export type WorkspaceResult = { ok: true; workspace: Workspace } | { ok: false; error: string }

export const isWorkspaceId = (s: unknown): s is string => typeof s === 'string' && /^ws-[a-z0-9]{6,24}$/.test(s)

/** any tool's record that can belong to a workspace */
export interface InWorkspace {
  workspaceId?: string
}

/**
 * The workspace a record belongs to. No id (older work) or an unusable one means Personal; pass the
 * `known` ids to also send records of a workspace that no longer exists to Personal, so nothing is ever hidden.
 */
export function workspaceOf(record: InWorkspace, known?: Iterable<string>): string {
  const id = record.workspaceId
  if (!isWorkspaceId(id)) return PERSONAL_WORKSPACE_ID
  if (known && !new Set(known).has(id)) return PERSONAL_WORKSPACE_ID
  return id
}

/** the records that belong to one workspace */
export function inWorkspace<T extends InWorkspace>(records: T[], workspaceId: string, known?: Iterable<string>): T[] {
  const ids = known ? new Set(known) : undefined
  return records.filter((r) => workspaceOf(r, ids) === workspaceId)
}

/** a NEW record stamped with the current workspace; one that already names a workspace keeps it */
export function stampWorkspace<T extends InWorkspace>(record: T, currentId: string | undefined): T {
  if (isWorkspaceId(record.workspaceId) || !isWorkspaceId(currentId)) return record
  return { ...record, workspaceId: currentId }
}

/** projects for the switcher: not archived, most recently used first */
export function recentFirst(list: Workspace[]): Workspace[] {
  const when = (w: Workspace) => w.lastUsedAt ?? w.createdAt
  return list.filter((w) => !w.archived).sort((a, b) => when(b).localeCompare(when(a)) || a.name.localeCompare(b.name))
}
