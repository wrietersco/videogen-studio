import { stepText, type AppStep } from '../../shared/appRecording'
import { BULLET, parseProseScript, parseStepScript, scriptFromActions, type ScriptItem, type StepScript } from './stepScript'

/**
 * Which lines of a saved app are page actions and which are narration, without opening a browser.
 *   - `steps` (the typed list) is the step list when it is given; `context` is then only background, never read into steps;
 *   - without it, the legacy `context` is read as before, except that narration is no longer taken for actions:
 *     lines under a "# voiceover" / "# narration" heading and lines starting "Voiceover:" or "Hook:" are narration.
 */

export interface PreviewLine {
  line: string
  kind: 'action' | 'narration' | 'ignored'
  steps: string[]
}

/** headings that start a part of the text that is said, not done */
const NARRATION_HEADING = /^\s*#{1,6}\s*(?:voice[\s-]?over|narration|narrator|script|voice(?:\s+direction)?|hook|facts?|what\s+to\s+say|to\s+say)\b.*$/i
/** any other heading ends such a part */
const ANY_HEADING = /^\s*#{1,6}\s*\S/
/** a line that opens with what is said */
const NARRATION_LEAD = /^\s*(?:[-*•]\s*)?(?:voice[\s-]?over|narration|narrator|hook|voice\s+direction|say|facts?)\s*[:\-–—]\s*\S/i

/** the text split into what is done on the page and what is said in the video (each line goes to one side) */
export function splitNarration(text: string): { actions: string; narration: string } {
  const actions: string[] = []
  const narration: string[] = []
  let inNarration = false
  let lastWasNarration = false
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (NARRATION_HEADING.test(line)) {
      inNarration = true
      lastWasNarration = true
      narration.push(line.replace(/^\s*#+\s*/, ''))
      continue
    }
    if (ANY_HEADING.test(line)) {
      inNarration = false
      lastWasNarration = false
      actions.push(line)
      continue
    }
    const wrapped = lastWasNarration && /^\s{2,}\S/.test(line)
    if (inNarration || NARRATION_LEAD.test(line) || wrapped) {
      lastWasNarration = !!line.trim() || lastWasNarration
      if (line.trim()) narration.push(line)
      else actions.push(line)
      continue
    }
    lastWasNarration = false
    actions.push(line)
  }
  return { actions: actions.join('\n'), narration: narration.join('\n').trim() }
}

/** the steps of the legacy text, as the engine reads them (narration left out) */
export function legacyScriptOf(context: string): StepScript | null {
  const { actions } = splitNarration(context.split(/\n\s*Attached notes \(information only\):/)[0] ?? '')
  return parseStepScript(actions) ?? parseProseScript(actions)
}

const squash = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** the typed list as a script: one step per item, nothing split between items, and what must be true afterwards kept with the step */
export function scriptFromStepList(steps: AppStep[], goal = ''): StepScript | null {
  if (!steps.length) return null
  const items: ScriptItem[] = steps.map((s, i) => {
    const said = stepText(s).replace(/\s+/g, ' ').trim()
    const made = scriptFromActions([said])?.items[0]
    const it: ScriptItem = made ? { ...made, said } : { n: i + 1, said, login: false, atoms: [], notes: [], unread: [said] }
    it.n = i + 1
    it.written = i + 1
    if (typeof s !== 'string') {
      if (s.expectText) it.expectText = s.expectText
      if (s.expectUrl) it.expectUrl = s.expectUrl
    }
    return it
  })
  return { items, goal, source: 'plan', tone: [], whenever: items.flatMap((i) => i.atoms.filter((a): a is Extract<typeof a, { action: 'whenever' }> => a.action === 'whenever')) }
}

export interface PreviewApp {
  steps?: AppStep[]
  context?: string
  narration?: string
}

/** how every line of the app's text is treated, without opening a browser */
export function parseStepsPreview(app: PreviewApp): PreviewLine[] {
  const out: PreviewLine[] = []
  const lines = (t: string) => t.replace(/\r/g, '').split('\n').filter((l) => l.trim())
  if (app.steps?.length) {
    for (const s of app.steps) out.push({ line: stepText(s), kind: 'action', steps: [stepText(s)] })
    for (const l of lines(app.context ?? '')) out.push({ line: l, kind: 'ignored', steps: [] })
    for (const l of lines(app.narration ?? '')) out.push({ line: l, kind: 'narration', steps: [] })
    return out
  }
  const context = app.context ?? ''
  const script = legacyScriptOf(context)
  const known = (script?.items ?? []).filter((i) => i.atoms.length || i.login || i.goal || i.unread.length)
  let narration = false
  for (const raw of lines(context.split(/\n\s*Attached notes \(information only\):/)[0] ?? '')) {
    const { narration: n } = splitNarration(raw)
    // (a heading starts or ends narration for the lines after it)
    if (NARRATION_HEADING.test(raw)) narration = true
    else if (ANY_HEADING.test(raw)) narration = false
    if (narration || n) {
      out.push({ line: raw, kind: 'narration', steps: [] })
      continue
    }
    if (ANY_HEADING.test(raw)) {
      out.push({ line: raw, kind: 'ignored', steps: [] })
      continue
    }
    const key = squash(raw.replace(BULLET, '$2'))
    const hits = known.filter((i) => key && (squash(i.said) === key || key.includes(squash(i.said)) || squash(i.said).includes(key)))
    if (hits.length) {
      out.push({ line: raw, kind: 'action', steps: hits.map((i) => i.said) })
    } else out.push({ line: raw, kind: 'ignored', steps: [] })
  }
  return out.concat(lines(app.narration ?? '').map((l) => ({ line: l, kind: 'narration' as const, steps: [] })))
}
