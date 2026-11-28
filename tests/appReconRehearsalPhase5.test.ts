import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  BrowserWindow: class {},
  Notification: { isSupported: () => false },
  dialog: {},
  shell: {},
  default: { safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() } }
}))

import sharp from 'sharp'
import { canShowWindow, findChrome, launch } from '../src/main/appRecon/browser'
import { FrameRecorder } from '../src/main/appRecon/recorder'
import { registerAppReconIpc } from '../src/main/appRecon/ipc'
import type { LivePage } from '../src/main/appRecon/rehearsal/live'
import { makeVideo, REHEARSAL_DIR } from '../src/main/appRecon/rehearsal/make'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { rehearseScript, type RehearsalDeps, type Resume } from '../src/main/appRecon/rehearsal/runner'
import { leftOutOf, PATH_FILE, readSavedPath, writeSavedPath } from '../src/main/appRecon/rehearsal/savedPath'
import { runAppRecording, type RunHooks, type RunInput, type RunOutput } from '../src/main/appRecon/run'
import type { ItemResult, ScriptInput, ScriptOutcome } from '../src/main/appRecon/script'
import { parseStepScript } from '../src/main/appRecon/stepScript'
import { AppReconStore } from '../src/main/appRecon/store'
import type { RunEvent, RunRecord } from '../src/shared/appRecording'
import type { RehearsalBoard, RehearsalPause, StepStatus } from '../src/shared/rehearsal'
import type { Playbook } from '../src/shared/appRecon'

/**
 * Phase 5 of the rehearsal: "Open in rehearsal" on a step a finished video left out. The check of that video is repeated
 * up to the step from what was saved, the step waits for the person without being tried first, the rest is done live, and
 * a new video is made.
 */

const script = () => parseStepScript('1. click "Reports"\n2. click "OK"\n3. click "Export"\n4. click "Done"')!

const board = (statuses: StepStatus[]): RehearsalBoard => ({
  steps: script().items.map((item, i) => ({ id: `s${i + 1}`, n: i + 1, asked: item.said, status: statuses[i], did: statuses[i] === 'skipped' ? 'Skipped: no control called that was found' : 'Done', parts: [{ id: `s${i + 1}.1`, asked: item.said, status: statuses[i], did: statuses[i] === 'skipped' ? 'Skipped: no control called that was found' : 'Done' }] })),
  finished: true,
  report: []
})

const result = (i: number, done: boolean): ItemResult => {
  const item = script().items[i]
  const label = (item.atoms[0] as { label: string }).label
  return {
    item, steps: done ? [{ kind: 'click', selector: `#${label}`, label, at: { css: `#${label}`, name: label } }] : [], areaText: '', picks: [], seen: [], parts: [],
    skipped: done ? [] : [{ what: `clicking "${label}"`, why: 'no control called that was found' }], status: done ? 'done' : 'not-done'
  }
}

function stage(o: { resume: Resume; stale?: string; answer: (p: RehearsalPause, pauser: Pauser) => void }) {
  const performed: string[] = []
  const replayed: string[] = []
  const pauses: RehearsalPause[] = []
  const pauser = new Pauser()
  const asked = new Set<string>()
  const live: LivePage = { closed: () => false, ring: async () => undefined, banner: async () => undefined, front: async () => undefined, describe: async () => performed.at(-1) ?? '', watch: async () => ({ active: false }), stopWatching: async () => undefined }
  const perform = async (inp: ScriptInput): Promise<ScriptOutcome> => {
    const item = inp.script.items[0]
    const label = (item.atoms[0] as { label: string }).label
    performed.push(label)
    await inp.aim!({ selector: `#${label}`, label, press: true })
    return { results: [{ ...result(0, true), item, steps: [{ kind: 'click', selector: `#${label}`, label }], parts: [{ done: true, verified: true, changed: true }] }], actions: 1, skipped: [] }
  }
  const deps: RehearsalDeps = {
    live, pauser, perform,
    locate: async () => ({ selector: '#yes', label: 'Yes', x: 1, y: 1, fx: 0.5, fy: 0.5 }),
    fix: async (_i, _a, picks) => ({ steps: [{ kind: 'click', selector: picks[0].selector, label: picks[0].label }], did: `Clicked "${picks[0].label}"`, changed: true }),
    rewind: { restart: async () => true, replay: async (st) => (replayed.push(st.label!), st.label !== o.stale), captured: () => [], forget: () => undefined },
    resume: o.resume,
    board: () => undefined,
    pause: (p) => {
      if (!p || asked.has(p.id)) return
      asked.add(p.id)
      pauses.push(p)
      queueMicrotask(() => o.answer(p, pauser))
    }
  }
  const run = () => rehearseScript({ page: {} as never, gate: {} as never, script: script(), log: () => undefined }, deps)
  return { run, performed, replayed, pauses }
}

