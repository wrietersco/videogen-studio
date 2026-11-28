/// <reference lib="dom" />
// page.evaluate() callbacks run inside the browser, so they use DOM types
import type { ElementHandle, Frame, Page } from 'puppeteer-core'
import type { Rect } from '@shared/appRecon'
import { deepEval, deepRect, deepSelectorOf, frameOffset, framesOf } from '../deep'
import { installHelpers } from './locator'

/**
 * What the rehearsal draws on, and hears from, the visible browser window: the ring on the next target, a short line at the
 * top while it waits, and the person's pointing. Everything it adds carries data-vg-ui, which the engine's "did the page
 * change?" checks leave out, and it is taken away before the engine acts.
 */

/** what the person pointed at */
export interface Picked {
  selector: string
  /** the words on it */
  label: string
  /** where they clicked (page view), and where that is inside the element (0..1) */
  x: number
  y: number
  fx: number
  fy: number
}

export interface LivePage {
  closed(): boolean
  /** a ring round the target for about half a second, then gone */
  ring(target: { selector?: string; rect?: Rect }): Promise<void>
  /** a line of text at the top of the page (null takes it away) */
  banner(text: string | null): Promise<void>
  front(): Promise<void>
  /** the words a control carries: its text, its names, and what it is set to ('' when it is gone) */
  describe(selector: string): Promise<string>
  /**
   * looks for what the person did since the last look; with `pick`, pointing is on: hovering outlines, a click chooses.
   * With `record`, what they click, type and choose themselves is written down (`acts`), so "I'll do it" can be replayed.
   */
  watch(pick: boolean, record?: boolean): Promise<{ picked?: Picked; active: boolean; acts?: ManualAct[] }>
  stopWatching(): Promise<void>
}

export const RING_MS = 500

/**
 * Something the person did by hand in the browser, as the page saw it. A password box is never read: only that something
 * was typed into one (`secret`), which makes the step one the person has to do again themselves.
 */
export interface ManualAct {
  kind: 'click' | 'type' | 'select' | 'enter'
  css: string
  role: string
  name: string
  text: string
  tag: string
  /** what was typed, or the entry chosen in a list */
  value?: string
  secret?: boolean
  x: number
  y: number
  vw: number
  vh: number
  path: string
}

interface Watch {
  pick: boolean
  record: boolean
  acts: ManualAct[]
  act: boolean
  el: Element | null
  x: number
  y: number
  box?: HTMLElement
}

