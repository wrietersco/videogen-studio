import type { Atom } from '@shared/appRecon'

/**
 * A step that names a value ("choose size L", "pick Red", "open the Trail Shell Jacket") is only done when the control
 * that was used, or what it shows afterwards, carries that value. A click that went to "Size" for "L" is not a success.
 */

/** words that say what kind of thing is meant, not which one */
const KIND_WORDS = new Set(['the', 'a', 'an', 'this', 'that', 'one', 'on', 'in', 'of', 'to', 'button', 'icon', 'link', 'tab', 'option', 'menu', 'item', 'entry', 'field', 'box', 'checkbox', 'radio', 'size', 'colour', 'color'])

const wordsIn = (s: string): string[] => s.normalize('NFKD').replace(/\p{M}|['’]/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** the value this action names, when it names one to press or choose (a pick by place or by price names none) */
export function namedValue(atom: Atom): string | null {
  if (atom.action === 'select') return atom.option
  if (atom.action === 'click' || atom.action === 'dblclick') return atom.label
  if (atom.action === 'pick' && atom.verb !== 'hover' && atom.ordinal === undefined && atom.criterion === undefined && atom.column === undefined) return atom.label
  return null
}

/** true when one of these texts carries the value (a value with no words, like "×", cannot be checked) */
export function carriesValue(value: string, texts: string[]): boolean {
  const all = wordsIn(value)
  const wanted = all.some((w) => !KIND_WORDS.has(w)) ? all.filter((w) => !KIND_WORDS.has(w)) : all
  if (!wanted.length) return true
  return texts.some((t) => {
    const there = wordsIn(t)
    // a short value must be a word of its own ("L" is not in "Size"); a longer one may be written as one word ("log in", "Login")
    const joined = all.join('')
    if (joined.length >= 4 && there.join('').includes(joined)) return true
    return wanted.every((w) => there.some((x) => x === w || (w.length >= 4 && x.startsWith(w)) || (x.length >= 4 && w.startsWith(x))))
  })
}
