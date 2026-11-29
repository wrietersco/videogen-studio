import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountFor, stepsLeftOver } from '../src/main/appRecon/agent/brief'
import { planStage, type PariHooks } from '../src/main/appRecon/agent/loop'
import { canShowWindow, findChrome } from '../src/main/appRecon/browser'
import { makeVideo } from '../src/main/appRecon/rehearsal/make'
import { isNavTour } from '../src/main/appRecon/rehearsal/navTour'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { boardFor } from '../src/main/appRecon/rehearsal/runner'
import { runAppRecording, type RunHooks, type RunInput } from '../src/main/appRecon/run'
import { parseStepScript, withUnplacedSteps } from '../src/main/appRecon/stepScript'
import { withoutProductionSentences } from '../src/main/appRecon/aiMedia'
import type { DecisionRequest, FilmPlan } from '../src/shared/agentBrief'
import type { Playbook } from '../src/shared/appRecon'
import type { RehearsalBoard, RehearsalPause } from '../src/shared/rehearsal'

/**
 * An instruction the brief reader cannot place is not dropped, and nothing is asked about it before the check: it is a
 * step of the check, in its place, marked "not sure", tried on the real page, and the person is asked there if it fails.
 */

const LEFT = 'then from the left navigation, briefly tell about all other perspectives we have on surah fatiha.'
/** the brief a person typed (v0.3.60 dropped its second instruction and asked about it before anything was opened) */
const brief = (url: string) => `\`\`\`
on \`${url}\` page, click \`Spin\`  button to let the chart rotate and then with voiceover explain how Allah has paired Surah Fatiha's verses, and what message does it give.

--

${LEFT}

--

NO MUSIC IN BACKGROUND`

const URL_ = 'https://example.test/fatihah.html'

const pari = (more: Partial<PariHooks> = {}) => {
  const asked: DecisionRequest[] = []
  const plans: FilmPlan[] = []
  const hooks: PariHooks = {
    mode: 'ask',
    capabilities: { access: 'programmatic', jobs: [], limits: [] },
    emit: (e) => void (e.kind === 'pari-plan' && plans.push(e.plan)),
    decide: async (r) => {
      asked.push(...r)
      return r.map((x) => ({ id: x.id, option: x.autopick, auto: false }))
    },
    ...more
  }
  return { hooks, asked, plans }
}
const read = (h: PariHooks) => planStage({ context: brief(URL_), startUrl: URL_, startUrls: [URL_], mode: 'walkthrough', targetSec: 44 }, { chat: null, secrets: [], say: () => undefined }, h)

describe('an instruction that cannot be placed', () => {
  it('is not asked about when the steps are checked on the page; it is shown as one to try there', async () => {
    const p = pari({ stepsLater: true })
    const out = await read(p.hooks)
    expect(p.asked.filter((r) => r.topic === 'unplaced')).toEqual([])
    expect(out.plan.later).toHaveLength(1)
    expect(out.plan.later![0]).toContain('briefly tell about all other perspectives')
    expect(out.plan.unplaced).toEqual([])
    expect(p.plans[0].later).toEqual(out.plan.later)
  })

  it('is still asked about when nothing is checked first', async () => {
    const p = pari()
    const out = await read(p.hooks)
    expect(p.asked.map((r) => r.topic)).toContain('unplaced')
    expect(out.plan.later).toBeUndefined()
  })

  it('becomes a step where it was written, in the person’s words, after the step before it', () => {
    const typed = withoutProductionSentences(brief(URL_))
    const script = withUnplacedSteps(typed, null, [LEFT])!
    expect(script.items.map((i) => [i.n, !!i.unplaced])).toEqual([[1, false], [2, true]])
    expect(script.items[0].atoms).toMatchObject([{ action: 'open', url: URL_ }, { action: 'click', label: 'Spin' }])
    expect((script.items[0].atoms[1] as { find: { within?: string[] } }).find.within).toBeUndefined()
    expect(script.items[0].explain).toContain('how Allah has paired')
    expect(script.items[1].said).toBe(LEFT.replace(/\.$/, ''))
    expect(script.items[1].goal).toMatch(/^from the left navigation/)
  })

  it('goes into its place in a numbered list too', () => {
    const typed = 'First dance with the owl.\n\n1. click `A`\n2. click `B`\n\nThen wiggle the left menu.\n\n3. click `C`'
    const script = withUnplacedSteps(typed, parseStepScript(typed), ['First dance with the owl', 'Then wiggle the left menu'])!
    expect(script.items.map((i) => (i.unplaced ? `?${i.said}` : i.said))).toEqual(['?First dance with the owl', 'click `A`', 'click `B`', '?Then wiggle the left menu', 'click `C`'])
    expect(new Set(script.items.map((i) => i.written ?? i.n)).size).toBe(5)
  })

  it('leaves out what only says how the film should sound', () => {
    const typed = '# voiceover\n\nTerse. Say each word naturally.\n\n# steps\n\n1. click `A`\n2. click `B`\n\nNo fluff.\n\nThen show every tab on the left.'
    const plan = accountFor(typed, { goal: '', kind: 'walkthrough', segments: [], music: { none: false, description: '', instruments: [], ambience: [] } as never, voice: {}, look: { style: null, noAbstract: false }, unplaced: [], source: 'rules' })
    const left = stepsLeftOver(typed, { ...plan, unplaced: ['Say each word naturally', 'No fluff', 'Then show every tab on the left'] })
    expect(left).toEqual(['Then show every tab on the left'])
  })

  it('starts as "not sure" in the step list', () => {
    const script = withUnplacedSteps(withoutProductionSentences(brief(URL_)), null, [LEFT])!
    const board = boardFor(script.items)
    expect(board.steps.map((s) => s.status)).toEqual(['pending', 'unsure'])
    expect(board.steps[1].asked).toContain('all other perspectives')
    expect(board.steps[1].did).toContain('try it on the page')
  })

  it('knows a request to be shown round a menu', () => {
    expect(isNavTour('from the left navigation, briefly tell about all other perspectives we have')).toBe(true)
    expect(isNavTour('show every tab in the top menu')).toBe(true)
    expect(isNavTour('click all the lines')).toBe(false)
    expect(isNavTour('dance with the owl')).toBe(false)
  })
})

