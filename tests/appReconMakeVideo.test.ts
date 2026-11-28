import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findChrome, canShowWindow, launch, OFF_SCREEN, showBrowser } from '../src/main/appRecon/browser'
import { checkingWords, makeVideo, NO_WINDOW_NOTE, type MakeOptions } from '../src/main/appRecon/rehearsal/make'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { NothingToRehearse, RunCancelled, runAppRecording, type RunHooks, type RunInput, type RunOutput } from '../src/main/appRecon/run'
import type { Plan } from '../src/main/appRecon/planner'
import type { RehearsalBoard, RehearsalPause, StepStatus } from '../src/shared/rehearsal'
import { nextView, resumedView, startView } from '../src/shared/rehearsalView'

/**
 * Phase 3 of the rehearsal: "Make video" checks the steps first, records by repeating what worked, then produces. The
 * person sees the step list only when a step needs them, unless they asked to watch.
 */

const board = (statuses: StepStatus[], more: Partial<RehearsalBoard> = {}): RehearsalBoard => ({
  steps: statuses.map((status, i) => ({ id: `s${i + 1}`, n: i + 1, asked: `step ${i + 1}`, status, did: '', parts: [] })),
  finished: false,
  report: [],
  ...more
})

const pause = (more: Partial<RehearsalPause> = {}): RehearsalPause => ({ id: 'pause-1', kind: 'problem', mode: 'asking', stepId: 's2', status: 'failed', message: 'I could not do this', deadline: 1, ...more })

const plan = (steps: Plan['playbook']['steps'] = [{ id: 's1', beat: 0, kind: 'click', selector: '#a', label: 'A' }], notes: string[] = ['checked']): Plan => ({
  playbook: { version: 1, title: 't', startUrl: 'http://app.test/', steps },
  beats: [{ beat: 0, kind: 'step', chapter: 'A', facts: [], fallback: 'a' }],
  loginFocus: false,
  notes
})

const output = (more: Partial<RunOutput>): RunOutput => ({
  plan: plan(), map: {} as never, compat: { level: 'good', reason: '' }, stoppedBy: 'done', pages: 3, actions: 0, blockedHosts: [], enforced: [], advisory: [], redactionMisses: 0, runDir: '', ...more
})

let root: string
beforeEach(() => (root = mkdtempSync(join(tmpdir(), 'vg-make-'))))
afterEach(() => rmSync(root, { recursive: true, force: true }))

const input = (more: Partial<RunInput> = {}): RunInput => ({
  runDir: root, startUrl: 'http://app.test/', context: '1. click A', mode: 'walkthrough', signIn: 'none', guardrailText: '', checks: {} as never, depth: 'quick', chat: null, speech: null,
  reviewFirst: true, media: { tools: {} as never, clips: true, music: false }, ...more
})

