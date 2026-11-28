import type { RunEvent } from './appRecording'
import type { RehearsalBoard, RehearsalPause } from './rehearsal'

/**
 * When the step list is on the screen during "Make video". The check is silent: the list opens at the first step that needs
 * the person (or from the start with "Watch rehearsal") and then stays until filming begins, as the browser window does.
 * While filming it is there only during a pause.
 */
export interface RehearsalView {
  board: RehearsalBoard | null
  pause: RehearsalPause | null
  /** checking the steps before filming, or filming them */
  phase: 'check' | 'record'
  /** the step list is on screen */
  open: boolean
}

export const startView = (watch: boolean): RehearsalView => ({ board: null, pause: null, phase: 'check', open: watch })

/** the view of a screen opened in the middle of a run */
export const resumedView = (r: Omit<RehearsalView, 'open'> & { watch: boolean }): RehearsalView => ({ board: r.board, pause: r.pause, phase: r.phase, open: !!r.pause || (r.watch && r.phase === 'check') })

export function nextView(v: RehearsalView, e: Extract<RunEvent, { kind: 'rehearsal' | 'rehearsal-pause' | 'phase' }>): RehearsalView {
  if (e.kind === 'phase') return { board: null, pause: null, phase: e.phase, open: false }
  if (e.kind === 'rehearsal') return { ...v, board: e.board }
  return { ...v, pause: e.pause, open: e.pause ? true : v.phase === 'check' && v.open }
}
