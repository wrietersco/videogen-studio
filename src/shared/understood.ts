import type { FilmPlan, Segment } from './agentBrief'
import type { LeftOut } from './appRecording'
import type { RehearsalBoard, RehearsalStep, StepStatus } from './rehearsal'

/**
 * The numbered list of "What I understood". A left-over instruction (FilmPlan.later) is not in it until the check on the
 * page reaches it: then it takes its place in the list, in the person's words, with how it went.
 */
export type UnderstoodRow =
  | { kind: 'segment'; segment: Segment }
  | { kind: 'tried'; id: string; asked: string; status: StepStatus; did: string }

export interface Understood {
  rows: UnderstoodRow[]
  /** the left-over instructions the check has not reached yet */
  waiting: string[]
}

const reached = (s: RehearsalStep): boolean => !s.untried && s.status !== 'pending'

export function understoodRows(plan: FilmPlan, board: RehearsalBoard | null | undefined, leftOut: LeftOut[] = []): Understood {
  const waiting: string[] = []
  /** the tried steps, each with how many segments come before it */
  const placed: Array<{ after: number; row: UnderstoodRow }> = []
  const seen = new Set<string>()
  for (const [i, text] of (plan.later ?? []).entries()) {
    const step = board?.steps.find((s) => s.tried?.includes(text))
    if (!step || !reached(step)) {
      waiting.push(text)
      continue
    }
    if (seen.has(step.id)) continue
    seen.add(step.id)
    // (left out while the video was filmed: the check's own list does not know that)
    const out = leftOut.find((l) => l.stepId === step.id)
    placed.push({
      after: Math.min(plan.laterAt?.[i] ?? plan.segments.length, plan.segments.length),
      // (what happened is told by the part that is not done; the step's own words are from before it was tried)
      row: { kind: 'tried', id: step.id, asked: step.asked, status: out ? 'skipped' : step.status, did: out ? out.why : (step.parts.find((p) => p.status !== 'done' && p.did)?.did ?? '') }
    })
  }
  const rows: UnderstoodRow[] = []
  for (let k = 0; k <= plan.segments.length; k++) {
    rows.push(...placed.filter((p) => p.after === k).map((p) => p.row))
    if (k < plan.segments.length) rows.push({ kind: 'segment', segment: plan.segments[k] })
  }
  return { rows, waiting }
}
