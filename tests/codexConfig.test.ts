import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexEntry, mergeServer, removeServer, hasServer, installIntoCodexConfig, removeFromCodexConfig } from '../src/main/agent/codexConfig'

const ENTRY = codexEntry({ command: 'C:\Program Files\VideoGen\VideoGen Studio.exe', relayScript: 'C:\Program Files\VideoGen\resources\agent\mcp-stdio.mjs', url: 'http://127.0.0.1:47821/mcp', tokenFile: 'C:\Users\U\AppData\Roaming\videogen-studio\agent-token', appExe: 'C:\Program Files\VideoGen\VideoGen Studio.exe' })
const OTHER = `model = "x"\n# keep me\n[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp@latest"]\n\n[mcp_servers.playwright.env]\nA = "1"\n\n[plugins."github@openai-curated"]\nenabled = true\n`

describe('Codex / ChatGPT desktop config entry', () => {
  it('uses literal strings so Windows paths survive, and holds no token', () => {
    expect(ENTRY).toContain("command = 'C:\Program Files\VideoGen\VideoGen Studio.exe'")
    expect(ENTRY).toContain("[mcp_servers.videogen-studio.env]")
    expect(ENTRY).toContain("ELECTRON_RUN_AS_NODE = '1'")
    expect(ENTRY).toContain('startup_timeout_sec = 120')
    expect(ENTRY).not.toMatch(/token\s*=|Bearer/i)
  })
  it('adds without touching other lines, and twice gives one entry', () => {
    const a = mergeServer(OTHER, ENTRY)
    expect(a.startsWith(OTHER.trimEnd())).toBe(true)
    const b = mergeServer(a, ENTRY)
    expect(b).toBe(a)
    expect(b.match(/\[mcp_servers\.videogen-studio\]/g)).toHaveLength(1)
  })
  it('replaces an older entry including its env table, keeping neighbours', () => {
    const old = `${OTHER}\n[mcp_servers.videogen-studio]\ncommand = 'old'\n\n[mcp_servers.videogen-studio.env]\nX = '1'\n\n[plugins.z]\nenabled = true\n`
    const next = mergeServer(old, ENTRY)
    expect(next).not.toContain("'old'")
    expect(next).toContain('[plugins.z]')
    expect(next).toContain('# keep me')
    expect(hasServer(next)).toBe(true)
  })
  it('removeServer gives back the other entries only', () => {
    const merged = mergeServer(OTHER, ENTRY)
    expect(removeServer(merged).trimEnd()).toBe(OTHER.trimEnd())
  })
  it('does not mistake a longer server name for ours', () => {
    const t = `[mcp_servers.videogen-studio-two]\ncommand = 'x'\n`
    expect(hasServer(t)).toBe(false)
    expect(removeServer(t)).toBe(t)
  })
  it('install writes a backup next to the file and remove restores the other content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codexcfg-'))
    const f = join(dir, 'config.toml')
    writeFileSync(f, OTHER)
    const r = installIntoCodexConfig(ENTRY, f)
    expect(r.ok && !r.replaced).toBe(true)
    expect(readFileSync(r.backup, 'utf8')).toBe(OTHER)
    expect(installIntoCodexConfig(ENTRY, f).replaced).toBe(true)
    expect(readFileSync(f, 'utf8').match(/\[mcp_servers\.videogen-studio\]/g)).toHaveLength(1)
    const rm = removeFromCodexConfig(f)
    expect(rm.ok).toBe(true)
    expect(readFileSync(f, 'utf8').trimEnd()).toBe(OTHER.trimEnd())
    expect(readdirSync(dir).filter((n) => n.includes('backup')).length).toBeGreaterThanOrEqual(2)
  })
  it('creates the file when there is none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'codexcfg-'))
    const f = join(dir, 'sub', 'config.toml')
    const r = installIntoCodexConfig(ENTRY, f)
    expect(r.ok).toBe(true)
    expect(r.backup).toBe('')
    expect(hasServer(readFileSync(f, 'utf8'))).toBe(true)
  })
})
