import type { ElementHandle, Page } from 'puppeteer-core'
import sharp from 'sharp'
import type { Playbook, Step } from '@shared/appRecon'
import { moveStep, type PauseMode, type RehearsalAnswer, type RehearsalBoard, type RehearsalPart, type RehearsalPause, type RehearsalStep, type StepStatus } from '../../../shared/rehearsal'
import type { SavedPathHooks } from '../recorder'
import { deepSelectorOf } from '../deep'
import { livePage } from './live'
import type { Waited } from './pauser'
import type { RehearsalHooks } from './runner'

/**
 * Recording a rehearsed path. The step list beside the browser follows the recording; when a saved control is gone and
 * deciding the step again does not find it either, the film is put on hold and the person is asked, exactly as in a
 * rehearsal: point at it, do it themselves, or skip it (no answer within the time = skip, and the report says so).
 */

/** the steps of a recording that do something the person would recognise */
const SHOWN = new Set<Step['kind']>(['click', 'dblclick', 'type', 'select', 'hover', 'pick', 'mark', 'key', 'drag', 'slider', 'date', 'scrollto', 'scroll', 'scrolluntil', 'press', 'handoff'])

/** the step of a recording in plain words */
export function stepWords(st: Step): string {
  const name = st.label ?? st.at?.name ?? st.find?.target ?? st.at?.text ?? ''
  const q = (t: string) => (t ? ` "${t}"` : '')
  switch (st.kind) {
    case 'click': return `Click${q(name)}`
    case 'dblclick': return `Double-click${q(name)}`
    case 'type': return /\{\{secret:/.test(st.text ?? '') ? `Fill in${q(name)}` : `Type "${st.text ?? ''}" into${q(name) || ' the box'}`
    case 'select': return `Choose "${st.text ?? ''}"${name ? ` in "${name}"` : ''}`
    case 'hover': return `Point at${q(name)}`
    case 'pick': return `Pick${q(name)}`
    case 'mark': return `Use the chart${q(name)}`
    case 'key': return `Press ${name.replace(/^press\s+/i, '') || 'a key'}`
    case 'press': return `Press ${st.text ?? 'a key'}`
    case 'drag': return `Drag${q(name)}`
    case 'slider': return `Move the slider${q(name)}`
    case 'date': return `Choose a date${q(name)}`
    case 'scrollto': return `Scroll to${q(name)}`
    case 'scroll': return `Scroll ${st.text === 'up' ? 'up' : 'down'}`
    case 'scrolluntil': return 'Scroll until it shows'
    case 'handoff': return st.manual ? `You do: ${st.manual}` : 'Your turn'
    default: return 'A step'
  }
}

/** one row per part of the film that does something; its smaller steps are the actions in it */
export function replayBoard(playbook: Playbook): { board: RehearsalBoard; where: Map<string, { stepId: string; partId: string }> } {
  const where = new Map<string, { stepId: string; partId: string }>()
  const steps: RehearsalStep[] = []
  const beats = [...new Set(playbook.steps.map((s) => s.beat))].sort((a, b) => a - b)
  for (const beat of beats) {
    const acts = playbook.steps.filter((s) => s.beat === beat && SHOWN.has(s.kind) && !/\{\{secret:/.test(s.text ?? '') && s.intent !== 'login-submit')
    if (!acts.length) continue
    const id = `r${steps.length + 1}`
    const parts: RehearsalPart[] = acts.map((s, k) => {
      const partId = `${id}.${k + 1}`
      where.set(s.id, { stepId: id, partId })
      return { id: partId, asked: stepWords(s), status: 'pending', did: '' }
    })
    steps.push({ id, n: steps.length + 1, asked: parts.map((p) => p.asked).join(', then '), status: 'pending', did: '', parts })
  }
  return { board: { steps, finished: false, report: [] }, where }
}

/** a window the person can use, on the page being filmed and with its sign-in (Take over) */
export interface TakeOver {
  page: Page
  /** closes the window; `keep`: what the person did is carried back into the recording (its cookies, and the page it ended on) */
  finish(keep: boolean): Promise<void>
}

export interface ReplayDeps extends RehearsalHooks {
  /** the page being filmed (in a browser nobody sees: the person helps through a picture of it, or a window of their own) */
  page: Page
  /** puts the film on hold while the person helps (and takes it off hold afterwards) */
  hold: () => void
  resume: () => void
  /** the step decided again by its words (the step engine, with a model looking at the screen when there is one) */
  redecide: (page: Page, step: Step) => Promise<string | null>
  /** "Say": the control the person's hint means, for this step: an address, or null */
  hint?: (page: Page, step: Step, text: string) => Promise<string | null>
  /** opens a window for "I'll do it" (null: none could be opened) */
  takeOver: () => Promise<TakeOver | null>
  playbook: Playbook
}

export interface ReplayControl {
  saved: SavedPathHooks
  onStep: (step: Step, state: 'running' | 'done' | 'skipped', note?: string) => void
  /** what the person should know afterwards (each step that was decided again, pointed at, done by hand or skipped) */
  report: string[]
  board: () => RehearsalBoard
}

/** a picture of the page for the pause (a data: address, small enough to send to the app) */
async function pictureOf(page: Page): Promise<string | undefined> {
  try {
    const shot = Buffer.from((await page.screenshot({ type: 'jpeg', quality: 70 })) as Uint8Array)
    const small = await sharp(shot).resize({ width: 1280, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer()
    return `data:image/jpeg;base64,${small.toString('base64')}`
  } catch {
    return undefined
  }
}

/** the control at a place of the page (0..1 across and down), as an address; null when nothing usable is there */
export async function controlAt(page: Page, at: { fx: number; fy: number }): Promise<string | null> {
  const vp = page.viewport() ?? { width: 1280, height: 720 }
  const h = await page
    .evaluateHandle(
      (x, y) => {
        let el: Element | null = document.elementFromPoint(x, y)
        // into open shadow roots, down to what is really there
        for (let guard = 0; el?.shadowRoot && guard < 8; guard++) {
          const inner: Element | null = el.shadowRoot.elementFromPoint(x, y)
          if (!inner || inner === el) break
          el = inner
        }
        if (!el || el === document.documentElement || el === document.body) return null
        return el.closest('a,button,input,select,textarea,label,summary,option,[role],[onclick],[tabindex],[contenteditable=""],[contenteditable=true]') ?? el
      },
      at.fx * vp.width,
      at.fy * vp.height
    )
    .catch(() => null)
  const el = h?.asElement() as ElementHandle<Element> | null | undefined
  if (!el) return null
  const sel = await deepSelectorOf(page, el).catch(() => '')
  await el.dispose().catch(() => undefined)
  return sel || null
}

export function replayControl(deps: ReplayDeps): ReplayControl {
  const made = replayBoard(deps.playbook)
  let board = made.board
  const report: string[] = []
  let pauses = 0
  const set = (step: Step, to: StepStatus, did?: string) => {
    const at = made.where.get(step.id)
    if (!at) return
    try {
      board = moveStep(board, at, to, did)
      deps.board(board)
    } catch {
      /* a move the list cannot show (a step done twice) never stops the recording */
    }
  }
  const wordsOf = (step: Step) => stepWords(step)

  /** one question to the person, with the film on hold; resolves with how it was settled */
  const ask = async (step: Step, first: PauseMode, why: string): Promise<{ selector: string; said?: boolean } | 'done' | 'skip'> => {
    const at = made.where.get(step.id) ?? { stepId: board.steps[0]?.id ?? '', partId: undefined }
    deps.hold()
    let mode: PauseMode = first
    let window: TakeOver | null = null
    let note = ''
    const give = (line: string) => {
      report.push(line)
      return 'skip' as const
    }
    try {
      for (;;) {
        if (mode === 'doing' && !window) {
          window = await deps.takeOver().catch(() => null)
          if (!window) {
            if (first === 'doing') return give(`"${step.manual ?? wordsOf(step)}" was skipped while filming: a window for you to do it in could not be opened.`)
            note = 'A window for you to do it in could not be opened. '
            mode = 'asking'
          }
        }
        const id = `replay-pause-${++pauses}`
        const message =
          mode === 'pointing'
            ? `${note}Click on the picture where the thing this step means is. Filming is paused; it goes on once you have pointed.`
            : mode === 'doing'
              ? first === 'doing'
                ? 'While your steps were checked, you did this one yourself. A browser window opened on the same page: do it again there, then press Continue. Filming is paused meanwhile, so this part is not in the video.'
                : 'A browser window opened on the same page: do the step there, then press Continue. Filming is paused meanwhile, so this part is not in the video.'
              : `${note}I could not do this the way it worked when it was checked: ${why}. Filming is paused.`
        note = ''
        const shot = mode === 'doing' ? undefined : await pictureOf(deps.page)
        const pause: RehearsalPause = { id, kind: 'problem', mode, stepId: at.stepId, ...(at.partId ? { partId: at.partId } : {}), status: 'failed', message, deadline: 0, ...(shot ? { shot } : {}) }
        const accept: RehearsalAnswer[] = mode === 'asking' ? ['point', 'doit', 'skip'] : mode === 'pointing' ? ['doit', 'skip'] : ['continue', 'skip']
        const watch = window ? livePage(window.page) : null
        const got: Waited<{ fx: number; fy: number }> = await deps.pauser.wait<{ fx: number; fy: number }>({
          id,
          accept,
          places: mode === 'pointing',
          says: mode === 'asking' && !!deps.hint,
          onDeadline: (deadline) => deps.pause({ ...pause, deadline }),
          // while the person works in their window, the time starts again whenever they do something
          poll: watch && mode === 'doing' ? async () => ({ active: (await watch.watch(false)).active }) : undefined
        })
        if (got.type === 'cancelled' || got.type === 'timeout') {
          if (got.type === 'timeout') report.push(`"${wordsOf(step)}" was skipped while filming: ${why}, and nobody answered within ${Math.round(deps.pauser.timeoutMs / 1000)} seconds.`)
          return 'skip'
        }
        if (got.type === 'said') {
          const selector = await deps.hint!(deps.page, step, got.text).catch(() => null)
          if (selector) return { selector, said: true }
          note = 'I could not find it from your hint either. '
          continue
        }
        // (a step cannot be changed while filming)
        if (got.type === 'edit') continue
        if (got.type === 'event') {
          const selector = await controlAt(deps.page, got.value)
          if (selector) return { selector }
          note = 'There is nothing to use at that spot. '
          continue
        }
        if (got.answer === 'skip') return give(`"${wordsOf(step)}" was skipped while filming (${why}); you chose to skip it.`)
        if (got.answer === 'continue' && window) {
          await window.finish(true)
          window = null
          return 'done'
        }
        mode = got.answer === 'point' ? 'pointing' : 'doing'
      }
    } finally {
      await window?.finish(false).catch(() => undefined)
      deps.pause(null)
      // the film goes on from the page as it is now
      deps.resume()
    }
  }

  const saved: SavedPathHooks = {
    redecide: deps.redecide,
    stuck: async (page, step, why) => {
      set(step, 'failed', `Not found as it was before: ${why}`)
      const a = await ask(step, 'asking', why)
      if (typeof a === 'object') {
        set(step, 'running', a.said ? 'Doing it on what your hint described' : 'Doing it on what you pointed at')
        report.push(`"${wordsOf(step)}": the saved control was not there, so ${a.said ? 'it was found from your hint' : 'you pointed at it'}.`)
      } else if (a === 'done') {
        set(step, 'done', 'You did this yourself (not filmed)')
        report.push(`"${wordsOf(step)}": the saved control was not there, so you did it yourself; that part is not in the film.`)
      }
      return a
    },
    manual: async (_page, step) => {
      const a = await ask(step, 'doing', 'you did it by hand during the check')
      if (a === 'done') report.push(`"${step.manual ?? wordsOf(step)}" was done by you again; that part is not in the film.`)
      return a === 'skip' ? 'skip' : 'done'
    }
  }
  const onStep: ReplayControl['onStep'] = (step, state, note) => {
    if (!made.where.has(step.id)) return
    if (state === 'running') {
      // a step only waits on the person through `stuck`: a row that is still pending or failed can start again
      set(step, 'running', '')
      return
    }
    if (state === 'skipped') {
      set(step, 'skipped', note ? `Skipped: ${note}` : 'Skipped')
      return
    }
    set(step, 'done', note ?? 'Done as checked')
  }
  return { saved, onStep, report, board: () => board }
}

/** the sign-in steps of a recorded path: typing a saved login, pressing its button, and opening its page for that */
const signInStep = (st: Step) => /\{\{secret:/.test(st.text ?? '') || st.intent === 'login-submit' || (st.kind === 'goto' && st.focus === 'form' && !!st.selector)

/**
 * The browser is still signed in from the rehearsal: the path is recorded without signing in again. A part of the film that
 * was only the sign-in goes; whatever else it held (opening the page the steps begin on) moves to the part after it.
 */
export function withoutSignIn<P extends { playbook: Playbook; beats: Array<{ beat: number; kind: string }> }>(plan: P): P {
  if (!plan.playbook.steps.some(signInStep)) return plan
  const loginBeats = new Set(plan.beats.filter((b) => b.kind.startsWith('login')).map((b) => b.beat))
  const later = (beat: number) => plan.beats.map((b) => b.beat).filter((b) => b > beat && !loginBeats.has(b)).sort((a, b) => a - b)[0]
  const steps = plan.playbook.steps
    .filter((st) => !signInStep(st))
    .map((st) => (loginBeats.has(st.beat) && later(st.beat) !== undefined ? { ...st, beat: later(st.beat)! } : st))
  // a step moved forward goes before that part's own steps
  const order = (st: Step) => plan.playbook.steps.findIndex((x) => x.id === st.id)
  steps.sort((a, b) => a.beat - b.beat || order(a) - order(b))
  return { ...plan, playbook: { ...plan.playbook, steps }, beats: plan.beats.filter((b) => !loginBeats.has(b.beat)) }
}