/** in the page: listens for the person (installed once per document; `pick` switches pointing on and off) */
function installWatch(pick: boolean, record: boolean): void {
  const w = window as unknown as { __vgR?: Watch; __vgDid?: (json: string) => void; __vgLoc?: { describe(el: Element): { role: string; name: string; text: string; tag: string }; path(el: Element): string } }
  if (!w.__vgR) {
    const s: Watch = (w.__vgR = { pick: false, record: false, acts: [], act: false, el: null, x: 0, y: 0 })
    const target = (e: Event): Element | null => {
      const path = (e.composedPath ? e.composedPath() : [e.target]).filter((n): n is Element => n instanceof Element)
      const control = 'a,button,input,select,textarea,label,summary,option,[onclick],[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio]'
      return path.slice(0, 5).find((n) => n.matches(control)) ?? path[0] ?? null
    }
    addEventListener('mousemove', (e) => {
      s.act = true
      if (!s.pick) return
      const el = target(e)
      if (!el) return
      if (!s.box || !s.box.isConnected) {
        s.box = document.createElement('div')
        s.box.setAttribute('data-vg-ui', 'pick')
        s.box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:3px solid #7c3aed;background:rgba(124,58,237,.18);border-radius:6px;box-sizing:border-box'
        document.documentElement.appendChild(s.box)
      }
      const r = el.getBoundingClientRect()
      Object.assign(s.box.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` })
    }, true)
    for (const kind of ['keydown', 'wheel', 'scroll', 'input', 'pointerdown']) addEventListener(kind, () => { s.act = true }, true)
    // "I'll do it": what the person does is written down as it happens; it goes straight to the app when it can, because a
    // click that opens another page takes this page's memory with it
    const SECRET = /password|passcode|one-time-code/i
    const note = (kind: ManualAct['kind'], el: Element, extra: Partial<ManualAct> = {}) => {
      if (!s.record || s.pick || !w.__vgLoc || el.closest('[data-vg-ui]')) return
      const r = el.getBoundingClientRect()
      const act: ManualAct = { kind, css: w.__vgLoc.path(el), ...w.__vgLoc.describe(el), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), vw: innerWidth, vh: innerHeight, path: location.pathname + location.search + location.hash, ...extra }
      if (w.__vgDid) w.__vgDid(JSON.stringify(act))
      else s.acts.push(act)
    }
    const boxValue = (el: Element): Partial<ManualAct> => {
      const i = el as HTMLInputElement
      return SECRET.test(i.type || '') || SECRET.test(i.autocomplete || '') ? { secret: true } : { value: i.value }
    }
    const TYPED = 'input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]):not([type=file]),textarea'
    addEventListener('click', (e) => {
      const el = target(e)
      // a click into a box or a list is part of typing into it or choosing in it, which is written down on its own
      if (el && !el.matches(`${TYPED},select,option,[contenteditable=""],[contenteditable=true]`)) note('click', el)
    }, true)
    addEventListener('change', (e) => {
      const el = e.target instanceof Element ? e.target : null
      if (!el) return
      if (el.tagName === 'SELECT') {
        const sel = el as HTMLSelectElement
        note('select', el, { value: sel.selectedOptions[0]?.text.trim() ?? sel.value })
      } else if (el.matches(TYPED)) note('type', el, boxValue(el))
    }, true)
    addEventListener('keydown', (e) => {
      const el = e.target instanceof Element ? e.target : null
      // the box's own text is written down first (Enter can send the form before "change" fires)
      if (e.key === 'Enter' && el && el.matches(TYPED) && el.tagName !== 'TEXTAREA') {
        note('type', el, boxValue(el))
        note('enter', el)
      }
    }, true)
    // while pointing, the press is the person's answer: the page must not act on it
    for (const kind of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
      addEventListener(kind, (e) => {
        if (!s.pick) return
        if (e.cancelable) e.preventDefault()
        e.stopImmediatePropagation()
        if (kind !== 'click') return
        const m = e as MouseEvent
        s.el = target(e)
        s.x = m.clientX
        s.y = m.clientY
        s.pick = false
        s.box?.remove()
      }, { capture: true, passive: false })
    }
  }
  const s = w.__vgR
  s.record = record
  // a choice not yet collected is kept: switching pointing back on must not lose it
  s.pick = pick && !s.el
  if (!s.pick) s.box?.remove()
}

export function livePage(page: Page): LivePage {
  /** what the person did by hand, as it reached the app */
  const did: ManualAct[] = []
  let bound: Promise<void> | null = null
  const bind = () =>
    (bound ??= page
      .exposeFunction('__vgDid', (json: string) => {
        try {
          did.push(JSON.parse(json) as ManualAct)
        } catch {
          /* not ours */
        }
      })
      .catch(() => undefined))
  const drop = (kind: string) => page.evaluate((k) => document.querySelectorAll(`[data-vg-ui="${k}"]`).forEach((e) => e.remove()), kind).catch(() => undefined)
  const readPick = async (frame: Frame): Promise<Picked | undefined> => {
    const handle = await frame.evaluateHandle(() => (window as unknown as { __vgR?: Watch }).__vgR?.el ?? null).catch(() => null)
    const el = handle?.asElement() as ElementHandle<Element> | null | undefined
    if (!el) return undefined
    const info = await el
      .evaluate((e) => {
        const s = (window as unknown as { __vgR: Watch }).__vgR
        s.el = null
        const input = e as HTMLInputElement
        // the words on it; what was typed into a box is never used as its name
        const value = e.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(input.type) ? input.value : ''
        // a list is called by its name, not by everything it offers
        const list = e.tagName === 'SELECT'
        const label = ((list ? '' : (e as HTMLElement).innerText) || e.getAttribute('aria-label') || e.getAttribute('title') || value || e.getAttribute('placeholder') || input.labels?.[0]?.innerText || e.getAttribute('name') || e.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 70)
        const r = e.getBoundingClientRect()
        return { label, x: s.x, y: s.y, fx: r.width ? (s.x - r.left) / r.width : 0.5, fy: r.height ? (s.y - r.top) / r.height : 0.5 }
      })
      .catch(() => null)
    if (!info) return undefined
    const selector = await deepSelectorOf(page, el).catch(() => '')
    if (!selector) return undefined
    const off = await frameOffset(page, frame)
    return { selector, ...info, x: info.x + off.x, y: info.y + off.y }
  }
  return {
    closed: () => page.isClosed() || !page.browser().connected,
    async ring(target) {
      const rect = target.selector ? ((await deepRect(page, target.selector, { scroll: true })) ?? target.rect) : target.rect
      if (!rect || (!rect.w && !rect.h)) return
      await page
        .evaluate((r) => {
          const d = document.createElement('div')
          d.setAttribute('data-vg-ui', 'ring')
          d.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;left:${r.x - 8}px;top:${r.y - 8}px;width:${r.w + 16}px;height:${r.h + 16}px;border:4px solid #ff4d6d;border-radius:10px;box-shadow:0 0 0 4px rgba(255,255,255,.85),0 0 22px 8px rgba(255,77,109,.55)`
          document.documentElement.appendChild(d)
          d.animate([{ transform: 'scale(1.35)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 220, easing: 'ease-out' })
        }, rect)
        .catch(() => undefined)
      await new Promise((r) => setTimeout(r, RING_MS))
      await drop('ring')
    },
    async banner(text) {
      await drop('banner')
      if (!text) return
      await page
        .evaluate((t) => {
          const d = document.createElement('div')
          d.setAttribute('data-vg-ui', 'banner')
          // at the bottom, and see-through to the pointer, so it never hides what has to be clicked
          d.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;left:50%;bottom:14px;transform:translateX(-50%);max-width:90vw;padding:10px 18px;border-radius:999px;background:#1f1b2e;color:#fff;font:600 15px/1.35 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);opacity:.94'
          d.textContent = t
          document.documentElement.appendChild(d)
        }, text)
        .catch(() => undefined)
    },
    async describe(selector) {
      const words = await deepEval(page, selector, (e) => {
        const el = e as HTMLElement
        const input = el as HTMLInputElement
        // a list says what it is set to, not everything it offers; what was typed into a box is not a name
        const own = el.tagName === 'SELECT' ? Array.from((el as HTMLSelectElement).selectedOptions).map((o) => o.text).join(' ') : el.tagName === 'TEXTAREA' ? '' : (el.innerText ?? el.textContent ?? '')
        const set = el.tagName === 'INPUT' && /^(button|submit|reset|radio|checkbox)$/i.test(input.type) && input.value !== 'on' ? input.value : ''
        const labelled = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => (id ? ((el.getRootNode() as Document).getElementById?.(id)?.textContent ?? '') : ''))
        return [own, set, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('alt'), ...Array.from(el.querySelectorAll('img[alt]')).map((i) => i.getAttribute('alt')), ...Array.from(input.labels ?? []).map((l) => l.innerText), ...labelled]
          .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300)
      })
      return words ?? ''
    },
    async front() {
      await page.bringToFront().catch(() => undefined)
    },
    async watch(pick, record = false) {
      let active = false
      let picked: Picked | undefined
      if (record) await bind()
      for (const frame of framesOf(page)) {
        if (record) await frame.evaluate(installHelpers).catch(() => undefined)
        await frame.evaluate(installWatch, pick && !picked, record).catch(() => undefined)
        const act = await frame.evaluate(() => { const s = (window as unknown as { __vgR?: Watch }).__vgR; const a = !!s?.act; if (s) s.act = false; return a }).catch(() => false)
        active = active || act
        if (pick && !picked) picked = await readPick(frame)
        // what was written down in a page that could not reach the app directly
        if (record) did.push(...(await frame.evaluate(() => { const s = (window as unknown as { __vgR?: Watch }).__vgR; const a = s?.acts ?? []; if (s) s.acts = []; return a }).catch(() => [] as ManualAct[])))
      }
      const acts = record ? did.splice(0) : []
      return { active, ...(picked ? { picked } : {}), ...(acts.length ? { acts } : {}) }
    },
    async stopWatching() {
      for (const frame of framesOf(page)) await frame.evaluate(() => { const s = (window as unknown as { __vgR?: Watch }).__vgR; if (s) { s.pick = false; s.record = false; s.el = null; s.box?.remove() } }).catch(() => undefined)
      await drop('pick')
    }
  }
}