const earlier = (): Resume => ({ stepId: 's3', board: board(['done', 'skipped', 'skipped', 'done']), results: [[result(0, true)], [result(1, false)], [result(2, false)], [result(3, true)]] })

describe('opening a step in rehearsal', () => {
  it('repeats the steps before it from what was saved, waits on it without trying it, and does the rest live', async () => {
    const s = stage({ resume: earlier(), answer: (p, pauser) => pauser.say(p.id, 'the green one') })
    const out = await s.run()
    // step 1 repeated (step 2 was left out, so there is nothing to repeat for it); only step 4 is done by the engine again
    expect(s.replayed).toEqual(['Reports'])
    expect(s.performed).toEqual(['Done'])
    expect(s.pauses).toHaveLength(1)
    expect(s.pauses[0]).toMatchObject({ stepId: 's3', mode: 'asking' })
    expect(s.pauses[0].message).toContain('left out of your last video')
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'done', 'done'])
    expect(out.board.report.join(' ')).toContain('Step 2')
    // the video has every step that works now, in order
    expect(out.outcome.results.map((r) => r.steps.map((st) => st.label).join())).toEqual(['Reports', '', 'Yes', 'Done'])
    // and can be opened again later
    expect(out.path?.map((rs) => rs.length)).toEqual([1, 1, 1, 1])
  })

  it('skipping it there leaves it out again, and the rest carries on', async () => {
    const s = stage({ resume: earlier(), answer: (p, pauser) => pauser.answer(p.id, 'skip') })
    const out = await s.run()
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'skipped', 'skipped', 'done'])
    expect(s.performed).toEqual(['Done'])
  })

  it('goes live from an earlier step whose saved action no longer fits', async () => {
    const s = stage({ resume: earlier(), stale: 'Reports', answer: (p, pauser) => pauser.answer(p.id, 'skip') })
    const out = await s.run()
    expect(s.performed).toEqual(['Reports', 'OK', 'Export', 'Done'])
    expect(s.pauses).toEqual([])
    expect(out.board.finished).toBe(true)
  })
})

describe('what is kept for it', () => {
  let root: string
  beforeAll(() => (root = mkdtempSync(join(tmpdir(), 'vg-p5k-'))))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('is read back as it was, with private things cleaned from the page’s words', () => {
    const r = result(0, true)
    r.areaText = 'Signed in with hunter2-secret'
    r.seen = ['token hunter2-secret']
    const file = join(root, PATH_FILE)
    writeSavedPath(file, { script: script(), results: [[r], [], [], []], board: board(['done', 'done', 'done', 'done']) }, ['hunter2-secret'])
    expect(readFileSync(file, 'utf8')).not.toContain('hunter2-secret')
    const back = readSavedPath(file)!
    expect(back.results[0][0].steps[0].at?.name).toBe('Reports')
    expect(back.script.items).toHaveLength(4)
  })

  it('is refused when it is missing or damaged', () => {
    expect(readSavedPath(join(root, 'nothing.json'))).toBeNull()
    const file = join(root, 'bad.json')
    writeFileSync(file, JSON.stringify({ version: 1, script: script(), results: [[{ steps: [{ kind: 'rm -rf' }] }], [], [], []], board: board(['done', 'done', 'done', 'done']) }))
    expect(readSavedPath(file)).toBeNull()
  })

  it('lists the steps a video left out, while checking or while filming', () => {
    const list = leftOutOf(board(['done', 'skipped', 'done', 'done']), [{ n: 4, why: 'it was not on the page any more' }, { n: 2, why: 'x' }])
    expect(list).toMatchObject([
      { stepId: 's2', n: 2, when: 'check', why: 'Skipped: no control called that was found' },
      { stepId: 's4', n: 4, when: 'filming', why: 'Skipped while filming: it was not on the page any more' }
    ])
  })
})

