import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canMove, moveStep, rollUp, REHEARSAL_TIMEOUT_MS, type RehearsalBoard, type RehearsalPause } from '../src/shared/rehearsal'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { boardFor, judge, rehearseScript, type RehearsalDeps } from '../src/main/appRecon/rehearsal/runner'
import { realWorldEffect } from '../src/main/appRecon/rehearsal/effects'
import { carriesValue, namedValue } from '../src/main/appRecon/rehearsal/value'
import type { LivePage, Picked } from '../src/main/appRecon/rehearsal/live'
import type { ItemResult, ScriptInput, ScriptOutcome } from '../src/main/appRecon/script'
import { parseStepScript } from '../src/main/appRecon/stepScript'

const script = () => parseStepScript('1. click "Reports"\n2. click "OK"\n3. click "Export"')!

describe('a step status', () => {
  it('only moves the ways a step can go', () => {
    expect(canMove('pending', 'running')).toBe(true)
    expect(canMove('running', 'failed')).toBe(true)
    expect(canMove('failed', 'running')).toBe(true)
    expect(canMove('unsure', 'done')).toBe(true)
    expect(canMove('failed', 'skipped')).toBe(true)
    expect(canMove('pending', 'done')).toBe(false)
    expect(canMove('done', 'running')).toBe(false)
    expect(canMove('skipped', 'running')).toBe(false)
  })
  it('of a step comes from its sub-steps', () => {
    const of = (...s: Array<Parameters<typeof canMove>[0]>) => rollUp(s.map((status) => ({ status })))
    expect(of('pending', 'pending')).toBe('pending')
    expect(of('done', 'pending')).toBe('running')
    expect(of('done', 'running')).toBe('running')
    expect(of('done', 'done')).toBe('done')
    expect(of('done', 'unsure')).toBe('unsure')
    expect(of('unsure', 'skipped')).toBe('skipped')
    expect(of('skipped', 'failed')).toBe('failed')
  })
  it('is moved on a new board, and a wrong move is refused', () => {
    const board = boardFor(script().items)
    const at = { stepId: 's1', partId: 's1.1' }
    const running = moveStep(board, at, 'running')
    expect(running.steps[0].status).toBe('running')
    expect(board.steps[0].status).toBe('pending')
    const done = moveStep(running, at, 'done', 'clicked "Reports"')
    expect(done.steps[0]).toMatchObject({ status: 'done', parts: [{ did: 'clicked "Reports"' }] })
    expect(() => moveStep(done, at, 'running')).toThrow(/cannot go from done to running/)
    expect(() => moveStep(done, { stepId: 's9' }, 'running')).toThrow(/no rehearsal step/)
  })
  it('starts with the person’s own words and one sub-step per action', () => {
    const board = boardFor(parseStepScript('1. click "Menu" then click "Red"\n2. click "OK"')!.items)
    expect(board.steps.map((s) => s.parts.length)).toEqual([2, 1])
    expect(board.steps[0].asked).toContain('Menu')
    expect(board.steps[0].parts[1].asked).toBe('Click "Red"')
  })
})

