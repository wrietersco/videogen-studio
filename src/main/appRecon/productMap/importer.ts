import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import type { Page } from 'puppeteer-core'
import { parseProductMap, type ProductMap, type ProductMapIssue } from '../../../shared/productMap'
import { summarizeMap, type MapSummary } from '../../../shared/productMapFlows'
import { launch } from '../browser'
import { liveCheck, type LivePage, type LiveReport } from './liveCheck'

/**
 * Reading a product map for the import screen. The file stays where the person keeps it: it is read in place
 * and only what is needed (the parsed jobs, once flows are made) is kept. The screen is sent a summary, never the whole map.
 */

const MAX_MAP_BYTES = 25 * 1024 * 1024

export interface LoadedMap {
  token: string
  /** the file, as the person picked it */
  path: string
  fileName: string
  map: ProductMap
  summary: MapSummary
  warnings: ProductMapIssue[]
}

export type LoadResult = { ok: true; token: string; fileName: string; summary: MapSummary; warnings: ProductMapIssue[] } | { ok: false; fileName: string; errors: ProductMapIssue[]; warnings: ProductMapIssue[] }

/** maps read in this session, by a token the screen holds (kept so the live check and the import need not read the file again) */
const loaded = new Map<string, LoadedMap>()

export const loadedMap = (token: unknown): LoadedMap | null => (typeof token === 'string' ? (loaded.get(token) ?? null) : null)

/** reads and checks a product map file; problems come back as plain sentences, never thrown */
export function loadMapFile(file: string): LoadResult {
  const path = resolve(file)
  const fileName = basename(path)
  const bad = (message: string): LoadResult => ({ ok: false, fileName, errors: [{ path: '', message }], warnings: [] })
  let text: string
  try {
    if (statSync(path).size > MAX_MAP_BYTES) return bad('That file is too big to be a product map (over 25 MB).')
    text = readFileSync(path, 'utf8')
  } catch (e) {
    return bad(`The file could not be read: ${e instanceof Error ? e.message : String(e)}`)
  }
  const parsed = parseProductMap(text)
  if (!parsed.map) return { ok: false, fileName, errors: parsed.errors, warnings: parsed.warnings }
  const token = randomBytes(8).toString('hex')
  const entry: LoadedMap = { token, path, fileName, map: parsed.map, summary: summarizeMap(parsed.map), warnings: parsed.warnings }
  // a few at a time: an old one is let go
  if (loaded.size >= 5) loaded.delete(loaded.keys().next().value as string)
  loaded.set(token, entry)
  return { ok: true, token, fileName, summary: entry.summary, warnings: parsed.warnings }
}

/** signs in on the page of a plain username/password form (the live check only; the recording has its own, fuller sign-in) */
export async function quickSignIn(page: Page, url: string, who: { username: string; password: string }): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => undefined)
  const password = await page.$('input[type=password]')
  if (!password) return
  const user = await page.evaluateHandle(() => {
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])'))
    return boxes.find((b) => b.getBoundingClientRect().width > 0) ?? null
  })
  const userBox = user.asElement()
  if (userBox) await userBox.type(who.username, { delay: 5 })
  await password.type(who.password, { delay: 5 })
  await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 15000 }).catch(() => undefined), page.keyboard.press('Enter')])
  await new Promise((r) => setTimeout(r, 1000))
  if (await page.$('input[type=password]')) throw new Error('Signing in did not work (the sign-in form is still showing). Check the saved username and password.')
}

export interface LiveOptions {
  /** the map login the pages are seen as (pages that login does not see are left unopened) */
  login?: string
  /** a saved browser profile (a flow's "sign in once"), or a username and password for a plain form */
  profileDir?: string
  credentials?: { username: string; password: string }
  signal?: AbortSignal
  onPage?: (page: LivePage, index: number, total: number) => void
}

/** the map's pages looked at in the recorder's own browser; it only reads (opens addresses and scrolls) */
export async function liveCheckMap(entry: LoadedMap, o: LiveOptions): Promise<LiveReport> {
  const temp = o.profileDir ? null : mkdtempSync(join(tmpdir(), 'vg-livecheck-'))
  const browser = await launch({ userDataDir: o.profileDir ?? temp!, headless: true, width: 1440, height: 900, scale: 1 })
  try {
    const page = await browser.newPage()
    if (o.credentials) await quickSignIn(page, entry.map.product.url, o.credentials)
    return await liveCheck(entry.map, entry.map.product.url, page, { login: o.login, signal: o.signal, onPage: o.onPage })
  } finally {
    await browser.close().catch(() => undefined)
    if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}
