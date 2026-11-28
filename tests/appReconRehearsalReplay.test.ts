import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'puppeteer-core'
import { findChrome, launch } from '../src/main/appRecon/browser'
import { PolicyGate } from '../src/main/appRecon/policy'
import { runPlaybook, type SavedPathHooks } from '../src/main/appRecon/recorder'
import { attachLocators, captureLocator, chooseMatch, matchLocator, pagePath, type Candidate } from '../src/main/appRecon/rehearsal/locator'
import { manualSteps } from '../src/main/appRecon/rehearsal/manual'
import { livePage, type ManualAct } from '../src/main/appRecon/rehearsal/live'
import { controlAt, replayBoard, replayControl, withoutSignIn } from '../src/main/appRecon/rehearsal/replay'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { loadStartState, saveStartState } from '../src/main/appRecon/rehearsal/session'
import type { RehearsalPause } from '../src/shared/rehearsal'
import type { Locator, Playbook, Step } from '../src/shared/appRecon'

/**
 * Phase 2 of the rehearsal: the path that worked is saved control by control, and the recording repeats it. These tests
 * cover how a saved control is found again (and when it must NOT be), and what happens when the page changed under it.
 */

const box = (x: number, y: number, w = 80, h = 30) => ({ x, y, w, h })
const cand = (css: string, more: Partial<Candidate> = {}): Candidate => ({ css, role: 'button', name: '', text: '', tag: 'button', rect: box(0, 0), ...more })

describe('chooseMatch: finding a saved control again', () => {
  const saved: Locator = { role: 'button', name: 'Add to cart', text: 'Add to cart', tag: 'button', css: '#p2 > button', point: { x: 140, y: 215, vw: 1000, vh: 800 } }

  it('takes the control with the same role and name, wherever it moved', () => {
    const m = chooseMatch(saved, [cand('#hdr > button', { name: 'Menu', text: 'Menu' }), cand('main > div:nth-child(4) > button', { name: 'Add to cart', text: 'Add to cart', rect: box(500, 600) })])
    expect(m).toEqual({ css: 'main > div:nth-child(4) > button', by: 'role' })
  })

  it('among several with that name, prefers the one at the saved address, then the one nearest the saved spot', () => {
    const a = cand('#p1 > button', { name: 'Add to cart', rect: box(100, 100) })
    const b = cand('#p2 > button', { name: 'Add to cart', rect: box(700, 700) })
    const c = cand('#p3 > button', { name: 'Add to cart', rect: box(100, 200) })
    expect(chooseMatch(saved, [a, b, c])?.css).toBe('#p2 > button')
    expect(chooseMatch({ ...saved, css: '#gone' }, [a, b, c])?.css).toBe('#p3 > button')
  })

  it('does not take the saved address when it now holds something with other words (changed data)', () => {
    const now = cand('#p2 > button', { name: 'Remove', text: 'Remove' })
    expect(chooseMatch(saved, [now], now)).toBeNull()
  })

  it('takes the saved address when its words only grew (a count added) and the name lookup misses', () => {
    const cart: Locator = { role: 'link', name: 'Cart', text: 'Cart', tag: 'a', css: '#cart' }
    const now = cand('#cart', { role: 'link', tag: 'a', name: 'Cart (2)', text: 'Cart (2)' })
    expect(chooseMatch(cart, [now], now)).toEqual({ css: '#cart', by: 'css' })
  })

  it('falls back to the words on it, on the same kind of element', () => {
    const s: Locator = { text: 'Reports', tag: 'span', css: '#old' }
    expect(chooseMatch(s, [cand('#nav > span', { tag: 'span', role: '', text: 'Reports' }), cand('#x', { tag: 'div', role: '', text: 'Reports' })])).toEqual({ css: '#nav > span', by: 'text' })
  })

  it('uses the saved spot only for a control that never had words (an icon), scaled to the view', () => {
    const icon: Locator = { role: 'button', tag: 'button', css: '#gone', point: { x: 50, y: 40, vw: 500, vh: 400 } }
    const big = cand('#toolbar', { tag: 'button', rect: box(0, 0, 1000, 200) })
    const small = cand('#gear', { tag: 'button', rect: box(90, 70, 20, 20) })
    expect(chooseMatch(icon, [big, small], null, { w: 1000, h: 800 })).toEqual({ css: '#gear', by: 'point' })
    // a control that had a name is never taken by its spot alone
    expect(chooseMatch({ ...icon, name: 'Settings' }, [big, small], null, { w: 1000, h: 800 })).toBeNull()
  })
})

