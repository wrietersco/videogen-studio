import { workspaceOf } from '../../shared/workspace'
import type { OutputRecordRef, OutputTool } from '../../shared/output'
import type { LinkedCopy } from './output'
import type { ProjectStore } from '../store/projectStore'
import type { AppReconStore } from '../appRecon/store'
import type { MarketingStore } from '../marketing/store'
import type { FootageStore } from '../footage/store'

/**
 * Where each tool keeps the record of a finished video and its copy in the project's folder.
 * One small adapter so the folder code never needs to know the stores' shapes.
 *
 * Refs: create `<video id>/<render number>`, record and market `<run id>`, footage `<footage project id>/<edit id>`.
 */
export interface OutputRecords {
  /** every copy the records of one project point at */
  links(workspaceId: string, known: string[]): LinkedCopy[]
  /** the copies of one record (for create, of every render of the video), to move to the Recycle Bin with it */
  copiesOf(tool: OutputTool, id: string): string[]
  /** point a record at another file */
  relink(ref: OutputRecordRef, path: string): boolean
}

export interface OutputStores {
  create: ProjectStore
  record: AppReconStore
  market: MarketingStore
  footage: FootageStore
}

export function outputRecords(s: OutputStores): OutputRecords {
  const links = (workspaceId: string, known: string[]): LinkedCopy[] => {
    const out: LinkedCopy[] = []
    const mine = (r: { workspaceId?: string }) => workspaceOf(r, known) === workspaceId
    for (const m of s.create.list()) {
      if (!mine(m)) continue
      m.renders.forEach((r, i) => {
        if (r.copy?.path) out.push({ ref: { tool: 'create', id: `${m.id}/${i}` }, path: r.copy.path, title: m.title })
      })
    }
    const apps = new Map(s.record.list().map((a) => [a.id, a]))
    for (const r of s.record.runs()) {
      const a = apps.get(r.appId)
      if (r.copy?.path && a && mine(a)) out.push({ ref: { tool: 'record', id: r.id }, path: r.copy.path, title: a.name })
    }
    const businesses = new Map(s.market.list().map((b) => [b.id, b]))
    for (const r of s.market.runs()) {
      const b = businesses.get(r.businessId)
      if (r.copy?.path && b && mine(b)) out.push({ ref: { tool: 'market', id: r.id }, path: r.copy.path, title: b.cards.find((c) => c.id === r.cardId)?.title ?? b.name })
    }
    for (const sum of s.footage.list()) {
      if (!mine(sum)) continue
      const p = s.footage.read(sum.id)
      for (const e of p?.edits ?? []) if (e.copy?.path) out.push({ ref: { tool: 'footage', id: `${sum.id}/${e.id}` }, path: e.copy.path, title: e.title })
    }
    return out
  }

  const copiesOf = (tool: OutputTool, id: string): string[] => {
    try {
      if (tool === 'create') return (s.create.readMeta(id)?.renders ?? []).flatMap((r) => (r.copy?.path ? [r.copy.path] : []))
      if (tool === 'record') return s.record.runs().filter((r) => r.id === id).flatMap((r) => (r.copy?.path ? [r.copy.path] : []))
      if (tool === 'market') return s.market.runs().filter((r) => r.id === id).flatMap((r) => (r.copy?.path ? [r.copy.path] : []))
      const [pid, eid] = id.split('/')
      return (s.footage.read(pid)?.edits ?? []).filter((e) => e.id === eid).flatMap((e) => (e.copy?.path ? [e.copy.path] : []))
    } catch {
      return []
    }
  }

  const relink = (ref: OutputRecordRef, path: string): boolean => {
    try {
      if (ref.tool === 'create') {
        const [pid, n] = ref.id.split('/')
        const m = s.create.readMeta(pid)
        const r = m?.renders[Number(n)]
        if (!m || !r?.copy) return false
        r.copy = { ...r.copy, path, note: undefined }
        s.create.writeMeta(pid, m)
        return true
      }
      if (ref.tool === 'record') {
        const r = s.record.runs().find((x) => x.id === ref.id)
        if (!r?.copy) return false
        s.record.saveRun({ ...r, copy: { ...r.copy, path, note: undefined } })
        return true
      }
      if (ref.tool === 'market') {
        const r = s.market.runs().find((x) => x.id === ref.id)
        if (!r?.copy) return false
        s.market.saveRun({ ...r, copy: { ...r.copy, path, note: undefined } })
        return true
      }
      const [pid, eid] = ref.id.split('/')
      let done = false
      s.footage.update(pid, (p) => {
        const e = p.edits.find((x) => x.id === eid)
        if (e?.copy) {
          e.copy = { ...e.copy, path, note: undefined }
          done = true
        }
      })
      return done
    } catch {
      return false
    }
  }

  return { links, copiesOf, relink }
}
