import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Browser, Page } from 'puppeteer-core'
import { findChrome, launch } from '../src/main/appRecon/browser'
import { decideLook, type ChangedBlock } from '../src/main/appRecon/lookAt'
import { FrameRecorder, runPlaybook } from '../src/main/appRecon/recorder'
import { PolicyGate } from '../src/main/appRecon/policy'
import type { Playbook, Step } from '../src/shared/appRecon'

/**
 * After an action the film looks at what the action changed: it moves there once when that is off screen, and otherwise does
 * not move at all. It never tours the page or goes back to the top.
 */

const vp = { width: 1280, height: 720 }
const block = (top: number, height: number, width = 900, shown?: number): ChangedBlock => ({
  top,
  height,
  width,
  shown: shown ?? Math.max(0, Math.min(top + height, vp.height) - Math.max(top, 0)) / height
})

describe('decideLook', () => {
  it('does not move when nothing changed', () => {
    expect(decideLook([], vp)).toEqual({ scroll: false, reason: 'nothing changed' })
  })

  it('ignores a clock or a counter, however far away', () => {
    expect(decideLook([block(2000, 18, 80)], vp)).toMatchObject({ scroll: false, reason: 'too small to matter' })
  })

  it('does not move when the new content is on screen', () => {
    expect(decideLook([block(300, 200)], vp)).toMatchObject({ scroll: false, reason: 'already on screen' })
  })

  it('does not move for a tall result that already fills much of the screen', () => {
    expect(decideLook([block(200, 3000)], vp)).toMatchObject({ scroll: false, reason: 'already on screen' })
  })

  it('moves to content below the screen, centred', () => {
    expect(decideLook([block(1800, 300)], vp)).toEqual({ scroll: true, anchor: 0, tall: false })
  })

  it('moves to content above the screen', () => {
    expect(decideLook([block(-900, 300)], vp)).toEqual({ scroll: true, anchor: 0, tall: false })
  })

  it('puts the top of a tall result near the top', () => {
    expect(decideLook([block(1500, 400), block(960, 500)], vp)).toEqual({ scroll: true, anchor: 1, tall: true })
  })

  it('goes to the biggest part, not to a small message on screen', () => {
    expect(decideLook([block(100, 30, 200), block(1600, 400)], vp)).toEqual({ scroll: true, anchor: 1, tall: false })
  })

  it('adds up small pieces that sit together (the numbers of a table)', () => {
    const cells = Array.from({ length: 20 }, (_, i) => block(1400 + i * 24, 18, 60))
    expect(decideLook(cells, vp)).toMatchObject({ scroll: true, tall: false })
  })
})

const filler = (n: number) => `<div style="height:${n}px">filler</div>`
const FIXTURE = `<!doctype html><meta charset="utf-8"><title>Long page</title><body style="margin:0;font:16px system-ui">
<button id="show">Show report</button> <button id="noop">Do nothing</button> <button id="here">Show here</button>
<button id="nested">Show in the box</button> <button id="redraw">Redraw</button>
<div id="clock">12:00:00</div>
<div id="near"></div>
<div id="box" style="height:200px;overflow:auto;border:1px solid #999"><div style="height:800px">box start</div><div id="inbox"></div></div>
${filler(900)}
<div id="clock2">0</div>
<div id="list"><p>Item one</p><p>Item two</p></div>
<div id="report"></div>
${filler(1800)}
<script>
  setInterval(() => { clock.textContent = new Date().toISOString(); clock2.textContent = String(Date.now()) }, 100)
  const panel = (t) => '<div class="cursor-pointer caret-blue-500" style="height:260px;background:#cde"><h2>' + t + '</h2><p>Totals for the quarter are ready to read.</p></div>'
  show.onclick = () => setTimeout(() => { report.innerHTML = panel('Quarterly report') }, 200)
  here.onclick = () => { near.innerHTML = panel('Right here') }
  nested.onclick = () => { inbox.innerHTML = '<div style="height:120px;background:#fdc">Found inside the box</div>' }
  redraw.onclick = () => { list.innerHTML = list.innerHTML }
</script>`

