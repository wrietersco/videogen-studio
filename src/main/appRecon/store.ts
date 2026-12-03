import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { isAppId, isRunId, type AppInput, type FlowSource, type RunRecord, type SavedApp } from '../../shared/appRecording'
import { copyName, voiceModeOf } from '../../shared/flows'
import { stampWorkspace, workspaceOf } from '../../shared/workspace'
import { voiceDirectionOf } from './agent/brief'
import type { Plan } from './planner'

/**
 * Saved apps and their runs, on this computer.
 *
 *   <root>/apps.json            the apps (never a password)
 *   <root>/secrets.json         usernames and passwords, sealed with the operating system's key
 *   <root>/runs/<id>/run.json   one run: what was decided, found and made
 *
 * "Forget this app" removes all of it.
 */

export interface Sealer {
  enc: (plain: string) => string
  dec: (sealed: string) => string
}

/** one value per app start: a run that began under another one cannot still be running */
const BOOT_ID = `boot-${randomBytes(6).toString('hex')}`
export const getBootId = (): string => BOOT_ID
/** a running run is written to every this often, and is dead after this long without it */
export const HEARTBEAT_MS = 20_000
export const STALE_MS = 3 * 60_000
export const CLOSED_ERROR = 'The app was closed during this run.'

const rid = (prefix: string, n: number) => `${prefix}-${randomBytes(n).toString('hex').slice(0, n * 2)}`

export class AppReconStore {
  constructor(
    readonly rootDir: string,
    private readonly seal: Sealer,
    /** the workspace new apps join */
    private readonly currentWorkspace?: () => string
  ) {
    mkdirSync(join(rootDir, 'runs'), { recursive: true })
  }

  private get appsFile() {
    return join(this.rootDir, 'apps.json')
  }
  private get secretsFile() {
    return join(this.rootDir, 'secrets.json')
  }

