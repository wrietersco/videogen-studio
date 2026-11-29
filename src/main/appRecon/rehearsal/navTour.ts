/// <reference lib="dom" />
// page.evaluate() callbacks run inside the browser, so they use DOM types
import type { ElementHandle, Page } from 'puppeteer-core'
import type { Atom, FindSpec } from '@shared/appRecon'
import { doClick, nap } from '../actions'
import { deepSelectorOf } from '../deep'
import { settle } from '../explore'
import type { PolicyGate } from '../policy'
import type { Aim, GoalPerformed, ItemResult } from '../script'
import type { ScriptItem } from '../stepScript'

/**
 * "From the left navigation, briefly tell about all the other perspectives": a step that asks to be shown round a menu.
 * No model is needed: the menu is found on the page, each of its other entries is opened in turn and named (with the
 * words the menu itself gives about it). Every press is saved with the exact control, so the recording repeats it.
 */

const SHOW = /\b(?:tell|explain|describe|show|walk|introduce|list|mention|explore|tour|visit|go\s+through|cover|present|summari[sz]e|highlight)\b/i
const ALL = /\b(?:all|each|every|other|others|rest)\b/i
const MENU = /\b(?:navigation|nav|menu|side\s?bar|rail|tabs?|links?|perspectives?|pages?|sections?|options?|views?|lenses|features?)\b/i

export const isNavTour = (text: string): boolean => SHOW.test(text) && ALL.test(text) && MENU.test(text)

type Side = 'left' | 'right' | 'top' | 'bottom' | undefined
const sideIn = (text: string): Side => (/\bleft\b/i.test(text) ? 'left' : /\bright\b/i.test(text) ? 'right' : /\btop\b/i.test(text) ? 'top' : /\bbottom\b/i.test(text) ? 'bottom' : undefined)

/** the most entries shown: a film cannot go through an endless list */
export const MAX_ENTRIES = 16
/** entries told in one breath (one part of the film): "briefly" is a run through the menu, not a chapter for each entry */
const PER_PART = 5

export interface MenuEntry {
  selector: string
  name: string
  about: string
}

/** the entries of the menu the words mean (the one on that side with the most of them); the page being shown is left out */
export async function menuEntries(page: Page, text: string): Promise<MenuEntry[]> {
  const side = sideIn(text)
  const others = /\b(?:other|others|rest)\b/i.test(text)
  const list = await page.evaluateHandle(
    (where: string | null, skipCurrent: boolean) => {
      const shown = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' }
      const vw = innerWidth
      const vh = innerHeight
      let best: Element[] = []
      for (const box of Array.from(document.querySelectorAll('nav,aside,[role=navigation],[role=tablist],[role=menu],[class*=nav i],[class*=side i],[class*=menu i]'))) {
        if (!shown(box)) continue
        const r = box.getBoundingClientRect()
        const cx = r.x + r.width / 2
        if (where === 'left' && cx > vw * 0.35) continue
        if (where === 'right' && cx < vw * 0.65) continue
        if (where === 'top' && r.y > vh * 0.25) continue
        if (where === 'bottom' && r.y < vh * 0.6) continue
        const entries = Array.from(box.querySelectorAll('a[href],button,[role=tab],[role=menuitem],[role=link]')).filter((e) => shown(e) && ((e as HTMLElement).innerText ?? '').trim().length > 1)
        if (entries.length >= 2 && entries.length > best.length) best = entries
      }
      const current = (e: Element) => !!e.getAttribute('aria-current') || e.getAttribute('aria-selected') === 'true' || /(?:^|[\s_-])(?:on|active|current|selected)(?:$|[\s_-])/i.test(e.getAttribute('class') ?? '')
      return skipCurrent ? best.filter((e) => !current(e)) : best
    },
    side ?? null,
    others
  )
  const out: MenuEntry[] = []
  const props = await list.getProperties()
  for (const h of props.values()) {
    const el = h.asElement() as ElementHandle<Element> | null
    if (!el || out.length >= MAX_ENTRIES) continue
    // the first words that are not just a number are its name; the rest is what the menu says about it
    const lines = await el.evaluate((e) => ((e as HTMLElement).innerText ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && !/^[\d.\-–—#]+$/.test(l)))
    const name = (lines[0] ?? '').slice(0, 70)
    if (!name || /^(?:log ?out|sign ?out|delete|remove)\b/i.test(name)) continue
    const selector = await deepSelectorOf(page, el).catch(() => '')
    if (selector) out.push({ selector, name, about: lines.slice(1).join(' ').slice(0, 140) })
  }
  await list.dispose().catch(() => undefined)
  return out
}

export async function navTour(req: { item: ScriptItem; page: Page; log: (m: string) => void; aim?: Aim }, gate: PolicyGate): Promise<GoalPerformed> {
  const { item, page } = req
  const text = item.goal ?? item.said
  const n = item.written ?? item.n
  const performed: ItemResult[] = []
  const skipped: GoalPerformed['skipped'] = []
  let actions = 0
  const entries = await menuEntries(page, text).catch(() => [] as MenuEntry[])
  if (!entries.length) return { performed, actions, skipped: [{ what: `the goal "${text.slice(0, 90)}"`, why: 'no menu with entries to show was found there', n, said: item.said }] }
  const side = sideIn(text)
  const env = { page, allow: (label: string) => gate.checkClick({ label, kind: 'link' }).allow, log: req.log, pace: 0 }
  /** the entries that were opened, with what to repeat for each */
  const shown: Array<{ entry: MenuEntry; atom: Atom; steps: ItemResult['steps']; changed: boolean }> = []
  for (const entry of entries) {
    const miss = (why: string) => skipped.push({ what: `showing "${entry.name}"`, why, n, said: item.said })
    if (!env.allow(entry.name)) { miss('your own rules do not allow pressing it'); continue }
    if (req.aim && !(await req.aim({ selector: entry.selector, label: entry.name, press: true }))) { miss('you chose not to press it'); continue }
    const done = await doClick(env, { selector: entry.selector, label: entry.name }, { once: true })
    if (done.skipped) { miss(done.skipped.why); continue }
    await settle(page)
    await nap(300)
    actions++
    const find: FindSpec = { target: entry.name, kind: 'click', within: ['menu'], ...(side ? { region: side } : {}) }
    shown.push({
      entry, changed: done.changed, atom: { action: 'click', label: entry.name, find },
      steps: [{ kind: 'click', selector: entry.selector, label: entry.name, find, focus: 'page' }, { kind: 'wait', label: 'result', focus: 'page', holdMs: 700 }]
    })
    req.log(`    showed "${entry.name}" from the menu`)
  }
  for (let i = 0; i < shown.length; i += PER_PART) {
    const part = shown.slice(i, i + PER_PART)
    const names = part.map((p) => p.entry.name).join(', ')
    performed.push({
      item: {
        ...item, goal: undefined, unplaced: undefined, atoms: part.map((p) => p.atom), unread: [], written: n,
        line: `${i ? 'Then' : 'The menu offers more ways to look:'} ${names}.`,
        // (for a narrator that writes its own words: what the menu itself says about each)
        summary: part.map((p) => `The menu offers "${p.entry.name}"${p.entry.about ? `, which it describes as: ${p.entry.about}` : ''}`)
      },
      steps: part.flatMap((p) => p.steps), areaText: '', picks: [], skipped: [], seen: [],
      parts: part.map((p) => ({ done: true, verified: true, changed: p.changed })), status: 'done'
    })
  }
  return { performed, skipped, actions }
}