/** a runner that plays the check (steps, a pause nobody answers) and the recording */
function stage(o: { pauses?: boolean; nothing?: boolean; check?: Partial<RunOutput>; record?: Partial<RunOutput> } = {}) {
  const calls: RunInput[] = []
  const progress: Array<[string, string]> = []
  const seen: Array<string> = []
  const hooks: RunHooks = { progress: (s, m) => progress.push([s, m]), handoff: async () => undefined }
  const pauser = new Pauser()
  const opts: MakeOptions = {
    canRehearse: true,
    watch: false,
    view: { pauser, board: (b) => seen.push(`board:${b.steps.map((s) => s.status).join(',')}`), pause: (p) => seen.push(p ? `pause:${p.stepId}` : 'resume') },
    onRecording: () => seen.push('recording'),
    runner: async (inp, h) => {
      calls.push(inp)
      if (inp.rehearse) {
        h.progress('plan', 'Reading your brief')
        if (o.nothing) throw new NothingToRehearse({ plan: null } as never)
        h.progress('explore', 'Opening the app')
        h.progress('explore', 'Compatibility: this app can be recorded')
        inp.rehearse.board(board(['pending', 'pending', 'pending']))
        inp.rehearse.board(board(['done', 'running', 'pending']))
        if (o.pauses) {
          inp.rehearse.pause(pause())
          inp.rehearse.pause(pause({ deadline: 2 }))
          inp.rehearse.pause(null)
        }
        const last = board(['done', o.pauses ? 'skipped' : 'done', 'done'], { finished: true, report: o.pauses ? ['Step 2 ("step 2") was skipped: no control was found. Nobody answered within 90 seconds.'] : [] })
        inp.rehearse.board(last)
        h.progress('plan', 'Choosing what the video shows')
        mkdirSync(join(inp.runDir, 'profile'), { recursive: true })
        writeFileSync(join(inp.runDir, 'vg-start-state.bin'), 'x')
        return output({
          rehearsal: { board: last, fixes: [] },
          carry: { planned: { plan: 'pari' } as never, script: { items: [] } as never, outcome: null, pages: [{ url: 'http://app.test/', screenshot: 'p1.png' } as never] },
          ...(o.pauses ? { partial: { reason: '1 of 3 steps were skipped.' } } : {}),
          ...o.check
        })
      }
      h.progress('explore', 'Using the checked steps')
      h.progress('plan', 'Choosing what the video shows')
      h.progress('script', 'Writing and voicing the script')
      h.progress('record', 'Recording your steps')
      h.progress('produce', 'Making the video')
      return output({ video: join(inp.runDir, 'final', 'walkthrough.mp4'), mediaNotes: ['AI music: calm'], plan: plan(undefined, ['checked', 'recorded']), ...o.record })
    }
  }
  return { calls, progress, seen, hooks, opts }
}

