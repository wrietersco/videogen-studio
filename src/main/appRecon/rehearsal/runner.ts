import type { Atom, Step } from '@shared/appRecon'
import { moveStep, rollUp, type PauseMode, type RehearsalAnswer, type RehearsalBoard, type RehearsalPart, type RehearsalPause, type RehearsalStep, type StepStatus } from '../../../shared/rehearsal'
import { scrubText } from '../detect'
import { performScript, scriptStats, type Aim, type ItemResult, type ScriptInput, type ScriptOutcome } from '../script'
import { scriptFromActions, type ScriptItem } from '../stepScript'
import { realWorldEffect } from './effects'
import { performPointed, picksNeeded, type Fixed } from './fix'
import type { LivePage, ManualAct, Picked } from './live'
import { hintAtoms, isPointable } from './hint'
import { attachLocators, type Captured } from './locator'
import { byHand, manualSteps } from './manual'
import type { Pauser, Waited } from './pauser'
import { carriesValue, namedValue } from './value'

/**
 * The rehearsal: the person's steps, one action at a time, for real, in a browser they can see. Each action is carried
 * out by the same engine that records (performScript). When one does not work, or we cannot tell that it did, the run
 * waits on that spot for the person: point at the right thing, do it themselves, or skip it. No answer means skip.
 * The run is never stopped by a step.
 */

export interface RehearsalHooks {
  board: (board: RehearsalBoard) => void
  pause: (pause: RehearsalPause | null) => void
  pauser: Pauser
  /** the browser window starts off the screen and comes up when the person is needed (they did not ask to watch) */
  hidden?: boolean
}

/** a step the person fixed: what Phase 2 will replay */
export interface RehearsalFix {
  step: number
  asked: string
  how: 'point' | 'manual' | 'say'
  picks: Picked[]
  steps: ItemResult['steps']
}

export interface RehearsalDeps extends RehearsalHooks {
  live: LivePage
  /** replaceable for tests */
  perform?: typeof performScript
  fix?: typeof performPointed
  secrets?: string[]
  /** told about each control just before it is used, so the saved path can name it exactly (locator.ts) */
  remember?: (selector: string) => Promise<void>
  /** "Say": the control the person's hint means, for this action (null: none was found) */
  locate?: (atom: Atom | undefined, hint: string, asked: string) => Promise<Picked | null>
  /** changing a step that already ran (absent: steps cannot be changed) */
  rewind?: Rewind
  /** "Open in rehearsal": an earlier check of these steps is repeated up to one of them, which waits for the person */
  resume?: Resume
  /** looks at the page after a step that says what it must leave there: null = as expected, else what was wrong */
  expect?: (e: { text?: string; url?: string }) => Promise<string | null>
  /** requests a "look only" check stopped, in words ('' = none): added to a problem's message so the cause is not a mystery */
  blockedNote?: () => string
}

/** an earlier check to start from */
export interface Resume {
  /** what each step turned into, in the script's order (its saved actions name the exact controls) */
  results: ItemResult[][]
  /** how its steps went */
  board: RehearsalBoard
  /** the step to stop at */
  stepId: string
}

/** what is needed to go back to an earlier step without deciding anything again */
export interface Rewind {
  /** the app as it was before the first step */
  restart(): Promise<boolean>
  /** one saved action done again, from what was written down (no model is asked); false: it does not fit any more */
  replay(step: Step): Promise<boolean>
  /** the controls written down so far, to attach to the saved actions, and to forget the ones of steps done again */
  captured(): Captured[]
  forget(keep: number): void
}

export type RehearseInput = Pick<ScriptInput, 'page' | 'gate' | 'script' | 'log' | 'signal' | 'vision' | 'planGoal'>

export interface RehearsalResult {
  outcome: ScriptOutcome
  board: RehearsalBoard
  fixes: RehearsalFix[]
  /** what each step turned into, with its saved actions, so a later rehearsal can start from here (absent: stopped) */
  path?: ItemResult[][]
}

/** what one action of a step turned out to be */
interface Verdict {
  status: 'done' | 'unsure' | 'failed'
  why: string
}

const CLICKS = new Set<Atom['action']>(['click', 'dblclick', 'select', 'key', 'drag'])

/** performed and verified, performed but nothing shows for it, or not done */
export function judge(out: Pick<ScriptOutcome, 'results' | 'failure'>, atom: Atom | undefined): Verdict {
  if (out.failure) return { status: 'failed', why: out.failure.replace(/^Step .*? could not be done, so no video was made: /s, '').replace(/ The page it was on:.*$/s, '') }
  const r = out.results[0]
  if (!r) return { status: 'failed', why: 'nothing was done' }
  if (r.skipped.length) {
    const why = r.skipped.map((s) => s.why).join('; ')
    return { status: r.skipped.every((s) => /^it was tried/.test(s.why)) ? 'unsure' : 'failed', why }
  }
  const clicking = !!atom && (CLICKS.has(atom.action) || (atom.action === 'pick' && atom.verb !== 'hover'))
  if (r.unchanged && clicking) return { status: 'unsure', why: 'I did it, but nothing on the screen changed' }
  return { status: 'done', why: '' }
}

