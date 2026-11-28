/// <reference lib="dom" />
// page.evaluate() callbacks run inside the browser, so they use DOM types
import type { Page } from 'puppeteer-core'
import type { Locator, Rect, Step } from '@shared/appRecon'
import { DEEP, deepEval, deepRect, frameOffset, framePrefix, framesOf } from '../deep'

/**
 * The saved path of a rehearsal: every control a passed step used is written down several ways (role and name, the words
 * on it, its address, and where it sat), so the recording can use exactly that control again instead of deciding afresh.
 * A control is only taken when the page agrees with what was saved: an address that now holds something with other
 * words on it (the rows of a table changed, say) is not a match, and the step goes to the fallback.
 */

/** one control on the page as it is now */
export interface Candidate {
  css: string
  role: string
  name: string
  text: string
  tag: string
  rect: Rect
}

export type MatchedBy = 'role' | 'css' | 'text' | 'point'

export interface Match {
  css: string
  by: MatchedBy
}

interface Helpers {
  describe(el: Element): { role: string; name: string; text: string; tag: string }
  path(el: Element): string
  scan(extraTag: string): Array<Omit<Candidate, 'css'> & { css: string }>
}

/** in the page: the helpers both the saving and the matching use (installed once per document) */
export function installHelpers(): void {
  const w = window as unknown as { __vgLoc?: Helpers }
  if (w.__vgLoc) return
  const squash = (t: string | null | undefined, n = 120) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
  const roleOf = (el: Element): string => {
    const own = el.getAttribute('role')
    if (own) return own.split(/\s+/)[0]
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : ''
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'option') return 'option'
    if (tag === 'img') return 'img'
    if (/^h[1-6]$/.test(tag)) return 'heading'
    if (tag === 'input') {
      const t = ((el as HTMLInputElement).type || 'text').toLowerCase()
      if (/^(button|submit|reset|image)$/.test(t)) return 'button'
      if (t === 'checkbox' || t === 'radio') return t
      if (t === 'range') return 'slider'
      if (t === 'search') return 'searchbox'
      return 'textbox'
    }
    if ((el as HTMLElement).isContentEditable) return 'textbox'
    return ''
  }
  const describe: Helpers['describe'] = (el) => {
    const tag = el.tagName.toLowerCase()
    const input = el as HTMLInputElement
    const root = el.getRootNode() as Document | ShadowRoot
    const labelled = (el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id && 'getElementById' in root ? (root.getElementById(id)?.textContent ?? '') : ''))
      .join(' ')
    // what is typed into a box is never part of its name (it may be private); a list is called by its label, not its entries
    const typedInto = tag === 'textarea' || tag === 'select' || (tag === 'input' && !/^(button|submit|reset)$/i.test(input.type)) || (el as HTMLElement).isContentEditable
    const shown = typedInto ? '' : squash((el as HTMLElement).innerText ?? el.textContent)
    const buttonValue = tag === 'input' && /^(button|submit|reset)$/i.test(input.type) ? input.value : ''
    const name = squash(
      el.getAttribute('aria-label') ||
        labelled ||
        (input.labels && input.labels[0] ? input.labels[0].innerText : '') ||
        buttonValue ||
        el.getAttribute('alt') ||
        shown ||
        el.getAttribute('title') ||
        el.getAttribute('placeholder') ||
        el.querySelector('img[alt]')?.getAttribute('alt') ||
        el.querySelector('svg title')?.textContent ||
        ''
    )
    return { role: roleOf(el), name, text: shown || squash(buttonValue), tag }
  }
  const one = (root: Document | ShadowRoot, sel: string) => {
    try {
      return root.querySelectorAll(sel).length === 1
    } catch {
      return false
    }
  }
  // the same addresses as deep.ts (deepPathInPage), so a saved address and a found one can be compared
  const path: Helpers['path'] = (el) => {
    const hops: string[] = []
    let cur: Element | null = el
    for (let guard = 0; cur && guard < 12; guard++) {
      const root = cur.getRootNode() as Document | ShadowRoot
      const parts: string[] = []
      for (let n: Element | null = cur; n && n.nodeType === 1; n = n.parentElement) {
        if (n === document.documentElement) break
        if (n.id && one(root, '#' + CSS.escape(n.id))) {
          parts.unshift('#' + CSS.escape(n.id))
          break
        }
        const sibs = Array.from(n.parentElement?.children ?? [])
        parts.unshift(n.tagName.toLowerCase() + (sibs.length > 1 ? ':nth-child(' + (sibs.indexOf(n) + 1) + ')' : ''))
      }
      hops.unshift(parts.join(' > '))
      cur = root && (root as ShadowRoot).host ? (root as ShadowRoot).host : null
    }
    return hops.join(' >>> ')
  }
  const CONTROLS = 'a,button,input:not([type=hidden]),select,textarea,summary,label,option,[role],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable=""],[contenteditable=true]'
  const scan: Helpers['scan'] = (extraTag) => {
    const sel = extraTag && /^[a-z][a-z0-9-]*$/.test(extraTag) ? `${CONTROLS},${extraTag}` : CONTROLS
    const roots: Array<Document | ShadowRoot> = [document]
    for (let i = 0; i < roots.length && i < 40; i++) for (const e of Array.from(roots[i].querySelectorAll('*'))) if (e.shadowRoot) roots.push(e.shadowRoot)
    const out: ReturnType<Helpers['scan']> = []
    for (const root of roots) {
      for (const el of Array.from(root.querySelectorAll(sel))) {
        if (out.length >= 4000) return out
        if (el.closest('[data-vg-ui]')) continue
        const r = el.getBoundingClientRect()
        if (r.width < 1 || r.height < 1) continue
        const cs = getComputedStyle(el)
        if (cs.visibility === 'hidden' || cs.display === 'none') continue
        out.push({ ...describe(el), css: path(el), rect: { x: r.x, y: r.y, w: r.width, h: r.height } })
      }
    }
    return out
  }
  w.__vgLoc = { describe, path, scan }
}

