import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'puppeteer-core'

// (the app's own encryption, which keeps the check's sign-in for the recording, only exists inside the app)
vi.mock('electron', () => ({
  default: { safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() } }
}))

import { canShowWindow, findChrome, launch } from '../src/main/appRecon/browser'
import { interpretGuardrails, PolicyGate } from '../src/main/appRecon/policy'
import { hintAtoms, hintSpecs, locateByHint } from '../src/main/appRecon/rehearsal/hint'
import type { LivePage, Picked } from '../src/main/appRecon/rehearsal/live'
import { makeVideo } from '../src/main/appRecon/rehearsal/make'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { editedItem, rehearseScript, type RehearsalDeps } from '../src/main/appRecon/rehearsal/runner'
import { asksToSignIn } from '../src/main/appRecon/rehearsal/signin'
import { runAppRecording, type RunHooks, type RunInput } from '../src/main/appRecon/run'
import type { ItemResult, ScriptInput, ScriptOutcome } from '../src/main/appRecon/script'
import { parseStepScript } from '../src/main/appRecon/stepScript'
import type { RehearsalBoard, RehearsalPause } from '../src/shared/rehearsal'
import type { Atom, Playbook } from '../src/shared/appRecon'
import { DEMO_PASS, DEMO_USER, startAppSite, type AppSite } from './fixtures/appSite'

/**
 * Phase 4 of the rehearsal: "Say" retries one step with the person's hint; a step that already ran can be changed (the
 * ones before it are repeated from what was saved, with no model, and the rest done again); and a film shows signing in
 * when signing in is one of the person's steps.
 */

const script = (text = '1. click "Reports"\n2. click "OK"\n3. click "Export"') => parseStepScript(text)!
const atomOf = (line: string): Atom => script(`1. ${line}\n2. click "OK"`).items[0].atoms[0]