describe.skipIf(!findChrome())('a recording looks only at what an action changed', () => {
  let site: Server
  let url: string
  let browser: Browser
  let profile: string

  beforeAll(async () => {
    site = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(FIXTURE)
    })
    await new Promise<void>((r) => site.listen(0, 'localhost', r))
    url = `http://localhost:${(site.address() as AddressInfo).port}/`
    profile = mkdtempSync(join(tmpdir(), 'vg-look-'))
    browser = await launch({ userDataDir: profile, scale: 1 })
  }, 180000)
  afterAll(async () => {
    await browser?.close()
    await new Promise<void>((r) => site.close(() => r()))
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }, 60000)

  /** presses one button, looks at the result, and answers every place the page was scrolled to meanwhile */
  async function film(button: string): Promise<{ ys: number[]; box: number; log: string[]; page: Page }> {
    const page = await browser.newPage()
    await page.setViewport({ width: 1280, height: 720 })
    await page.goto(url, { waitUntil: 'load' })
    const ys: number[] = []
    let on = true
    const watch = (async () => {
      while (on) {
        const y = await page.evaluate(() => scrollY).catch(() => null)
        if (y !== null) ys.push(Math.round(y))
        await new Promise((r) => setTimeout(r, 60))
      }
    })()
    const steps: Step[] = [
      { id: 's1', beat: 0, kind: 'click', selector: `#${button}`, label: button },
      { id: 's2', beat: 0, kind: 'wait', intent: 'inspect', focus: 'page' }
    ]
    const playbook: Playbook = { version: 1, title: 'look', startUrl: url, steps }
    const dir = mkdtempSync(join(tmpdir(), 'vg-look-frames-'))
    const recorder = new FrameRecorder(page, dir)
    await recorder.start(1280, 720)
    const run = await runPlaybook(page, playbook, { vault: {}, gate: new PolicyGate({ allowedHosts: ['localhost'], readOnly: false, blockedWords: [], advisory: [] }), redaction: { selectors: [], values: [] }, recorder, pace: 1 })
    await recorder.stop()
    on = false
    await watch
    rmSync(dir, { recursive: true, force: true })
    expect(run.failure).toBeUndefined()
    const box = await page.evaluate(() => document.getElementById('box')!.scrollTop)
    return { ys, box, log: run.log.map((l) => l.note), page }
  }

  /** the view only ever went one way, so it was never toured or sent back */
  const oneWay = (ys: number[]) => ys.every((y, i) => i === 0 || y >= ys[i - 1])

  it('moves once to content revealed far below, and stays there', async () => {
    const { ys, log, page } = await film('show')
    const end = ys.at(-1)!
    expect(log).toContain('moved to the result and looked at it')
    expect(end).toBeGreaterThan(500)
    expect(Math.max(...ys)).toBe(end)
    expect(oneWay(ys)).toBe(true)
    const r = await page.evaluate(() => { const b = document.getElementById('report')!.getBoundingClientRect(); return { top: b.top, bottom: b.bottom } })
    expect(r.top).toBeGreaterThanOrEqual(0)
    expect(r.bottom).toBeLessThanOrEqual(720)
    await page.close()
  }, 90000)

  for (const [name, button] of [
    ['a button that changes nothing', 'noop'],
    ['content that appears on screen', 'here'],
    ['a list redrawn exactly as it was', 'redraw']
  ]) {
    it(`does not move for ${name}`, async () => {
      const { ys, log, page } = await film(button)
      expect(Math.max(...ys)).toBe(0)
      expect(log).toContain('looked at the result')
      await page.close()
    }, 90000)
  }

  it('scrolls the box that holds the result', async () => {
    const { box, page } = await film('nested')
    expect(box).toBeGreaterThan(400)
    const seen = await page.evaluate(() => { const a = document.getElementById('inbox')!.getBoundingClientRect(); const b = document.getElementById('box')!.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom + 1 })
    expect(seen).toBe(true)
    await page.close()
  }, 90000)
})