describe('waiting for the person', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('gives up after 90 seconds', async () => {
    expect(REHEARSAL_TIMEOUT_MS).toBe(90_000)
    const p = new Pauser()
    let got: unknown
    void p.wait({ id: 'a', accept: ['skip'] }).then((r) => (got = r))
    await vi.advanceTimersByTimeAsync(89_999)
    expect(got).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toEqual({ type: 'timeout' })
    expect(p.answer('a', 'skip')).toBe(false)
  })
  it('takes only the answers of the pause that is open', async () => {
    const p = new Pauser()
    const wait = p.wait({ id: 'b', accept: ['point', 'skip'] })
    expect(p.answer('a', 'skip')).toBe(false)
    expect(p.answer('b', 'continue')).toBe(false)
    expect(p.answer('b', 'point')).toBe(true)
    expect(await wait).toEqual({ type: 'answer', answer: 'point' })
  })
  it('starts the time again while the person is busy in the browser', async () => {
    const p = new Pauser()
    let busy = true
    let got: unknown
    void p.wait({ id: 'c', accept: ['continue'], poll: async () => ({ active: busy }) }).then((r) => (got = r))
    await vi.advanceTimersByTimeAsync(200_000)
    expect(got).toBeUndefined()
    busy = false
    await vi.advanceTimersByTimeAsync(91_500)
    expect(got).toEqual({ type: 'timeout' })
  })
  it('ends when the run is stopped', async () => {
    const abort = new AbortController()
    const wait = new Pauser({ signal: abort.signal }).wait({ id: 'd', accept: ['skip'] })
    abort.abort()
    expect(await wait).toEqual({ type: 'cancelled' })
  })
})

describe('actions with a real effect', () => {
  it('are noticed', () => {
    for (const label of ['Place order', 'Place demo order', 'Pay now', 'Send message', 'Delete', 'Submit', 'Confirm booking', 'Buy now', 'Remove item']) expect(realWorldEffect(label), label).toBeTruthy()
  })
  it('do not include ordinary controls', () => {
    for (const label of ['Add to cart', 'Reports', 'Book now', 'Search', 'Sign in', 'Blog posts', 'Sender', 'Payment history', 'Checkout']) expect(realWorldEffect(label), label).toBeNull()
  })
})

describe('a value a step names', () => {
  it('has to be on the control used, or on what it shows', () => {
    expect(carriesValue('L', ['Size'])).toBe(false)
    expect(carriesValue('L', ['M Size'])).toBe(false)
    expect(carriesValue('L', ['L Size'])).toBe(true)
    expect(carriesValue('Red', ['Colour: Black'])).toBe(false)
    expect(carriesValue('Trail Shell Jacket', ['City Rain Jacket £99'])).toBe(false)
  })
  it('is recognised in the forms pages write it', () => {
    for (const [value, text] of [['Red', 'red'], ['mens cut', 'Men’s cut £20'], ['log in', 'Login'], ['Trail Shell Jacket', 'Trail Shell Jacket Jackets · £129'], ['API reference', '▸ API reference'], ['Remove', 'Remove Trail Shell Jacket'], ['the blue one', 'Blue'], ['Reports button', 'Report'], ['size L', 'L'], ['×', '']]) expect(carriesValue(value, [text]), value).toBe(true)
  })
  it('is only asked of actions that name what to press or choose', () => {
    const atom = (line: string) => parseStepScript(`1. ${line}\n2. click "OK"`)!.items[0].atoms[0]
    expect(namedValue(atom('choose size `L`'))).toBe('L')
    expect(namedValue(atom('type "x" in the search box'))).toBeNull()
    expect(namedValue(atom('scroll down'))).toBeNull()
  })
})

// ---------------------------------------------------------------- the run, with a stand-in for the browser

const PICK: Picked = { selector: '#yes', label: 'Yes', x: 10, y: 10, fx: 0.5, fy: 0.5 }