describe('the pause: typed words, typing, and asking to change a step', () => {
  it('takes typed words only where a pause asks for them', async () => {
    const p = new Pauser()
    const waiting = p.wait({ id: 'a', accept: ['skip'] })
    expect(p.say('a', 'the blue one')).toBe(false)
    p.answer('a', 'skip')
    await waiting
    const says = p.wait({ id: 'b', accept: ['skip'], says: true })
    expect(p.say('a', 'x')).toBe(false)
    expect(p.say('b', '   ')).toBe(false)
    expect(p.say('b', ' the blue one ')).toBe(true)
    expect(await says).toEqual({ type: 'said', text: 'the blue one' })
  })

  it('waits on while the person types', async () => {
    vi.useFakeTimers()
    try {
      const p = new Pauser()
      let over = false
      void p.wait({ id: 'a', accept: ['skip'], says: true }).then(() => (over = true))
      await vi.advanceTimersByTimeAsync(80_000)
      expect(p.touch('a')).toBe(true)
      await vi.advanceTimersByTimeAsync(80_000)
      expect(over).toBe(false)
      await vi.advanceTimersByTimeAsync(11_000)
      expect(over).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends an editable pause when a change is asked for, also when asked just before it began', async () => {
    const p = new Pauser()
    const first = p.wait({ id: 'a', accept: ['skip'], editable: true })
    p.requestEdit('s2')
    expect(await first).toEqual({ type: 'edit' })
    expect(p.takeEdit()).toBe('s2')
    expect(p.takeEdit()).toBeNull()
    p.requestEdit('s1')
    expect(await p.wait({ id: 'b', accept: ['skip'], editable: true })).toEqual({ type: 'edit' })
  })
})

describe('reading a hint', () => {
  it('takes the name, the colour and the place out of it', () => {
    const specs = hintSpecs(atomOf('click `Order`'), 'it’s the blue button at the bottom')
    expect(specs.some((s) => /blue/.test(s.target) && s.region === 'bottom')).toBe(true)
    expect(hintSpecs(atomOf('click `Order`'), 'it’s the blue Add to cart button at the bottom')[0]).toMatchObject({ target: 'Add to cart', region: 'bottom' })
    // a name in quotes comes first
    expect(hintSpecs(atomOf('click `Order`'), 'I mean "Buy now" at the top')[0]).toMatchObject({ target: 'Buy now', region: 'top' })
    expect(hintSpecs(atomOf('type "x" in the search box'), 'the box on the right').every((s) => s.kind === 'type')).toBe(true)
  })

  it('does an action that uses no control the way the hint says it', () => {
    expect(hintAtoms(atomOf('press Ctrl+K'), 'press the Escape key')[0]).toMatchObject({ action: 'key' })
    expect(hintAtoms(atomOf('scroll down'), 'it takes a moment')[0]).toMatchObject({ action: 'scroll' })
    expect(hintAtoms(atomOf('click `Order`'), 'the blue one')).toEqual([])
  })

  it('keeps the step’s number when its words are changed', () => {
    const old = { ...script().items[1], written: 5 }
    expect(editedItem(old, 'click `Cancel`')).toMatchObject({ n: old.n, written: 5, said: 'click `Cancel`', atoms: [{ action: 'click', label: 'Cancel' }] })
    expect(editedItem(old, 'florb the zib').atoms).toEqual([])
    expect(editedItem(old, 'florb the zib').unread.length + (editedItem(old, 'florb the zib').goal ? 1 : 0)).toBeGreaterThan(0)
  })
})

describe('signing in as one of the person’s steps', () => {
  it('is noticed however it is written, and signing out is not it', () => {
    for (const t of ['log in', 'sign in with the test account', 'Log into the app', 'click `Sign in`', 'press the "Login" button', 'show how a customer signs in']) expect(asksToSignIn(script(`1. ${t}\n2. click "OK"`)), t).toBe(true)
    expect(asksToSignIn(script('1. click `Reports`\n2. log out\n3. open the blog index'))).toBe(false)
    expect(asksToSignIn(null)).toBe(false)
  })
})

// ---------------------------------------------------------------- Say, with a stand-in for the browser

function stage(o: { fails: string[]; say: string[]; found?: Picked | null }) {
  const performed: string[] = []
  const hints: string[] = []
  const pauses: RehearsalPause[] = []
  const pauser = new Pauser()
  const asked = new Set<string>()
  const says = [...o.say]
  const live: LivePage = { closed: () => false, ring: async () => undefined, banner: async () => undefined, front: async () => undefined, describe: async () => performed.at(-1) ?? '', watch: async () => ({ active: false }), stopWatching: async () => undefined }
  const perform = async (inp: ScriptInput): Promise<ScriptOutcome> => {
    const item = inp.script.items[0]
    const atom = item.atoms[0] as { label: string }
    performed.push(atom.label)
    await inp.aim!({ selector: '#x', label: atom.label, press: true })
    const failed = o.fails.includes(atom.label)
    const result: ItemResult = { item, steps: failed ? [] : [{ kind: 'click', selector: '#x', label: atom.label }], areaText: '', picks: [], skipped: failed ? [{ what: 'it', why: 'no control called that was found' }] : [], seen: [], parts: [{ done: !failed, verified: !failed, changed: !failed }], status: failed ? 'not-done' : 'done' }
    return { results: [result], actions: failed ? 0 : 1, skipped: [] }
  }
  const deps: RehearsalDeps = {
    live,
    pauser,
    perform,
    fix: async (_i, _a, picks) => ({ steps: [{ kind: 'click', selector: picks[0].selector, label: picks[0].label }], did: `Clicked "${picks[0].label}"`, changed: true }),
    locate: async (_atom, hint) => {
      hints.push(hint)
      return hint.includes('nowhere') ? null : (o.found ?? { selector: '#yes', label: 'Yes', x: 1, y: 1, fx: 0.5, fy: 0.5 })
    },
    board: () => undefined,
    pause: (p) => {
      if (!p || asked.has(p.id)) return
      asked.add(p.id)
      pauses.push(p)
      const text = says.shift()
      if (text) queueMicrotask(() => pauser.say(p.id, text))
      else queueMicrotask(() => pauser.answer(p.id, 'skip'))
    }
  }
  const run = () => rehearseScript({ page: {} as never, gate: {} as never, script: script(), log: () => undefined }, deps)
  return { run, performed, hints, pauses }
}

describe('Say', () => {
  it('retries only the paused step with the hint, and saves what worked like any other fix', async () => {
    const s = stage({ fails: ['OK'], say: ['the green button'] })
    const out = await s.run()
    expect(s.performed).toEqual(['Reports', 'OK', 'Export'])
    expect(s.hints).toEqual(['the green button'])
    expect(out.board.steps.map((x) => x.status)).toEqual(['done', 'done', 'done'])
    expect(out.board.steps[1].parts[0].did).toContain('from your hint')
    expect(out.fixes).toMatchObject([{ step: 2, how: 'say', steps: [{ selector: '#yes' }] }])
    expect(out.outcome.results[1].steps).toMatchObject([{ kind: 'click', selector: '#yes' }])
    expect(out.board.report[0]).toContain('fixed with your hint')
  })

  it('asks again when the hint finds nothing', async () => {
    const s = stage({ fails: ['OK'], say: ['nowhere', 'the green button'] })
    const out = await s.run()
    expect(s.pauses).toHaveLength(2)
    expect(s.pauses[1].message).toContain('from your hint')
    expect(out.board.steps[1].status).toBe('done')
  })
})

// ---------------------------------------------------------------- real pages

const PAGE = `<!doctype html><meta charset="utf-8"><title>Five buttons</title><body style="font:20px system-ui;margin:30px">
<h1>Five buttons</h1>
${['One', 'Two', 'Two B', 'Three', 'Four', 'Five'].map((n) => `<button style="font-size:20px;margin:6px" onclick="fetch('/hit/${n.replace(' ', '')}');document.getElementById('log').textContent+=' pressed ${n};'">${n}</button>`).join('')}
<p id="log"></p>
<div style="position:fixed;left:40px;top:40%"><button style="background:#d22;color:#fff">Order</button> <button aria-label="Blue" style="width:26px;height:26px;border-radius:50%;background:#1447e6"></button> <button id="cart" style="background:#1447e6;color:#fff">Add to basket</button></div>
<div style="position:fixed;left:40px;bottom:20px"><button id="blue" style="background:#1447e6;color:#fff">Continue</button> <button style="background:#d22;color:#fff">Cancel</button></div>`

describe.skipIf(!findChrome() || !canShowWindow())('on a real page', () => {
  let server: Server
  let url = ''
  let root = ''
  const hits: string[] = []
  let browser: Browser
  let page: Page
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith('/hit/')) hits.push(req.url.slice(5))
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(req.url === '/' ? PAGE : '')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://localhost:${(server.address() as { port: number }).port}/`
    root = mkdtempSync(join(tmpdir(), 'vg-p4-'))
    browser = await launch({ width: 1000, height: 700, scale: 1, userDataDir: join(root, 'hint') })
    page = await browser.newPage()
    await page.goto(url)
  }, 120000)
  afterAll(async () => {
    await browser?.close()
    server?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }, 60000)

  it('Say finds "the blue button at the bottom" with no model', async () => {
    const gate = new PolicyGate(interpretGuardrails('', [url], {}).guardrails)
    const found = await locateByHint({ page, gate, log: () => undefined }, atomOf('click `Submit order form`'), 'it’s the blue button at the bottom', 'Click "Submit order form"')
    expect(found).toBeTruthy()
    expect(await page.$eval(found!.selector, (e) => e.id)).toBe('blue')
  })

  it('Say takes the name in a hint before its colour', async () => {
    const gate = new PolicyGate(interpretGuardrails('', [url], {}).guardrails)
    const found = await locateByHint({ page, gate, log: () => undefined }, atomOf('click `Purchase this now`'), 'it’s the blue Add to basket button', 'Click "Purchase this now"')
    expect(await page.$eval(found!.selector, (e) => e.id)).toBe('cart')
  })

  it('Say tells the model looking at the screen what the person said', async () => {
    const seen: string[] = []
    const gate = new PolicyGate(interpretGuardrails('', [url], {}).guardrails)
    const found = await locateByHint(
      { page, gate, log: () => undefined, vision: async (r) => { seen.push(r.said); return r.candidates.find((c) => c.text === 'Cancel')!.i } },
      atomOf('click `Order`'), 'the one that stops it', 'Click "Order"'
    )
    expect(seen[0]).toContain('the one that stops it')
    expect(found?.label).toBe('Cancel')
  })

  it('changing step 2 of 5 repeats step 1 from the saved path, with no model, and does steps 2 to 5 again', async () => {
    hits.length = 0
    const logs: string[] = []
    let modelCalls = 0
    const chat = { supportsVision: () => true, generateJSON: async () => { modelCalls++; return { index: null } } }
    const pauser = new Pauser()
    const pauses: RehearsalPause[] = []
    let board: RehearsalBoard | null = null
    let asked = false
    const out = await runAppRecording(
      {
        runDir: join(root, 'edit'), startUrl: url, context: ['One', 'Two', 'Three', 'Four', 'Five'].map((n, i) => `${i + 1}. click \`${n}\``).join('\n'),
        mode: 'walkthrough', signIn: 'none', guardrailText: '', checks: {}, depth: 'quick', chat: chat as never, speech: null,
        rehearse: {
          pauser,
          board: (b) => {
            board = b
            // the person presses Edit on step 2 while step 3 is being done
            if (!asked && b.steps[2]?.status === 'running') {
              asked = true
              expect(b.steps[1].editable).toBe(true)
              expect(b.steps[3].editable).toBe(false)
              pauser.requestEdit('s2')
            }
          },
          pause: (p) => {
            if (!p || pauses.some((x) => x.id === p.id)) return
            pauses.push(p)
            if (p.kind === 'edit') setTimeout(() => pauser.say(p.id, 'click `Two B`'), 50)
          }
        }
      },
      { progress: () => undefined, log: (m) => logs.push(m.trim()), handoff: async () => undefined }
    )
    expect(pauses.map((p) => p.kind)).toEqual(['edit'])
    expect(pauses[0].text).toBe('click `Two`')
    // first go: 1, 2, 3. Then step 1 once more from what was saved, and 2 (changed) to 5 live
    await vi.waitFor(() => expect(hits).toEqual(['One', 'Two', 'Three', 'One', 'TwoB', 'Three', 'Four', 'Five']))
    const decided = (n: number) => logs.filter((l) => l.startsWith(`step ${n}:`)).length
    const once = decided(1)
    expect([1, 2, 3, 4, 5].map(decided)).toEqual([1, 2, 2, 1, 1].map((k) => k * once))
    expect(modelCalls).toBe(0)
    expect(board!.steps.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done', 'done'])
    expect(board!.steps.every((s) => !s.editable)).toBe(true)
    expect(out.rehearsal?.board.report.join(' ')).toContain('Step 2 was changed to "click `Two B`"')
    const saved = (JSON.parse(readFileSync(join(root, 'edit', 'playbook.json'), 'utf8')) as Playbook).steps.filter((s) => s.kind === 'click')
    expect(saved.map((s) => s.label)).toEqual(['One', 'Two B', 'Three', 'Four', 'Five'])
    expect(saved.every((s) => !!s.at)).toBe(true)
  }, 180000)

  describe('the recording after a check on an app with a sign-in', () => {
    let site: AppSite
    beforeAll(async () => {
      site = await startAppSite()
    }, 60000)
    afterAll(async () => {
      await site?.close()
    })

    const make = async (name: string, context: string, start = '/login') => {
      const before = site.state.logins
      const inp: RunInput = {
        runDir: join(root, name), startUrl: `${site.url}${start}`, context, mode: 'walkthrough', signIn: 'saved', vault: { username: DEMO_USER, password: DEMO_PASS },
        guardrailText: '', checks: {}, depth: 'quick', chat: null, speech: null, stopAfter: 'record', keepFiles: false
      }
      const hooks: RunHooks = { progress: () => undefined, handoff: async () => undefined, log: (m) => process.env.P4LOG && console.log(`[${name}] ${m}`) }
      const out = await makeVideo(inp, hooks, { runner: runAppRecording, canRehearse: true, watch: false, view: { pauser: new Pauser(), board: () => undefined, pause: () => undefined }, onRecording: () => undefined })
      const replay = JSON.parse(readFileSync(join(root, name, 'replay.json'), 'utf8')) as { skipped: unknown[] }
      const take = JSON.parse(readFileSync(join(root, name, 'take.json'), 'utf8')) as { log: Array<{ note: string }>; navigations: Array<{ url: string }>; redactionMisses: number }
      return { out, logins: site.state.logins - before, replay, take }
    }

    it('starts signed out and films the sign-in when it is one of the steps (password hidden)', async () => {
      const r = await make('signin-step', '1. log in\n2. click `Customers`')
      // once in the check, once on camera
      expect(r.logins).toBe(2)
      expect(r.out.plan.playbook.steps.some((s) => s.text === '{{secret:password}}')).toBe(true)
      expect(r.out.plan.beats[0].kind).toBe('login')
      expect(r.take.navigations[0].url).toContain('/login')
      expect(r.take.redactionMisses).toBe(0)
      expect(r.replay.skipped).toEqual([])
      expect(r.out.plan.notes.join(' ')).toContain('starts signed out')
      expect(existsSync(join(root, 'signin-step', 'rehearsal', 'profile'))).toBe(false)
    }, 240000)

    it('stays signed in from the check when signing in is not one of the steps', async () => {
      // (this app shows its sign-in page to anyone: the page the steps begin on is what tells)
      const r = await make('signin-carried', '1. click `Customers`\n2. click `Home`')
      expect(r.logins).toBe(1)
      expect(r.out.plan.playbook.steps.some((s) => s.text === '{{secret:password}}')).toBe(false)
      expect(r.out.plan.notes.join(' ')).toContain('still signed in')
      expect(r.take.navigations[0].url).toContain('/app')
      expect(r.replay.skipped).toEqual([])
    }, 240000)
  })
})
