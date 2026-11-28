import type { Page } from 'puppeteer-core'
import type { Atom, FindSpec } from '@shared/appRecon'
import type { PolicyGate } from '../policy'
import { findElement } from '../resolve'
import { visionFind, type VisionPick } from '../script'
import { coloursIn, scriptFromActions } from '../stepScript'
import type { Picked } from './live'

/**
 * "Say": the person describes the thing a step means ("it's the blue button at the bottom"). The hint is used to find it
 * again: a model looking at the screen is told the hint, and without one the hint's own words (a name, a colour, where it
 * is) are matched against the page.
 */

/** the actions that are done on one control, which a hint can pick out */
export const isPointable = (atom: Atom): boolean => ['click', 'dblclick', 'type', 'select', 'hover', 'pick', 'mark', 'slider', 'date'].includes(atom.action)

/** "it's the …", "I mean the …": how a hint starts, before it describes anything */
const LEAD = /^(?:(?:no|sorry|actually|well|hmm|ok|okay)[,\s]+)*(?:(?:it\s*['’]?s|it\s+is|that\s*['’]?s|that\s+is|this\s+is|the\s+one\s+(?:is|i\s+mean\s+is)|i\s+mean(?:t)?|you\s+(?:want|need)|look\s+for|try|use)\b[\s:,]*)?/i
const VERB = /^(?:(?:please|just|then)\s+)*(?:click|press|tap|select|choose|pick|open|hit|type|enter|scroll|hover|drag|double[- ]click|use)\b/i
const QUOTED = /\x60([^\x60]{1,200})\x60|["“]([^"“”]{1,200})["”]/

const describing = (hint: string): string => hint.replace(/\s+/g, ' ').trim().replace(LEAD, '').replace(/[.!]+$/, '')
const regionIn = (hint: string): FindSpec['region'] => (/\bbottom|footer|lower\b/i.test(hint) ? 'bottom' : /\btop|header|upper\b/i.test(hint) ? 'top' : /\bleft\b/i.test(hint) ? 'left' : /\bright\b/i.test(hint) ? 'right' : undefined)

/** the actions a hint asks for when it is an instruction of its own ("press the Escape key", "scroll to Reviews") */
export function hintAtoms(atom: Atom | undefined, hint: string): Atom[] {
  const words = describing(hint)
  if (VERB.test(words)) return scriptFromActions([words])?.items[0]?.atoms ?? []
  // not an instruction: an action that uses no control is simply tried again as it was
  return atom && !isPointable(atom) ? [atom] : []
}

/** words that say what kind of thing it is, or how it looks: not its name */
const KIND_WORDS = /\b(?:the|a|an|that|this|button|link|icon|box|field|tab|option|item|one|thing|control|menu|called|named|labell?ed|says?|saying|with|which|colou?red|grey|light|dark|bright|pale|big|small|large|little|round)\b/gi
/** where it is: "at the bottom", "on the left of the page", "next to the price" */
const PLACE_WORDS = /\b(?:(?:(?:at|on|in)\s+(?:the\s+)?)(?:very\s+)?(?:top|bottom|left|right|middle|centre|center|header|footer|corner|side)|next\s+to|beside|above|below|under(?:neath)?|near)\b.*$/i

/** the name a hint gives the thing, without how it looks, where it is or what kind it is: "the blue Add to cart button" → "Add to cart" */
export function nameIn(hint: string): string {
  let s = describing(hint).replace(VERB, ' ').replace(PLACE_WORDS, ' ')
  for (const c of coloursIn(hint)) s = s.replace(new RegExp(`\\b${c}\\b`, 'gi'), ' ')
  return s.replace(KIND_WORDS, ' ').replace(/[^\p{L}\p{N} '’&+-]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** what to look for on the page, best first */
export function hintSpecs(atom: Atom | undefined, hint: string): FindSpec[] {
  const kind: FindSpec['kind'] = atom?.action === 'type' ? 'type' : atom?.action === 'select' ? 'select' : atom?.action === 'hover' ? 'hover' : 'click'
  const words = describing(hint)
  const region = regionIn(hint)
  const old = atom && 'find' in atom ? (atom.find as FindSpec) : undefined
  const specs: FindSpec[] = []
  const add = (s: FindSpec) => {
    if (s.target.trim() && !specs.some((x) => JSON.stringify(x) === JSON.stringify(s))) specs.push(s)
  }
  // a name in quotes is the name on the screen
  const quoted = QUOTED.exec(hint)
  const name = quoted?.[1] ?? quoted?.[2]
  if (name) add({ target: name.trim(), kind, ...(region ? { region } : {}) })
  // a name said beside a colour or a place counts before either ("the blue Add to cart button" is not the "Blue" swatch)
  const bare = nameIn(hint)
  if (bare && bare.split(' ').length <= 6) add({ target: bare, kind, ...(region ? { region } : {}) })
  // the hint read the way a step is read ("the blue button at the bottom": colour, name, place)
  const read = scriptFromActions([VERB.test(words) ? words : `click ${words}`])?.items[0]?.atoms.find((a) => 'find' in a)
  if (read && 'find' in read) {
    const f = read.find as FindSpec
    add({ target: f.target, kind, ...((f.region ?? region) ? { region: f.region ?? region } : {}), ...(f.within ? { within: f.within } : {}), ...(f.relation ? { relation: f.relation } : {}), ...(f.role ? { role: f.role } : {}) })
  }
  const colours = coloursIn(hint)
  if (colours.length) add({ target: colours.join(' '), kind, ...(region ? { region } : {}) })
  // the step's own name, in the place the hint says
  if (old?.target && region) add({ ...old, kind, region })
  return specs
}

export interface HintInput {
  page: Page
  gate: PolicyGate
  log: (m: string) => void
  vision?: VisionPick
}

export async function locateByHint(inp: HintInput, atom: Atom | undefined, hint: string, asked: string): Promise<Picked | null> {
  const picked = (selector: string, label: string, r: { x: number; y: number; w: number; h: number }): Picked => ({ selector, label, x: r.x + r.w / 2, y: r.y + r.h / 2, fx: 0.5, fy: 0.5 })
  const specs = hintSpecs(atom, hint)
  if (inp.vision) {
    const seen = await visionFind(inp.page, specs[0] ?? { target: asked, kind: 'click' }, `${asked}. The person says which one it is: "${hint}"`, inp.vision).catch(() => null)
    if (seen) {
      inp.log(`    your hint was followed by looking at the screen: "${seen.label}"`)
      return picked(seen.selector, seen.label, seen.rect)
    }
  }
  for (const spec of specs) {
    const { found } = await findElement(inp.page, spec, 1500).catch(() => ({ found: null }))
    if (found) return picked(found.selector, found.label || spec.target, found.rect)
  }
  return null
}