function stage(o: { fails?: string[]; unchanged?: string[]; pick?: boolean; control?: (asked: string) => string | undefined; answers?: (p: RehearsalPause) => 'point' | 'doit' | 'continue' | 'skip' | 'approve' | null } = {}) {
  const performed: string[] = []
  const pauses: RehearsalPause[] = []
  const boards: RehearsalBoard[] = []
  const pauser = new Pauser()
  const asked = new Set<string>()
  const live: LivePage = {
    closed: () => false,
    ring: async () => undefined,
    banner: async () => undefined,
    front: async () => undefined,
    // the control used carries the words the step named, unless a test says it was something else
    describe: async () => o.control?.(performed.at(-1)!) ?? performed.at(-1) ?? '',
    watch: async (pick) => ({ active: false, ...(pick && o.pick ? { picked: PICK } : {}) }),
    stopWatching: async () => undefined
  }
  const perform = async (inp: ScriptInput): Promise<ScriptOutcome> => {
    const item = inp.script.items[0]
    const atom = item.atoms[0] as { action: string; label: string }
    performed.push(atom.label)
    const vetoed = !(await inp.aim!({ selector: '#x', label: atom.label, press: true }))
    const failed = vetoed || !!o.fails?.includes(atom.label)
    if (!failed) inp.log(`    clicked "${atom.label}"`)
    const skipped = failed ? [{ what: `clicking "${atom.label}"`, why: vetoed ? 'you chose not to do it' : 'no control called that was found' }] : []
    const result: ItemResult = {
      item, steps: failed ? [] : [{ kind: 'click', selector: '#x', label: atom.label }], areaText: '', picks: [], skipped, seen: [],
      parts: [{ done: !failed, verified: !failed, changed: !failed }], status: failed ? 'not-done' : 'done', ...(o.unchanged?.includes(atom.label) ? { unchanged: true } : {})
    }
    return { results: [result], actions: failed ? 0 : 1, skipped: [] }
  }
  const deps: RehearsalDeps = {
    live,
    pauser,
    perform,
    fix: async () => ({ steps: [{ kind: 'click', selector: '#yes', label: 'Yes' }], did: 'Clicked "Yes"', changed: true }),
    board: (b) => boards.push(b),
    pause: (p) => {
      if (!p) return
      pauses.push(p)
      if (asked.has(p.id)) return
      asked.add(p.id)
      const a = o.answers?.(p)
      if (a) queueMicrotask(() => pauser.answer(p.id, a))
    }
  }
  const run = (s = script(), fix = deps.fix) => rehearseScript({ page: {} as never, gate: {} as never, script: s, log: () => undefined }, { ...deps, fix })
  return { run, performed, pauses, boards }
}

