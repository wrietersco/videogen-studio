import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * ChatGPT desktop app + Codex read MCP servers from one file, ~/.codex/config.toml.
 * This builds our `[mcp_servers.<name>]` block and merges it in as text, so every
 * other line of the person's file (comments, other servers, plugins) is kept byte for byte.
 */

export const CODEX_SERVER_NAME = 'videogen-studio'

export interface CodexEntryInput {
  /** program that runs the relay (the app itself with ELECTRON_RUN_AS_NODE, or `node` in development) */
  command: string
  relayScript: string
  url: string
  tokenFile: string
  /** the app to start when it is closed (installed app only) */
  appExe?: string
  appArgs?: string[]
}

/** TOML literal string ('…'): no escapes, so Windows paths stay as they are */
function lit(s: string): string {
  if (s.includes("'") || /[\r\n]/.test(s)) return JSON.stringify(s) // basic string, JSON escapes are valid TOML
  return `'${s}'`
}

export function codexEntry(i: CodexEntryInput, name = CODEX_SERVER_NAME): string {
  const env: Array<[string, string]> = [
    ['ELECTRON_RUN_AS_NODE', '1'],
    ['VIDEOGEN_AGENT_URL', i.url],
    ['VIDEOGEN_AGENT_TOKEN_FILE', i.tokenFile]
  ]
  if (i.appExe) env.push(['VIDEOGEN_APP_EXE', i.appExe])
  if (i.appArgs?.length) env.push(['VIDEOGEN_APP_ARGS', JSON.stringify(i.appArgs)])
  return [
    `[mcp_servers.${name}]`,
    `command = ${lit(i.command)}`,
    `args = [${lit(i.relayScript)}]`,
    // the app may need to start first; some tools wait up to a minute
    'startup_timeout_sec = 120',
    'tool_timeout_sec = 120',
    '',
    `[mcp_servers.${name}.env]`,
    ...env.map(([k, v]) => `${k} = ${lit(v)}`),
    ''
  ].join('\n')
}

/** `[a.b]` / `[[a.b]]` header at the start of a line */
const HEADER = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/

/** the same file with our server's tables removed (the server table and any sub-table such as .env) */
export function removeServer(toml: string, name = CODEX_SERVER_NAME): string {
  const lines = toml.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    const m = HEADER.exec(line)
    if (m) {
      const key = m[1].replace(/["']/g, '')
      skipping = key === `mcp_servers.${name}` || key.startsWith(`mcp_servers.${name}.`)
    }
    if (!skipping) out.push(line)
  }
  return out.join('\n')
}

export function hasServer(toml: string, name = CODEX_SERVER_NAME): boolean {
  return toml.split(/\r?\n/).some((l) => {
    const m = HEADER.exec(l)
    return m ? m[1].replace(/["']/g, '') === `mcp_servers.${name}` : false
  })
}

/** our entry added (or replaced, never duplicated); everything else untouched */
export function mergeServer(toml: string, entry: string, name = CODEX_SERVER_NAME): string {
  const base = removeServer(toml, name).replace(/\s+$/, '')
  return `${base}${base ? '\n\n' : ''}${entry.replace(/\s+$/, '')}\n`
}

export function codexConfigPath(): string {
  return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
}

export interface CodexInstallResult {
  ok: boolean
  path: string
  /** the copy made before changing the file ('' when the file did not exist) */
  backup: string
  replaced: boolean
  message: string
}

/** write our entry into config.toml (backup first, once per call) */
export function installIntoCodexConfig(entry: string, file = codexConfigPath(), name = CODEX_SERVER_NAME): CodexInstallResult {
  try {
    const existed = existsSync(file)
    const before = existed ? readFileSync(file, 'utf8') : ''
    const replaced = hasServer(before, name)
    const next = mergeServer(before, entry, name)
    let backup = ''
    if (existed) {
      backup = `${file}.videogen-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
      copyFileSync(file, backup)
    } else mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, next, 'utf8')
    return { ok: true, path: file, backup, replaced, message: `${replaced ? 'Updated' : 'Added'} "${name}" in ${file}.${backup ? ` Your old file was saved as ${backup}.` : ''} Restart the ChatGPT desktop app / Codex to load it.` }
  } catch (err) {
    return { ok: false, path: file, backup: '', replaced: false, message: `Could not write ${file}: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** take our entry out again (backup first) */
export function removeFromCodexConfig(file = codexConfigPath(), name = CODEX_SERVER_NAME): CodexInstallResult {
  try {
    if (!existsSync(file)) return { ok: true, path: file, backup: '', replaced: false, message: 'There is no config file.' }
    const before = readFileSync(file, 'utf8')
    if (!hasServer(before, name)) return { ok: true, path: file, backup: '', replaced: false, message: `"${name}" is not in the file.` }
    const backup = `${file}.videogen-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`
    copyFileSync(file, backup)
    writeFileSync(file, removeServer(before, name).replace(/\s+$/, '') + '\n', 'utf8')
    return { ok: true, path: file, backup, replaced: true, message: `Removed "${name}" from ${file}. Backup: ${backup}.` }
  } catch (err) {
    return { ok: false, path: file, backup: '', replaced: false, message: `Could not write ${file}: ${err instanceof Error ? err.message : String(err)}` }
  }
}
