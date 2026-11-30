import type { ProductControl, ProductControlKind, ProductPage } from '@shared/productMap'

/**
 * The thinking half of the live check, with no browser in it: which address to open for a
 * mapped page, whether the browser ended up there, whether a control is among what the
 * page shows, and how to say the result in one line.
 */

export type ControlStatus = 'found' | 'found-by-selector' | 'missing' | 'page-not-opened'

export type NotOpenedReason =
  | 'not-for-this-login'
  | 'needs-example-route'
  | 'skipped-sign-out'
  | 'off-site'
  | 'navigation-failed'
  | 'http-error'
  | 'browser-check'
  | 'redirected'
  | 'sign-in-required'

export interface LiveControl {
  id: string
  label: string
  kind: ProductControlKind
  status: ControlStatus
  /** the label is in the page but not showing yet (a closed menu, tab or dialog) */
  hidden?: boolean
}

export interface LivePage {
  id: string
  name: string
  route: string
  /** the address that was tried */
  url?: string
  status: 'opened' | 'page-not-opened'
  reason?: NotOpenedReason
  /** e.g. "HTTP 404" or "went to /login" */
  detail?: string
  controls: LiveControl[]
}

export interface LiveTotals {
  pages: number
  opened: number
  /** opened pages where no control is missing */
  matching: number
  notOpened: number
  controls: number
  found: number
  foundBySelector: number
  missing: number
  notChecked: number
}

export interface LiveReport {
  baseUrl: string
  pages: LivePage[]
  totals: LiveTotals
  summary: string
}

/** one thing the page holds: the names a person could know it by, and what sort of thing it is */
export interface Candidate {
  names: string[]
  group: 'field' | 'action' | 'text'
  shown: boolean
}

const INVISIBLE = /[­​-‏‪-‮⁦-⁩﻿]/g
const ARROWS = /^[\s→←↗↘›‹»«▾▸▼▶⌄]+|[\s→←↗↘›‹»«▾▸▼▶⌄]+$/g

/** the same words however the page spaces them; a "required" star, a colon or an arrow beside them is not part of the name */
export function normalizeLabel(text: string): string {
  const flat = text.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim()
  const bare = flat.replace(ARROWS, '').replace(/\s*[*:]+$/, '').trim()
  // a label made only of such marks ("→", "*") stays what it is
  return bare || flat
}

const GROUPS: Record<ProductControlKind, Candidate['group'][]> = {
  field: ['field'],
  select: ['field', 'action'],
  upload: ['field', 'action'],
  toggle: ['field', 'action'],
  button: ['action'],
  link: ['action'],
  tab: ['action'],
  menu: ['action', 'field'],
  table: ['text', 'field', 'action'],
  chart: ['text', 'field', 'action'],
  panel: ['text', 'field', 'action'],
  dialog: ['text', 'field', 'action']
}

/** looks for the exact label among the things of the right sort; one that is showing wins over a hidden one */
export function findLabel(control: Pick<ProductControl, 'label' | 'kind'>, candidates: Candidate[]): { hidden: boolean } | null {
  const wanted = normalizeLabel(control.label)
  const groups = GROUPS[control.kind]
  let hidden = false
  for (const c of candidates) {
    if (!groups.includes(c.group) || !c.names.some((n) => normalizeLabel(n) === wanted)) continue
    if (c.shown) return { hidden: false }
    hidden = true
  }
  return hidden ? { hidden: true } : null
}