// ---------------------------------------------------------------- on a real page

const PAGE = `<!doctype html><meta charset="utf-8"><title>Reading guide</title>
<style>body{font:16px system-ui;margin:0}nav{position:fixed;left:0;top:60px;width:220px}nav a{display:block;padding:8px 14px}main{margin-left:240px;padding:20px}section{height:420px}</style>
<nav id="rail"><a class="on" href="#intro"><b>00</b><br><span>Reading guide</span></a>
<a href="#shape" onclick="fetch('/hit/shape')"><b>01</b><br><span>The shape of the surah</span><br><small>every word as a column</small></a>
<a href="#fold" onclick="fetch('/hit/fold')"><b>02</b><br><span>The fold</span></a></nav>
<main><button onclick="fetch('/hit/spin');this.textContent='Spinning'">Spin</button><button onclick="fetch('/hit/owl');document.getElementById('o').textContent='Hoot'">Owl</button><p id="o"></p>
<section id="intro"><h2>Intro</h2></section><section id="shape"><h2>Shape</h2></section><section id="fold"><h2>Fold</h2></section></main>`

describe.skipIf(!findChrome() || !canShowWindow())('on a real page, with no AI', () => {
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
    root = mkdtempSync(join(tmpdir(), 'vg-unpl-'))
  }, 60000)
  afterAll(() => {
    server?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  })

  const make = async (name: string, context: string, answer?: (p: RehearsalPause, pauser: Pauser) => void) => {
    hits.length = 0
    const p = pari()
    const pauser = new Pauser()
    const pauses: RehearsalPause[] = []
    const boards: RehearsalBoard[] = []
    const hooks: RunHooks = { progress: () => undefined, handoff: async () => undefined }
    const inp: RunInput = { runDir: join(root, name), startUrl: url, context, mode: 'walkthrough', signIn: 'none', guardrailText: '', checks: {}, depth: 'quick', chat: null, speech: null, stopAfter: 'record', pari: p.hooks }
    const out = await makeVideo(inp, hooks, {
      runner: runAppRecording, canRehearse: true, watch: false, onRecording: () => undefined,
      view: { pauser, board: (b) => boards.push(b), pause: (x) => { if (x && !pauses.some((y) => y.id === x.id)) { pauses.push(x); setTimeout(() => answer?.(x, pauser), 50) } } }
    })
    const clicks = (JSON.parse(readFileSync(join(root, name, 'rehearsal', 'playbook.json'), 'utf8')) as Playbook).steps.filter((s) => s.kind === 'click').map((s) => s.label)
    return { out, pauses, boards, clicks, asked: p.asked }
  }

  it('goes round the left menu for the left-over instruction, saves it, and films it', async () => {
    const r = await make('tour', brief(url))
    expect(r.asked.filter((x) => x.topic === 'unplaced')).toEqual([])
    expect(r.boards[0].steps.map((s) => s.status)).toEqual(['pending', 'unsure'])
    expect(r.pauses).toEqual([])
    expect(r.out.rehearsal?.board.steps.map((s) => s.status)).toEqual(['done', 'done'])
    // every entry but the page being shown, each saved as an exact press
    expect(r.clicks).toEqual(['Spin', 'The shape of the surah', 'The fold'])
    const replay = JSON.parse(readFileSync(join(root, 'tour', 'replay.json'), 'utf8')) as { skipped: unknown[] }
    expect(replay.skipped).toEqual([])
    // once in the check, once on camera
    await vi.waitFor(() => expect(hits).toEqual(['spin', 'shape', 'fold', 'spin', 'shape', 'fold']))
    // told briefly: the entries are named together, in one part of the film
    expect(r.out.plan.beats.some((b) => /ways to look: The shape of the surah, The fold\./.test(b.fallback))).toBe(true)
    expect(r.out.plan.beats).toHaveLength(2)
  }, 240000)

  it('pauses on it when it cannot be done, and the person’s fix is in the video', async () => {
    const r = await make('owl', 'click `Spin` button.\n\nthen from the far corner, briefly tell about the wise bird.', (p, pauser) => pauser.say(p.id, 'the "Owl" button'))
    expect(r.asked.filter((x) => x.topic === 'unplaced')).toEqual([])
    expect(r.pauses).toHaveLength(1)
    expect(r.pauses[0]).toMatchObject({ stepId: 's2', mode: 'asking' })
    expect(r.pauses[0].message).toContain('could not work out')
    expect(r.out.rehearsal?.board.steps.map((s) => s.status)).toEqual(['done', 'done'])
    expect(r.clicks).toEqual(['Spin', 'Owl'])
    await vi.waitFor(() => expect(hits).toEqual(['spin', 'owl', 'spin', 'owl']))
  }, 240000)
})