/** one action in plain words */
export function actionWords(a: Atom): string {
  switch (a.action) {
    case 'open': return `Open ${a.url}`
    case 'click': return `Click "${a.label}"`
    case 'dblclick': return `Double-click "${a.label}"`
    case 'select': return `Choose "${a.option}" in "${a.label}"`
    case 'type': return `Type "${a.text}" into "${a.label}"`
    case 'scroll': return `Scroll ${a.dir}`
    case 'scrollto': return `Scroll to "${a.label}"`
    case 'hover': return `Point at "${a.label}"`
    case 'mark': return `${a.verb === 'hover' ? 'Point at' : 'Click'} the ${a.colours.join(', ')} ${a.noun} on the chart`.replace(/\s+/g, ' ')
    case 'pick': return `Pick ${a.label}`
    case 'key': return `Press ${a.label.replace(/^press\s+/i, '')}`
    case 'drag': return `Drag "${a.from}"${a.to ? ` to "${a.to}"` : ''}`
    case 'slider': return `Move the "${a.label}" slider`
    case 'date': return `Choose the date "${a.phrase}"`
    case 'scrollUntil': return `Scroll until "${a.text}" shows`
    case 'whenever': return `Whenever ${a.condition}: ${a.then}`
    default: return 'Do this step'
  }
}

const numberOf = (item: ScriptItem): number => item.written ?? item.n
const UNPLACED = 'I am not sure what this means yet: I will try it on the page'
const ONLY_SAYS = (item: ScriptItem): boolean => !item.atoms.length && !item.goal && (!!item.narration || !!item.explain) && !item.unread.length

export function boardFor(items: ScriptItem[]): RehearsalBoard {
  const steps = items.map((item, i): RehearsalStep => {
    const id = `s${i + 1}`
    const part = (k: number, asked: string): RehearsalPart => ({ id: `${id}.${k + 1}`, asked, status: 'pending', did: '' })
    const asks = item.login ? ['Sign in'] : [...item.atoms.map(actionWords), ...item.unread]
    const parts = (asks.length ? asks : [item.goal ?? item.said]).map((a, k) => part(k, a))
    // what the brief reader could not place starts as "not sure": it is tried on the page, and asked about if that fails
    const tried = item.tried ? { tried: item.tried } : {}
    if (item.unplaced) return { id, n: numberOf(item), asked: item.said, status: 'unsure', did: UNPLACED, parts: parts.map((p) => ({ ...p, status: 'unsure' as const, did: UNPLACED })), ...tried, untried: true }
    return { id, n: numberOf(item), asked: item.said, status: 'pending', did: '', parts, ...tried }
  })
  return { steps, finished: false, report: [] }
}

class Cancelled extends Error {}

/** the person changed step `index`: go back to it */
class GoBack extends Error {
  constructor(
    readonly index: number,
    readonly item: ScriptItem,
    /** do it on what the person points at, not what the engine would choose */
    readonly point: boolean
  ) {
    super('go back')
  }
}

/** the step the person's new words say, keeping its number (words nothing is understood in pause like any other step) */
export function editedItem(old: ScriptItem, text: string): ScriptItem {
  const said = text.replace(/\s+/g, ' ').trim()
  const made = scriptFromActions([said])?.items[0]
  const item: ScriptItem = made ? { ...made, said } : { n: old.n, said, login: false, atoms: [], notes: [], unread: [said] }
  return { ...item, n: old.n, ...(old.written !== undefined ? { written: old.written } : { written: undefined }), ...(old.tried ? { tried: old.tried } : {}) }
}