describe('attachLocators: the saved path', () => {
  const at = (css: string, path: string): Locator => ({ css, name: css, path })
  it('gives each step the capture of its address in order, and the next page as its wait condition', () => {
    const steps = [
      { kind: 'click' as const, selector: '#a' },
      { kind: 'wait' as const },
      { kind: 'click' as const, selector: '#b' },
      { kind: 'type' as const, selector: '#a', text: 'hi' },
      { kind: 'type' as const, selector: '#pw', text: '{{secret:password}}' }
    ]
    const out = attachLocators(steps, [
      { selector: '#a', at: at('#a', '/') },
      { selector: '#b', at: at('#b', '/list') },
      { selector: '#a', at: { ...at('#a', '/list'), name: 'search' } },
      { selector: '#pw', at: at('#pw', '/list') }
    ])
    expect(out[0].at?.path).toBe('/')
    expect(out[0].waitFor).toEqual({ path: '/list' })
    expect(out[1].at).toBeUndefined()
    expect(out[2].at?.css).toBe('#b')
    expect(out[2].waitFor).toBeUndefined()
    expect(out[3].at?.name).toBe('search')
    // a saved password is never tied to a page element by the rehearsal
    expect(out[4].at).toBeUndefined()
  })
})

describe('manualSteps: "I\'ll do it" written down', () => {
  const act = (kind: ManualAct['kind'], css: string, more: Partial<ManualAct> = {}): ManualAct => ({ kind, css, role: 'button', name: css, text: '', tag: 'button', x: 1, y: 1, vw: 10, vh: 10, path: '/', ...more })
  it('turns clicks, typing and Enter into steps that carry the exact control', () => {
    const out = manualSteps([act('click', '#open', { name: 'Open filters' }), act('type', '#q', { role: 'textbox', tag: 'input', name: 'Search', value: 'shoes' }), act('enter', '#q'), act('type', '#q', { role: 'textbox', tag: 'input', name: 'Search', value: 'shoes' }), act('select', '#size', { role: 'combobox', tag: 'select', name: 'Size', value: 'L' })])
    expect(out?.map((s) => s.kind)).toEqual(['click', 'type', 'press', 'select'])
    expect(out?.[0]).toMatchObject({ selector: '#open', label: 'Open filters', at: { css: '#open', name: 'Open filters' } })
    expect(out?.[1]).toMatchObject({ text: 'shoes', replace: true })
    expect(out?.[3]).toMatchObject({ text: 'L', label: 'Size' })
  })
  it('is null (the person does it again at the recording) when nothing was seen, or a password was typed', () => {
    expect(manualSteps([])).toBeNull()
    expect(manualSteps([act('type', '#pw', { secret: true }), act('click', '#go')])).toBeNull()
  })
})