describe('Make video: check the steps, record by repeating them, produce', () => {
  it('rehearses silently in its own folder, then records the saved path, in one call each', async () => {
    const s = stage()
    const out = await makeVideo(input(), s.hooks, s.opts)

    expect(s.calls).toHaveLength(2)
    const [check, record] = s.calls
    expect(check.rehearse?.hidden).toBe(true)
    expect(check).toMatchObject({ auto: true, reviewFirst: false, runDir: join(root, 'rehearsal'), media: undefined })
    expect(record.rehearse).toBeUndefined()
    // the person's own choices come back for the recording
    expect(record).toMatchObject({ runDir: root, reviewFirst: true, planned: { plan: 'pari' } })
    expect(record.media?.clips).toBe(true)
    expect(record.reuse?.playbook.steps[0].selector).toBe('#a')
    expect(record.replay).toMatchObject({ profileDir: join(root, 'rehearsal', 'profile'), dir: join(root, 'rehearsal'), hooks: s.opts.view })
    // the pages seen while checking keep their pictures (for the cards) and their private fields
    expect(join(root, 'scout', record.rehearsed!.pages[0].screenshot!)).toBe(join(root, 'rehearsal', 'scout', 'p1.png'))
    expect(out.video).toContain('walkthrough.mp4')
    // nothing needed the person
    expect(s.seen.filter((x) => x.startsWith('pause'))).toEqual([])
  })

  it('shows plain progress: the step being checked, then the usual recording stages', async () => {
    const s = stage()
    await makeVideo(input(), s.hooks, s.opts)
    expect(s.progress).toEqual([
      ['plan', 'Reading your brief'],
      ['check', 'Opening your app…'],
      ['check', 'Checking your steps… 1 of 3'],
      ['check', 'Checking your steps… 2 of 3'],
      ['check', 'Steps checked. All 3 work.'],
      ['script', 'Getting ready to record…'],
      ['script', 'Getting ready to record…'],
      ['script', 'Getting ready to record…'],
      ['script', 'Writing and voicing the script'],
      ['record', 'Recording your steps'],
      ['produce', 'Making the video']
    ])
    expect(s.seen.indexOf('recording')).toBeGreaterThan(s.seen.indexOf('board:done,done,done'))
  })

  it('a pause says which step needs the person, and a pause nobody answers still ends in a video that lists the skip', async () => {
    const s = stage({ pauses: true })
    const out = await makeVideo(input(), s.hooks, s.opts)
    expect(s.seen).toContain('pause:s2')
    expect(s.progress).toContainEqual(['check', 'Step 2 needs you (see below)'])
    expect(s.progress).toContainEqual(['check', 'Steps checked. 1 of 3 will be left out of the video.'])
    expect(out.video).toBeTruthy()
    expect(out.mediaNotes?.[0]).toMatch(/Step 2 .* was skipped.*Nobody answered within 90 seconds/)
    expect(out.mediaNotes).toContain('AI music: calm')
    expect(out.partial?.reason).toMatch(/1 of 3 steps/)
    expect(out.rehearsal?.board.steps[1].status).toBe('skipped')
  })

  it('"Watch rehearsal" shows the browser from the start', async () => {
    const s = stage()
    await makeVideo(input(), s.hooks, { ...s.opts, watch: true })
    expect(s.calls[0].rehearse?.hidden).toBe(false)
  })

  it('removes the rehearsal sign-in and saved browser data afterwards, also when the recording fails', async () => {
    const ok = stage()
    await makeVideo(input(), ok.hooks, ok.opts)
    expect(existsSync(join(root, 'rehearsal', 'profile'))).toBe(false)
    expect(existsSync(join(root, 'rehearsal', 'vg-start-state.bin'))).toBe(false)

    const bad = stage()
    const run = bad.opts.runner
    await expect(makeVideo(input(), bad.hooks, { ...bad.opts, runner: (i, h) => (i.rehearse ? run(i, h) : Promise.reject(new Error('boom'))) })).rejects.toThrow('boom')
    expect(existsSync(join(root, 'rehearsal', 'profile'))).toBe(false)
  })

  it('keeps the signed-in-profile folder for the recording when the person signed in once', async () => {
    const s = stage()
    await makeVideo(input({ signIn: 'profile', profileDir: join(root, 'mine') }), s.hooks, s.opts)
    expect(s.calls[1].replay?.profileDir).toBe(join(root, 'mine'))
  })

  it('goes straight to the video when there is nothing to check, without reading the brief twice', async () => {
    const s = stage({ nothing: true })
    await makeVideo(input(), s.hooks, s.opts)
    expect(s.calls).toHaveLength(2)
    expect(s.calls[1]).toMatchObject({ runDir: root, planned: { plan: null } })
    expect(s.calls[1].replay).toBeUndefined()
    expect(s.calls[1].rehearse).toBeUndefined()
    expect(s.progress.some(([stage]) => stage === 'check')).toBe(false)
  })

  it('goes straight to the video for reused steps', async () => {
    const s = stage()
    await makeVideo(input({ reuse: plan() }), s.hooks, s.opts)
    expect(s.calls).toHaveLength(1)
    expect(s.calls[0].rehearse).toBeUndefined()
  })

  it('goes straight to the video, and says why, when no browser window can be opened', async () => {
    const s = stage()
    const out = await makeVideo(input(), s.hooks, { ...s.opts, canRehearse: false })
    expect(s.calls).toHaveLength(1)
    expect(out.mediaNotes).toContain(NO_WINDOW_NOTE)
    expect(out.video).toBeTruthy()
  })

  it('does not record when the person pressed Stop while the steps were being checked', async () => {
    const s = stage()
    const abort = new AbortController()
    const run = s.opts.runner
    await expect(
      makeVideo(input({ signal: abort.signal }), s.hooks, { ...s.opts, runner: async (i, h) => { const out = await run(i, h); abort.abort(); return out } })
    ).rejects.toThrow(RunCancelled)
    expect(s.calls).toHaveLength(1)
  })

  it('keeps the steps with the sign-in for later reuse, even though this film started signed in', async () => {
    const login = plan([{ id: 'l', beat: 0, kind: 'type', selector: '#pw', text: '{{secret:password}}' }, { id: 's1', beat: 1, kind: 'click', selector: '#a' }], ['checked'])
    const s = stage({ check: { plan: login } })
    const out = await makeVideo(input(), s.hooks, s.opts)
    expect(out.keep?.playbook.steps).toHaveLength(2)
    expect(out.keep?.notes).toEqual(['checked'])
  })
})

