import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import electronModule from 'electron'
import type { Page } from 'puppeteer-core'

/**
 * The sign-in of a rehearsal carries over to its recording. The recording opens the rehearsal's own browser profile, which
 * already keeps the cookies that last; the ones that end when the browser closes (many sign-ins use only those) are kept
 * here, next to the profile, locked with the computer's own encryption. Without that encryption they are not kept at all.
 */

const electron = electronModule as unknown as Partial<typeof import('electron')>
const FILE = 'vg-session.bin'

type Locked = { lock(text: string): Buffer; unlock(data: Buffer): string }

function lockbox(): Locked | null {
  try {
    const ss = electron.safeStorage
    if (!ss || typeof ss.isEncryptionAvailable !== 'function' || !ss.isEncryptionAvailable()) return null
    return { lock: (t) => ss.encryptString(t), unlock: (d) => ss.decryptString(d) }
  } catch {
    return null
  }
}

interface SavedCookie {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

/** keeps the cookies that would end with the browser; answers how many (0: none, or no way to lock them) */
export async function saveSession(page: Page, profileDir: string, box: Locked | null = lockbox()): Promise<number> {
  if (!box || !existsSync(profileDir)) return 0
  const client = await page.createCDPSession()
  try {
    const { cookies } = (await client.send('Network.getAllCookies')) as { cookies: Array<SavedCookie & { session: boolean }> }
    const keep: SavedCookie[] = cookies.filter((c) => c.session).map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, ...(c.sameSite ? { sameSite: c.sameSite } : {}) }))
    if (!keep.length) return 0
    writeFileSync(join(profileDir, FILE), box.lock(JSON.stringify(keep)))
    return keep.length
  } finally {
    await client.detach().catch(() => undefined)
  }
}

const START = 'vg-start-state.bin'

/**
 * What the app kept in the browser (localStorage) just before the rehearsal's first step. The rehearsal does the steps for
 * real, so an app that keeps its data in the browser (a board, a cart) has them done already afterwards: the recording puts
 * this back first, so it starts from where the rehearsal started. Answers how many entries were kept.
 */
export async function saveStartState(page: Page, dir: string, box: Locked | null = lockbox()): Promise<number> {
  if (!box || !existsSync(dir)) return 0
  const state = await page.evaluate(() => ({ origin: location.origin, items: Object.fromEntries(Object.entries(localStorage)) })).catch(() => null)
  if (!state || !/^https?:/.test(state.origin)) return 0
  writeFileSync(join(dir, START), box.lock(JSON.stringify(state)))
  return Object.keys(state.items).length
}

/** puts that back on the page (which must be on the same site); answers how many entries, or -1 when there was nothing to put back */
export async function loadStartState(page: Page, dir: string, box: Locked | null = lockbox()): Promise<number> {
  const file = join(dir, START)
  if (!box || !existsSync(file)) return -1
  let state: { origin: string; items: Record<string, string> }
  try {
    state = JSON.parse(box.unlock(readFileSync(file)))
  } catch {
    return -1
  }
  const done = await page
    .evaluate((s: { origin: string; items: Record<string, string> }) => {
      if (location.origin !== s.origin) return -1
      localStorage.clear()
      for (const [k, v] of Object.entries(s.items)) localStorage.setItem(k, v)
      return Object.keys(s.items).length
    }, state)
    .catch(() => -1)
  return done
}

/** the browser as it was at one moment: its cookies and what the page kept (held in memory only, never written down) */
export interface Snapshot {
  url: string
  cookies: unknown[]
  items: Record<string, string>
}

export async function takeSnapshot(page: Page): Promise<Snapshot> {
  const client = await page.createCDPSession()
  try {
    const { cookies } = (await client.send('Network.getAllCookies')) as { cookies: unknown[] }
    const items = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))).catch(() => ({}))
    return { url: page.url(), cookies, items }
  } finally {
    await client.detach().catch(() => undefined)
  }
}

/** opens the app again as it was then: those cookies and saved data, on that page. false: the page would not open */
export async function restoreSnapshot(page: Page, snap: Snapshot): Promise<boolean> {
  const open = () => page.goto(snap.url, { waitUntil: 'load', timeout: 30000 }).then(() => true, () => false)
  const client = await page.createCDPSession()
  try {
    await client.send('Network.clearBrowserCookies')
    if (snap.cookies.length) await client.send('Network.setCookies', { cookies: snap.cookies as never })
  } finally {
    await client.detach().catch(() => undefined)
  }
  // (a blank page first: an address that differs only after the # would otherwise not load the page afresh)
  await page.goto('about:blank').catch(() => undefined)
  if (!(await open())) return false
  const same = await page
    .evaluate((s: { origin: string; items: Record<string, string> }) => {
      if (location.origin !== s.origin) return false
      localStorage.clear()
      sessionStorage.clear()
      for (const [k, v] of Object.entries(s.items)) localStorage.setItem(k, v)
      return true
    }, { origin: new URL(snap.url).origin, items: snap.items })
    .catch(() => false)
  if (!same) return true
  await page.goto('about:blank').catch(() => undefined)
  return open()
}

/** puts the kept cookies back into the browser the recording uses; answers how many */
export async function loadSession(page: Page, profileDir: string, box: Locked | null = lockbox()): Promise<number> {
  const file = join(profileDir, FILE)
  if (!box || !existsSync(file)) return 0
  let cookies: SavedCookie[]
  try {
    cookies = JSON.parse(box.unlock(readFileSync(file))) as SavedCookie[]
  } catch {
    return 0
  }
  if (!Array.isArray(cookies) || !cookies.length) return 0
  const client = await page.createCDPSession()
  try {
    await client.send('Network.setCookies', { cookies })
    return cookies.length
  } catch {
    return 0
  } finally {
    await client.detach().catch(() => undefined)
  }
}
