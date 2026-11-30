import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import puppeteer, { type Browser } from 'puppeteer-core'
import { findChrome, findHeadlessShell } from '../src/main/appRecon/browser'
import { afterWait, answerStep, findLabel, liveCheck, normalizeLabel, pageAddress, summarize, wentElsewhere, type Candidate, type LivePage } from '../src/main/appRecon/productMap/liveCheck'
import { parseProductMap, type ProductControl, type ProductMap, type ProductPage } from '../src/shared/productMap'

const field: Candidate = { names: ['Email address *'], group: 'field', shown: true }
const words: Candidate = { names: ['Export'], group: 'text', shown: true }

describe('matching a label', () => {
  it('ignores spacing, invisible marks, a required star, a colon and arrows', () => {
    expect(normalizeLabel('  Explore\n the‏ method → ')).toBe('Explore the method')
    expect(normalizeLabel('Name: ')).toBe('Name')
    expect(normalizeLabel('→')).toBe('→')
    expect(normalizeLabel('إضافة كتاب')).toBe('إضافة كتاب')
  })

  it('is exact: case and every word count', () => {
    expect(findLabel({ label: 'Email address', kind: 'field' }, [field])).toEqual({ hidden: false })
    expect(findLabel({ label: 'email address', kind: 'field' }, [field])).toBeNull()
    expect(findLabel({ label: 'Email', kind: 'field' }, [field])).toBeNull()
  })

  it('wants the right sort of thing: a word in a paragraph is not a button', () => {
    expect(findLabel({ label: 'Export', kind: 'button' }, [words])).toBeNull()
    expect(findLabel({ label: 'Export', kind: 'panel' }, [words])).toEqual({ hidden: false })
  })

  it('says when the only match is not showing, and prefers one that is', () => {
    const closed: Candidate = { names: ['Close'], group: 'action', shown: false }
    expect(findLabel({ label: 'Close', kind: 'button' }, [closed])).toEqual({ hidden: true })
    expect(findLabel({ label: 'Close', kind: 'button' }, [closed, { ...closed, shown: true }])).toEqual({ hidden: false })
  })
})

describe('the address of a page', () => {
  it('uses the example, else a route with nothing to guess', () => {
    expect(pageAddress('https://a.example.com', { route: '/x/:id', exampleRoute: '/x/1?q=2#t' })).toEqual({ url: 'https://a.example.com/x/1?q=2#t' })
    expect(pageAddress('https://a.example.com/', { route: '/list' })).toEqual({ url: 'https://a.example.com/list' })
    for (const route of ['/x/:id', '/files/*', '/x/{id}', '/x/[slug]']) expect(pageAddress('https://a.example.com', { route })).toEqual({ reason: 'needs-example-route' })
  })

  it('keeps the folder the app lives in, once', () => {
    expect(pageAddress('https://a.example.com/app/', { route: '/list' })).toEqual({ url: 'https://a.example.com/app/list' })
    expect(pageAddress('https://a.example.com/app', { route: '/app/list' })).toEqual({ url: 'https://a.example.com/app/list' })
  })

  it('never signs the session out and never leaves the site', () => {
    expect(pageAddress('https://a.example.com', { route: '/logout' })).toEqual({ reason: 'skipped-sign-out' })
    expect(pageAddress('https://a.example.com', { route: '/auth/sign-out' })).toEqual({ reason: 'skipped-sign-out' })
    expect(pageAddress('https://a.example.com', { route: '//b.example.com/x' })).toEqual({ reason: 'off-site' })
  })

  it('knows when the browser was sent somewhere else', () => {
    const at = 'https://a.example.com/dashboard'
    expect(wentElsewhere(at, 'https://a.example.com/dashboard/')).toBeNull()
    expect(wentElsewhere(at, 'https://a.example.com/en/dashboard?x=1')).toBeNull()
    expect(wentElsewhere(at, 'https://a.example.com/dashboard/home')).toBeNull()
    expect(wentElsewhere(at, 'https://a.example.com/login?next=/dashboard')).toBe('/login')
    expect(wentElsewhere('https://a.example.com/', 'https://a.example.com/login')).toBe('/login')
    expect(wentElsewhere(at, 'https://id.example.org/dashboard')).toBe('https://id.example.org/dashboard')
  })
})

