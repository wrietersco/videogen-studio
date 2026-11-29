/// <reference lib="dom" />
// page.evaluate() callbacks run inside the browser, so they use DOM types
import type { Page } from 'puppeteer-core'

/**
 * Where to look after an action. The page is noted just before the action; once it has settled, what is NEW or CHANGED is
 * compared with that note. The view only moves when that content is off screen, and it moves there once: the page is never
 * toured and never sent back to the top.
 */

/** something that appeared or changed since the page was noted, measured against the screen as it is now */
export interface ChangedBlock {
  /** document-independent screen position (CSS px, top of the view = 0; negative = above) */
  top: number
  height: number
  width: number
  /** how much of the block is on screen now (0 to 1), clipping by scrolling boxes included */
  shown: number
}

export type LookDecision =
  | { scroll: false; reason: 'nothing changed' | 'too small to matter' | 'already on screen' }
  /** `anchor`: index of the block to bring into view. `tall`: its top goes near the top third, else it is centred */
  | { scroll: true; anchor: number; tall: boolean }

/** blocks closer than this, top to bottom, belong to one part of the page */
const GAP = 80

/** a change smaller than this (square px) is a clock, a caret or a counter, not a result */
export const minArea = (vp: { width: number; height: number }): number => Math.max(4000, Math.round(vp.width * vp.height * 0.008))

export function decideLook(blocks: ChangedBlock[], vp: { width: number; height: number }): LookDecision {
  if (!blocks.length) return { scroll: false, reason: 'nothing changed' }
  const order = blocks.map((b, i) => ({ ...b, i })).sort((a, b) => a.top - b.top)
  const parts: Array<{ items: typeof order; top: number; bottom: number; area: number; shown: number }> = []
  for (const b of order) {
    const area = b.width * b.height
    const last = parts.at(-1)
    if (last && b.top <= last.bottom + GAP) {
      last.items.push(b)
      last.bottom = Math.max(last.bottom, b.top + b.height)
      last.area += area
      last.shown += area * b.shown
    } else parts.push({ items: [b], top: b.top, bottom: b.top + b.height, area, shown: area * b.shown })
  }
  // the biggest new or changed part of the page is the result of the action
  const main = parts.reduce((a, b) => (b.area > a.area ? b : a))
  if (main.area < minArea(vp)) return { scroll: false, reason: 'too small to matter' }
  const height = main.bottom - main.top
  // a part taller than the screen can only ever be partly shown: half of what fits is enough
  const fits = main.area * Math.min(1, vp.height / Math.max(1, height))
  if (main.shown >= fits * 0.5) return { scroll: false, reason: 'already on screen' }
  const tall = height > vp.height * 0.7
  if (tall) return { scroll: true, anchor: main.items[0].i, tall }
  const middle = (main.top + main.bottom) / 2
  const off = (b: ChangedBlock) => Math.abs(b.top + b.height / 2 - middle)
  return { scroll: true, anchor: main.items.reduce((a, b) => (off(b) < off(a) ? b : a)).i, tall }
}

interface Noted {
  seen: WeakMap<Element, string>
  /** what was on screen, by content: a part that was redrawn exactly as it was is not new */
  bag: Map<string, number>
}
type ViewWindow = Window & { __vgNoted?: Noted | null; __vgChanged?: Element[] }

/**
 * Runs in the page. Walks everything that can be seen (open shadow roots included). With `compare` false it notes the page;
 * with `compare` true it answers what is new or changed since the note, and forgets the note.
 */
