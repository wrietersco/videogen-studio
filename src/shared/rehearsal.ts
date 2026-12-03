/**
 * Rehearsal of "Record an app": the person's steps are run for real in a browser, nothing is filmed.
 * This file holds what both sides see (the step list, the pause) and the rules for how a step's status may change.
 */

/** ✓ done · ⚠ unsure · ✗ failed or skipped · ▶ running · · pending */
export type StepStatus = 'pending' | 'running' | 'done' | 'unsure' | 'failed' | 'skipped'

export const STATUS_MARK: Record<StepStatus, string> = { pending: '·', running: '▶', done: '✓', unsure: '⚠', failed: '✗', skipped: '✗' }
export const STATUS_WORDS: Record<StepStatus, string> = { pending: 'Waiting', running: 'Doing it now', done: 'Done', unsure: 'Not sure', failed: 'Did not work', skipped: 'Skipped' }

export interface RehearsalPart {
  id: string
  /** the person's own words for this part */
  asked: string
  status: StepStatus
  /** what the engine did, in plain words */
  did: string
}

export interface RehearsalStep extends RehearsalPart {
  /** the number the person wrote */
  n: number
  /** sub-steps (open the menu, pick "Red"), shown collapsed under the step */
  parts: RehearsalPart[]
  /** the left-over instructions of the brief (FilmPlan.later) this step stands for */
  tried?: string[]
  /** such a step the check has not reached yet */
  untried?: boolean
  /** the person may change this step now: the steps before it are repeated, and it and the ones after it are done again */
  editable?: boolean
  /** what the step was asked to leave on the page (expectText / expectUrl), checked once it was done */
  expect?: { ok: boolean; why?: string }
}

export interface RehearsalBoard {
  steps: RehearsalStep[]
  finished: boolean
  /** what the person should know afterwards (skipped steps, and why) */
  report: string[]
}

/** asking: waiting for a choice · pointing: waiting for a click in the browser · doing: the person is doing it themselves */
export type PauseMode = 'asking' | 'pointing' | 'doing'

export interface RehearsalPause {
  id: string
  /** problem: a step did not work (or we are unsure) · confirm: the next action has a real effect · edit: the person is changing a step */
  kind: 'problem' | 'confirm' | 'edit'
  mode: PauseMode
  stepId: string
  partId?: string
  status: 'failed' | 'unsure' | 'running'
  message: string
  /** when the step is skipped if nobody answers (epoch ms) */
  deadline: number
  /** an edit: the step's words as they are now */
  text?: string
  /** a picture of the page (a data: address) when the page is not in a window the person can see (a recording): Point is a click on it */
  shot?: string
}

export type RehearsalAnswer = 'point' | 'doit' | 'continue' | 'skip' | 'approve'
export const REHEARSAL_ANSWERS: readonly RehearsalAnswer[] = ['point', 'doit', 'continue', 'skip', 'approve']

/** how long a pause waits for the person before the step is skipped */
export const REHEARSAL_TIMEOUT_MS = 90_000
/** the same wait while an AI agent is using the app: an assistant needs time to look at the logs and think */
export const REHEARSAL_AGENT_TIMEOUT_MS = 180_000
/** the longest hint, or new wording for a step, that is taken */
export const MAX_SAID = 600

// ---------------------------------------------------------------- the state machine

const NEXT: Record<StepStatus, readonly StepStatus[]> = {
  pending: ['running', 'skipped'],
  running: ['done', 'unsure', 'failed', 'skipped'],
  // a step that did not work can be tried again (a fix), or left out
  unsure: ['running', 'done', 'skipped'],
  failed: ['running', 'done', 'skipped'],
  done: [],
  skipped: []
}

export const canMove = (from: StepStatus, to: StepStatus): boolean => from === to || NEXT[from].includes(to)

/** the status of a step, from its sub-steps */
export function rollUp(parts: ReadonlyArray<{ status: StepStatus }>): StepStatus {
  const has = (s: StepStatus) => parts.some((p) => p.status === s)
  if (!parts.length || parts.every((p) => p.status === 'pending')) return 'pending'
  if (has('running') || has('pending')) return 'running'
  if (has('failed')) return 'failed'
  if (has('skipped')) return 'skipped'
  if (has('unsure')) return 'unsure'
  return 'done'
}

/**
 * A new board with one step (or one of its sub-steps) moved on. A move the rules do not allow is a bug, so it throws.
 * A step with sub-steps takes its status from them; moving the step itself is only for steps without any.
 */
export function moveStep(board: RehearsalBoard, at: { stepId: string; partId?: string }, to: StepStatus, did?: string): RehearsalBoard {
  const apply = <T extends RehearsalPart>(p: T): T => {
    if (!canMove(p.status, to)) throw new Error(`A rehearsal step cannot go from ${p.status} to ${to}`)
    return { ...p, status: to, did: did ?? p.did }
  }
  let found = false
  const steps = board.steps.map((s) => {
    if (s.id !== at.stepId) return s
    // (once anything of a step moves, the check has reached it)
    const { untried: _untried, ...reached } = s
    if (!at.partId) {
      found = true
      return apply(reached)
    }
    const parts = s.parts.map((p) => {
      if (p.id !== at.partId) return p
      found = true
      return apply(p)
    })
    return { ...reached, parts, status: rollUp(parts) }
  })
  if (!found) throw new Error(`There is no rehearsal step ${at.stepId}${at.partId ? `/${at.partId}` : ''}`)
  return { ...board, steps }
}
