import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { CHANNELS, validateCatalog } from '../src/main/agent/catalog'

/** every ipcMain.handle('…') channel in src/main must have an agent tool (or an explicit human-only reason) */

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })

function constants(): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of walk('src')) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/(?:const|let)\s+([A-Z][A-Z0-9_]*)\s*=\s*'([^']+)'/g)) out.set(m[1], m[2])
  }
  return out
}

function appChannels(): string[] {
  const consts = constants()
  const found = new Set<string>()
  for (const f of walk('src/main')) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/ipcMain\.handle\(\s*(?:'([^']+)'|"([^"]+)"|`([^`$]+)`|([A-Za-z_][A-Za-z0-9_]*))/g)) {
      const literal = m[1] ?? m[2] ?? m[3]
      if (literal) found.add(literal)
      else {
        const resolved = consts.get(m[4])
        if (!resolved) throw new Error(`${f}: cannot resolve ipcMain.handle(${m[4]}) — use a string literal or a const in src/`)
        found.add(resolved)
      }
    }
  }
  return [...found]
}

describe('agent parity', () => {
  it('every ipcMain.handle channel has an agent tool or an explicit human-only reason', () => {
    const catalogued = new Set(CHANNELS.map((c) => c.channel))
    const missing = appChannels().filter((c) => !catalogued.has(c))
    expect(missing, `Add these channels to src/main/agent/catalog.ts: ${missing.join(', ')}`).toEqual([])
  })

  it('the catalog has no unknown channels, duplicates or half-filled entries', () => {
    const real = new Set([...appChannels(), 'agent:state', 'agent:setEnabled', 'agent:setPort', 'agent:regenerateToken', 'agent:stop', 'agent:codexInstall', 'agent:codexRemove'])
    const stale = CHANNELS.map((c) => c.channel).filter((c) => !real.has(c))
    expect(stale, 'catalog entries for channels that no longer exist').toEqual([])
    expect(validateCatalog()).toEqual([])
  })

  it('account sign-in, keys, payments and the agent switch are human-only', () => {
    const human = new Set(CHANNELS.filter((c) => c.safety === 'human_only').map((c) => c.channel))
    for (const c of ['account:signIn', 'account:signUp', 'account:google', 'account:resetPassword', 'account:activate', 'account:removeDevice', 'account:requestUpgrade', 'settings:setKey', 'settings:clearKey', 'agent:setEnabled', 'agent:regenerateToken']) {
      expect(human.has(c), c).toBe(true)
    }
  })

  it('permanent project delete asks the person', () => {
    expect(CHANNELS.find((c) => c.channel === 'project:delete')?.safety).toBe('confirm')
  })
})