describe('the summary', () => {
  const page = (name: string, statuses: ('found' | 'missing')[]): LivePage => ({
    id: `page.${name}`, name, route: '/', status: 'opened',
    controls: statuses.map((status, i) => ({ id: `ctrl.${name}.${i}`, label: i ? `Other ${i}` : 'Export', kind: 'button', status }))
  })

  it('says how many pages match and what is missing', () => {
    expect(summarize([page('Home', ['found']), page('Reports', ['missing'])])).toBe('1 of 2 pages match; "Export" not found on Reports')
  })

  it('counts the pages that could not be opened, by reason', () => {
    const closed: LivePage = { id: 'page.a', name: 'A', route: '/a/:id', status: 'page-not-opened', reason: 'needs-example-route', controls: [] }
    expect(summarize([page('Home', ['found']), closed])).toBe('1 of 1 opened page matches; 1 page not opened (1 need an example route)')
    expect(summarize([closed])).toContain('none of the 1 page could be opened')
  })
})

// ---------------------------------------------------------------- against a real browser

const html = (body: string) => `<!doctype html><meta charset="utf-8"><title>t</title><body>${body}</body>`
const SITE: Record<string, string> = {
  '/': html(`
    <nav><a href="/reports">Reports <span aria-hidden="true">→</span></a></nav>
    <h2 style="text-transform:uppercase">Recent activity</h2>
    <p>Export</p>
    <label>Shelf <select><option>All</option></select></label>
    <label for="q">Search <span>*</span></label><input id="q">
    <input placeholder="اكتب اسم الكتاب">
    <button aria-label="Close panel"><svg width="10" height="10"></svg></button>
    <input type="submit" value="Save changes">
    <button data-testid="badge">Inbox <b>3</b></button>
    <div style="display:none"><button>Confirm</button></div>
    <label class="up">Attach file<input type="file" style="display:none"></label>
    <label><span>Pickup point</span> <span>Optional</span> <input name="where"></label>
    <button><span><b>Standard delivery <i>popular</i></b></span><span>Arrives in three days.</span></button>
    <a href="#orders"><span>2</span>Past orders</a>
    <div id="shadow"></div><div id="late"></div>
    <form action="/submitted"><button>Send</button></form>
    <script>
      document.getElementById('shadow').attachShadow({ mode: 'open' }).innerHTML = '<button>Inside shadow</button>'
      setTimeout(() => { document.getElementById('late').innerHTML = '<button>Loaded later</button>' }, 900)
      setTimeout(() => confirm('Stay?'), 50)
    </script>`),
  '/reports': html('<h1>Reports</h1><table><caption>All reports</caption></table>'),
  '/items/7': html('<h1>Item seven</h1>'),
  '/login': html('<label>Password <input type="password"></label>'),
  '/gate': html('<form><input type="password"></form>')
}

const chrome = findHeadlessShell() ?? findChrome()