  private readJson<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  list(): SavedApp[] {
    return this.readJson<SavedApp[]>(this.appsFile, [])
      // (read-time only, never written back: a flow saved before voice modes existed reads as "own voice" when its brief already says how the voice should sound)
      .map((a) => ({ ...a, styleImages: a.styleImages ?? [], styleLinks: a.styleLinks ?? [], hasPlan: existsSync(this.planFile(a.id)), voiceMode: voiceModeOf(a, !!voiceDirectionOf(a.context ?? '')) }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  private planFile(id: string): string {
    if (!isAppId(id)) throw new Error('Invalid app id')
    return join(this.rootDir, 'plans', `${id}.json`)
  }

  /** the steps of the last finished video (already free of private data) */
  plan(id: string): Plan | null {
    return this.readJson<Plan | null>(this.planFile(id), null)
  }

  savePlan(id: string, plan: Plan): void {
    mkdirSync(join(this.rootDir, 'plans'), { recursive: true })
    writeFileSync(this.planFile(id), JSON.stringify(plan, null, 2))
  }

  get(id: string): SavedApp | null {
    return this.list().find((a) => a.id === id) ?? null
  }

  save(input: AppInput): SavedApp {
    const apps = this.readJson<SavedApp[]>(this.appsFile, [])
    const now = new Date().toISOString()
    // saving the same app again (same name and address) updates it instead of making a copy
    const existing = input.id ? apps.find((a) => a.id === input.id) : apps.find((a) => a.url === input.url && a.name === input.name)
    if (input.id && !existing) throw new Error('That app no longer exists')
    const secrets = this.readJson<Record<string, { u: string; p: string }>>(this.secretsFile, {})
    const id = existing?.id ?? rid('app', 6)
    const { password, ...rest } = input
    if (input.signIn === 'saved') {
      const cur = secrets[id]
      const user = input.username ?? (cur ? this.seal.dec(cur.u) : '')
      if (!user) throw new Error('Enter the username to sign in with')
      const pass = password !== undefined ? password : cur ? this.seal.dec(cur.p) : ''
      if (!pass) throw new Error('Enter the password to sign in with')
      secrets[id] = { u: this.seal.enc(user), p: this.seal.enc(pass) }
    }
    const record: SavedApp = {
      ...rest,
      id,
      username: input.signIn === 'saved' ? (input.username ?? (secrets[id] ? this.seal.dec(secrets[id].u) : undefined)) : undefined,
      hasPassword: !!secrets[id],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastRunAt: existing?.lastRunAt,
      workspaceId: existing?.workspaceId,
      // a flow the person saved is theirs: it is no longer a draft, so a later import leaves it alone
      ...(existing?.source ? { source: existing.source } : {}),
      ...(existing?.changed ? { changed: true } : {}),
      ...(existing?.profileFrom ? { profileFrom: existing.profileFrom } : {})
    }
    // saving an app again never moves it; only a new one joins the current workspace
    const app = existing ? record : stampWorkspace(record, this.currentWorkspace?.())
    writeFileSync(this.appsFile, JSON.stringify([...apps.filter((a) => a.id !== id), app], null, 2))
    writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2))
    return { ...app, hasPlan: existsSync(this.planFile(id)) }
  }

  /** the stored login, decrypted: for the engine only, never sent to the screen */
  secrets(id: string): { username: string; password: string } | null {
    const s = this.readJson<Record<string, { u: string; p: string }>>(this.secretsFile, {})[id]
    if (!s) return null
    try {
      return { username: this.seal.dec(s.u), password: this.seal.dec(s.p) }
    } catch {
      return null
    }
  }

  /** forget the app: its settings, its login and every run */
  remove(id: string): void {
    this.removeMany([id])
  }

  /** forget several flows in one pass (the files are read and written once, however many there are) */
  removeMany(ids: string[]): void {
    for (const id of ids) if (!isAppId(id)) throw new Error('Invalid app id')
    const gone = new Set(ids)
    const before = this.readJson<SavedApp[]>(this.appsFile, [])
    const left = before.filter((a) => !gone.has(a.id))
    writeFileSync(this.appsFile, JSON.stringify(left, null, 2))
    const secrets = this.readJson<Record<string, unknown>>(this.secretsFile, {})
    for (const id of gone) delete secrets[id]
    writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2))
    // a sign-in profile that other flows share stays until none of them uses it, and goes with the last one when its owner is already gone
    const profiles = new Set<string>()
    for (const a of before) if (gone.has(a.id)) { profiles.add(a.id); if (a.profileFrom) profiles.add(a.profileFrom) }
    for (const owner of profiles) {
      if (isAppId(owner) && !left.some((a) => a.id === owner || a.profileFrom === owner)) rmSync(join(this.rootDir, 'profiles', owner), { recursive: true, force: true })
    }
    for (const id of gone) rmSync(this.planFile(id), { force: true })
    for (const r of this.runs()) if (gone.has(r.appId)) rmSync(this.runDir(r.id), { recursive: true, force: true })
  }

  /** the browser profile the person signed in on once ("Sign in once"); the recording reuses it. Removed with the app. */
  profileDir(id: string): string {
    if (!isAppId(id)) throw new Error('Invalid app id')
    const owner = this.readJson<SavedApp[]>(this.appsFile, []).find((a) => a.id === id)?.profileFrom
    return join(this.rootDir, 'profiles', owner && isAppId(owner) ? owner : id)
  }

  private writeApps(apps: SavedApp[]): void {
    writeFileSync(this.appsFile, JSON.stringify(apps, null, 2))
  }

  /** gives one flow another's stored sign-in (sealed as it is) */
  private copySecret(from: string, to: string, secrets: Record<string, { u: string; p: string }>): boolean {
    if (!secrets[from]) return false
    secrets[to] = { ...secrets[from] }
    return true
  }

  /**
   * Copies of flows: the form settings and the saved sign-in (the login, or the browser profile it shares), but no videos and
   * no runs. The saved route (the steps of the last video) comes along only when asked. Each copy stays in its original's project.
   */
  duplicate(ids: string[], o: { copyRoute?: boolean } = {}): SavedApp[] {
    const apps = this.readJson<SavedApp[]>(this.appsFile, [])
    const secrets = this.readJson<Record<string, { u: string; p: string }>>(this.secretsFile, {})
    const now = new Date().toISOString()
    const made: SavedApp[] = []
    for (const id of ids) {
      if (!isAppId(id)) throw new Error('Invalid app id')
      const from = apps.find((a) => a.id === id)
      if (!from) continue
      const taken = [...apps, ...made].filter((a) => workspaceOf(a) === workspaceOf(from)).map((a) => a.name)
      const newId = rid('app', 6)
      const { lastRunAt: _l, draft: _d, source: _s, changed: _c, ...keep } = from
      const copy: SavedApp = {
        ...keep,
        id: newId,
        name: copyName(from.name, taken),
        hasPassword: this.copySecret(id, newId, secrets),
        createdAt: now,
        updatedAt: now,
        ...(from.signIn === 'profile' && existsSync(this.profileDir(id)) ? { profileFrom: from.profileFrom ?? id } : {})
      }
      if (o.copyRoute && existsSync(this.planFile(id))) {
        mkdirSync(join(this.rootDir, 'plans'), { recursive: true })
        copyFileSync(this.planFile(id), this.planFile(newId))
      }
      made.push(copy)
    }
    this.writeApps([...apps, ...made])
    writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2))
    return made.map((a) => ({ ...a, hasPlan: existsSync(this.planFile(a.id)) }))
  }

  /** moves flows to another project (Personal = no project id, as before projects existed). Only ever on the person's say-so. */
  move(ids: string[], workspaceId: string, personalId: string): number {
    const apps = this.readJson<SavedApp[]>(this.appsFile, [])
    let n = 0
    for (const a of apps) {
      if (!ids.includes(a.id)) continue
      if (workspaceId === personalId) delete a.workspaceId
      else a.workspaceId = workspaceId
      n++
    }
    this.writeApps(apps)
    return n
  }

  /**
   * Draft flows made from a product map. A flow made from the same job of the same map is refreshed in place, but only while
   * nobody has edited it (its `updatedAt` is still the moment it was imported); an edited one is left alone and listed as skipped.
   * `signInFrom` gives new flows that need a login the saved sign-in of an existing flow.
   */
  importDrafts(
    items: Array<{ input: AppInput; source: FlowSource }>,
    o: { signInFrom?: string; workspaceId?: string } = {}
  ): { created: SavedApp[]; updated: SavedApp[]; skipped: Array<{ name: string; why: string }> } {
    const apps = this.readJson<SavedApp[]>(this.appsFile, [])
    const secrets = this.readJson<Record<string, { u: string; p: string }>>(this.secretsFile, {})
    const template = o.signInFrom ? apps.find((a) => a.id === o.signInFrom) : undefined
    const workspace = o.workspaceId ?? this.currentWorkspace?.()
    const now = new Date().toISOString()
    const created: SavedApp[] = []
    const updated: SavedApp[] = []
    const skipped: Array<{ name: string; why: string }> = []
    for (const { input, source } of items) {
      const src: FlowSource = { ...source, importedAt: now }
      const mine = (a: SavedApp) => a.source?.kind === 'product-map' && a.source.jobId === src.jobId && a.source.mapName === src.mapName && workspaceOf(a) === workspaceOf({ workspaceId: workspace })
      const at = apps.findIndex(mine)
      const { password: _p, id: _i, ...fields } = input
      if (at >= 0) {
        const cur = apps[at]
        if (!cur.draft || cur.updatedAt !== cur.source?.importedAt) {
          skipped.push({ name: cur.name, why: 'you changed it, so it was left as it is' })
          continue
        }
        // only what the map decides is refreshed; sign-in, voice, look and options stay as they were
        apps[at] = { ...cur, name: fields.name, url: fields.url, context: fields.context, steps: fields.steps, narration: fields.narration, area: fields.area, tags: fields.tags, source: src, updatedAt: now }
        if (!apps[at].steps) delete apps[at].steps
        if (!apps[at].narration) delete apps[at].narration
        updated.push(apps[at])
        continue
      }
      const id = rid('app', 6)
      let sign: Partial<SavedApp> = {}
      if (fields.signIn !== 'none' && template && template.signIn !== 'none') {
        sign = { signIn: template.signIn, username: template.signIn === 'saved' ? template.username : undefined, revealUsername: template.revealUsername }
        if (template.signIn === 'saved') sign.hasPassword = this.copySecret(template.id, id, secrets)
        if (template.signIn === 'profile') sign.profileFrom = template.profileFrom ?? template.id
      }
      const draft = stampWorkspace({ ...fields, ...sign, hasPassword: !!sign.hasPassword, id, createdAt: now, updatedAt: now, draft: true, source: src } as SavedApp, workspace)
      apps.push(draft)
      created.push(draft)
    }
    this.writeApps(apps)
    writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2))
    return { created, updated, skipped }
  }

  runDir(runId: string): string {
    if (!isRunId(runId)) throw new Error('Invalid run id')
    const base = resolve(this.rootDir, 'runs')
    const d = resolve(base, runId)
    if (!d.startsWith(base + sep)) throw new Error('Invalid run id')
    return d
  }

  newRun(appId: string): RunRecord {
    if (!isAppId(appId)) throw new Error('Invalid app id')
    const rec: RunRecord = { id: rid('run', 8), appId, startedAt: new Date().toISOString(), status: 'running', notes: [], bootId: BOOT_ID, heartbeatAt: new Date().toISOString() }
    mkdirSync(this.runDir(rec.id), { recursive: true })
    this.saveRun(rec)
    return rec
  }

  saveRun(rec: RunRecord): void {
    writeFileSync(join(this.runDir(rec.id), 'run.json'), JSON.stringify(rec, null, 2))
    if (rec.finishedAt) {
      const apps = this.readJson<SavedApp[]>(this.appsFile, [])
      const a = apps.find((x) => x.id === rec.appId)
      if (a) {
        a.lastRunAt = rec.finishedAt
        writeFileSync(this.appsFile, JSON.stringify(apps, null, 2))
      }
    }
  }

  runs(appId?: string): RunRecord[] {
    const base = join(this.rootDir, 'runs')
    if (!existsSync(base)) return []
    const out: RunRecord[] = []
    for (const e of readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const rec = this.readJson<RunRecord | null>(join(base, e.name, 'run.json'), null)
      if (rec && (!appId || rec.appId === appId)) out.push(rec)
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

/** a run that was still marked running when the app closed did not finish */
  markInterrupted(): void {
    for (const r of this.runs().filter((x) => x.status === 'running')) {
      this.saveRun({ ...r, status: 'failed', error: CLOSED_ERROR, finishedAt: new Date().toISOString() })
    }
  }

  /** the run with this id as saved, or null */
  run(runId: string): RunRecord | null {
    if (!isRunId(runId)) return null
    return this.readJson<RunRecord | null>(join(this.runDir(runId), 'run.json'), null)
  }

  /**
   * Running runs that cannot be running: they began under another app start, or nothing has written to them for `staleMs`.
   * They are marked failed ("The app was closed during this run."). `except`: the run this process is making right now.
   */
  sweepStale(o: { now?: number; staleMs?: number; except?: string } = {}): string[] {
    const now = o.now ?? Date.now()
    const staleMs = o.staleMs ?? STALE_MS
    const swept: string[] = []
    for (const r of this.runs().filter((x) => x.status === 'running' && x.id !== o.except)) {
      const last = Date.parse(r.heartbeatAt ?? r.startedAt)
      const otherBoot = !!r.bootId && r.bootId !== BOOT_ID
      if (!otherBoot && Number.isFinite(last) && now - last < staleMs) continue
      this.saveRun({ ...r, status: 'failed', error: CLOSED_ERROR, finishedAt: new Date(now).toISOString() })
      swept.push(r.id)
    }
    return swept
  }
}