function walkPage(compare: boolean): ChangedBlock[] | null {
  const w = window as ViewWindow
  const noted = w.__vgNoted
  if (compare && !noted) return null
  const seen = new WeakMap<Element, string>()
  const bag = new Map<string, number>()
  const left = new Map(noted?.bag ?? [])
  const blocks: ChangedBlock[] = []
  const found: Element[] = []
  // things that move by themselves are never a result of the action
  const restless = /(^|[-_\s])(carousel|swiper|slick|splide|marquee|ticker|spinner|loader|skeleton|shimmer|clock|countdown|timer|caret|cursor)([-_\s]|$)/i
  const short = (t: string) => {
    const s = t.replace(/\s+/g, ' ').trim()
    let h = 5381
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
    return s ? `${s.length}:${h}` : ''
  }
  // asked of the same boxes over and over on the way up the page
  const styles = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (e: Element): CSSStyleDeclaration => styles.get(e) ?? styles.set(e, getComputedStyle(e)).get(e)!
  const parentOf = (e: Element): Element | null => e.parentElement ?? ((e.getRootNode() as ShadowRoot).host || null)
  /** the part of a box that is on screen; null when it can never be reached (cut off by a box that does not scroll) */
  const onScreen = (el: Element, r: DOMRect): number | null => {
    let x0 = r.left
    let x1 = r.right
    let y0 = r.top
    let y1 = r.bottom
    let fixed = styleOf(el).position === 'fixed'
    // what a hidden box cuts off for good, apart from what only has to be scrolled to
    let hy0 = r.top
    let hy1 = r.bottom
    for (let p = parentOf(el); p && p !== document.body && p !== document.documentElement; p = parentOf(p)) {
      const cs = styleOf(p)
      if (cs.position === 'fixed') fixed = true
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      const b = p.getBoundingClientRect()
      x0 = Math.max(x0, b.left)
      x1 = Math.min(x1, b.right)
      y0 = Math.max(y0, b.top)
      y1 = Math.min(y1, b.bottom)
      if (/hidden|clip/.test(cs.overflowY)) {
        hy0 = Math.max(hy0, b.top)
        hy1 = Math.min(hy1, b.bottom)
      }
    }
    if (hy1 - hy0 < 2) return null
    // off to the side, or above the very start of the page: parked out of sight
    if (r.right <= 0 || r.left >= innerWidth || r.bottom + scrollY <= 0) return null
    const wide = Math.max(0, Math.min(x1, innerWidth) - Math.max(x0, 0))
    const high = Math.max(0, Math.min(y1, innerHeight) - Math.max(y0, 0))
    const part = (wide * high) / Math.max(1, r.width * r.height)
    return fixed && part === 0 ? null : Math.min(1, part)
  }
  const add = (el: Element, r: DOMRect) => {
    const shown = onScreen(el, r)
    if (shown === null) return
    blocks.push({ top: r.top, height: r.height, width: r.width, shown })
    found.push(el)
  }
  let count = 0
  const walk = (el: Element, fresh: boolean) => {
    if (++count > 12000) return
    const tag = el.tagName.toLowerCase()
    if (/^(script|style|noscript|template|head|meta|link|option)$/.test(tag) || el.id.startsWith('__vg')) return
    const cs = styleOf(el)
    if (cs.display === 'none' || cs.opacity === '0') return
    const cls = el.getAttribute('class') ?? ''
    if (restless.test(cls) || restless.test(el.id) || el.getAttribute('role') === 'progressbar' || el.getAttribute('aria-roledescription') === 'carousel') return
    const r = el.getBoundingClientRect()
    const visible = cs.visibility !== 'hidden' && r.width >= 2 && r.height >= 2 && onScreen(el, r) !== null
    const atom = /^(svg|canvas|img|video|iframe|select|textarea|input)$/.test(tag)
    let texts: Text[] = []
    if (visible) {
      texts = atom ? [] : (Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent!.trim()) as Text[])
      const src = el.getAttribute('src') ?? ''
      // what the element itself says or draws (what its children say is theirs)
      const own = tag === 'svg' ? short(el.innerHTML) : tag === 'img' || tag === 'video' || tag === 'iframe' ? short(src) : short(texts.map((n) => n.textContent).join(' '))
      const whole = tag === 'svg' ? own : short(el.textContent ?? '') || short(src) || `${Math.round(r.width)}x${Math.round(r.height)}`
      const key = `${tag}|${whole}`
      seen.set(el, own)
      bag.set(key, (bag.get(key) ?? 0) + 1)
      if (compare && !fresh) {
        const before = noted!.seen.get(el)
        if (before === undefined) {
          const same = left.get(key) ?? 0
          // redrawn as it was: nothing to look at, but what is inside still has to be noted
          if (same > 0) left.set(key, same - 1)
          else add(el, r)
          fresh = true
        } else if (before !== own) {
          if (texts.length) {
            // the words alone, not the full-width box they sit in
            for (const n of texts) {
              const range = document.createRange()
              range.selectNodeContents(n)
              const b = range.getBoundingClientRect()
              if (b.width >= 2 && b.height >= 2) add(el, b)
            }
          } else add(el, r)
        }
      }
    }
    if (tag === 'svg') return
    for (const c of Array.from(el.shadowRoot?.children ?? [])) walk(c, fresh)
    for (const c of Array.from(el.children)) walk(c, fresh)
  }
  if (document.body) walk(document.body, false)
  if (!compare) {
    w.__vgNoted = { seen, bag }
    return []
  }
  w.__vgNoted = null
  w.__vgChanged = found
  return blocks
}

/** notes the page as it is, just before an action (a page that cannot be read is simply not noted) */
export async function noteView(page: Page): Promise<void> {
  await page.evaluate(walkPage, false).catch(() => undefined)
}

/** forgets the note: the viewer has been taken somewhere on purpose and is to be left there */
export async function forgetView(page: Page): Promise<void> {
  await page.evaluate(() => { (window as ViewWindow).__vgNoted = null }).catch(() => undefined)
}

/** what is new or changed since the note; null when there is none (a newly opened page starts at its top: nothing to move to) */
export async function changedSinceNote(page: Page): Promise<ChangedBlock[] | null> {
  return page.evaluate(walkPage, true).catch(() => null)
}

/** one smooth scroll of whatever holds the block (the page, or a scrolling box inside it); the mouse wheel is never used */
export async function bringIntoView(page: Page, anchor: number, tall: boolean): Promise<void> {
  await page
    .evaluate(
      (i, high) => {
        const el = (window as ViewWindow).__vgChanged?.[i] as HTMLElement | undefined
        if (!el) return
        if (!high) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
          return
        }
        let room = innerHeight
        for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight + 1) { room = p.clientHeight; break }
        }
        const before = el.style.scrollMarginTop
        el.style.scrollMarginTop = `${Math.round(room / 4)}px`
        el.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'nearest' })
        el.style.scrollMarginTop = before
      },
      anchor,
      tall
    )
    .catch(() => undefined)
}