export async function rehearseScript(inp: RehearseInput, deps: RehearsalDeps): Promise<RehearsalResult> {
  const perform = deps.perform ?? performScript
  const fixer = deps.fix ?? performPointed
  const { live, pauser } = deps
  const clean = (t: string) => scrubText(t.replace(/\s+/g, ' ').trim(), { values: deps.secrets ?? [] }).slice(0, 260)
  // (a copy: a step the person changes replaces the one in the script too, once they have)
  const items = inp.script.items
  let board = boardFor(items)
  const results: ItemResult[] = []
  const skippedAll: ScriptOutcome['skipped'] = []
  const fixes: RehearsalFix[] = []
  let actions = 0
  let last: string | undefined
  let pauses = 0
  /** the part being worked on, and what the person answered about its effect */
  let here: { stepId: string; partId: string; goal?: boolean; approved: Set<string>; declined: string | null } = { stepId: '', partId: '', approved: new Set(), declined: null }

  /** how far everything had got when each step began, so a changed step can be started from again */
  const marks: Array<{ results: number; skipped: number; fixes: number; report: number; captured: number; last?: string }> = []
  /** a step that has run (or is running) can be changed; signing in is the engine's own */
  const show = () => deps.board(deps.rewind ? { ...board, steps: board.steps.map((s, i) => ({ ...s, editable: !board.finished && !!marks[i] && !items[i]?.login })) } : board)
  const move = (stepId: string, partId: string, to: StepStatus, did?: string) => {
    board = moveStep(board, { stepId, partId }, to, did === undefined ? undefined : clean(did))
    show()
  }
  const report = (line: string) => {
    board = { ...board, report: [...board.report, clean(line)] }
  }
  const stopped = () => {
    if (inp.signal?.aborted) throw new Cancelled()
  }

  /** asks before an action with a real effect; no answer is a no */
  const confirm = async (label: string, word: string): Promise<boolean> => {
    const id = `pause-${++pauses}`
    const pause: RehearsalPause = { id, kind: 'confirm', mode: 'asking', stepId: here.stepId, partId: here.partId, status: 'running', deadline: 0, message: `I am about to press "${clean(label)}". This looks like it really does something ("${word}"). Should I do it?` }
    await live.banner(`Waiting for your OK in VideoGen Studio before pressing "${clean(label)}"`)
    const got = await pauser.wait({ id, accept: ['approve', 'skip'], onDeadline: (deadline) => deps.pause({ ...pause, deadline }) })
    deps.pause(null)
    await live.banner(null)
    if (got.type === 'cancelled') throw new Cancelled()
    return got.type === 'answer' && got.answer === 'approve'
  }

  /** the control last used for the action in hand: what it was called, and the words on it just before */
  let used: { selector: string; name: string; words: string } | null = null
  const note = async (t: Parameters<Aim>[0]) => {
    if (!t.selector) return
    used = { selector: t.selector, name: t.label, words: await live.describe(t.selector) }
    await deps.remember?.(t.selector).catch(() => undefined)
  }

  const aim: Aim = async (t) => {
    // a "no" holds for the rest of this action (so no other control is pressed in its place); in a goal, for that control
    if (here.declined !== null && (!here.goal || here.declined === t.label)) return false
    await live.ring(t)
    const word = t.press ? realWorldEffect(t.label) : null
    if (!word || here.approved.has(t.label)) {
      await note(t)
      return true
    }
    if (!(await confirm(t.label, word))) {
      here.declined = t.label
      return false
    }
    here.approved.add(t.label)
    // the ring again, now that it is going to happen
    await live.ring(t)
    await note(t)
    return true
  }

  /** a step that names a value is not done when neither the control used nor what it shows afterwards carries it */
  const checkValue = async (atom: Atom, r: ItemResult | undefined): Promise<Verdict | null> => {
    const value = namedValue(atom)
    if (value === null || !used) return null
    const after = await live.describe(used.selector)
    // (a drop-down's chosen entry is what the engine read from the list)
    if (carriesValue(value, [used.words, after, ...(r?.picks.map((p) => p.option) ?? [])])) return null
    const instead = used.words || used.name
    return { status: 'unsure', why: `you asked for "${value}", but what I used was "${clean(instead).slice(0, 80)}"` }
  }

  const logged: string[] = []
  const log = (m: string) => {
    logged.push(m.trim())
    inp.log(m)
  }
  /** the engine's own words for what it just did */
  const didWords = (): string => logged.filter((l) => !/^(?:after "|step \d|SKIPPED|part of the step|nothing changed|still nothing)/i.test(l)).slice(-2).join('; ')

  /**
   * The person asked to change a step: asks for the new words. Throws GoBack when they give them (or want to point at the
   * thing instead); returns when they leave it as it was, or nobody answers.
   */
  const askEdit = async (): Promise<void> => {
    const stepId = pauser.takeEdit()
    const index = board.steps.findIndex((s) => s.id === stepId)
    if (!deps.rewind || index < 0 || !marks[index] || items[index].login) return
    const id = `pause-${++pauses}`
    const pause: RehearsalPause = { id, kind: 'edit', mode: 'asking', stepId: board.steps[index].id, status: 'running', deadline: 0, text: items[index].said, message: 'Change the words of this step, or point at a different thing. The steps before it are repeated as they worked; this one and the ones after it are done again.' }
    await live.banner('Waiting for your change in VideoGen Studio')
    await live.front()
    const got = await pauser.wait({ id, accept: ['point', 'skip'], says: true, onDeadline: (deadline) => deps.pause({ ...pause, deadline }) })
    deps.pause(null)
    await live.banner(null)
    if (got.type === 'cancelled') throw new Cancelled()
    if (got.type === 'said') throw new GoBack(index, editedItem(items[index], got.text), false)
    if (got.type === 'answer' && got.answer === 'point') throw new GoBack(index, items[index], true)
  }

  interface Settled {
    how: 'point' | 'manual' | 'say' | 'skip' | 'keep'
    fixed?: Fixed
    /** what was pointed at for the fix */
    picks?: Picked[]
  }

  /**
   * Waits on a step that did not work (or that we are unsure of) until the person settles it, or the time runs out.
   * Skipping an unsure step keeps what was done ("looks fine, carry on").
   */
  const hold = async (item: ScriptItem, atom: Atom | undefined, first: Verdict, did: string, start: PauseMode = 'asking'): Promise<Settled> => {
    const { stepId, partId } = here
    let verdict = first
    let tried: Fixed | undefined
    let triedOn: Picked[] = []
    let mode: PauseMode = start
    const picks: Picked[] = []
    /** what the person did by hand while "I'll do it" was on */
    const acts: ManualAct[] = []
    move(stepId, partId, verdict.status === 'done' ? 'unsure' : verdict.status, did || verdict.why)
    const leave = async (r: Settled) => {
      deps.pause(null)
      await live.stopWatching()
      await live.banner(null)
      return r
    }
    const giveUp = async (timedOut: boolean): Promise<Settled> => {
      // nobody is there: the rest of this step is not asked about
      if (timedOut) nobodyFor = stepId
      const unanswered = timedOut ? (pauser.problemMs === 0 ? ' It was left out at once (onUnmatched: skip).' : ` Nobody answered within ${Math.round(pauser.timeoutMs / 1000)} seconds.`) : ''
      if (verdict.status === 'unsure') {
        report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}"): not sure it worked (${verdict.why}), and it was left as it is.${unanswered}`)
        return leave({ how: 'keep', ...(tried ? { fixed: tried, picks: triedOn } : {}) })
      }
      move(stepId, partId, 'skipped', `Skipped: ${verdict.why}.${unanswered}`)
      report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}") was skipped: ${verdict.why}.${unanswered}`)
      return leave({ how: 'skip' })
    }
    for (;;) {
      stopped()
      if (live.closed()) return giveUp(false)
      const id = `pause-${++pauses}`
      const second = atom?.action === 'drag' && picks.length === 1
      const message =
        mode === 'pointing'
          ? `${second ? 'Now click, in the browser window, the place to drop it.' : atom?.action === 'drag' ? 'Click, in the browser window, the thing to drag.' : 'In the browser window, click the thing this step means. I will do the step on it.'} If a pop-up is in the way, press “I’ll do it”, close it, then press Point.`
          : mode === 'doing'
            ? 'Do this step yourself in the browser window, then press Continue.'
            : (verdict.status === 'unsure' ? `I am not sure this worked: ${clean(verdict.why)}.` : `I could not do this: ${clean(verdict.why)}.`) + (deps.blockedNote?.() ? ` ${deps.blockedNote()}` : '')
      const pause: RehearsalPause = { id, kind: 'problem', mode, stepId, partId, status: verdict.status === 'unsure' ? 'unsure' : 'failed', message, deadline: 0 }
      await live.banner(mode === 'pointing' ? (second ? 'Click where to drop it' : 'Click the thing you meant') : mode === 'doing' ? 'Do the step yourself, then press Continue in VideoGen Studio' : 'Paused: choose what to do in VideoGen Studio')
      if (mode === 'asking') await live.front()
      const accept: RehearsalAnswer[] = mode === 'asking' ? ['point', 'doit', 'skip'] : mode === 'pointing' ? ['doit', 'skip'] : ['continue', 'point', 'skip']
      const got: Waited<Picked> = await pauser.wait<Picked>({
        id,
        problem: true,
        accept,
        says: mode === 'asking' && !!deps.locate,
        editable: !!deps.rewind,
        onDeadline: (deadline) => deps.pause({ ...pause, deadline }),
        poll:
          mode === 'asking'
            ? undefined
            : async () => {
                const seen = await live.watch(mode === 'pointing', mode === 'doing')
                if (seen.acts) acts.push(...seen.acts)
                return { active: seen.active, ...(seen.picked ? { event: seen.picked } : {}) }
              }
      })
      if (got.type === 'cancelled') {
        await leave({ how: 'skip' })
        throw new Cancelled()
      }
      if (got.type === 'timeout') return giveUp(true)
      if (got.type === 'edit') {
        // (throws when the step is changed; otherwise the choices come back)
        await askEdit()
        continue
      }
      if (got.type === 'said') {
        deps.pause(null)
        await live.banner(null)
        move(stepId, partId, 'running', 'Trying again with your hint')
        here.declined = null
        let said: Fixed
        let on: Picked[] = []
        try {
          const r = await sayIt(item, atom, got.text)
          said = r.fixed
          on = r.picks
        } catch (err) {
          if (err instanceof Cancelled) throw err
          said = { steps: [], did: '', changed: false, failed: String((err as Error)?.message ?? err).slice(0, 160) }
        }
        if (said.failed) {
          verdict = { status: 'failed', why: said.failed }
          tried = undefined
          move(stepId, partId, 'failed', said.failed)
          continue
        }
        tried = said
        triedOn = on
        if (!said.changed) {
          verdict = { status: 'unsure', why: `${said.did}, but nothing on the screen changed` }
          move(stepId, partId, 'unsure', verdict.why)
          continue
        }
        move(stepId, partId, 'done', `${said.did} (from your hint)`)
        report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}"): fixed with your hint — ${said.did}.`)
        return leave({ how: 'say', fixed: said, picks: on })
      }
      if (got.type === 'answer') {
        if (got.answer === 'skip') return giveUp(false)
        if (got.answer === 'continue') {
          // the last things done may not have been collected yet
          const tail = await live.watch(false, true).catch(() => ({ acts: undefined }))
          if (tail.acts) acts.push(...tail.acts)
          const steps = manualSteps(acts)
          const asked = (atom ? actionWords(atom) : item.said).slice(0, 160)
          move(stepId, partId, 'done', steps ? 'You did this yourself (saved, so the recording can repeat it)' : 'You did this yourself')
          report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}"): you did it yourself${steps ? '' : '; the recording will ask you to do it again'}.`)
          return leave({ how: 'manual', fixed: { steps: steps ?? [byHand(asked)], did: 'You did this yourself', changed: true } })
        }
        await live.stopWatching()
        picks.length = 0
        acts.length = 0
        mode = got.answer === 'point' ? 'pointing' : 'doing'
        continue
      }
      // the person pointed at something
      picks.push(got.value)
      await live.stopWatching()
      if (picks.length < picksNeeded(atom)) continue
      deps.pause(null)
      await live.banner(null)
      move(stepId, partId, 'running', `Doing it on "${picks[0].label}"`)
      here.declined = null
      let fixed: Fixed
      try {
        fixed = await fixer({ page: inp.page, gate: inp.gate, log, aim }, atom, [...picks])
      } catch (err) {
        if (err instanceof Cancelled) throw err
        fixed = { steps: [], did: '', changed: false, failed: String((err as Error)?.message ?? err).slice(0, 160) }
      }
      actions += fixed.failed ? 0 : 1
      mode = 'asking'
      triedOn = [...picks]
      picks.length = 0
      // "no" to what was pointed at (a wrong click, say) brings the choices back: only Skip, or no answer, leaves the step out
      if (fixed.failed) {
        verdict = { status: 'failed', why: fixed.failed }
        tried = undefined
        move(stepId, partId, 'failed', fixed.failed)
        continue
      }
      tried = fixed
      if (!fixed.changed) {
        verdict = { status: 'unsure', why: `${fixed.did}, but nothing on the screen changed` }
        move(stepId, partId, 'unsure', verdict.why)
        continue
      }
      move(stepId, partId, 'done', `${fixed.did} (you pointed at it)`)
      report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}"): fixed by pointing — ${fixed.did}.`)
      return leave({ how: 'point', fixed, picks: triedOn })
    }
  }

  /**
   * "Say": this one action again, with the person's hint. A control the action uses is looked for with the hint and the
   * engine does the action on it; an action that uses none (a key, a scroll, words that were not understood) is done again
   * as the hint says it.
   */
  const sayIt = async (item: ScriptItem, atom: Atom | undefined, hint: string): Promise<{ fixed: Fixed; picks: Picked[] }> => {
    const no = (failed: string) => ({ fixed: { steps: [], did: failed, changed: false, failed }, picks: [] })
    if (atom && isPointable(atom)) {
      const at = await deps.locate!(atom, hint, actionWords(atom))
      if (!at) return no('I could not find it from your hint either')
      const fixed = await fixer({ page: inp.page, gate: inp.gate, log, aim }, atom, [at])
      actions += fixed.failed ? 0 : 1
      return { fixed, picks: [at] }
    }
    const instead = hintAtoms(atom, hint)
    if (!instead.length) {
      const at = await deps.locate!(undefined, hint, item.said)
      if (!at) return no('I could not find it from your hint either')
      const fixed = await fixer({ page: inp.page, gate: inp.gate, log, aim }, undefined, [at])
      actions += fixed.failed ? 0 : 1
      return { fixed, picks: [at] }
    }
    const out = await run({ ...item, atoms: instead, unread: [], goal: undefined, explain: undefined })
    actions += out.actions
    const v = judge(out, instead[0])
    const r = out.results[0]
    if (v.status === 'failed' || !r) return no(v.why || 'it could not be done')
    return { fixed: { steps: r.steps, did: didWords() || 'Done', changed: v.status === 'done' }, picks: [] }
  }

  /** one call of the engine, with whatever goes wrong turned into a verdict */
  const run = async (one: ScriptItem): Promise<ScriptOutcome> => {
    try {
      const out = await perform({ page: inp.page, gate: inp.gate, script: { items: [one], goal: '', source: inp.script.source, tone: [], whenever: inp.script.whenever ?? [] }, log, signal: inp.signal, vision: inp.vision, planGoal: inp.planGoal, aim, last })
      stopped()
      last = out.last ?? last
      return out
    } catch (err) {
      if (err instanceof Cancelled || inp.signal?.aborted) throw new Cancelled()
      return { results: [], actions: 0, skipped: [], failure: String((err as Error)?.message ?? err).slice(0, 200) }
    }
  }

  const startPart = (stepId: string, partId: string) => {
    here = { stepId, partId, approved: new Set(), declined: null }
    used = null
    logged.length = 0
  }

  /** a step written as clicks: one action at a time, so a fix happens exactly where it is needed */
  /** the step whose question nobody answered: its other actions are tried, but nobody is asked about them */
  let nobodyFor: string | null = null

  /** "Open in rehearsal": the action to wait at, without trying it first */
  let waitAt: { stepId: string; part: number; why: string } | null = null

  const doActions = async (item: ScriptItem, step: RehearsalStep): Promise<ItemResult> => {
    const pieces: ItemResult[] = []
    const parts: ItemResult['parts'] = []
    const skipped: ItemResult['skipped'] = []
    const asks: Array<{ atom?: Atom; unread?: string }> = [...item.atoms.map((atom) => ({ atom })), ...item.unread.map((unread) => ({ unread }))]
    for (const [k, { atom, unread }] of asks.entries()) {
      stopped()
      await askEdit()
      const partId = step.parts[k].id
      startPart(step.id, partId)
      if (live.closed()) {
        move(step.id, partId, 'skipped', 'Skipped: the browser window was closed')
        report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}") was skipped: the browser window was closed.`)
        skipped.push({ what: step.parts[k].asked, why: 'the browser window was closed' })
        if (atom) parts[k] = { done: false, verified: false, changed: false }
        continue
      }
      move(step.id, partId, 'running')
      // the person asked to point at what this step uses
      const pointed = pointFirst === step.id
      if (pointed) pointFirst = null
      const held = waitAt?.stepId === step.id && waitAt.part === k ? waitAt : null
      if (held) waitAt = null
      let verdict: Verdict
      let out: ScriptOutcome | null = null
      if (pointed) verdict = { status: 'failed', why: 'you asked to point at it' }
      else if (held) verdict = { status: 'failed', why: held.why }
      else if (atom) {
        out = await run({ ...item, atoms: [atom], unread: [], goal: undefined, explain: undefined })
        actions += out.actions
        verdict = judge(out, atom)
      } else verdict = { status: 'failed', why: `I did not understand "${unread}" as something to do on the page` }
      const r = out?.results[0]
      if (here.declined !== null) {
        const why = `you chose not to press "${here.declined}"`
        move(step.id, partId, 'skipped', `Skipped: ${why}`)
        report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}") was skipped: ${why}, or nobody answered.`)
        skipped.push({ what: step.parts[k].asked, why })
        if (atom) parts[k] = { done: false, verified: false, changed: false }
        continue
      }
      const missed = verdict.status === 'done' && atom ? await checkValue(atom, r) : null
      if (missed) verdict = missed
      if (verdict.status === 'done') {
        move(step.id, partId, 'done', didWords() || 'Done')
        if (r) pieces.push(r)
        if (atom) parts[k] = r?.parts[0] ?? { done: true, verified: true, changed: true }
        continue
      }
      let settled: Settled
      if (nobodyFor === step.id) {
        settled = { how: verdict.status === 'unsure' ? 'keep' : 'skip' }
        if (verdict.status !== 'unsure') {
          move(step.id, partId, 'failed', verdict.why)
          move(step.id, partId, 'skipped', `Skipped: ${verdict.why}.`)
        } else move(step.id, partId, 'unsure', verdict.why)
      } else settled = await hold(item, atom, verdict, verdict.status === 'unsure' && !missed ? didWords() : '', pointed ? 'pointing' : 'asking')
      // an action that worked in part (two of three lines on a chart) keeps what worked, whatever becomes of the rest
      const some = !!r && r.skipped.length > 0 && r.steps.length > 0
      if (settled.how === 'point' || settled.how === 'manual' || settled.how === 'say' || (settled.how === 'keep' && settled.fixed)) {
        const steps = settled.fixed?.steps ?? []
        fixes.push({ step: numberOf(item), asked: step.parts[k].asked, how: settled.how === 'manual' || settled.how === 'say' ? settled.how : 'point', picks: settled.picks ?? [], steps })
        if (some) pieces.push({ ...r!, skipped: [] })
        pieces.push({ item, steps, areaText: r?.areaText ?? '', picks: [], skipped: [], seen: [], parts: [], status: 'done' })
        if (atom) parts[k] = { done: true, verified: true, changed: true }
        continue
      }
      // left as it was: what was done (an unsure click) stays, what was not done is a skipped part
      if (r && (settled.how === 'keep' || some)) pieces.push(r)
      const mine = r?.skipped.length ? r.skipped : settled.how === 'skip' ? [{ what: step.parts[k].asked, why: verdict.why }] : []
      skipped.push(...mine)
      if (atom) parts[k] = r?.parts[0] ?? { done: settled.how === 'keep', verified: false, changed: false }
    }
    // the pause to take in a result belongs at the end of the step only
    const steps = pieces.flatMap((p, i) => (i < pieces.length - 1 && p.steps.at(-1)?.kind === 'wait' ? p.steps.slice(0, -1) : p.steps))
    const done = parts.filter((p) => p?.done && p.verified).length
    const status: ItemResult['status'] = done === 0 ? 'not-done' : done === parts.length && !skipped.length ? 'done' : 'partial'
    return {
      item,
      steps,
      areaText: pieces.at(-1)?.areaText ?? '',
      picks: pieces.flatMap((p) => p.picks),
      beforeText: pieces.find((p) => p.beforeText !== undefined)?.beforeText,
      skipped,
      seen: pieces.flatMap((p) => p.seen),
      parts,
      status,
      ...(pieces.length && pieces.every((p) => p.unchanged) ? { unchanged: true } : {})
    }
  }

  /** a goal ("show how a customer books"): the goal planner works it out on the page; what it could not do pauses once */
  const doGoal = async (item: ScriptItem, step: RehearsalStep): Promise<void> => {
    const firstId = step.parts[0].id
    startPart(step.id, firstId)
    here.goal = true
    move(step.id, firstId, 'running', 'Working it out on the page')
    const held = waitAt?.stepId === step.id ? waitAt : null
    if (held) waitAt = null
    // (opened in rehearsal: the person says what to do before anything is worked out again)
    const out: ScriptOutcome = held ? { results: [], actions: 0, skipped: [], failure: held.why } : await run(item)
    actions += out.actions
    const made = out.results
    const bad = made.filter((r) => r.status === 'not-done' || r.status === 'partial')
    const failure = held ? held.why : out.failure ? judge(out, undefined).why : !made.length ? (out.skipped[0]?.why ?? 'nothing was done for it') : (bad.flatMap((r) => r.skipped.map((s) => s.why))[0] ?? (bad.length ? 'only part of it was done' : ''))
    // what the planner did, one line each, in place of the single "working it out" part
    const shown: RehearsalPart[] = made
      .filter((r) => r.item.atoms.length)
      .map((r, k) => ({ id: `${step.id}.g${k + 1}`, asked: r.item.atoms.map(actionWords).join(', then '), status: r.status === 'not-done' ? 'skipped' : r.status === 'partial' ? 'unsure' : 'done', did: clean(r.skipped.map((s) => s.why).join('; ') || 'Done') }))
    const rest: RehearsalPart = { id: `${step.id}.rest`, asked: item.goal ?? item.said, status: 'running', did: '' }
    const parts = failure ? [...shown, rest] : shown.length ? shown : [{ ...rest, status: 'done' as const, did: 'Nothing needed clicking' }]
    board = { ...board, steps: board.steps.map((s) => (s.id === step.id ? { ...s, parts, status: rollUp(parts) } : s)) }
    show()
    results.push(...made)
    skippedAll.push(...out.skipped)
    if (!failure) return
    here = { ...here, partId: rest.id }
    const status = made.some((r) => r.status === 'done' || r.status === 'partial') ? 'unsure' : 'failed'
    const settled = await hold(item, undefined, { status, why: failure }, '')
    if (settled.fixed || settled.how === 'manual') {
      const steps = settled.fixed?.steps ?? []
      fixes.push({ step: numberOf(item), asked: item.said, how: settled.how === 'manual' || settled.how === 'say' ? settled.how : 'point', picks: settled.picks ?? [], steps })
      // the person's fix stands in for what the planner could not do
      for (let k = results.length - 1; k >= 0; k--) if (results[k].status === 'not-done' && numberOf(results[k].item) === numberOf(item)) results.splice(k, 1)
      results.push({ item: { ...item, goal: undefined, unplaced: undefined }, steps, areaText: '', picks: [], skipped: [], seen: [], parts: [], status: 'done' })
    } else if (!made.length) {
      const skipped = [{ what: `the goal "${(item.goal ?? item.said).slice(0, 90)}"`, why: failure }]
      results.push({ item, steps: [], areaText: '', picks: [], skipped, seen: [], parts: [], status: 'not-done' })
      skippedAll.push({ ...skipped[0], n: numberOf(item), said: item.said })
    }
  }

  let pointFirst: string | null = null

  /** what a step said it must leave on the page (expectText / expectUrl), looked at once it is done */
  const checkExpect = async (item: ScriptItem, step: RehearsalStep, status: ItemResult['status']): Promise<void> => {
    if (!deps.expect || (!item.expectText && !item.expectUrl) || status === 'not-done') return
    const why = await deps.expect({ text: item.expectText, url: item.expectUrl }).catch(() => null)
    board = { ...board, steps: board.steps.map((s) => (s.id === step.id ? { ...s, expect: why ? { ok: false, why: clean(why) } : { ok: true } } : s)) }
    if (why) report(`Step ${numberOf(item)} ("${item.said.slice(0, 80)}") was done, but the page is not as it should be: ${why}.`)
    show()
  }

  const doItem = async (i: number): Promise<void> => {
    const item = items[i]
    const step = board.steps[i]
    marks[i] = { results: results.length, skipped: skippedAll.length, fixes: fixes.length, report: board.report.length, captured: deps.rewind?.captured().length ?? 0, last }
    if (item.login || ONLY_SAYS(item)) {
      const did = item.login ? 'Signed in with the sign-in you set up' : 'Nothing to click: this is only said in the video'
      move(step.id, step.parts[0].id, 'running')
      move(step.id, step.parts[0].id, 'done', did)
      results.push({ item, steps: [], areaText: '', picks: [], skipped: [], seen: [], parts: [], status: item.login ? 'login' : 'narrated' })
      return
    }
    inp.log(`  step ${numberOf(item)}: ${item.said}`)
    if (!item.atoms.length && item.goal) return doGoal(item, step)
    // a step with nothing understood in it at all pauses like any other
    const r = await doActions(item.atoms.length || item.unread.length ? item : { ...item, unread: [item.said] }, step)
    results.push({ ...r, item })
    for (const s of r.skipped) skippedAll.push({ ...s, n: numberOf(item), said: item.said })
    await checkExpect(item, step, r.status)
  }

  /**
   * The saved actions of the first `upto` steps, done again: nothing is decided again and no model is asked. An action
   * with a real effect is asked about before it happens again. Answers the first step that no longer fits (or `upto`).
   */
  const repeat = async (saved: Array<ItemResult['steps']>, upto: number): Promise<number> => {
    for (let j = 0; j < upto; j++) {
      for (const st of saved[j] ?? []) {
        stopped()
        // waiting is only for the film; what the person did by hand is asked for again by running the step
        if (st.kind === 'wait') continue
        here = { stepId: board.steps[j].id, partId: board.steps[j].parts[0].id, approved: new Set(), declined: null }
        const word = st.label && (st.kind === 'click' || st.kind === 'dblclick') ? realWorldEffect(st.label) : null
        if (word && !(await confirm(st.label!, word))) continue
        if (!(await deps.rewind!.replay({ ...st, id: `again-${j}`, beat: 0 } as Step))) {
          inp.log(`  step ${numberOf(items[j])} could not be repeated as saved, so it is done again from here`)
          return j
        }
      }
    }
    return upto
  }

  /** "Open in rehearsal": the earlier check's steps up to the one asked for, then wait there. Answers the step to go on from */
  const resumeAt = async (from: Resume): Promise<number> => {
    const target = Math.max(0, board.steps.findIndex((s) => s.id === from.stepId))
    const was = from.board.steps[target]
    const part = Math.max(0, was?.parts.findIndex((p) => p.status !== 'done') ?? 0)
    show()
    await live.banner('Repeating the steps that worked')
    const upto = await repeat(from.results.slice(0, target).map((rs) => rs.flatMap((r) => r.steps)), target)
    await live.banner(null)
    for (let j = 0; j < upto; j++) {
      marks[j] = { results: results.length, skipped: skippedAll.length, fixes: fixes.length, report: board.report.length, captured: 0, last }
      results.push(...from.results[j])
      for (const r of from.results[j]) for (const s of r.skipped) skippedAll.push({ ...s, n: numberOf(r.item), said: r.item.said })
      const old = from.board.steps[j]
      if (old) board = { ...board, steps: board.steps.map((s, i) => (i === j ? { ...old, id: s.id } : s)) }
      if (old && (old.status === 'skipped' || old.status === 'failed')) report(`Step ${old.n} ("${old.asked.slice(0, 80)}") was left out last time and is still left out.`)
    }
    if (upto === target) waitAt = { stepId: board.steps[target].id, part: Math.min(part, board.steps[target].parts.length - 1), why: was?.status === 'done' ? 'you opened it from your video' : 'it was left out of your last video' }
    show()
    return upto
  }

  /**
   * Back to step `to.index`, as changed: the app is opened as it was before the first step, the saved actions of the steps
   * before it are done again (nothing is decided again, no model is asked), and the run goes on live from there. A saved
   * action that no longer fits is where the live run takes over instead. Answers the step to go on from.
   */
  const goBack = async (to: GoBack): Promise<number> => {
    const rewind = deps.rewind!
    const kept = rewind.captured().slice(0, marks[to.index].captured)
    // the saved actions of each earlier step, each naming exactly the control that was used
    const before = results.slice(0, marks[to.index].results)
    const located = attachLocators(before.flatMap((r) => r.steps), kept)
    let at = 0
    const saved = marks.slice(0, to.index).map((_, j) => {
      const n = results.slice(marks[j].results, marks[j + 1].results).reduce((sum, r) => sum + r.steps.length, 0)
      return located.slice(at, (at += n))
    })
    const changed = to.item.said !== items[to.index].said
    items[to.index] = to.item
    const fresh = boardFor(items)
    // from the changed step on, everything is waiting again
    const reset = (from: number) => {
      board = { ...board, finished: false, steps: board.steps.map((s, i) => (i >= from ? fresh.steps[i] : s)) }
    }
    reset(to.index)
    show()
    await live.banner('Going back: repeating the steps that worked')
    let resume = to.index
    if (!(await rewind.restart())) resume = 0
    else resume = await repeat(saved, resume)
    await live.banner(null)
    const mark = marks[resume]
    results.length = mark.results
    skippedAll.length = mark.skipped
    fixes.length = mark.fixes
    last = mark.last
    rewind.forget(mark.captured)
    reset(resume)
    board = { ...board, report: board.report.slice(0, mark.report) }
    if (changed) report(`Step ${numberOf(to.item)} was changed to "${to.item.said.slice(0, 120)}" before the video was recorded.`)
    marks.length = resume
    pointFirst = to.point && resume === to.index ? board.steps[to.index].id : null
    show()
    return resume
  }

  /** what each step turned into, every saved action naming exactly the control that was used */
  const savedPath = (): ItemResult[][] => {
    const located = attachLocators(results.flatMap((r) => r.steps), deps.rewind!.captured())
    let at = 0
    const named = results.map((r) => ({ ...r, steps: located.slice(at, (at += r.steps.length)) }))
    return items.map((_, j) => named.slice(marks[j]?.results ?? named.length, marks[j + 1]?.results ?? named.length))
  }

  show()
  try {
    let i = deps.resume && deps.rewind ? await resumeAt(deps.resume) : 0
    for (;;) {
      try {
        for (; i < items.length; i++) {
          stopped()
          await askEdit()
          await doItem(i)
        }
        // asked for while the last step ran
        await askEdit()
        break
      } catch (err) {
        if (!(err instanceof GoBack)) throw err
        // a step that was under way has its mark; one that was about to start does not need one
        i = await goBack(err)
      }
    }
  } catch (err) {
    if (!(err instanceof Cancelled)) throw err
    deps.pause(null)
    return { outcome: { results, actions, skipped: skippedAll, failure: 'Cancelled' }, board, fixes }
  }
  board = { ...board, finished: true }
  show()
  return { outcome: { results, actions, skipped: skippedAll, ...scriptStats(results) }, board, fixes, ...(deps.rewind ? { path: savedPath() } : {}) }
}