const helpers = async (page: Page) => {
  for (const f of framesOf(page)) await f.evaluate(installHelpers).catch(() => undefined)
}

/** where the page is: path, query and hash (no host, which never changes within an app) */
export function pagePath(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}${u.hash}`
  } catch {
    return ''
  }
}

/** writes down the control at an address, just before it is used (null when it is not there) */
export async function captureLocator(page: Page, selector: string): Promise<Locator | null> {
  await helpers(page)
  const d = await deepEval(page, selector, (el) => (window as unknown as { __vgLoc: Helpers }).__vgLoc.describe(el))
  if (!d) return null
  const r = await deepRect(page, selector)
  const vp = page.viewport()
  const vw = vp?.width ?? (await page.evaluate(() => innerWidth).catch(() => 0))
  const vh = vp?.height ?? (await page.evaluate(() => innerHeight).catch(() => 0))
  const loc: Locator = { css: selector, tag: d.tag, path: pagePath(page.url()) }
  if (d.role) loc.role = d.role
  if (d.name) loc.name = d.name
  if (d.text) loc.text = d.text
  if (r && vw && vh) loc.point = { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2), vw, vh }
  return loc
}

// ---------------------------------------------------------------- matching (pure, so it is tested without a browser)

const norm = (t: string | undefined) => (t ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
/** the same words, or one holding the other (a count added to a label, "Cart" → "Cart (2)") */
const close = (a: string | undefined, b: string | undefined) => {
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return false
  return x === y || (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x)))
}

/** the saved spot, in the page's view as it is now (a view of another size scales it) */
function spot(saved: Locator, view?: { w: number; h: number }): { x: number; y: number } | null {
  const p = saved.point
  if (!p) return null
  if (!view || !p.vw || !p.vh) return { x: p.x, y: p.y }
  return { x: (p.x * view.w) / p.vw, y: (p.y * view.h) / p.vh }
}

const middle = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * Which control on the page now is the one that was saved, or null when none can be trusted to be it:
 *  1. the same role and name (several: the one at the saved address, else the one nearest the saved spot)
 *  2. the saved address, when what is there still carries the saved words (or nothing was ever written on it)
 *  3. the same words on the same kind of element
 *  4. last resort, only for a control that never had any words (an icon): the same kind of element at the saved spot
 * `atCss` is what the saved address holds now (it may not be in `cands`, which are the page's controls).
 */
export function chooseMatch(saved: Locator, cands: Candidate[], atCss?: Candidate | null, view?: { w: number; h: number }): Match | null {
  const here = spot(saved, view)
  const best = (list: Candidate[]): Candidate => {
    if (list.length === 1) return list[0]
    const same = list.find((c) => !!saved.css && c.css === saved.css)
    if (same) return same
    if (!here) return list[0]
    return [...list].sort((a, b) => dist(middle(a.rect), here) - dist(middle(b.rect), here))[0]
  }
  const sameRole = (c: Candidate) => !saved.role || !c.role || c.role === saved.role
  const sameTag = (c: Candidate) => !saved.tag || c.tag === saved.tag
  const pool = atCss && !cands.some((c) => c.css === atCss.css) ? [...cands, atCss] : cands

  if (saved.name) {
    const list = pool.filter((c) => norm(c.name) === norm(saved.name) && sameRole(c))
    if (list.length) return { css: best(list).css, by: 'role' }
  }
  if (atCss && sameTag(atCss)) {
    const wordless = !saved.name && !saved.text
    if (wordless ? !atCss.name && !atCss.text : close(atCss.name, saved.name) || close(atCss.text, saved.text) || close(atCss.name, saved.text) || close(atCss.text, saved.name)) return { css: atCss.css, by: 'css' }
  }
  if (saved.text) {
    const list = pool.filter((c) => norm(c.text) === norm(saved.text) && sameTag(c))
    if (list.length) return { css: best(list).css, by: 'text' }
  }
  if (here && !saved.name && !saved.text) {
    const list = pool.filter((c) => !c.name && !c.text && sameTag(c) && sameRole(c) && here.x >= c.rect.x && here.x <= c.rect.x + c.rect.w && here.y >= c.rect.y && here.y <= c.rect.y + c.rect.h)
    // the smallest box at the spot is the control itself, not something holding it
    if (list.length) return { css: [...list].sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0].css, by: 'point' }
  }
  return null
}

/** the page's controls now, in every frame and open shadow root */
async function candidates(page: Page, extraTag: string): Promise<Candidate[]> {
  const out: Candidate[] = []
  for (const frame of framesOf(page)) {
    const list = await frame.evaluate((t) => (window as unknown as { __vgLoc?: Helpers }).__vgLoc?.scan(t) ?? [], extraTag).catch(() => [])
    if (!list.length) continue
    const prefix = frame === page.mainFrame() ? [] : await framePrefix(page, frame).catch(() => [])
    const off = await frameOffset(page, frame)
    for (const c of list) out.push({ ...c, css: [...prefix, c.css].join(DEEP), rect: { ...c.rect, x: c.rect.x + off.x, y: c.rect.y + off.y } })
  }
  return out
}

/** what an address holds now, described the same way (null: nothing, or nothing visible) */
async function atAddress(page: Page, css: string): Promise<Candidate | null> {
  const d = await deepEval(page, css, (el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none') return null
    return (window as unknown as { __vgLoc: Helpers }).__vgLoc.describe(el)
  })
  if (!d) return null
  const rect = await deepRect(page, css)
  return rect ? { ...d, css, rect } : null
}

/**
 * Finds the saved control on the page as it is now, looking again for a moment while the page is still drawing.
 * null: the saved path no longer fits here (the caller decides the step afresh, then asks the person).
 */
export async function matchLocator(page: Page, saved: Locator, waitMs = 3000): Promise<Match | null> {
  const until = Date.now() + waitMs
  for (;;) {
    await helpers(page)
    const atCss = saved.css ? await atAddress(page, saved.css).catch(() => null) : null
    const vp = page.viewport()
    const m = chooseMatch(saved, await candidates(page, saved.tag ?? ''), atCss, vp ? { w: vp.width, h: vp.height } : undefined)
    if (m) return m
    if (Date.now() >= until) return null
    await new Promise((r) => setTimeout(r, 250))
  }
}

// ---------------------------------------------------------------- the saved path

/** a control written down just before a rehearsal used it */
export interface Captured {
  selector: string
  at: Locator
}

const ACTS = new Set<Step['kind']>(['click', 'dblclick', 'type', 'select', 'hover', 'pick', 'date', 'drag', 'slider'])

/**
 * Puts what was written down during the rehearsal on the steps that will be recorded. Each step takes the first capture of
 * its address after the one the step before it took (the same address can hold different things on different pages).
 * A step whose next action happens on another page gets that page as its wait condition.
 */
export function attachLocators<T extends Pick<Step, 'kind' | 'selector' | 'at' | 'waitFor' | 'intent' | 'text'>>(steps: T[], captured: Captured[]): T[] {
  let cursor = 0
  const out = steps.map((st) => {
    if (st.at || !st.selector || !ACTS.has(st.kind) || st.intent === 'login-submit' || /\{\{secret:/.test(st.text ?? '')) return st
    let k = captured.findIndex((c, i) => i >= cursor && c.selector === st.selector)
    if (k < 0) k = captured.map((c) => c.selector).lastIndexOf(st.selector)
    if (k < 0) return st
    cursor = k + 1
    return { ...st, at: captured[k].at }
  })
  const located = out.map((st, i) => ({ st, i })).filter((x) => x.st.at?.path !== undefined)
  for (let j = 0; j + 1 < located.length; j++) {
    const a = located[j].st.at!.path!
    const b = located[j + 1].st.at!.path!
    if (a !== b && b && !out[located[j].i].waitFor) out[located[j].i] = { ...out[located[j].i], waitFor: { path: b } }
  }
  return out
}
