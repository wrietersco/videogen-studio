import type { StepResult } from '../../shared/appRecording'
import type { RehearsalBoard } from '../../shared/rehearsal'

/**
 * How each asked-for step went, from the step list the check keeps (run.json `steps`).
 *   done → ok · not sure → unverified · skipped → skipped · did not work → failed
 * A step that said what the page must show afterwards (expectText / expectUrl) and did not leave it there is failed.
 * Typing is what the rest of the page depends on, so a typing step that was skipped or not verified counts as failed.
 */

/** "type surah:55", "enter 55 in the box", "fill in the form": the step is about putting something in */
const TYPES_SOMETHING = /^\W*(?:(?:and|then|now|next)\s+)*(?:type|enter|fill(?:\s+in)?|input|write|search\s+for|put)\b/i

export function stepResultsOf(board: RehearsalBoard | null | undefined): StepResult[] {
  if (!board) return []
  return board.steps.map((s) => {
    const base = { n: s.n, asked: s.asked.slice(0, 300), did: s.did.slice(0, 300) }
    if (s.expect && !s.expect.ok) return { ...base, result: 'failed' as const, evidence: `Done, but ${s.expect.why ?? 'the page is not as it should be'}` }
    const typing = TYPES_SOMETHING.test(s.asked)
    switch (s.status) {
      case 'done':
        return { ...base, result: 'ok' as const, ...(s.expect?.ok ? { evidence: 'The page shows what the step expected.' } : {}) }
      case 'unsure':
        return { ...base, result: typing ? ('failed' as const) : ('unverified' as const), evidence: typing ? `A typing step that was not verified counts as failed: ${s.did}` : s.did }
      case 'skipped':
        return { ...base, result: typing ? ('failed' as const) : ('skipped' as const), evidence: typing ? `A typing step that was skipped counts as failed: ${s.did}` : s.did }
      case 'failed':
        return { ...base, result: 'failed' as const, evidence: s.did }
      default:
        return { ...base, result: 'skipped' as const, evidence: 'Never reached.' }
    }
  })
}

/** a strict run fails on the first step that is not ok: the sentence that says which */
export function strictFailure(steps: StepResult[]): string | null {
  const bad = steps.find((s) => s.result !== 'ok')
  return bad ? `Strict run: step ${bad.n} ("${bad.asked.slice(0, 100)}") was ${bad.result}${bad.evidence ? `: ${bad.evidence}` : ''}` : null
}

/** a step the person's list asked for that did not work, as a note on a finished run (the film is made, but not as asked) */
export function stepProblemNotes(steps: StepResult[]): string[] {
  return steps.filter((s) => s.result === 'failed' || s.result === 'skipped').map((s) => `Step ${s.n} ("${s.asked.slice(0, 100)}") ${s.result === 'failed' ? 'did not work' : 'was left out'}${s.evidence ? `: ${s.evidence}` : ''}`)
}