describe('withoutSignIn and the step list', () => {
  const plan = {
    playbook: {
      version: 1 as const, title: 't', startUrl: 'https://x.test/login',
      steps: [
        { id: 's1', beat: 0, kind: 'goto', url: 'https://x.test/login', selector: '#u', focus: 'form' },
        { id: 's2', beat: 0, kind: 'type', selector: '#u', text: '{{secret:username}}' },
        { id: 's3', beat: 0, kind: 'type', selector: '#p', text: '{{secret:password}}' },
        { id: 's4', beat: 0, kind: 'click', selector: '#go', intent: 'login-submit' },
        { id: 's5', beat: 0, kind: 'goto', url: 'https://x.test/home', intent: 'navigate', focus: 'page' },
        { id: 's6', beat: 1, kind: 'click', selector: '#r', label: 'Reports' }
      ] as Step[]
    },
    beats: [{ beat: 0, kind: 'login' }, { beat: 1, kind: 'step' }]
  }
  it('drops the sign-in and moves what else its part held to the next part', () => {
    const out = withoutSignIn(plan)
    expect(out.playbook.steps.map((s) => `${s.id}@${s.beat}`)).toEqual(['s5@1', 's6@1'])
    expect(out.beats.map((b) => b.beat)).toEqual([1])
  })
  it('lists the actions of each part, without the sign-in', () => {
    const { board, where } = replayBoard(plan.playbook)
    expect(board.steps.map((s) => s.asked)).toEqual(['Click "Reports"'])
    expect(where.get('s6')).toEqual({ stepId: 'r1', partId: 'r1.1' })
  })
})

// ---------------------------------------------------------------- on a real page

const PAGE = `<!doctype html><body style="font:16px sans-serif;padding:20px">
<nav><a id="home" href="#home">Home</a> <button id="gear" aria-label="Settings">⚙</button></nav>
<ul id="list"><li><span>Apples</span> <button class="buy" data-item="apples">Buy</button></li><li><span>Pears</span> <button class="buy" data-item="pears">Buy</button></li></ul>
<p><label for="q">Search</label> <input id="q"></p>
<button id="save">Save</button> <button id="go">Next step</button>
<output id="out"></output>
<script>
  for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => { out.textContent += (b.dataset.item || b.id) + ';' })
</script>`

