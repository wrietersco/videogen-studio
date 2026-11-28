import type { Page } from 'puppeteer-core'
import type { Atom, Step } from '@shared/appRecon'
import { doClick, doType, nap, stateOf, waitForChange, type Env } from '../actions'
import { deepEval, deepRect } from '../deep'
import { doDate, doDrag, doKey } from '../gestures'
import { hoverText } from '../marks'
import { chooseNative, matchOption, readChoices } from '../pick'
import type { PolicyGate } from '../policy'
import { findElement } from '../resolve'
import { settle } from '../explore'
import type { Aim } from '../script'
import type { Picked } from './live'
import { namedValue } from './value'

/**
 * "Point": the person showed which thing a step means; the engine performs the step on it itself (so it is done the same
 * way every time) and answers with the steps that would repeat it.
 */

export interface Fixed {
  steps: Array<Omit<Step, 'id' | 'beat'>>
  /** what was done, in plain words */
  did: string
  changed: boolean
  /** why it could not be done */
  failed?: string
  /** the person said no to an action with a real effect */
  declined?: boolean
}

export interface FixInput {
  page: Page
  gate: PolicyGate
  log: (m: string) => void
  /** shows the ring, and asks first when the action has a real effect (false = do not do it) */
  aim: Aim
}

/** a drag needs two things pointed at: what to move, then where to */
export const picksNeeded = (atom: Atom | undefined): number => (atom?.action === 'drag' ? 2 : 1)