describe('"Open in rehearsal" through the app', () => {
  let root: string
  beforeAll(() => (root = mkdtempSync(join(tmpdir(), 'vg-p5i-'))))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('lists the left-out steps of a video and opens one: the same check, watched, with a new video of its own', async () => {
    handlers.clear()
    const store = new AppReconStore(root, { enc: (s) => s, dec: (s) => s })
    const app = store.save({ name: 'Shop', url: 'http://shop.test/', context: '1. click Reports', document: null, signIn: 'none', guardrailText: '', checks: { stayOnSites: true } as never, depth: 'quick', revealUsername: false, mode: 'walkthrough', targetSec: 30, useAi: false, reviewFirst: false, styleImages: [] })
    const events: RunEvent[] = []
    const calls: RunInput[] = []
    const skippedBoard = board(['done', 'skipped', 'done', 'done'])
    registerAppReconIpc({
      store, emit: (_c, e) => events.push(e as RunEvent), window: () => null, isBusy: () => false, setBusy: () => undefined, ai: () => ({ available: false }),
      providers: () => ({ chat: null, speech: null }), aiJob: (_k, _t, fn) => fn(), canRehearse: () => true,
      runner: async (inp) => {
        calls.push(inp)
        const out: RunOutput = { plan: { playbook: { version: 1, title: 't', startUrl: app.url, steps: [] }, beats: [], loginFocus: false, notes: [] }, map: {} as never, compat: { level: 'good', reason: '' }, stoppedBy: 'done', pages: 1, actions: 0, blockedHosts: [], enforced: [], advisory: [], redactionMisses: 0, runDir: inp.runDir }
        if (inp.rehearse) {
          mkdirSync(inp.runDir, { recursive: true })
          writeSavedPath(join(inp.runDir, PATH_FILE), { script: script(), results: [[result(0, true)], [result(1, false)], [result(2, true)], [result(3, true)]], board: skippedBoard }, [])
          return { ...out, rehearsal: { board: skippedBoard, fixes: [] } }
        }
        writeFileSync(join(inp.runDir, 'v.mp4'), 'x')
        return { ...out, video: join(inp.runDir, 'v.mp4') }
      }
    })
    const call = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as T
    const done = async (n: number): Promise<RunRecord> => {
      await vi.waitFor(() => expect(events.filter((e) => e.kind === 'done')).toHaveLength(n))
      return (events.filter((e) => e.kind === 'done')[n - 1] as Extract<RunEvent, { kind: 'done' }>).run
    }
    await call('apprec:start', app.id)
    const first = await done(1)
    expect(first.reopen).toBe(true)
    expect(first.leftOut).toMatchObject([{ stepId: 's2', n: 2 }])

    expect(await call('apprec:reopen', first.id, 's9')).toMatchObject({ ok: false })
    expect(await call('apprec:reopen', first.id, 's2')).toMatchObject({ ok: true })
    const second = await done(2)
    const check = calls[2]
    expect(check.rehearse?.hidden).toBe(false)
    expect(check.resume).toMatchObject({ stepId: 's2' })
    expect(check.resume?.script.items).toHaveLength(4)
    // the recording that follows is an ordinary one
    expect(calls[3].resume).toBeUndefined()
    expect(second.parentRunId).toBe(first.id)
    expect(second.revision?.request).toContain('step 2')
    // the earlier video is still there
    expect(store.runs().find((r) => r.id === first.id)?.video).toBeTruthy()
    expect(join(store.runDir(first.id), REHEARSAL_DIR, PATH_FILE)).toBeTruthy()
  })
})

