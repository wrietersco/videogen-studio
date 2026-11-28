import { REHEARSAL_TIMEOUT_MS, type RehearsalAnswer } from '../../../shared/rehearsal'

/**
 * One pause at a time: waits for the person's answer, for something they do in the browser, or for the time to run out.
 * It never throws on a timeout: the caller skips the step and carries on.
 */

export type Waited<E> = { type: 'answer'; answer: RehearsalAnswer } | { type: 'event'; value: E } | { type: 'timeout' } | { type: 'cancelled' }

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
}

export class Pauser {
  private current: { id: string; accept: readonly RehearsalAnswer[]; resolve: (a: RehearsalAnswer) => void; place?: (at: { fx: number; fy: number }) => void } | null = null

  constructor(
    private readonly o: { timeoutMs?: number; pollMs?: number; signal?: AbortSignal } = {}
  ) {}

  get timeoutMs(): number {
    return this.o.timeoutMs ?? REHEARSAL_TIMEOUT_MS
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
        deadline = Date.now() + this.timeoutMs
        timer = setTimeout(() => finish({ type: 'timeout' }), this.timeoutMs)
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
      this.current = { id: w.id, accept: w.accept, resolve: (answer) => finish({ type: 'answer', answer }), ...(w.places ? { place: (at: { fx: number; fy: number }) => finish({ type: 'event', value: at as E }) } : {}) }
      arm()
      if (w.poll) poller = setTimeout(() => void look(), this.o.pollMs ?? 250)
    })
  }
}
