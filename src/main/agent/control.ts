import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { startMcpHttp, type RunningMcp } from './server'
import { buildTools } from './tools'
import { AGENT_INSTRUCTIONS } from './guide'
import { addSecret } from './logs'
import { codexConfigPath, codexEntry, hasServer } from './codexConfig'
import type { AgentContext } from './types'

export const DEFAULT_AGENT_PORT = 47821

export interface AgentControlConfig {
  enabled: boolean
  port: number
}

export interface AgentControlState extends AgentControlConfig {
  running: boolean
  url: string
  token: string
  /** why it is not running although it is switched on */
  error: string
  /** the Claude Desktop relay: how to start it, and where the token lives */
  relayScript: string
  relayCommand: string
  tokenFile: string
  /** ready-to-paste [mcp_servers.videogen-studio] block for ~/.codex/config.toml (ChatGPT desktop app + Codex); holds no secret, the relay reads the token file */
  codexToml: string
  codexConfigPath: string
  /** is our entry already in that file */
  codexInstalled: boolean
}

export interface AgentControlDeps {
  userData: string
  config: () => AgentControlConfig
  save: (patch: Partial<AgentControlConfig>) => void
  context: AgentContext
  version: string
  /** the relay script and the program that runs it (differs between dev and the installed app) */
  relay: { script: string; command: string }
}

export function readOrCreateToken(file: string, fresh = false): string {
  if (!fresh && existsSync(file)) {
    const t = readFileSync(file, 'utf8').trim()
    if (t.length >= 32) return t
  }
  const token = randomBytes(32).toString('hex')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, token, { mode: 0o600 })
  return token
}

export function createAgentControl(deps: AgentControlDeps) {
  const tokenFile = join(deps.userData, 'agent-token')
  let token = ''
  let running: RunningMcp | null = null
  let error = ''
  const getToken = (): string => {
    token ||= readOrCreateToken(tokenFile)
    addSecret(token)
    return token
  }

  const codexToml = (port: number): string =>
    codexEntry({
      command: deps.relay.command,
      relayScript: deps.relay.script,
      url: `http://127.0.0.1:${port}/mcp`,
      tokenFile,
      appExe: /\.exe$/i.test(deps.relay.command) ? deps.relay.command : undefined
    })
  const codexInstalled = (): boolean => {
    try {
      const f = codexConfigPath()
      return existsSync(f) && hasServer(readFileSync(f, 'utf8'))
    } catch {
      return false
    }
  }

  const state = (): AgentControlState => {
    const c = deps.config()
    return {
      ...c,
      running: Boolean(running),
      url: `http://127.0.0.1:${c.port}/mcp`,
      token: getToken(),
      error,
      relayScript: deps.relay.script,
      relayCommand: deps.relay.command,
      tokenFile,
      codexToml: codexToml(c.port),
      codexConfigPath: codexConfigPath(),
      codexInstalled: codexInstalled()
    }
  }

  async function stop(): Promise<void> {
    const r = running
    running = null
    if (r) await r.close()
  }

  /** make the server match the settings (on/off, port) */
  async function apply(): Promise<AgentControlState> {
    const c = deps.config()
    await stop()
    error = ''
    if (c.enabled) {
      try {
        running = await startMcpHttp({ port: c.port, token: getToken, tools: buildTools, ctx: deps.context, version: deps.version, instructions: AGENT_INSTRUCTIONS })
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        error = code === 'EADDRINUSE' ? `Port ${c.port} is already used by another program. Pick another port.` : `Could not start: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    return state()
  }

  return {
    state,
    apply,
    stop,
    async setEnabled(enabled: boolean) {
      deps.save({ enabled })
      return apply()
    },
    async setPort(port: number) {
      const p = Math.floor(Number(port))
      if (!Number.isFinite(p) || p < 1024 || p > 65535) {
        error = 'Pick a port between 1024 and 65535.'
        return state()
      }
      deps.save({ port: p })
      return apply()
    },
    codexEntry: () => codexToml(deps.config().port),
    /** a new token: the old one stops working at once */
    regenerateToken(): AgentControlState {
      token = readOrCreateToken(tokenFile, true)
      addSecret(token)
      return state()
    }
  }
}
