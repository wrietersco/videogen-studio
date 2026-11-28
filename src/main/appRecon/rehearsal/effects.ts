/**
 * Controls that do something in the real world (pay, order, send, delete ...). The rehearsal really performs the steps,
 * so it asks before pressing one of these.
 */
const EFFECTS = new RegExp(
  [
    '\\bpay\\b',
    '\\bpurchase\\b',
    '\\bbuy\\b',
    '\\border now\\b',
    '\\b(?:place|submit|confirm|complete|finish)\\b(?:\\s+[\\w-]+){0,2}?\\s+(?:order|payment|purchase|booking|reservation|appointment|checkout|form)\\b',
    '^\\s*(?:submit|confirm)\\s*$',
    '\\bsend\\b',
    '\\bpublish\\b',
    '^\\s*post\\b',
    '\\bdelete\\b',
    '\\bremove\\b',
    '\\berase\\b',
    '\\bdeactivate\\b',
    '\\bclose account\\b',
    '\\bunsubscribe\\b',
    '\\btransfer\\b',
    '\\bwithdraw\\b',
    '\\bdonate\\b'
  ].join('|'),
  'i'
)

/** the words that make this control one with a real effect, or null */
export function realWorldEffect(label: string): string | null {
  const m = EFFECTS.exec(label.replace(/\s+/g, ' ').trim().slice(0, 120))
  return m ? m[0].trim() : null
}
