import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'puppeteer-core'
import { findChrome, launch } from '../src/main/appRecon/browser'
import { PolicyGate } from '../src/main/appRecon/policy'
import { performPointed } from '../src/main/appRecon/rehearsal/fix'
import { livePage, type Picked } from '../src/main/appRecon/rehearsal/live'
import { parseStepScript } from '../src/main/appRecon/stepScript'
import type { Atom, FindSpec } from '../src/shared/appRecon'

/**
 * "Point" on a real page: the person points at a text box or a drop-down, and the engine does the step on it. Each test
 * reads the page afterwards, so a fix that only claims to have worked fails.
 */

const PAGE = `<!doctype html><body style="font:16px sans-serif;padding:30px">
<p><label for="name">Your name</label> <input id="name" value="old"></p>
<p><textarea id="notes" aria-label="Notes">first </textarea></p>
<p><label for="size">Size</label> <select id="size"><option>S</option><option selected>M</option><option>L</option><option>XL</option></select> <span id="chosen">M</span></p>
<div><button id="plan" aria-haspopup="listbox">Plan: Free</button>
  <ul id="list" role="listbox" hidden><li role="option">Free</li><li role="option">Team</li></ul></div>
<script>
  size.onchange = () => (chosen.textContent = size.value)
  plan.onclick = () => (list.hidden = !list.hidden)
  list.onclick = (e) => { if (e.target.matches('li')) { plan.textContent = 'Plan: ' + e.target.textContent; list.hidden = true } }
</script>`

const find = (target: string, kind: FindSpec['kind']): FindSpec => ({ target, kind })
const pointed = (selector: string, label: string): Picked => ({ selector, label, x: 0, y: 0, fx: 0.5, fy: 0.5 })

describe.skipIf(!findChrome())('Point on a real page', () => {
  let browser: Browser
  let page: Page
  const dir = mkdtempSync(join(tmpdir(), 'vg-point-'))
  const gate = new PolicyGate({ allowedHosts: ['localhost'], readOnly: false, blockedWords: [], advisory: [] })
  const aimed: string[] = []
  const run = (atom: Atom, p: Picked) =>
    performPointed({ page, gate, log: () => undefined, aim: async (t) => { aimed.push(t.label); return true } }, atom, [p])
  const value = (sel: string) => page.$eval(sel, (e) => (e as HTMLInputElement).value)
  const text = (sel: string) => page.$eval(sel, (e) => e.textContent)

  beforeAll(async () => {
    browser = await launch({ width: 900, height: 600, scale: 1, userDataDir: join(dir, 'profile') })
    page = await browser.newPage()
  })
  beforeEach(async () => {
    await page.setContent(PAGE)
  })
  afterAll(async () => {
    await browser?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  })

  it('types the step’s value into the text box pointed at, replacing what was there', async () => {
    const out = await run({ action: 'type', label: 'full name', text: 'Demo Shopper', replace: true, find: find('full name', 'type') }, pointed('#name', 'Your name'))
    expect(out.failed).toBeUndefined()
    expect(await value('#name')).toBe('Demo Shopper')
    expect(out.steps).toMatchObject([{ kind: 'type', selector: '#name', text: 'Demo Shopper', replace: true }])
    expect(aimed.at(-1)).toBe('Your name')
  })

  it('adds to a box when the step does not ask to replace', async () => {
    const out = await run({ action: 'type', label: 'comments', text: 'second', replace: false, find: find('comments', 'type') }, pointed('#notes', 'Notes'))
    expect(out.failed).toBeUndefined()
    expect(await value('#notes')).toBe('first second')
  })

  it('chooses the step’s entry in the drop-down list pointed at', async () => {
    const out = await run({ action: 'select', label: 'Size', option: 'L', find: find('Size', 'select') }, pointed('#size', 'Size'))
    expect(out.failed).toBeUndefined()
    expect(await value('#size')).toBe('L')
    expect(await text('#chosen')).toBe('L')
    expect(out.steps).toMatchObject([{ kind: 'select', selector: '#size', text: 'L' }])
  })

  it('chooses the value of a "choose size L" step, which reads as a click, in the list pointed at', async () => {
    const atom = parseStepScript('1. choose size `L`\n2. click "OK"')!.items[0].atoms[0]
    expect(atom.action).toBe('click')
    const out = await run(atom, pointed('#size', 'Size'))
    expect(out.failed).toBeUndefined()
    expect(await text('#chosen')).toBe('L')
    expect(out.steps).toMatchObject([{ kind: 'select', text: 'L' }])
  })

  it('says so when the list has no such entry', async () => {
    const out = await run({ action: 'select', label: 'Size', option: 'XXL', find: find('Size', 'select') }, pointed('#size', 'Size'))
    expect(out.failed).toMatch(/no entry "XXL"/)
    expect(await value('#size')).toBe('M')
  })

  it('opens a drawn drop-down and chooses the entry', async () => {
    const out = await run({ action: 'select', label: 'Plan', option: 'Team', find: find('Plan', 'select') }, pointed('#plan', 'Plan: Free'))
    expect(out.failed).toBeUndefined()
    expect(await text('#plan')).toBe('Plan: Team')
  })

  it('does not claim a choice in a drawn drop-down that lacks the entry', async () => {
    const out = await run({ action: 'select', label: 'Plan', option: 'Enterprise', find: find('Plan', 'select') }, pointed('#plan', 'Plan: Free'))
    expect(out.failed).toMatch(/no entry called "Enterprise"/)
    expect(await text('#plan')).toBe('Plan: Free')
  })

  it('picks up a click on a list as the list, by its name, and reads what it is set to', async () => {
    const live = livePage(page)
    await live.watch(true)
    const box = (await (await page.$('#size'))!.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const seen = await live.watch(true)
    expect(seen.picked).toMatchObject({ selector: '#size', label: 'Size' })
    expect(await live.describe('#size')).toBe('M Size')
  })
})
