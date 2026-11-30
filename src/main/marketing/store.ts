import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { isBusinessId, isCardId, isMarketRunId, type BusinessProfile, type MarketRunRecord } from '../../shared/marketing'
import { stampWorkspace, workspaceOf } from '../../shared/workspace'
import { withWorkspace } from '../workspace/move'

/**
 * Business profiles and their film runs, on this computer.
 *
 *   <root>/businesses.json           the profiles (site, brand, cards)
 *   <root>/<id>/site.md              the whole site read as one file
 *   <root>/<id>/brand/               the logo taken from the site
 *   <root>/runs/<id>/run.json        one film: what was chosen and made
 *
 * "Forget this business" removes all of it.
 */

const rid = (prefix: string, n: number) => `${prefix}-${randomBytes(n).toString('hex').slice(0, n * 2)}`

export class MarketingStore {
  constructor(
    readonly rootDir: string,
    /** the workspace new business profiles join */
    private readonly currentWorkspace?: () => string
  ) {
    mkdirSync(rootDir, { recursive: true })
  }

  private get file() {
    return join(this.rootDir, 'businesses.json')
  }

  private readJson<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T
    } catch {
      return fallback
    }
  }

  list(): BusinessProfile[] {
    return this.readJson<BusinessProfile[]>(this.file, [])
      .map((p) => ({ ...p, services: p.services ?? [], cards: p.cards ?? [], notes: p.notes ?? [] }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  get(id: string): BusinessProfile | null {
    if (!isBusinessId(id)) return null
    return this.list().find((p) => p.id === id) ?? null
  }

  /** the business with this domain in a project (the same domain in another project is a different business) */
  findByDomain(domain: string, workspaceId?: string): BusinessProfile | null {
    const ws = workspaceOf({ workspaceId: workspaceId ?? this.currentWorkspace?.() })
    return this.list().find((p) => p.domain === domain && workspaceOf(p) === ws) ?? null
  }

  /** moves a business to another project (the person's explicit action only). Its films and copies stay where they are. */
  move(id: string, target: string): boolean {
    const all = this.list()
    const at = all.find((p) => p.id === id)
    if (!at) return false
    writeFileSync(this.file, JSON.stringify([...all.filter((p) => p.id !== id), withWorkspace(at, target)], null, 2))
    return true
  }

  /** the same domain is one business within a project: saving it again refreshes the profile */
  save(profile: BusinessProfile): BusinessProfile {
    const all = this.list()
    const existing = all.find((p) => p.id === profile.id) ?? this.findByDomain(profile.domain, profile.workspaceId)
    const record: BusinessProfile = { ...profile, id: existing?.id ?? profile.id, createdAt: existing?.createdAt ?? profile.createdAt, updatedAt: new Date().toISOString() }
    // saving a profile again never moves it; only a new one joins the current workspace
    const next = existing ? { ...record, workspaceId: existing.workspaceId } : stampWorkspace(record, this.currentWorkspace?.())
    mkdirSync(this.dirOf(next.id), { recursive: true })
    writeFileSync(this.file, JSON.stringify([...all.filter((p) => p.id !== next.id), next], null, 2))
    return next
  }

  /** forget the business: its profile, its site read and every film made for it */
  remove(id: string): void {
    if (!isBusinessId(id)) throw new Error('Invalid business')
    writeFileSync(this.file, JSON.stringify(this.list().filter((p) => p.id !== id), null, 2))
    for (const r of this.runs(id)) rmSync(this.runDir(r.id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    rmSync(this.dirOf(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }

  dirOf(id: string): string {
    if (!isBusinessId(id)) throw new Error('Invalid business')
    const base = resolve(this.rootDir)
    const d = resolve(base, id)
    if (!d.startsWith(base + sep)) throw new Error('Invalid business')
    return d
  }

  card(businessId: string, cardId: string): { profile: BusinessProfile; index: number } | null {
    const profile = this.get(businessId)
    if (!profile || !isCardId(cardId)) return null
    const index = profile.cards.findIndex((c) => c.id === cardId)
    return index < 0 ? null : { profile, index }
  }

  runDir(runId: string): string {
    if (!isMarketRunId(runId)) throw new Error('Invalid run')
    const base = resolve(this.rootDir, 'runs')
    const d = resolve(base, runId)
    if (!d.startsWith(base + sep)) throw new Error('Invalid run')
    return d
  }

  newRun(businessId: string, cardId: string): MarketRunRecord {
    const rec: MarketRunRecord = { id: rid('mrun', 8), businessId, cardId, startedAt: new Date().toISOString(), status: 'running', notes: [] }
    mkdirSync(this.runDir(rec.id), { recursive: true })
    this.saveRun(rec)
    return rec
  }

  saveRun(rec: MarketRunRecord): void {
    writeFileSync(join(this.runDir(rec.id), 'run.json'), JSON.stringify(rec, null, 2))
  }

  runs(businessId?: string): MarketRunRecord[] {
    const base = join(this.rootDir, 'runs')
    if (!existsSync(base)) return []
    const out: MarketRunRecord[] = []
    for (const e of readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const rec = this.readJson<MarketRunRecord | null>(join(base, e.name, 'run.json'), null)
      if (rec && (!businessId || rec.businessId === businessId)) out.push(rec)
    }
    return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  /** a run that was still marked running when the app closed did not finish */
  markInterrupted(): void {
    for (const r of this.runs().filter((x) => x.status === 'running')) {
      this.saveRun({ ...r, status: 'failed', error: 'The app was closed during this run.', finishedAt: new Date().toISOString() })
    }
  }
}
