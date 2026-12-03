import { REHEARSAL_TIMEOUT_MS, type RehearsalAnswer } from '../../../shared/rehearsal'

/**
 * One pause at a time: waits for the person's answer, for something they do in the browser, or for the time to run out.
 * It never throws on a timeout: the caller skips the step and carries on.
 */

export type Waited<E> =
  | { type: 'answer'; answer: RehearsalAnswer }
  | { type: 'event'; value: E }
  /** the person typed something: a hint about the step, or its new words */
  | { type: 'said'; text: string }
  /** the person asked to change a step (takeEdit() says which) */
  | { type: 'edit' }
  | { type: 'timeout' }
  | { type: 'cancelled' }

export interface WaitOptions<E> {
  /** the pause this wait belongs to: answers meant for an earlier pause are ignored */
  id: string
  /** the answers this pause takes */
  accept: readonly RehearsalAnswer[]
  /** looked at several times a second: an event ends the wait; `active` (the person is doing something) starts the time again */
  poll?: () => Promise<{ event?: E; active?: boolean }>
  /** told every time the deadline moves */
  onDeadline?: (deadline: number) => void
  /** the pause takes a click on a picture of the page (place()), as its event */
  places?: boolean
  /** the pause takes typed words (say()) */
  says?: boolean
  /** asking to change a step ends this pause (requestEdit()) */
  editable?: boolean
  /** a step that did not work: waits for `problemMs` (when the app sets one) instead of the usual time */
  problem?: boolean
}

export class Pauser {
  private current: {
    id: string
    accept: readonly RehearsalAnswer[]
    resolve: (a: RehearsalAnswer) => void
    place?: (at: { fx: number; fy: number }) => void
    say?: (text: string) => void
    edit?: () => void
    touch: () => void
    extend: () => void
  } | null = null
  /** the step the person asked to change, until it is taken */
  private wanted: string | null = null

  constructor(
    private readonly o: { timeoutMs?: number | (() => number); /** how long a step that did not work waits (0 = skip it at once); absent = the usual time */ problemMs?: () => number | undefined; pollMs?: number; signal?: AbortSignal } = {}
  ) {}

  /** how long a step that did not work waits, when that differs from the usual time */
  get problemMs(): number | undefined {
    return this.o.problemMs?.()
  }

  get timeoutMs(): number {
    const t = this.o.timeoutMs
    return (typeof t === 'function' ? t() : t) ?? REHEARSAL_TIMEOUT_MS
  }

  /** the wait may have become longer (an AI agent arrived): give the open pause the longer time */
  extend(): void {
    this.current?.extend()
  }

  /** the person's choice; false = there is no such pause (any more), or it does not take that answer */
  answer(id: string, answer: RehearsalAnswer): boolean {
    const c = this.current
    if (!c || c.id !== id || !c.accept.includes(answer)) return false
    this.current = null
    c.resolve(answer)
    return true
  }

  /** the person clicked on the picture of the page (0..1 across and down); false = no pause takes a place now */
  place(id: string, at: { fx: number; fy: number }): boolean {
    const c = this.current
    if (!c || c.id !== id || !c.place) return false
    this.current = null
    c.place(at)
    return true
  }

  /** the person's typed words; false = no pause takes them now */
  say(id: string, text: string): boolean {
    const c = this.current
    if (!c || c.id !== id || !c.say || !text.trim()) return false
    this.current = null
    c.say(text.trim())
    return true
  }

  /** the person is busy typing: the time starts again */
  touch(id: string): boolean {
    const c = this.current
    if (!c || c.id !== id) return false
    c.touch()
    return true
  }

  /** the person wants to change a step: noted until the run reaches a safe spot (at once, when it is paused) */
  requestEdit(stepId: string): void {
    this.wanted = stepId
    const c = this.current
    if (c?.edit) {
      this.current = null
      c.edit()
    }
  }

  /** the step asked about, once */
  takeEdit(): string | null {
    const w = this.wanted
    this.wanted = null
    return w
  }

  wait<E = never>(w: WaitOptions<E>): Promise<Waited<E>> {
    return new Promise((resolve) => {
      const signal = this.o.signal
      if (signal?.aborted) return resolve({ type: 'cancelled' })
      let over = false
      let deadline = 0
      let timer: ReturnType<typeof setTimeout> | undefined
      let poller: ReturnType<typeof setTimeout> | undefined
      const finish = (r: Waited<E>) => {
        if (over) return
        over = true
        clearTimeout(timer)
        clearTimeout(poller)
        signal?.removeEventListener('abort', onAbort)
        if (this.current?.id === w.id) this.current = null
        resolve(r)
      }
      const onAbort = () => finish({ type: 'cancelled' })
      const arm = () => {
        clearTimeout(timer)
        const ms = (w.problem ? this.problemMs : undefined) ?? this.timeoutMs
        deadline = Date.now() + ms
        timer = setTimeout(() => finish({ type: 'timeout' }), ms)
        w.onDeadline?.(deadline)
      }
      const look = async () => {
        const r = await w.poll!().catch((): { event?: E; active?: boolean } => ({}))
        if (over) return
        if (r.event !== undefined) return finish({ type: 'event', value: r.event })
        // the deadline is moved at most once a second, so the countdown on screen does not flicker
        if (r.active && deadline - Date.now() < this.timeoutMs - 1000) arm()
        poller = setTimeout(() => void look(), this.o.pollMs ?? 250)
      }
      signal?.addEventListener('abort', onAbort)
      this.current = {
        id: w.id,
        accept: w.accept,
        resolve: (answer) => finish({ type: 'answer', answer }),
        touch: () => {
          if (deadline - Date.now() < this.timeoutMs - 1000) arm()
        },
        // only ever longer: the time already waited is not taken back
        extend: () => {
          if (deadline - Date.now() < this.timeoutMs - 1000) arm()
        },
        ...(w.places ? { place: (at: { fx: number; fy: number }) => finish({ type: 'event', value: at as E }) } : {}),
        ...(w.says ? { say: (text: string) => finish({ type: 'said', text }) } : {}),
        ...(w.editable ? { edit: () => finish({ type: 'edit' }) } : {})
      }
      arm()
      // asked for just before this pause began
      if (w.editable && this.wanted !== null) return finish({ type: 'edit' })
      if (w.poll) poller = setTimeout(() => void look(), this.o.pollMs ?? 250)
    })
  }
}
