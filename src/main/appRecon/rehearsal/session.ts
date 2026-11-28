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
