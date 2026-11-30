import { useEffect, useMemo, useRef, useState } from 'react'
import type { RunRecord, SavedApp } from '@shared/appRecording'
import { EMPTY_QUERY, STATUS_MARK, allTags, filterFlows, flowRows, flowStatus, groupByArea, latestDoneRuns, visibleRange, type FlowQuery, type FlowStatus } from '@shared/flows'

/**
 * The flows of one project: grouped by area, searchable, with a status on each and a tick box to pick
 * several. Only the rows on screen are drawn, so hundreds of flows stay smooth.
 */

export const ROW_HEIGHT = 40

const STATUS_STYLE: Record<FlowStatus, string> = { current: 'text-mint', skipped: 'text-coral', never: 'text-ink/35', changed: 'text-grape' }

export interface FlowListProps {
  flows: SavedApp[]
  runs: RunRecord[]
  openId?: string
  checked: ReadonlySet<string>
  onChecked: (ids: Set<string>) => void
  onOpen: (app: SavedApp) => void
  onNew: () => void
  onImport: () => void
  disabled: boolean
  /** the other projects flows can be moved to */
  projects: Array<{ id: string; name: string }>
  onDuplicate: (ids: string[]) => void
  onMove: (ids: string[], projectId: string) => void
  onRerecord: (ids: string[]) => void
  onDelete: (ids: string[]) => void
  /** flows still waiting in the re-record queue */
  queued: number
}

