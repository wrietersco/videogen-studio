import type { AgentEvent } from './events'

/**
 * Logs an agent may read: the app's own output (a ring buffer), the events of a job, and the saved records.
 * Everything leaves through redact() first, and is cut to a size an assistant can read.
 */

export const LOG_CAP_BYTES = 30 * 1024
const RING_MAX = 2000

// ---------------------------------------------------------------- redaction

const SECRET_NAME = '(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|auth(?:orization)?|token|secret|password|passwd|pwd|cookie|private[_-]?key)'

/** extra exact secrets to hide wherever they appear (e.g. the agent token) */
const extraSecrets = new Set<string>()
export function addSecret(s: string): void {
  if (s && s.length >= 8) extraSecrets.add(s)
}

export function redact(text: string): string {
  let t = text
  for (const s of extraSecrets) t = t.split(s).join('[hidden]')
  return (
    t
      // PEM blocks
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[hidden private key]')
      // Authorization headers / bearer tokens
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [hidden]')
      // "name": "value"  /  name=value  /  name: value  for secret-looking names
      .replace(new RegExp(`(["']?${SECRET_NAME}["']?\\s*[:=]\\s*)(["'])(.*?)\\2`, 'gi'), '$1$2[hidden]$2')
      .replace(new RegExp(`(\\b${SECRET_NAME}\\b\\s*[:=]\\s*)([^\\s"',;&}]{4,})`, 'gi'), '$1[hidden]')
      // well-known key shapes
      .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '[hidden key]')
      .replace(/\bsk_(?:live|test)_[A-Za-z0-9]{10,}/g, '[hidden key]')
      .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[hidden key]')
      .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[hidden key]')
      .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[hidden key]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[hidden token]')
      // long hex / base64-ish blobs that look like tokens (agent token is 64 hex)
      .replace(/\b[a-f0-9]{40,}\b/gi, '[hidden]')
      // pictures inside text
      .replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{200,}/gi, '[picture omitted]')
  )
}

// ---------------------------------------------------------------- the app's own log (ring buffer)

export type LogLevel = 'error' | 'warn' | 'info' | 'debug'
export interface LogLine {
  seq: number
  at: number
  level: LogLevel
  /** main = the app's engine · renderer = the screen */
  from: 'main' | 'renderer'
  text: string
}

const ring: LogLine[] = []
let seq = 0

export function pushLog(from: LogLine['from'], level: LogLevel, text: string): void {
  const clean = String(text).slice(0, 4000)
  ring.push({ seq: ++seq, at: Date.now(), level, from, text: clean })
  if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX)
}

export const ringLines = (): LogLine[] => ring

let installed = false
/** keep a copy of everything the main process prints (the original output is unchanged) */
export function captureMainConsole(c: Console = console): void {
  if (installed) return
  installed = true
  const map: Array<[keyof Console, LogLevel]> = [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error'], ['debug', 'debug']]
  for (const [name, level] of map) {
    const original = (c[name] as (...a: unknown[]) => void).bind(c)
    ;(c as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      try {
        pushLog('main', level, args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.name}: ${a.message}` : safeJson(a))).join(' '))
      } catch {
        /* logging must never break the app */
      }
      original(...args)
    }
  }
  process.on('uncaughtException', (e) => pushLog('main', 'error', `uncaughtException: ${e?.stack ?? e}`))
  process.on('unhandledRejection', (e) => pushLog('main', 'error', `unhandledRejection: ${(e as Error)?.stack ?? e}`))
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v)
  } catch {
    return String(v)
  }
}

/** the screen's own errors and warnings (Electron passes either an event object or positional arguments) */
export function rendererConsoleListener(): (e: unknown, ...rest: unknown[]) => void {
  return (e, ...rest) => {
    const ev = e as { level?: unknown; message?: unknown; sourceId?: unknown; lineNumber?: unknown }
    let level: unknown = ev?.level
    let message: unknown = ev?.message
    let source: unknown = ev?.sourceId
    let line: unknown = ev?.lineNumber
    if (typeof message !== 'string') {
      level = rest[0]
      message = rest[1]
      line = rest[2]
      source = rest[3]
    }
    const lv: LogLevel = level === 'error' || level === 3 ? 'error' : level === 'warning' || level === 2 ? 'warn' : 'info'
    if (lv === 'info') return // errors and warnings only: the screen is chatty
    pushLog('renderer', lv, `${String(message)}${source ? ` (${String(source).split('/').pop()}:${String(line)})` : ''}`)
  }
}

// ---------------------------------------------------------------- reading

export interface LogQuery {
  /** only lines after this number (the `latest` of a previous read) */
  since?: number
  tail?: number
  level?: LogLevel | 'all'
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 }

const stamp = (at: number): string => new Date(at).toISOString().slice(11, 19)

/** compact text, newest last, capped */
export function capText(lines: string[], tail = 200, cap = LOG_CAP_BYTES): { text: string; cut: boolean } {
  const picked = lines.slice(-Math.max(1, tail))
  const out: string[] = []
  let size = 0
  let cut = picked.length < lines.length
  for (let i = picked.length - 1; i >= 0; i--) {
    const l = picked[i]
    size += l.length + 1
    if (size > cap) {
      cut = true
      break
    }
    out.unshift(l)
  }
  return { text: out.join('\n'), cut }
}

export function readAppLog(q: LogQuery): { lines: string[]; latest: number } {
  const min = q.level && q.level !== 'all' ? RANK[q.level] : 0
  const lines = ring.filter((l) => l.seq > (q.since ?? 0) && RANK[l.level] >= min).map((l) => `${stamp(l.at)} #${l.seq} ${l.level.toUpperCase()} [${l.from}] ${l.text}`)
  return { lines, latest: seq }
}

/** one event, in a line */
export function eventLine(e: AgentEvent): string {
  const p = e.payload as Record<string, unknown> | null
  let what: string
  if (p && typeof p === 'object') {
    const bits = [p.kind ?? p.stage, p.status, typeof p.pct === 'number' ? `${Math.round(p.pct)}%` : '', p.message ?? p.error ?? p.phase ?? '']
    what = bits.filter((x) => x !== '' && x != null).join(' ')
    if (p.stage === 'direct' || p.stage === 'plates') what += ''
    if (p.kind === 'rehearsal-pause' && p.pause) what += ` — ${(p.pause as { message?: string }).message ?? ''}`
    if (p.kind === 'rehearsal' && p.board) {
      const steps = (p.board as { steps?: Array<{ n: number; status: string; asked: string; did: string }> }).steps ?? []
      what += ' ' + steps.map((s) => `[${s.n} ${s.status}: ${String(s.asked).slice(0, 60)}${s.did ? ' → ' + String(s.did).slice(0, 80) : ''}]`).join(' ')
    }
  } else what = String(p)
  return `${stamp(e.at)} #${e.seq} ${e.channel} ${what}`
}
