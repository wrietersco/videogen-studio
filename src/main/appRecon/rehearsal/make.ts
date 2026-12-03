import { rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { RehearsalBoard } from '../../../shared/rehearsal'
import { NothingToRehearse, removeQuietly, RunCancelled, type RunHooks, type RunInput, type RunOutput } from '../run'
import type { RehearsalHooks } from './runner'

/**
 * "Make video": the steps are checked first (a rehearsal nobody has to watch), then the video is recorded by repeating
 * what worked, then produced. The person is only asked for something when a step does not work, and no answer skips it.
 * A brief with no steps to try (pages only, or "explore my app"), or a computer that cannot open a browser window, goes
 * straight to the video.
 */

export interface MakeOptions {
  runner: (input: RunInput, hooks: RunHooks) => Promise<RunOutput>
  /** false: no browser window can be opened here, so nobody could help with a step: the video is made directly */
  canRehearse: boolean
  /** show the browser window from the start */
  watch: boolean
  /** the step list and the pauses, used by both halves */
  view: RehearsalHooks
  /** the steps have been checked and the recording begins (its step list starts afresh) */
  onRecording: () => void
  /** looks at the checked steps before anything is recorded; throwing stops the run there (a strict run with a step that did not work) */
  afterCheck?: (checked: RunOutput) => void
}

/** the folder, inside the video's own, where the rehearsal keeps its plan */
export const REHEARSAL_DIR = 'rehearsal'

export const NO_WINDOW_NOTE = 'Your steps are only checked before recording when Edge or Chrome is installed, so this video was made straight away.'

const left = (board: RehearsalBoard): number => board.steps.filter((s) => s.status === 'skipped' || s.status === 'failed').length

/** the progress line while the steps are being checked */
export function checkingWords(board: RehearsalBoard): string {
  const total = board.steps.length
  if (board.finished) {
    const out = left(board)
    return out ? `Steps checked. ${out} of ${total} will be left out of the video.` : `Steps checked. All ${total} work.`
  }
  const running = board.steps.findIndex((s) => s.status === 'running')
  const at = running >= 0 ? running + 1 : Math.max(1, board.steps.filter((s) => s.status !== 'pending').length)
  return `Checking your steps… ${at} of ${total}`
}

export async function makeVideo(input: RunInput, hooks: RunHooks, o: MakeOptions): Promise<RunOutput> {
  // reused steps are checked and repaired by the recording itself
  if (input.reuse) return o.runner(input, hooks)
  if (!o.canRehearse) {
    const out = await o.runner(input, hooks)
    return { ...out, mediaNotes: [...(out.mediaNotes ?? []), NO_WINDOW_NOTE] }
  }
  const dir = join(input.runDir, REHEARSAL_DIR)
  try {
    // ------------------------------------------------------------ check the steps
    let board: RehearsalBoard | null = null
    let opened = false
    let said = ''
    const say = (m: string) => {
      if (m !== said) hooks.progress('check', (said = m))
    }
    const checking: RunHooks = {
      ...hooks,
      progress: (stage, message) => {
        // reading the brief comes before anything is opened (and before it is known whether there is anything to check)
        if (stage === 'plan' && !opened) return hooks.progress(stage, message)
        opened = true
        if (/^(?:Signing in|Waiting for you|The app asks)/.test(message)) say(message.replace(/ \(attempt .*\)$/, '…'))
        else if (!board) say('Opening your app…')
      }
    }
    const rehearse: RehearsalHooks = {
      pauser: o.view.pauser,
      hidden: !o.watch,
      board: (b) => {
        board = b
        o.view.board(b)
        say(checkingWords(b))
      },
      pause: (p) => {
        o.view.pause(p)
        const n = p ? board?.steps.find((s) => s.id === p.stepId)?.n : undefined
        if (p?.kind === 'edit') say(`Waiting for your change to step ${n ?? ''}`.trim())
        else if (p) say(n ? `Step ${n} needs you (see below)` : 'A step needs you (see below)')
        else if (board) say(checkingWords(board))
      }
    }
    let checked: RunOutput
    try {
      checked = await o.runner({ ...input, runDir: dir, rehearse, auto: true, reviewFirst: false, media: undefined, ...(input.pari ? { pari: { ...input.pari, stepsLater: true } } : {}) }, checking)
    } catch (err) {
      if (err instanceof NothingToRehearse) return await o.runner({ ...input, planned: err.planned }, hooks)
      throw err
    }
    if (input.signal?.aborted) throw new RunCancelled()
    o.afterCheck?.(checked)

    // ------------------------------------------------------------ record by repeating what worked, then produce
    o.onRecording()
    hooks.progress('script', 'Getting ready to record…')
    const recording: RunHooks = {
      ...hooks,
      // the recording's own opening and planning are quick: they are part of getting ready
      progress: (stage, message) => (stage === 'explore' || stage === 'plan' ? hooks.progress('script', /^Waiting/.test(message) ? message : 'Getting ready to record…') : hooks.progress(stage, message))
    }
    const carried = checked.carry
    const scout = join(input.runDir, 'scout')
    const out = await o.runner(
      {
        ...input,
        resume: undefined,
        reuse: checked.plan,
        planned: carried?.planned ?? null,
        rehearsed: carried
          ? { script: carried.script, outcome: carried.outcome, pages: carried.pages.map((p) => (p.screenshot ? { ...p, screenshot: relative(scout, join(dir, 'scout', p.screenshot)) } : p)) }
          : undefined,
        replay: { profileDir: input.signIn === 'profile' && input.profileDir ? input.profileDir : join(dir, 'profile'), hooks: o.view, dir }
      },
      recording
    )
    const known = new Set(out.plan.notes)
    const skips = (checked.rehearsal?.board.report ?? []).filter((l) => !known.has(l))
    // a film made while still signed in has no sign-in in it, but a later run that reuses the steps has to sign in
    const signsIn = (p: RunOutput['plan']) => p.playbook.steps.some((s) => /\{\{secret:password\}\}/.test(s.text ?? ''))
    const kept = signsIn(checked.plan) && !signsIn(out.plan) ? checked.plan : out.plan
    return {
      ...out,
      // (without the notes about this particular check and recording)
      keep: { ...kept, notes: checked.plan.notes },
      rehearsal: checked.rehearsal,
      ...(checked.blocked?.length || out.blocked?.length ? { blocked: [...(checked.blocked ?? []), ...(out.blocked ?? []).filter((b) => !(checked.blocked ?? []).some((c) => c.method === b.method && c.url === b.url))] } : {}),
      mediaNotes: [...skips, ...(out.mediaNotes ?? [])],
      ...(out.partial ?? checked.partial ? { partial: out.partial ?? checked.partial } : {})
    }
  } finally {
    // the rehearsal's sign-in and saved browser data were only for this recording
    if (!input.keepFiles) {
      await removeQuietly(join(dir, 'profile'))
      rmSync(join(dir, 'vg-start-state.bin'), { force: true })
    }
  }
}