describe('checkingWords', () => {
  it('counts the step being worked on', () => {
    expect(checkingWords(board(['pending', 'pending']))).toBe('Checking your steps… 1 of 2')
    expect(checkingWords(board(['done', 'done', 'running', 'pending', 'pending', 'pending']))).toBe('Checking your steps… 3 of 6')
    expect(checkingWords(board(['done', 'skipped', 'pending']))).toBe('Checking your steps… 2 of 3')
  })
})

describe('a brief with nothing to try', () => {
  it('ends the automatic rehearsal before anything is opened', async () => {
    const hooks: RunHooks = { progress: () => undefined, handoff: async () => undefined }
    const rehearse = { pauser: new Pauser(), board: () => undefined, pause: () => undefined }
    const run = runAppRecording(input({ context: 'a short film about the app', checks: { stayOnSites: true } as never, rehearse, auto: true }), hooks)
    await expect(run).rejects.toBeInstanceOf(NothingToRehearse)
    expect(existsSync(join(root, 'profile'))).toBe(false)
  })
})

describe('when the step list is on screen', () => {
  it('is hidden at the start, opens at the first pause and stays while the steps are checked', () => {
    let v = startView(false)
    expect(v.open).toBe(false)
    v = nextView(v, { kind: 'rehearsal', runId: 'r', board: board(['running']) })
    expect(v.open).toBe(false)
    v = nextView(v, { kind: 'rehearsal-pause', runId: 'r', pause: pause() })
    expect(v).toMatchObject({ open: true, pause: { stepId: 's2' } })
    v = nextView(v, { kind: 'rehearsal-pause', runId: 'r', pause: null })
    expect(v.open).toBe(true)
  })

  it('"Watch rehearsal" opens it from the start', () => {
    expect(startView(true).open).toBe(true)
  })

  it('closes when filming begins, and while filming is there only during a pause', () => {
    let v = nextView(startView(true), { kind: 'phase', runId: 'r', phase: 'record' })
    expect(v).toEqual({ board: null, pause: null, phase: 'record', open: false })
    v = nextView(v, { kind: 'rehearsal', runId: 'r', board: board(['running']) })
    expect(v.open).toBe(false)
    v = nextView(v, { kind: 'rehearsal-pause', runId: 'r', pause: pause() })
    expect(v.open).toBe(true)
    v = nextView(v, { kind: 'rehearsal-pause', runId: 'r', pause: null })
    expect(v.open).toBe(false)
  })

  it('a screen opened in the middle of a run shows it when a step is waiting, or when watching', () => {
    const r = { board: null, pause: null, phase: 'check' as const }
    expect(resumedView({ ...r, watch: false }).open).toBe(false)
    expect(resumedView({ ...r, watch: true }).open).toBe(true)
    expect(resumedView({ ...r, watch: false, pause: pause() }).open).toBe(true)
  })
})

describe.skipIf(!findChrome() || !canShowWindow())('a window that waits off the screen', () => {
  it('is drawn while hidden, and comes onto the screen when shown', async () => {
    const browser = await launch({ width: 800, height: 500, scale: 1, userDataDir: join(root, 'p'), headless: false, hidden: true, fitToScreen: true })
    try {
      const page = (await browser.pages())[0]
      await page.setContent('<button onclick="this.textContent=1">go</button>')
      const client = await page.createCDPSession()
      const { windowId } = await client.send('Browser.getWindowForTarget')
      const where = async () => (await client.send('Browser.getWindowBounds', { windowId })).bounds
      expect((await where()).left).toBeLessThanOrEqual(OFF_SCREEN / 2)
      await page.click('button')
      expect((await page.screenshot()).length).toBeGreaterThan(500)
      await showBrowser(browser)
      expect((await where()).left).toBeGreaterThanOrEqual(-50)
    } finally {
      await browser.close()
    }
  })
})