describe.skipIf(!findChrome())('a saved path on a real page', () => {
  let browser: Browser
  let page: Page
  const dir = mkdtempSync(join(tmpdir(), 'vg-replay-'))
  const gate = new PolicyGate({ allowedHosts: ['localhost'], readOnly: false, blockedWords: [], advisory: [] })
  const out = () => page.$eval('#out', (e) => e.textContent ?? '')

  beforeAll(async () => {
    browser = await launch({ width: 900, height: 600, scale: 1, userDataDir: join(dir, 'profile') })
    page = await browser.newPage()
  }, 60000)
  beforeEach(async () => {
    await page.setContent(PAGE)
  })
  afterAll(async () => {
    await browser?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  })

  it('writes a control down by role, name, words, address and spot (never what was typed into it)', async () => {
    await page.type('#q', 'private words')
    const q = await captureLocator(page, '#q')
    expect(q).toMatchObject({ role: 'textbox', name: 'Search', tag: 'input', css: '#q' })
    expect(JSON.stringify(q)).not.toContain('private words')
    const gear = await captureLocator(page, '#gear')
    expect(gear).toMatchObject({ role: 'button', name: 'Settings' })
    expect(gear?.point?.vw).toBe(900)
    expect(pagePath('https://x.test/a/b?c=1#d')).toBe('/a/b?c=1#d')
  })

  it('finds the saved control again after the page was rebuilt with other addresses', async () => {
    const saved = (await captureLocator(page, '#save'))!
    // the app redraws: new ids, another order
    await page.evaluate(() => {
      document.querySelector('#save')!.id = 'btn-91'
      document.body.prepend(Object.assign(document.createElement('button'), { textContent: 'Help' }))
    })
    const m = await matchLocator(page, saved, 500)
    expect(m?.by).toBe('role')
    expect(await page.$eval(m!.css, (e) => e.textContent)).toBe('Save')
  })

  it('sees that the data changed: the saved row now holds another item, so nothing is taken', async () => {
    // "Buy" on the second row, saved by its address and its row's position
    const saved = { ...(await captureLocator(page, '#list > li:nth-child(2) > button'))!, name: 'Buy pears', text: 'Buy pears' }
    await page.evaluate(() => { document.querySelector('#list')!.innerHTML = '<li><span>Plums</span> <button class="buy">Delete plums</button></li><li><span>Figs</span> <button class="buy">Delete figs</button></li>' })
    expect(await matchLocator(page, saved, 300)).toBeNull()
  })

  it('"I\'ll do it": what the person clicks and types is seen and saved as steps (a password only as "typed")', async () => {
    const live = livePage(page)
    await live.watch(false, true)
    await page.click('#save')
    await page.type('#q', 'pears')
    await page.keyboard.press('Enter')
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input id="pw" type="password">'))
    await new Promise((r) => setTimeout(r, 200))
    const acts = (await live.watch(false, true)).acts ?? []
    const steps = manualSteps(acts)
    expect(steps?.map((s) => s.kind)).toEqual(['click', 'type', 'press'])
    expect(steps?.[0]).toMatchObject({ selector: '#save', at: { name: 'Save', role: 'button' } })
    expect(steps?.[1]).toMatchObject({ text: 'pears', at: { name: 'Search' } })
    await page.type('#pw', 'hunter2')
    await page.keyboard.press('Enter')
    await new Promise((r) => setTimeout(r, 200))
    const secret = (await live.watch(false, true)).acts ?? []
    expect(JSON.stringify(secret)).not.toContain('hunter2')
    expect(secret.some((a) => a.secret)).toBe(true)
    await live.stopWatching()
  })

  // ------------------------------------------------ the recording: saved control, then decided again, then the person

  const rehearsed = async (sel: string, more: Partial<Step> = {}): Promise<Step> => ({ id: 's1', beat: 0, kind: 'click', selector: sel, label: 'Save', at: (await captureLocator(page, sel))!, ...more })
  const replay = (steps: Step[], saved: SavedPathHooks) =>
    runPlaybook(page, { version: 1, title: 't', startUrl: 'about:blank', steps } as Playbook, { vault: {}, gate, redaction: { selectors: [], values: [] }, pace: 0, saved })
  const calls: string[] = []
  const hooks = (o: Partial<SavedPathHooks> = {}): SavedPathHooks => ({
    redecide: async () => { calls.push('redecide'); return null },
    stuck: async () => { calls.push('stuck'); return 'skip' },
    manual: async () => { calls.push('manual'); return 'skip' },
    ...o
  })
  beforeEach(() => { calls.length = 0 })

  it('repeats a saved control without deciding anything', async () => {
    const st = await rehearsed('#save')
    await page.evaluate(() => { document.querySelector('#save')!.id = 'renamed' })
    const res = await replay([st], hooks())
    expect(res.ok).toBe(true)
    expect(await out()).toBe('renamed;')
    expect(calls).toEqual([])
    expect(res.replayed).toEqual([{ step: 's1', label: 'Save', how: 'saved', by: 'role' }])
  })

  it('a stale control (a pop-up replaced the page) is decided again by its words, and that is said', async () => {
    const st = await rehearsed('#save')
    await page.evaluate(() => {
      document.querySelector('#save')!.remove()
      document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><button id="keep">Keep changes</button></div>')
      document.querySelector('#keep')!.addEventListener('click', () => { document.querySelector('#out')!.textContent += 'keep;' })
    })
    const res = await replay([st], hooks({ redecide: async () => { calls.push('redecide'); return '#keep' } }))
    expect(res.ok).toBe(true)
    expect(calls).toEqual(['redecide'])
    expect(await out()).toBe('keep;')
    expect(res.replayed?.[0].how).toBe('redecided')
  })

  it('when deciding again fails too, the person is asked; what they point at is used', async () => {
    const st = await rehearsed('#save')
    await page.evaluate(() => { document.querySelector('#save')!.textContent = 'Archive' })
    const res = await replay([st], hooks({ stuck: async (_p, _s, why) => { calls.push(`stuck: ${why}`); return { selector: '#go' } } }))
    expect(calls).toEqual(['redecide', 'stuck: "Save" was not found on the page'])
    expect(await out()).toBe('go;')
    expect(res.replayed?.[0].how).toBe('pointed')
  })

  it('no answer from the person: the step is skipped and reported, never done silently, and the film goes on', async () => {
    const st = await rehearsed('#save')
    const next = await rehearsed('#go', { id: 's2', beat: 1, label: 'Next step' })
    await page.evaluate(() => { document.querySelector('#save')!.remove() })
    const res = await replay([st, next], hooks())
    expect(res.ok).toBe(true)
    expect(calls).toEqual(['redecide', 'stuck'])
    expect(res.skipped).toEqual([{ step: 's1', label: 'Save', why: '"Save" was not on the page any more, and it could not be found again' }])
    expect(await out()).toBe('go;')
    expect(res.replayed?.map((r) => r.how)).toEqual(['skipped', 'saved'])
  })

  it('a step done by hand in the rehearsal asks the person again; no answer skips it with a reason', async () => {
    const res = await replay([{ id: 's1', beat: 0, kind: 'handoff', manual: 'solve the puzzle' }], hooks())
    expect(calls).toEqual(['manual'])
    expect(res.skipped?.[0].why).toMatch(/done by hand in the rehearsal/)
  })

  it('types into the saved box found again, after its label moved', async () => {
    const st: Step = { id: 's1', beat: 0, kind: 'type', selector: '#q', label: 'Search', text: 'pears', at: (await captureLocator(page, '#q'))! }
    await page.evaluate(() => { document.querySelector('#q')!.id = 'search-2'; document.querySelector('label')!.htmlFor = 'search-2' })
    const res = await replay([st], hooks())
    expect(res.ok).toBe(true)
    expect(await page.$eval('#search-2', (e) => (e as HTMLInputElement).value)).toBe('pears')
    expect(calls).toEqual([])
  })
})