export async function performPointed(inp: FixInput, atom: Atom | undefined, picks: Picked[]): Promise<Fixed> {
  const { page, gate, log, aim } = inp
  const p = picks[0]
  const name = p.label || (atom && 'label' in atom ? atom.label : 'the chosen thing')
  const target = { selector: p.selector, label: name }
  const env: Env = { page, allow: (l) => gate.checkClick({ label: l, kind: 'button' }).allow, log, pace: 0 }
  const find = { target: name, kind: atom?.action === 'type' ? ('type' as const) : ('click' as const) }
  const no = (failed: string): Fixed => ({ steps: [], did: failed, changed: false, failed })
  const kind: Atom['action'] = atom?.action ?? 'click'
  const verb = atom?.action === 'pick' ? (atom.verb ?? 'click') : atom?.action === 'mark' ? atom.verb : kind
  const hovering = verb === 'hover'
  const press = !hovering && verb !== 'type' && verb !== 'scroll' && verb !== 'scrollto' && verb !== 'scrollUntil'
  if (press && !env.allow!(name)) return no(`Your own rules do not allow pressing "${name}"`)
  if (!(await aim({ selector: p.selector, label: name, press }))) return { ...no(`You chose not to press "${name}"`), declined: true }

  /** sets a real drop-down list to an entry and reads it back */
  const setList = async (entries: string[], wanted: string): Promise<Fixed> => {
    const at = matchOption(entries, wanted)
    if (at < 0) return no(`That list has no entry "${wanted}"`)
    await chooseNative(page, p.selector, at)
    await settle(page)
    const now = await deepEval(page, p.selector, (e) => (e as HTMLSelectElement).selectedIndex)
    // the page may have moved on because of the choice (the list is gone): that is the choice taking effect
    if (now !== null && now !== at) return no(`The list did not keep "${wanted}"`)
    return { steps: [{ kind: 'select', selector: p.selector, label: name, text: wanted, find, focus: 'page' }], did: `Chose "${entries[at]}" in "${name}"`, changed: true }
  }

  // pointed at a drop-down list for a step that names a value ("choose size L"): that entry is chosen in it
  const value = atom && atom.action !== 'select' ? namedValue(atom) : null
  if (value !== null) {
    const choices = await readChoices(page, p.selector)
    if (choices.native && matchOption(choices.entries, value) >= 0) return setList(choices.entries, value)
  }

  /** presses exactly where the person pressed (it matters on a chart, a map or a slider) */
  const pressThere = async (count: number): Promise<{ changed: boolean } | null> => {
    const r = await deepRect(page, p.selector, { scroll: true })
    if (!r) return null
    await nap(120)
    const now = (await deepRect(page, p.selector)) ?? r
    const x = now.x + now.w * Math.min(1, Math.max(0, p.fx))
    const y = now.y + now.h * Math.min(1, Math.max(0, p.fy))
    await page.mouse.move(x, y, { steps: 4 })
    const before = await stateOf(page)
    await page.mouse.click(x, y, { count })
    const res = await waitForChange(page, before, { ms: 2200 })
    await settle(page)
    return { changed: res.changed }
  }

  switch (verb) {
    case 'type': {
      const t = atom as Extract<Atom, { action: 'type' }>
      const o = await doType(env, target, t.text, { replace: t.replace })
      if (o.skipped) return no(o.skipped.why)
      return { steps: [{ kind: 'type', selector: p.selector, label: name, text: t.text, find, focus: 'target', ...(t.replace !== undefined ? { replace: t.replace } : {}) }], did: `Typed "${t.text}" into "${name}"`, changed: true }
    }
    case 'hover': {
      const r = await deepRect(page, p.selector, { scroll: true })
      if (!r) return no('It disappeared before it could be used')
      const tip = await hoverText(page, r.x + r.w * p.fx, r.y + r.h * p.fy)
      return { steps: [{ kind: 'hover', selector: p.selector, label: name, find, focus: 'target' }], did: `Rested the pointer on "${name}"${tip ? `, which shows "${tip.slice(0, 80)}"` : ''}`, changed: true }
    }
    case 'scroll':
    case 'scrollto':
    case 'scrollUntil': {
      if (!(await deepRect(page, p.selector, { scroll: true }))) return no('It disappeared before it could be used')
      await nap(300)
      return { steps: [{ kind: 'scrollto', text: 'down', label: name, find: { target: name, kind: 'click' }, focus: 'page' }], did: `Scrolled to "${name}"`, changed: true }
    }
    case 'select': {
      const s = atom as Extract<Atom, { action: 'select' }>
      const choices = await readChoices(page, p.selector)
      if (choices.native) return setList(choices.entries, s.option)
      // a drawn drop-down: pointed straight at the entry, one press chooses it; pointed at the list, the entry is looked for in what opens
      const onEntry = matchOption([name], s.option) >= 0
      if (!(await pressThere(1))) return no('It disappeared before it could be used')
      if (!onEntry) {
        const entry = await findElement(page, { target: s.option, kind: 'click', within: ['suggestion'] }, 2500)
        if (!entry.found) return no(`"${name}" opened, but it has no entry called "${s.option}"`)
        await page.mouse.click(entry.found.rect.x + entry.found.rect.w / 2, entry.found.rect.y + entry.found.rect.h / 2)
      }
      await settle(page)
      return { steps: [{ kind: 'select', selector: p.selector, label: name, text: s.option, find, focus: 'page' }], did: `Chose "${s.option}"${onEntry ? '' : ` in "${name}"`}`, changed: true }
    }
    case 'date': {
      const d = atom as Extract<Atom, { action: 'date' }>
      const o = await doDate(env, target, d.date, d.phrase)
      if (o.skipped) return no(o.skipped.why)
      return { steps: [{ kind: 'date', selector: p.selector, label: name, find, text: JSON.stringify({ date: d.date, phrase: d.phrase, rule: d.rule }), focus: 'target' }], did: `Chose the date ${d.date} in "${name}"`, changed: true }
    }
    case 'drag': {
      const d = atom as Extract<Atom, { action: 'drag' }>
      const to = picks[1]
      if (!to) return no('Where to drop it was not shown')
      const o = await doDrag(env, { from: target, to: { selector: to.selector, label: to.label }, position: d.position })
      if (o.skipped) return no(o.skipped.why)
      return { steps: [{ kind: 'drag', label: d.label, selector: p.selector, find, text: JSON.stringify({ from: name, to: to.label, position: d.position }), focus: 'target' }], did: `Dragged "${name}" to "${to.label}"`, changed: o.verified }
    }
    case 'key': {
      const k = atom as Extract<Atom, { action: 'key' }>
      if (!(await pressThere(1))) return no('It disappeared before it could be used')
      const o = await doKey(env, k.keys, k.repeatUntil)
      if (o.skipped) return no(o.skipped.why)
      return { steps: [{ kind: 'click', selector: p.selector, label: name, find, focus: 'target' }, { kind: 'key', label: k.label, text: JSON.stringify({ keys: k.keys, repeatUntil: k.repeatUntil }), focus: 'page' }], did: `Pressed "${name}", then used the keyboard (${k.label})`, changed: true }
    }
    default: {
      // click, double-click, a chart mark, a pick, a slider, a goal or a step whose words were not understood
      const double = verb === 'dblclick'
      const onDrawing = verb === 'slider' || atom?.action === 'mark'
      if (onDrawing) {
        const r = await pressThere(1)
        if (!r) return no('It disappeared before it could be used')
        return { steps: [{ kind: 'click', selector: p.selector, label: name, find, focus: 'target' }], did: `Clicked "${name}" where you pointed`, changed: r.changed }
      }
      const o = await doClick(env, target, { double, stepWords: name })
      if (o.skipped) return no(o.skipped.why)
      await settle(page)
      return { steps: [{ kind: double ? 'dblclick' : 'click', selector: p.selector, label: name, find, focus: 'target' }], did: `${double ? 'Double-clicked' : 'Clicked'} "${name}"`, changed: o.changed }
    }
  }
}