const PARAMS = /(^|\/):[^/]+|\*|\{[^}]*\}|\[[^\]/="']*\]/
const SIGN_OUT = /(log|sign)[-_]?(out|off)|unsubscribe/i

export function routeHasParams(route: string): boolean {
  return PARAMS.test(route.split(/[?#]/)[0])
}

/**
 * The address to open for a page: its example, else its route when nothing in it has to be
 * guessed. A base address with a folder (https://host/app) keeps the folder.
 */
export function pageAddress(baseUrl: string, page: Pick<ProductPage, 'route' | 'exampleRoute'>): { url: string } | { reason: NotOpenedReason } {
  const path = page.exampleRoute ?? (routeHasParams(page.route) ? undefined : page.route)
  if (path === undefined) return { reason: 'needs-example-route' }
  // opening it would end the signed-in session the caller set up
  if (SIGN_OUT.test(path)) return { reason: 'skipped-sign-out' }
  const base = new URL(baseUrl)
  const folder = base.pathname.replace(/\/+$/, '')
  const inside = !folder || path === folder || path.startsWith(folder + '/')
  const url = new URL(inside ? path : folder + path, base.origin)
  if (url.origin !== base.origin) return { reason: 'off-site' }
  return { url: url.href }
}

const comparable = (pathname: string) => {
  let p = pathname
  try {
    p = decodeURI(pathname)
  } catch {
    /* a stray % stays as it is */
  }
  return p.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '').toLowerCase()
}

/** null when the browser is where it was sent (or somewhere under it), else where it ended up */
export function wentElsewhere(wanted: string, got: string): string | null {
  const a = new URL(wanted)
  const b = new URL(got)
  // http → https of the same host is the same page
  if (a.hostname !== b.hostname) return b.origin + b.pathname
  const from = comparable(a.pathname)
  // a language folder added in front (/en/dashboard) is still the page
  const to = comparable(b.pathname)
  const unprefixed = to.replace(/^\/[a-z]{2}(-[a-z]{2})?(?=\/|$)/, '')
  if (to === from || unprefixed === from || (from && to.startsWith(from + '/'))) return null
  return b.pathname
}

const REASONS: Record<NotOpenedReason, string> = {
  'not-for-this-login': 'are not for this login',
  'needs-example-route': 'need an example route',
  'skipped-sign-out': 'skipped because they sign out',
  'off-site': 'on another site',
  'navigation-failed': 'did not load',
  'http-error': 'answered with an error',
  'browser-check': 'stayed on a "checking your browser" page',
  redirected: 'sent somewhere else',
  'sign-in-required': 'need a sign-in'
}

/**
 * What to do with an answer: a "checking your browser" page often comes with a 403 or 503, so those (and any page that looks like
 * a challenge) are given time to clear before the page is called an error.
 */
export function answerStep(status: number | undefined, looksLikeChallenge: boolean): 'ok' | 'wait' | 'error' {
  if (looksLikeChallenge || status === 403 || status === 503 || status === 429) return 'wait'
  return status !== undefined && status >= 400 ? 'error' : 'ok'
}

/** after waiting: a challenge that cleared is the app (whatever status the challenge itself had); one that did not is not */
export function afterWait(cleared: boolean): 'ok' | 'browser-check' {
  return cleared ? 'ok' : 'browser-check'
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function totalsOf(pages: LivePage[]): LiveTotals {
  const controls = pages.flatMap((p) => p.controls)
  const count = (s: ControlStatus) => controls.filter((c) => c.status === s).length
  const opened = pages.filter((p) => p.status === 'opened')
  return {
    pages: pages.length,
    opened: opened.length,
    matching: opened.filter((p) => p.controls.every((c) => c.status !== 'missing')).length,
    notOpened: pages.length - opened.length,
    controls: controls.length,
    found: count('found'),
    foundBySelector: count('found-by-selector'),
    missing: count('missing'),
    notChecked: count('page-not-opened')
  }
}

/** e.g. 38 of 40 pages match; "Export" not found on Reports */
export function summarize(pages: LivePage[], named = 5): string {
  const t = totalsOf(pages)
  const parts: string[] = []
  if (!t.opened) parts.push(`none of the ${plural(t.pages, 'page')} could be opened`)
  else parts.push(`${t.matching} of ${plural(t.opened, t.notOpened ? 'opened page' : 'page')} match${t.opened === 1 ? 'es' : ''}`)
  const missing = pages.flatMap((p) => p.controls.filter((c) => c.status === 'missing').map((c) => `"${c.label}" not found on ${p.name}`))
  parts.push(...missing.slice(0, named))
  if (missing.length > named) parts.push(`and ${missing.length - named} more controls not found`)
  if (t.notOpened) {
    const why = new Map<NotOpenedReason, number>()
    for (const p of pages) if (p.reason) why.set(p.reason, (why.get(p.reason) ?? 0) + 1)
    const list = [...why].map(([reason, n]) => `${n} ${REASONS[reason]}`).join(', ')
    parts.push(`${plural(t.notOpened, 'page')} not opened (${list})`)
  }
  return parts.join('; ')
}