describe('a rehearsal', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const finish = async <T>(p: Promise<T>, ms = 400_000): Promise<T> => {
    await vi.advanceTimersByTimeAsync(ms)
    return p
  }

  it('does every step in order without asking when all work', async () => {
    const s = stage()
    const out = await finish(s.run())
    expect(s.performed).toEqual(['Reports', 'OK', 'Export'])
    expect(s.pauses).toEqual([])
    expect(out.board.finished).toBe(true)
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'done', 'done'])
    expect(out.outcome.stats).toMatchObject({ total: 3, done: 3 })
  })

  it('skips a step nobody answers about after 90 seconds, notes it, and carries on', async () => {
    const s = stage({ fails: ['OK'] })
    const p = s.run()
    await vi.advanceTimersByTimeAsync(89_000)
    expect(s.performed).toEqual(['Reports', 'OK'])
    expect(s.boards.at(-1)!.steps[1].status).toBe('failed')
    const out = await finish(p, 1_500)
    expect(s.performed).toEqual(['Reports', 'OK', 'Export'])
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'done'])
    expect(out.board.report.join(' ')).toMatch(/Step 2 .*skipped.*Nobody answered within 90 seconds/)
    expect(out.outcome.failure).toBeUndefined()
    expect(out.outcome.skipped).toMatchObject([{ n: 2 }])
    expect(out.outcome.stats).toMatchObject({ total: 3, done: 2, notDone: 1 })
  })

  it('fixes a broken step where the person points, and keeps the fix', async () => {
    const s = stage({ fails: ['OK'], pick: true, answers: (p) => (p.mode === 'asking' ? 'point' : null) })
    const out = await finish(s.run())
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'done', 'done'])
    expect(out.board.steps[1].parts[0].did).toMatch(/Clicked "Yes" \(you pointed at it\)/)
    expect(out.fixes).toMatchObject([{ step: 2, how: 'point', picks: [PICK], steps: [{ selector: '#yes' }] }])
    expect(out.outcome.results[1]).toMatchObject({ status: 'done', steps: [{ selector: '#yes' }] })
  })

  it('asks again when the person says no to what was pointed at', async () => {
    let n = 0
    const s = stage({ fails: ['OK'], pick: true, answers: (p) => (p.mode !== 'asking' ? null : ++n === 1 ? 'point' : 'skip') })
    const declined = await finish(s.run(script(), async () => ({ steps: [], did: 'You chose not to press "Delete"', changed: false, failed: 'You chose not to press "Delete"', declined: true })))
    expect(n).toBe(2)
    expect(declined.board.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'done'])
  })

  it('goes on after the person does the step themselves', async () => {
    const s = stage({ fails: ['OK'], answers: (p) => (p.mode === 'asking' ? 'doit' : 'continue') })
    const out = await finish(s.run())
    expect(out.board.steps[1]).toMatchObject({ status: 'done', parts: [{ did: 'You did this yourself' }] })
    expect(out.fixes).toMatchObject([{ how: 'manual' }])
  })

  it('skips at once when asked to', async () => {
    const s = stage({ fails: ['OK'], answers: () => 'skip' })
    const out = await finish(s.run(), 10)
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'done'])
  })

  it('also gives up when Point was chosen and nothing was pointed at', async () => {
    const s = stage({ fails: ['OK'], answers: (p) => (p.mode === 'asking' ? 'point' : null) })
    const out = await finish(s.run())
    expect(out.board.steps[1].status).toBe('skipped')
    expect(s.performed.at(-1)).toBe('Export')
  })

  it('pauses on a click that changed nothing, and leaves it as unsure when nobody answers', async () => {
    const s = stage({ unchanged: ['OK'] })
    const out = await finish(s.run())
    expect(s.pauses[0]).toMatchObject({ kind: 'problem', status: 'unsure', stepId: 's2' })
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'unsure', 'done'])
  })

  it('does not call it done when the control used does not carry the value named, and Point puts it right', async () => {
    const steps = () => parseStepScript('1. choose size `L`\n2. click "Reports"')!
    const control = (asked: string) => (asked === 'L' ? 'Size' : asked)
    const ignored = stage({ control })
    const left = await finish(ignored.run(steps()))
    expect(ignored.pauses[0]).toMatchObject({ kind: 'problem', status: 'unsure', stepId: 's1' })
    expect(ignored.pauses[0].message).toContain('you asked for "L", but what I used was "Size"')
    expect(left.board.steps.map((x) => x.status)).toEqual(['unsure', 'done'])
    const fixed = await finish(stage({ control, pick: true, answers: (p) => (p.mode === 'asking' ? 'point' : null) }).run(steps()))
    expect(fixed.board.steps.map((x) => x.status)).toEqual(['done', 'done'])
    expect(fixed.fixes).toMatchObject([{ step: 1, how: 'point' }])
  })

  it('asks before a press with a real effect, and does not do it without a yes', async () => {
    const s = stage()
    const out = await finish(s.run(parseStepScript('1. click "Place order"\n2. click "Reports"')!))
    expect(s.pauses[0]).toMatchObject({ kind: 'confirm' })
    expect(out.board.steps.map((x) => x.status)).toEqual(['skipped', 'done'])
    // one question only: a "no" is not followed by another try
    expect(new Set(s.pauses.map((p) => p.id)).size).toBe(1)
  })

  it('does it after a yes', async () => {
    const s = stage({ answers: () => 'approve' })
    const out = await finish(s.run(parseStepScript('1. click "Place order"\n2. click "Reports"')!), 10)
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'done'])
  })
})

describe('judging one action', () => {
  it('reads a failure to open an address as failed', () => {
    expect(judge({ results: [], failure: 'Step 1 ("open x") could not be done, so no video was made: x would not open. The page it was on: y. Check it.' }, undefined)).toEqual({ status: 'failed', why: 'x would not open.' })
  })
})