// ---------------------------------------------------------------- end to end on a real page

const PAGE = `<!doctype html><meta charset="utf-8"><title>Buttons</title><body style="font:20px system-ui;margin:30px">
<h1>Buttons</h1>
${['One', 'Two', 'Three'].map((n) => `<button style="font-size:20px;margin:6px" onclick="fetch('/hit/${n}');document.getElementById('log').textContent+=' pressed ${n};'">${n}</button>`).join('')}
<p id="log"></p>`

describe.skipIf(!findChrome() || !canShowWindow())('a left-out step opened and fixed on a real page', () => {
  let server: Server
  let url = ''
  let root = ''
  const hits: string[] = []
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith('/hit/')) hits.push(req.url.slice(5))
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(req.url === '/' ? PAGE : '')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://localhost:${(server.address() as { port: number }).port}/`
    root = mkdtempSync(join(tmpdir(), 'vg-p5e-'))
  }, 60000)
  afterAll(() => {
    server?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  })

  const hooks: RunHooks = { progress: () => undefined, handoff: async () => undefined }
  const make = async (name: string, answer: (p: RehearsalPause, pauser: Pauser) => void, more: Partial<RunInput> = {}) => {
    const pauser = new Pauser()
    const pauses: RehearsalPause[] = []
    const inp: RunInput = { runDir: join(root, name), startUrl: url, context: '1. click `One`\n2. click `Purchase this`\n3. click `Three`', mode: 'walkthrough', signIn: 'none', guardrailText: '', checks: {}, depth: 'quick', chat: null, speech: null, stopAfter: 'record', ...more }
    const out = await makeVideo(inp, hooks, {
      runner: runAppRecording, canRehearse: true, watch: false, onRecording: () => undefined,
      view: { pauser, board: () => undefined, pause: (p) => { if (p && !pauses.some((x) => x.id === p.id)) { pauses.push(p); setTimeout(() => answer(p, pauser), 50) } } }
    })
    const clicks = (JSON.parse(readFileSync(join(root, name, 'rehearsal', 'playbook.json'), 'utf8')) as Playbook).steps.filter((s) => s.kind === 'click').map((s) => s.label)
    return { out, pauses, clicks }
  }

  it('records the video again with the step fixed, repeating the earlier one', async () => {
    const first = await make('first', (p, pauser) => pauser.answer(p.id, 'skip'))
    expect(leftOutOf(first.out.rehearsal!.board)).toMatchObject([{ stepId: 's2' }])
    const saved = readSavedPath(join(root, 'first', REHEARSAL_DIR, PATH_FILE))!
    expect(saved.results[0][0].steps.some((s) => s.at)).toBe(true)

    hits.length = 0
    const second = await make('second', (p, pauser) => pauser.say(p.id, 'it’s the one called Two'), { resume: { ...saved, stepId: 's2' } })
    expect(second.pauses).toHaveLength(1)
    expect(second.pauses[0].message).toContain('left out of your last video')
    expect(second.clicks).toEqual(['One', 'Two', 'Three'])
    expect(second.out.rehearsal?.board.steps.map((s) => s.status)).toEqual(['done', 'done', 'done'])
    // the check (One repeated, Two with the person, Three) and then the recording of the same three
    await vi.waitFor(() => expect(hits).toEqual(['One', 'Two', 'Three', 'One', 'Two', 'Three']))
    expect(readSavedPath(join(root, 'second', REHEARSAL_DIR, PATH_FILE))).toBeTruthy()
  }, 240000)
})

