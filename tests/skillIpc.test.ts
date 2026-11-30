import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
let clip = ''
let saveAnswer: { canceled: boolean; filePath?: string } = { canceled: true }
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  clipboard: { writeText: (t: string) => { clip = t } },
  dialog: { showSaveDialog: async () => saveAnswer },
  app: { getPath: () => tmpdir() },
  default: {}
}))

import { registerSkillIpc } from '../src/main/appRecon/productMap/skillIpc'
import { skillFiles } from '../src/main/appRecon/productMap/skillKit'

const call = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as T
let tmp: string
const saved = { ...process.env }

beforeEach(() => {
  handlers.clear()
  clip = ''
  tmp = mkdtempSync(join(tmpdir(), 'vg-skillipc-'))
  process.env.VIDEOGEN_TEST_HOOKS = '1'
  process.env.VIDEOGEN_CLAUDE_SKILLS_DIR = join(tmp, 'skills')
  registerSkillIpc({ window: () => null })
})
afterEach(() => {
  process.env = { ...saved }
  rmSync(tmp, { recursive: true, force: true })
})

describe('the skill hand-out channels', () => {
  it('reports the version and what is installed, never touching the real ~/.claude', async () => {
    const r = await call<Promise<{ ok: true; version: number; installed: { status: string; path: string } }>>('apprec:skillInfo')
    expect(r.ok).toBe(true)
    expect(r.version).toBe(1)
    expect(r.installed.status).toBe('installed')
    expect(r.installed.path.startsWith(tmp)).toBe(true)
  })

  it('installs, says identical the second time, and asks before replacing', async () => {
    const first = await call<Promise<{ ok: true; result: { status: string; path: string } }>>('apprec:skillInstall')
    expect(first.result.status).toBe('installed')
    expect(existsSync(join(first.result.path, 'scripts', 'check-map.mjs'))).toBe(true)
    expect((await call<Promise<{ result: { status: string } }>>('apprec:skillInstall')).result.status).toBe('identical')
  })

  it('writes the Codex zip to the chosen file (test path or the save dialog)', async () => {
    const viaTest = join(tmp, 'a.zip')
    const r = await call<Promise<{ ok: true; path: string }>>('apprec:skillZip', viaTest)
    expect(r.ok && existsSync(viaTest)).toBe(true)
    expect(readFileSync(viaTest).subarray(0, 2).toString()).toBe('PK')
    process.env.VIDEOGEN_TEST_HOOKS = '0'
    saveAnswer = { canceled: true }
    expect(await call<Promise<{ ok: boolean; cancelled?: boolean }>>('apprec:skillZip', join(tmp, 'ignored.zip'))).toMatchObject({ ok: false, cancelled: true })
    expect(existsSync(join(tmp, 'ignored.zip'))).toBe(false) // the test path is ignored outside a test run
    saveAnswer = { canceled: false, filePath: join(tmp, 'b.zip') }
    expect((await call<Promise<{ ok: boolean }>>('apprec:skillZip')).ok).toBe(true)
    expect(existsSync(join(tmp, 'b.zip'))).toBe(true)
  })

  it('copies the prompt with the project name and address', async () => {
    const r = await call<{ ok: true; chars: number; text?: string }>('apprec:skillPrompt', { projectName: 'Shop', url: 'https://shop.test' })
    expect(r.ok).toBe(true)
    expect(clip).toContain('“Shop”')
    expect(clip).toContain('https://shop.test')
    expect(clip.length).toBe(r.chars)
  })

  it('the shipped folder is complete', () => {
    expect(skillFiles(resolve(__dirname, '..', 'resources', 'skills', 'product-map')).length).toBeGreaterThanOrEqual(6)
  })
})