describe.skipIf(!findChrome())('a recording paused on a stale step (the person helps through a picture)', () => {
  let browser: Browser
  let page: Page
  const dir = mkdtempSync(join(tmpdir(), 'vg-replay-pause-'))
  beforeAll(async () => {
    browser = await launch({ width: 900, height: 600, scale: 1, userDataDir: join(dir, 'profile') })
    page = await browser.newPage()
  }, 60000)
  beforeEach(async () => {
    await page.setContent(PAGE)
  })
  afterAll(async () => {
    await browser?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  })

  const control = (pauser: Pauser, seen: RehearsalPause[], held: string[]) =>
    replayControl({
      page, pauser, playbook: { version: 1, title: 't', startUrl: 'about:blank', steps: [{ id: 's1', beat: 0, kind: 'click', label: 'Save' }] },
      board: () => undefined, pause: (p) => { if (p) seen.push(p) },
      hold: () => held.push('hold'), resume: () => held.push('resume'),
      redecide: async () => null, takeOver: async () => null
    })
  const step: Step = { id: 's1', beat: 0, kind: 'click', label: 'Save' }

  it('shows a picture of the page; a click on it picks the control there, and the film was on hold meanwhile', async () => {
    const pauser = new Pauser({ timeoutMs: 20000 })
    const seen: RehearsalPause[] = []
    const held: string[] = []
    const c = control(pauser, seen, held)
    const box = await page.$eval('#go', (e) => { const r = e.getBoundingClientRect(); return { fx: (r.x + r.width / 2) / innerWidth, fy: (r.y + r.height / 2) / innerHeight } })
    const answer = c.saved.stuck(page, step, '"Save" was not found on the page')
    await vi.waitFor(() => expect(seen.at(-1)?.mode).toBe('asking'), { timeout: 5000 })
    expect(seen.at(-1)?.shot).toMatch(/^data:image\/jpeg;base64,/)
    expect(pauser.answer(seen.at(-1)!.id, 'point')).toBe(true)
    await vi.waitFor(() => expect(seen.at(-1)?.mode).toBe('pointing'), { timeout: 5000 })
    expect(pauser.place(seen.at(-1)!.id, box)).toBe(true)
    expect(await answer).toEqual({ selector: '#go' })
    expect(held).toEqual(['hold', 'resume'])
    expect(c.report.join(' ')).toMatch(/you pointed at it/)
  })

  it('nobody answers: skipped, said in the report, and the film goes on', async () => {
    const pauser = new Pauser({ timeoutMs: 400 })
    const held: string[] = []
    const c = control(pauser, [], held)
    expect(await c.saved.stuck(page, step, '"Save" was not found on the page')).toBe('skip')
    expect(held).toEqual(['hold', 'resume'])
    expect(c.report[0]).toMatch(/skipped while filming.*nobody answered within 0 seconds/)
  })

  it('a step done by hand in the rehearsal, and no window can be opened: skipped with that reason', async () => {
    const c = control(new Pauser({ timeoutMs: 400 }), [], [])
    expect(await c.saved.manual(page, { id: 's1', beat: 0, kind: 'handoff', manual: 'solve the puzzle' })).toBe('skip')
    expect(c.report[0]).toMatch(/solve the puzzle.*could not be opened/)
  })

  it('finds the control under a spot, inside a shadow root too', async () => {
    await page.evaluate(() => {
      const host = document.createElement('div')
      document.body.appendChild(host)
      host.attachShadow({ mode: 'open' }).innerHTML = '<button id="deep" style="position:fixed;left:600px;top:500px">Deep</button>'
    })
    const sel = await controlAt(page, { fx: 610 / 900, fy: 510 / 600 })
    expect(sel).toMatch(/>>> #deep$/)
  })
})

describe.skipIf(!findChrome())('the start the recording repeats (what the app kept in the browser)', () => {
  let browser: Browser
  let page: Page
  let server: Server
  let url = ''
  const dir = mkdtempSync(join(tmpdir(), 'vg-replay-state-'))
  const box = { lock: (t: string) => Buffer.from(t.split('').reverse().join('')), unlock: (b: Buffer) => b.toString().split('').reverse().join('') }
  beforeAll(async () => {
    server = createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>board</title><p>board</p>') })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
    browser = await launch({ width: 900, height: 600, scale: 1, userDataDir: join(dir, 'profile') })
    page = await browser.newPage()
    await page.goto(url)
  }, 60000)
  afterAll(async () => {
    await browser?.close()
    server?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  })

  it('keeps the board as it was before the rehearsal moved a card, and puts it back for the recording', async () => {
    await page.evaluate(() => { localStorage.clear(); localStorage.setItem('board', '{"done":[]}'); localStorage.setItem('token', 't1') })
    expect(await saveStartState(page, dir, box)).toBe(2)
    expect(readFileSync(join(dir, 'vg-start-state.bin'), 'utf8')).not.toContain('"token"')
    // the rehearsal moves the card
    await page.evaluate(() => { localStorage.setItem('board', '{"done":["Fix login redirect"]}'); localStorage.setItem('extra', 'x') })
    expect(await loadStartState(page, dir, box)).toBe(2)
    expect(await page.evaluate(() => [localStorage.getItem('board'), localStorage.getItem('token'), localStorage.getItem('extra')])).toEqual(['{"done":[]}', 't1', null])
  })

  it('keeps nothing when the computer cannot lock it, and puts nothing back on another site', async () => {
    const other = mkdtempSync(join(tmpdir(), 'vg-replay-state2-'))
    expect(await saveStartState(page, other, null)).toBe(0)
    expect(await loadStartState(page, other, box)).toBe(-1)
    await page.goto('about:blank')
    expect(await loadStartState(page, dir, box)).toBe(-1)
    rmSync(other, { recursive: true, force: true })
  })
})