describe.skipIf(!chrome)('the live check', () => {
  let server: Server
  let browser: Browser
  let base = ''
  let dir = ''
  const asked: string[] = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname
      asked.push(`${req.method} ${path}`)
      if (path === '/private') return void res.writeHead(302, { location: '/login' }).end()
      const body = SITE[path]
      res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? 'no')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    dir = mkdtempSync(join(tmpdir(), 'vg-map-'))
    browser = await puppeteer.launch({ executablePath: chrome!, headless: /headless-shell/i.test(chrome!) ? 'shell' : true, userDataDir: dir })
  }, 60000)

  afterAll(async () => {
    await browser?.close()
    server?.close()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  })

  const control = (id: string, kind: ProductControl['kind'], label: string, selector?: string): ProductControl => ({ id: `ctrl.${id}`, kind, label, selector, does: 'Something.', risk: 'none' })
  const mapped = (id: string, name: string, route: string, controls: ProductControl[], exampleRoute?: string): ProductPage => ({ id: `page.${id}`, area: 'area.a', name, route, exampleRoute, seenBy: ['login.visitor'], purpose: 'A page.', controls })

  it('opens each page and finds each control by label, then by selector, without touching anything', async () => {
    const map: ProductMap = {
      schemaVersion: 1,
      product: { name: 'T', url: 'https://t.example.com', summary: 'S.', audience: 'A.', logins: [{ id: 'login.visitor', role: 'visitor', description: 'D.' }] },
      areas: [{ id: 'area.a', name: 'A', summary: 'S.' }],
      pages: [
        mapped('home', 'Home', '/', [
          control('link', 'link', 'Reports'),
          control('panel', 'panel', 'Recent activity'),
          control('shelf', 'select', 'Shelf'),
          control('search', 'field', 'Search'),
          control('arabic', 'field', 'اكتب اسم الكتاب'),
          control('close', 'button', 'Close panel'),
          control('save', 'button', 'Save changes'),
          control('inbox', 'button', 'Messages', '[data-testid="badge"]'),
          control('confirm', 'button', 'Confirm'),
          control('attach', 'upload', 'Attach file'),
          control('shadow', 'button', 'Inside shadow'),
          control('late', 'button', 'Loaded later'),
          control('hint', 'field', 'Pickup point'),
          control('choice', 'button', 'Standard delivery'),
          control('numbered', 'link', 'Past orders'),
          control('export', 'button', 'Export'),
          control('badsel', 'button', 'Nothing', ':::nonsense')
        ]),
        mapped('reports', 'Reports', '/reports', [control('table', 'table', 'All reports')]),
        mapped('item', 'Item', '/items/:id', [control('h', 'panel', 'Item seven')], '/items/7'),
        mapped('unknown', 'Run', '/runs/:id', [control('r', 'button', 'Run')]),
        mapped('private', 'Private', '/private', [control('p', 'button', 'Secret')]),
        mapped('gate', 'Gate', '/gate', [control('g', 'button', 'Secret')]),
        mapped('gone', 'Gone', '/gone', [control('x', 'button', 'Secret')])
      ],
      jobs: [{ id: 'job.look', title: 'Look', area: 'area.a', for: 'All', login: 'login.visitor', priority: 1, summary: 'S.', showsOff: 'S.', steps: [{ action: 'open', page: 'page.home' }, { action: 'scroll', note: 'down' }], expectedResult: 'Seen.' }],
      notes: { manualMismatches: [], unsure: [] }
    }
    expect(parseProductMap(map).errors).toEqual([])
    const page = await browser.newPage()
    const seen: string[] = []
    const report = await liveCheck(map, base, page, { settleMs: 1500, retryMs: 800, onPage: (p) => seen.push(p.id) })
    await page.close()

    const status = Object.fromEntries(report.pages.flatMap((p) => p.controls.map((c) => [c.id.slice(5), c.status])))
    expect(status).toEqual({
      link: 'found', panel: 'found', shelf: 'found', search: 'found', arabic: 'found', close: 'found', save: 'found',
      inbox: 'found-by-selector', confirm: 'found', attach: 'found', shadow: 'found', late: 'found', hint: 'found', choice: 'found', numbered: 'found',
      export: 'missing', badsel: 'missing', table: 'found', h: 'found',
      r: 'page-not-opened', p: 'page-not-opened', g: 'page-not-opened', x: 'page-not-opened'
    })
    expect(report.pages[0].controls.filter((c) => c.hidden).map((c) => c.id)).toEqual(['ctrl.confirm'])
    expect(report.pages.map((p) => p.reason)).toEqual([undefined, undefined, undefined, 'needs-example-route', 'redirected', 'sign-in-required', 'http-error'])
    expect(report.totals).toMatchObject({ pages: 7, opened: 3, matching: 2, notOpened: 4, missing: 2, foundBySelector: 1 })
    expect(report.summary).toContain('2 of 3 opened pages match; "Export" not found on Home')
    expect(seen).toHaveLength(7)
    expect(asked.filter((a) => !a.startsWith('GET ') || a.includes('/submitted'))).toEqual([])
  }, 90000)

  it('leaves alone the pages the signed-in person cannot see', async () => {
    const page = await browser.newPage()
    const map = {
      product: { logins: [{ id: 'login.visitor' }, { id: 'login.admin' }] },
      pages: [{ ...mapped('admin', 'Admin', '/reports', []), seenBy: ['login.admin'] }]
    } as unknown as ProductMap
    const report = await liveCheck(map, base, page, { login: 'login.visitor' })
    expect(report.pages[0].reason).toBe('not-for-this-login')
    await expect(liveCheck(map, base, page, { login: 'login.nobody' })).rejects.toThrow('login.nobody')
    await page.close()
  }, 30000)

  it('stops when asked to', async () => {
    const page = await browser.newPage()
    const map = { pages: [mapped('home', 'Home', '/', [])] } as unknown as ProductMap
    await expect(liveCheck(map, base, page, { signal: AbortSignal.abort() })).rejects.toThrow()
    await page.close()
  }, 30000)
})

describe('a "checking your browser" page is waited out, not called an error', () => {
  it('waits on a 403, 503 or 429, or on anything that looks like a challenge; a plain error is an error', () => {
    expect(answerStep(403, false)).toBe('wait')
    expect(answerStep(503, false)).toBe('wait')
    expect(answerStep(429, false)).toBe('wait')
    expect(answerStep(200, true)).toBe('wait')
    expect(answerStep(404, false)).toBe('error')
    expect(answerStep(500, false)).toBe('error')
    expect(answerStep(200, false)).toBe('ok')
    expect(answerStep(undefined, false)).toBe('ok')
  })
  it('a challenge that cleared is the app; one that never did is a browser check, said as such', () => {
    expect(afterWait(true)).toBe('ok')
    expect(afterWait(false)).toBe('browser-check')
  })
})