describe.skipIf(!findChrome())('filming a phone-shaped page while other pictures are taken of it', () => {
  it('keeps every film picture full size, and gives the other picture the part it asked for', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vg-p5f-'))
    const browser = await launch({ width: 390, height: 600, scale: 1080 / 390, mobile: true, userDataDir: join(root, 'profile') })
    try {
      const page = await browser.newPage()
      // a red bar down the right edge: a small picture of the page would not reach it
      await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;height:2000px"><div style="position:fixed;right:0;top:0;width:14px;height:100vh;background:#f00"></div><div style="position:absolute;left:20px;top:100px;width:100px;height:50px;background:#00f"></div>')
      const ordinary = page.screenshot
      const rec = new FrameRecorder(page, join(root, 'frames'))
      await rec.start(1080, Math.round(600 * (1080 / 390)), { sharp: true })
      await new Promise((r) => setTimeout(r, 600))
      for (let i = 0; i < 6; i++) {
        const cut = Buffer.from((await page.screenshot({ type: 'png', clip: { x: 30, y: 110, width: 40, height: 20 }, captureBeyondViewport: false })) as Uint8Array)
        const { data, info } = await sharp(cut).raw().toBuffer({ resolveWithObject: true })
        expect([info.width, info.height]).toEqual([111, 55])
        expect(data[2]).toBeGreaterThan(200)
        expect(data[0]).toBeLessThan(60)
        await new Promise((r) => setTimeout(r, 150))
      }
      await new Promise((r) => setTimeout(r, 800))
      await rec.stop()
      expect(page.screenshot).toBe(ordinary)
      for (const f of readdirSync(join(root, 'frames')).filter((x) => x.endsWith('.jpg'))) {
        const { data, info } = await sharp(join(root, 'frames', f)).raw().toBuffer({ resolveWithObject: true })
        const i = (Math.floor(info.height / 2) * info.width + info.width - 6) * info.channels
        expect(info.width, f).toBe(1080)
        expect(data[i] > 200 && data[i + 1] < 60, f).toBe(true)
      }
    } finally {
      await browser.close()
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    }
  }, 120000)
})

describe('a step nobody answers about', () => {
  it('asks once, still tries its other actions, and keeps what worked', async () => {
    vi.useFakeTimers()
    try {
      const form = parseStepScript('1. click "Checkout", then click "Name", then click "Pay later"\n2. click "Export"')!
      const performed: string[] = []
      const pauses = new Set<string>()
      const live: LivePage = { closed: () => false, ring: async () => undefined, banner: async () => undefined, front: async () => undefined, describe: async () => performed.at(-1) ?? '', watch: async () => ({ active: false }), stopWatching: async () => undefined }
      const deps: RehearsalDeps = {
        live, pauser: new Pauser(), board: () => undefined, pause: (p) => void (p && pauses.add(p.id)),
        perform: async (inp) => {
          const item = inp.script.items[0]
          const label = (item.atoms[0] as { label: string }).label
          performed.push(label)
          const ok = label === 'Export'
          // "Name": something of it worked and something did not
          const some = label === 'Name'
          const r: ItemResult = { item, steps: ok || some ? [{ kind: 'click', selector: `#${label}`, label }] : [], areaText: '', picks: [], seen: [], skipped: ok ? [] : [{ what: label, why: 'no control called that was found' }], parts: [{ done: ok || some, verified: ok || some, changed: ok || some }], status: ok ? 'done' : some ? 'partial' : 'not-done' }
          return { results: [r], actions: 1, skipped: [] }
        }
      }
      const run = rehearseScript({ page: {} as never, gate: {} as never, script: form, log: () => undefined }, deps)
      await vi.advanceTimersByTimeAsync(91_000)
      const out = await run
      expect(pauses.size).toBe(1)
      expect(performed).toEqual(['Checkout', 'Name', 'Pay later', 'Export'])
      expect(out.board.steps.map((s) => s.status)).toEqual(['skipped', 'done'])
      expect(out.board.report).toHaveLength(1)
      expect(out.outcome.results[0].steps.map((s) => s.label)).toEqual(['Name'])
    } finally {
      vi.useRealTimers()
    }
  })
})
