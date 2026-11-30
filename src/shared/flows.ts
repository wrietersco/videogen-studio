/**
 * Flows — what "Record an app" calls the many videos of one app (code type: `SavedApp`).
 * Pure helpers shared by the screen and the main process: how a flow's status is read from its
 * runs, how the list is searched and grouped, which rows a long list has to draw, and which
 * voice direction a flow's narrator follows.
 */

import type { RunRecord, SavedApp, VoiceMode } from './appRecording'
import type { Pronunciation } from './workspace'

// ---------------------------------------------------------------- voice

/** a flow made before voice modes existed has its own voice text when its brief says how the voice should sound */
export function voiceModeOf(app: { voiceMode?: VoiceMode }, hasOwnVoiceText: boolean): VoiceMode {
  return app.voiceMode ?? (hasOwnVoiceText ? 'own' : 'project')
}

export interface VoiceChoice {
  mode: VoiceMode
  /** the project's voice personality ('' = none) */
  personality?: string
  /** this flow's extra notes */
  notes?: string
  /** how the flow's own brief says the voice should sound (today's per-flow voice text) */
  own?: string
}

/**
 * The words that tell the narrator how to sound.
 *   project        → the project's voice (the flow's own words when the project has none)
 *   project+notes  → the project's voice, then this flow's notes
 *   own            → the flow's own voice text
 * Undefined means the house tone.
 */
export function voiceDirection(c: VoiceChoice): string | undefined {
  const personality = (c.personality ?? '').trim()
  const notes = (c.notes ?? '').trim()
  const own = (c.own ?? '').trim()
  const join = (...parts: string[]) => parts.filter(Boolean).map((p) => p.replace(/[\s.]+$/, '')).join('. ')
  if (c.mode === 'own') return own || undefined
  if (c.mode === 'project+notes') return join(personality || own, notes) || undefined
  return personality || own || undefined
}

/** how the narrator is told to say the project's terms (appended to the voice instructions and the writer's prompt) */
export function pronunciationNote(list: Pronunciation[] | undefined): string {
  const items = (list ?? []).filter((p) => p.term.trim())
  if (!items.length) return ''
  const lines = items.slice(0, 60).map((p) => {
    const say = p.sayAs?.trim() ? `say it “${p.sayAs.trim()}”` : 'say it as written'
    const mean = p.meaning?.trim() ? ` (${p.meaning.trim()})` : ''
    return `${p.term.trim()}: ${say}${mean}`
  })
  return `Pronunciations to get right: ${lines.join('; ')}.`
}

// ---------------------------------------------------------------- status

/** ✓ current · ⚠ the last video skipped steps · ○ never recorded · ↻ the app changed since */
export type FlowStatus = 'current' | 'skipped' | 'never' | 'changed'

export const STATUS_MARK: Record<FlowStatus, { mark: string; label: string }> = {
  current: { mark: '✓', label: 'Recorded' },
  skipped: { mark: '⚠', label: 'Skipped steps' },
  never: { mark: '○', label: 'Not recorded yet' },
  changed: { mark: '↻', label: 'App changed' }
}

/** the newest finished video of each flow */
export function latestDoneRuns(runs: RunRecord[]): Map<string, RunRecord> {
  const out = new Map<string, RunRecord>()
  for (const r of runs) {
    if (r.status !== 'done' || !r.video) continue
    const cur = out.get(r.appId)
    if (!cur || r.startedAt > cur.startedAt) out.set(r.appId, r)
  }
  return out
}

export function flowStatus(app: Pick<SavedApp, 'changed'>, last: RunRecord | undefined): FlowStatus {
  if (app.changed) return 'changed'
  if (!last) return 'never'
  return last.leftOut?.length || last.partial ? 'skipped' : 'current'
}

// ---------------------------------------------------------------- list

export const NO_AREA = 'No area'

export interface FlowQuery {
  text: string
  status: FlowStatus | 'all'
  tag: string
}

export const EMPTY_QUERY: FlowQuery = { text: '', status: 'all', tag: '' }

/** the flows that match the search words (every word, anywhere in the name, area, tags or address), the status and the tag */
export function filterFlows(flows: SavedApp[], q: FlowQuery, statusOf: (a: SavedApp) => FlowStatus): SavedApp[] {
  const words = q.text.toLowerCase().split(/\s+/).filter(Boolean)
  return flows.filter((a) => {
    if (q.status !== 'all' && statusOf(a) !== q.status) return false
    if (q.tag && !(a.tags ?? []).some((t) => t.toLowerCase() === q.tag.toLowerCase())) return false
    if (!words.length) return true
    const hay = `${a.name} ${a.area ?? ''} ${(a.tags ?? []).join(' ')} ${a.url}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

export function allTags(flows: SavedApp[]): string[] {
  const seen = new Map<string, string>()
  for (const a of flows) for (const t of a.tags ?? []) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t)
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

export interface FlowGroup {
  area: string
  flows: SavedApp[]
}

/** grouped by area, areas A→Z with "No area" last; inside an area, by name */
export function groupByArea(flows: SavedApp[]): FlowGroup[] {
  const by = new Map<string, SavedApp[]>()
  for (const a of flows) {
    const k = a.area?.trim() || NO_AREA
    by.set(k, [...(by.get(k) ?? []), a])
  }
  return [...by.entries()]
    .map(([area, list]) => ({ area, flows: list.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true })) }))
    .sort((a, b) => (a.area === NO_AREA ? 1 : b.area === NO_AREA ? -1 : a.area.localeCompare(b.area)))
}

export type FlowRow = { kind: 'area'; area: string; count: number; collapsed: boolean } | { kind: 'flow'; flow: SavedApp }

/** the list as one flat run of rows (an area header, then its flows unless collapsed) */
export function flowRows(groups: FlowGroup[], collapsed: ReadonlySet<string>): FlowRow[] {
  const rows: FlowRow[] = []
  for (const g of groups) {
    const shut = collapsed.has(g.area)
    rows.push({ kind: 'area', area: g.area, count: g.flows.length, collapsed: shut })
    if (!shut) for (const flow of g.flows) rows.push({ kind: 'flow', flow })
  }
  return rows
}

/** which rows a scrolled list has to draw (every row is the same height; a few extra are drawn above and below) */
export function visibleRange(total: number, scrollTop: number, viewHeight: number, rowHeight: number, overscan = 6): { start: number; end: number } {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0 }
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const last = Math.ceil((Math.max(0, scrollTop) + Math.max(0, viewHeight)) / rowHeight)
  return { start: Math.max(0, first - overscan), end: Math.min(total, last + overscan) }
}

/** "Name (copy)", then "Name (copy 2)" … the first one no other flow in the project uses */
export function copyName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()))
  const base = name.replace(/ \(copy(?: \d+)?\)$/i, '')
  let candidate = `${base} (copy)`
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base} (copy ${n})`
  return candidate.slice(0, 80)
}
