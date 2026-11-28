import type { Locator, Step } from '@shared/appRecon'
import type { ManualAct } from './live'

/**
 * "I'll do it": what the person did by hand, turned into steps the recording can repeat. When nothing usable was seen,
 * or they typed into a password box (which is never read), the answer is null: the step is one they do again themselves.
 */

type Saved = Omit<Step, 'id' | 'beat'>

const locatorOf = (a: ManualAct): Locator => ({
  css: a.css,
  tag: a.tag,
  path: a.path,
  ...(a.role ? { role: a.role } : {}),
  ...(a.name ? { name: a.name } : {}),
  ...(a.text ? { text: a.text } : {}),
  point: { x: a.x, y: a.y, vw: a.vw, vh: a.vh }
})

export function manualSteps(acts: ManualAct[]): Saved[] | null {
  if (!acts.length || acts.some((a) => a.secret)) return null
  // typing into the same box twice ("change" and then Enter) is one typing
  const kept: ManualAct[] = []
  for (const a of acts) {
    const prev = kept[kept.length - 1]
    if (a.kind === 'type' && prev?.kind === 'type' && prev.css === a.css) kept[kept.length - 1] = a
    else if (a.kind === 'type' && prev?.kind === 'enter' && kept[kept.length - 2]?.css === a.css && kept[kept.length - 2]?.value === a.value) continue
    else kept.push(a)
  }
  const out: Saved[] = []
  for (const a of kept) {
    const label = a.name || a.text || a.tag
    const at = locatorOf(a)
    if (a.kind === 'click') out.push({ kind: 'click', selector: a.css, label, at, find: { target: label, kind: 'click' }, focus: 'target' })
    else if (a.kind === 'type') out.push({ kind: 'type', selector: a.css, label, text: a.value ?? '', replace: true, at, find: { target: label, kind: 'type' }, focus: 'target' })
    else if (a.kind === 'select') out.push({ kind: 'select', selector: a.css, label, text: a.value ?? '', at, find: { target: label, kind: 'select' }, focus: 'page' })
    else out.push({ kind: 'press', text: 'Enter', label: 'Enter', focus: 'page' })
  }
  return out.length ? out : null
}

/** a step done by hand that could not be written down: at the recording the person is asked to do it again */
export const byHand = (said: string): Saved => ({ kind: 'handoff', manual: said.slice(0, 200), label: said.slice(0, 80), focus: 'page' })