export function FlowList(p: FlowListProps) {
  const [query, setQuery] = useState<FlowQuery>(EMPTY_QUERY)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [scrollTop, setScrollTop] = useState(0)
  const [viewH, setViewH] = useState(600)
  const box = useRef<HTMLDivElement>(null)

  const lastRuns = useMemo(() => latestDoneRuns(p.runs), [p.runs])
  const statusOf = (a: SavedApp): FlowStatus => flowStatus(a, lastRuns.get(a.id))
  const shown = useMemo(() => filterFlows(p.flows, query, statusOf), [p.flows, query, lastRuns]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => flowRows(groupByArea(shown), collapsed), [shown, collapsed])
  const tags = useMemo(() => allTags(p.flows), [p.flows])

  useEffect(() => {
    const el = box.current
    if (!el) return
    setViewH(el.clientHeight || 600)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewH(el.clientHeight || 600))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { start, end } = visibleRange(rows.length, scrollTop, viewH, ROW_HEIGHT)
  const ids = [...p.checked]
  const allShownChecked = shown.length > 0 && shown.every((a) => p.checked.has(a.id))
  const toggle = (id: string) => {
    const next = new Set(p.checked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    p.onChecked(next)
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="flow-list">
      <div className="flex flex-wrap gap-2">
        <button disabled={p.disabled} onClick={p.onNew} className="btn-ghost !px-3 !py-1 !text-xs">➕ New flow</button>
        <button disabled={p.disabled} onClick={p.onImport} className="btn-ghost !px-3 !py-1 !text-xs" title="Make flows from a product map: a file a coding assistant writes from your app's code">📥 Import product map</button>
      </div>

      <input aria-label="Search flows" value={query.text} onChange={(e) => setQuery({ ...query, text: e.target.value })} placeholder={`Search ${p.flows.length} flow${p.flows.length === 1 ? '' : 's'}`} className="field mt-3 px-3 py-2 text-sm" />
      <div className="mt-2 flex gap-2">
        <select aria-label="Filter by status" value={query.status} onChange={(e) => setQuery({ ...query, status: e.target.value as FlowQuery['status'] })} className="field min-w-0 flex-1 !py-1 px-2 text-xs">
          <option value="all">Any status</option>
          {(Object.keys(STATUS_MARK) as FlowStatus[]).map((s) => <option key={s} value={s}>{STATUS_MARK[s].mark} {STATUS_MARK[s].label}</option>)}
        </select>
        <select aria-label="Filter by tag" value={query.tag} onChange={(e) => setQuery({ ...query, tag: e.target.value })} className="field min-w-0 flex-1 !py-1 px-2 text-xs">
          <option value="">Any tag</option>
          {tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>

      <div className="mt-2 flex items-center gap-2 text-[11px] font-semibold text-ink/50">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" aria-label="Select every flow shown" checked={allShownChecked} onChange={() => p.onChecked(allShownChecked ? new Set() : new Set(shown.map((a) => a.id)))} />
          {p.checked.size ? `${p.checked.size} picked` : `${shown.length} shown`}
        </label>
        {shown.length !== p.flows.length && <span>of {p.flows.length}</span>}
        {p.queued > 0 && <span className="ml-auto text-grape">⏳ {p.queued} waiting to record</span>}
      </div>

      {ids.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-xl bg-grape-soft px-2 py-1.5" data-testid="bulk-bar">
          <button disabled={p.disabled} onClick={() => p.onDuplicate(ids)} className="btn-ghost !px-2.5 !py-1 !text-xs">⧉ Duplicate</button>
          <select aria-label="Move to another project" disabled={p.disabled || !p.projects.length} value="" onChange={(e) => e.target.value && p.onMove(ids, e.target.value)} className="field !w-auto !py-1 px-2 text-xs">
            <option value="">➜ Move to…</option>
            {p.projects.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <button disabled={p.disabled} onClick={() => p.onRerecord(ids)} className="btn-ghost !px-2.5 !py-1 !text-xs">🎥 Record again</button>
          <button disabled={p.disabled} onClick={() => p.onDelete(ids)} className="btn-ghost !px-2.5 !py-1 !text-xs !text-coral">🗑 Delete</button>
        </div>
      )}

      <div ref={box} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} className="mt-2 min-h-0 flex-1 overflow-y-auto rounded-xl border-2 border-ink/5 bg-white" data-testid="flow-scroll">
        {rows.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-ink/50">
            {p.flows.length ? 'No flows match.' : 'No flows in this project yet. Make one with “New flow”, or import a product map.'}
          </div>
        )}
        <div style={{ height: rows.length * ROW_HEIGHT, position: 'relative' }}>
          {rows.slice(start, end).map((row, k) => {
            const top = (start + k) * ROW_HEIGHT
            if (row.kind === 'area') {
              return (
                <button key={`a:${row.area}`} onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(row.area)) n.delete(row.area); else n.add(row.area); return n })} style={{ position: 'absolute', top, height: ROW_HEIGHT, left: 0, right: 0 }} className="flex items-center gap-2 bg-ink/[0.04] px-3 text-left text-xs font-black uppercase tracking-wide text-ink/55" data-row="area">
                  <span>{row.collapsed ? '▸' : '▾'}</span>
                  <span className="min-w-0 flex-1 truncate">{row.area}</span>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10px]">{row.count}</span>
                </button>
              )
            }
            const a = row.flow
            const st = statusOf(a)
            return (
              <div key={a.id} style={{ position: 'absolute', top, height: ROW_HEIGHT, left: 0, right: 0 }} className={`flex items-center gap-2 px-3 text-sm ${p.openId === a.id ? 'bg-coral-soft' : 'hover:bg-ink/[0.03]'}`} data-row="flow">
                <input type="checkbox" aria-label={`Pick ${a.name}`} checked={p.checked.has(a.id)} onChange={() => toggle(a.id)} />
                <button disabled={p.disabled} onClick={() => p.onOpen(a)} className="flex min-w-0 flex-1 items-center gap-2 text-left" title={`${a.name} — ${STATUS_MARK[st].label}`}>
                  <span aria-label={STATUS_MARK[st].label} className={`w-4 shrink-0 text-center font-black ${STATUS_STYLE[st]}`}>{STATUS_MARK[st].mark}</span>
                  <span className={`min-w-0 flex-1 truncate ${p.openId === a.id ? 'font-bold' : ''}`}>{a.name}</span>
                  {a.draft && <span className="shrink-0 rounded-full bg-sunny-soft px-1.5 py-0.5 text-[10px] font-bold text-ink/70">draft</span>}
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
