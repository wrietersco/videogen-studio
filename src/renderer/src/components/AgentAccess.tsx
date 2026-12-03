import { useEffect, useState } from 'react'
import { api, type AgentAccessState } from '../api'
import { Chip } from './ui'

/**
 * Settings → AI agents: one switch, the address and token an AI assistant needs,
 * and ready-to-paste setup for the common assistants.
 */

type Client = 'claude-code' | 'claude-desktop' | 'chatgpt-codex' | 'cursor' | 'other'

const CLIENTS: Array<{ id: Client; label: string; where: string }> = [
  { id: 'claude-code', label: 'Claude Code', where: 'Paste this line into a terminal (PowerShell), then restart Claude Code.' },
  { id: 'claude-desktop', label: 'Claude Desktop', where: 'Open Claude Desktop → Settings → Developer → Edit config, and add this inside the file. Restart Claude Desktop.' },
  { id: 'chatgpt-codex', label: 'ChatGPT desktop / Codex', where: 'The ChatGPT desktop app and Codex read ~/.codex/config.toml (C:\Users\<you>\.codex\config.toml). Press "Add to ChatGPT / Codex" below, or paste this block at the end of that file. Then restart the app. It starts VideoGen Studio by itself if it is closed, and reads the token from its file, so there is no secret in this block.' },
  { id: 'cursor', label: 'Cursor', where: 'Add this to .cursor/mcp.json in your home folder (or Cursor → Settings → MCP).' },
  { id: 'other', label: 'Any other AI', where: 'Use these details in any assistant that supports MCP over HTTP.' }
]

function snippet(client: Client, s: AgentAccessState, reveal: boolean): string {
  const header = `Bearer ${reveal ? s.token : '•••••• (press Show to see the token)'}`
  if (client === 'claude-code') return `claude mcp add --transport http videogen-studio ${s.url} --header "Authorization: ${header}"`
  if (client === 'claude-desktop') {
    const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', VIDEOGEN_AGENT_URL: s.url, VIDEOGEN_AGENT_TOKEN_FILE: s.tokenFile }
    if (/\.exe$/i.test(s.relayCommand)) env.VIDEOGEN_APP_EXE = s.relayCommand
    return JSON.stringify({ mcpServers: { 'videogen-studio': { command: s.relayCommand, args: [s.relayScript], env } } }, null, 2)
  }
  if (client === 'chatgpt-codex') return s.codexToml
  if (client === 'cursor') return JSON.stringify({ mcpServers: { 'videogen-studio': { url: s.url, headers: { Authorization: header } } } }, null, 2)
  return JSON.stringify({ name: 'videogen-studio', transport: 'streamable-http', url: s.url, headers: { Authorization: header } }, null, 2)
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className="btn-ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        } catch {
          /* clipboard blocked — the text is on screen to copy by hand */
        }
      }}
    >
      {done ? '✓ Copied' : label}
    </button>
  )
}

export default function AgentAccess() {
  const [s, setS] = useState<AgentAccessState | null>(null)
  const [client, setClient] = useState<Client>('claude-code')
  const [showToken, setShowToken] = useState(false)
  const [confirmNew, setConfirmNew] = useState(false)
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState(false)
  const [codexMsg, setCodexMsg] = useState('')

  const load = async () => {
    const next = await api.agent.state()
    setS(next)
    setPort(String(next.port))
  }
  useEffect(() => {
    void load()
    // the banner's Stop button switches this off from outside
    return api.agent.onChange((next) => {
      setS(next)
      setPort(String(next.port))
    })
  }, [])

  if (!s) return <div className="text-sm text-ink/50">Loading…</div>

  const toggle = async (on: boolean) => {
    setBusy(true)
    const next = await api.agent.setEnabled(on)
    setS(next)
    setBusy(false)
  }
  const code = snippet(client, s, showToken)
  const realCode = snippet(client, s, true)
  const masked = '•'.repeat(24)

  return (
    <div data-agent-human>
      <label className="flex cursor-pointer items-center gap-3 text-sm font-bold">
        <input type="checkbox" checked={s.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} className="h-4 w-4 accent-grape" />
        Let AI assistants use VideoGen Studio
      </label>
      <div className="mt-2 text-[11px] text-ink/60">
        An assistant can do anything you can do here, with the same plan limits and the same spending checks. Deleting a video, project or recording always asks you first. Sign-in, licence keys, API keys and payments stay with you.
      </div>

      {s.enabled && (
        <div className="mt-4 space-y-4">
          <div className={`rounded-2xl border-2 px-4 py-3 text-sm font-bold ${s.running ? 'border-mint/40 bg-mint-soft/50' : 'border-sunny/60 bg-sunny-soft'}`}>
            {s.running ? '🟢 On — assistants on this computer can connect.' : `🟠 Not running. ${s.error || 'Turn the switch off and on again.'}`}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="text-[11px] font-black uppercase tracking-wide text-ink/50">Address</div>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-xl bg-ink/5 px-3 py-2 text-xs">{s.url}</code>
                <CopyButton text={s.url} />
              </div>
            </div>
            <div>
              <div className="text-[11px] font-black uppercase tracking-wide text-ink/50">Secret token (like a password)</div>
              <div className="mt-1 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-xl bg-ink/5 px-3 py-2 text-xs">{showToken ? s.token : masked}</code>
                <button className="btn-ghost" onClick={() => setShowToken((v) => !v)}>{showToken ? 'Hide' : 'Show'}</button>
                <CopyButton text={s.token} />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-ink/70">
            {!confirmNew ? (
              <button className="btn-ghost" onClick={() => setConfirmNew(true)}>New token…</button>
            ) : (
              <span className="flex items-center gap-2">
                Assistants using the old token will stop working.
                <button
                  className="btn-primary"
                  onClick={async () => {
                    setS(await api.agent.regenerateToken())
                    setConfirmNew(false)
                  }}
                >
                  Make a new token
                </button>
                <button className="btn-ghost" onClick={() => setConfirmNew(false)}>Cancel</button>
              </span>
            )}
            <span className="flex items-center gap-2">
              Port
              <input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} className="w-20 rounded-xl border-2 border-ink/10 px-2 py-1 text-xs" />
              {String(s.port) !== port && (
                <button className="btn-ghost" onClick={async () => setS(await api.agent.setPort(Number(port)))}>Change</button>
              )}
            </span>
          </div>

          <div>
            <div className="text-sm font-black">Connect your assistant</div>
            <div className="mt-2 flex flex-wrap gap-2">
              {CLIENTS.map((c) => (
                <Chip key={c.id} active={client === c.id} onClick={() => setClient(c.id)}>
                  {c.label}
                </Chip>
              ))}
            </div>
            <div className="mt-2 text-[12px] text-ink/60">{CLIENTS.find((c) => c.id === client)?.where}</div>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-2xl bg-ink/5 p-3 text-[11px]">{code}</pre>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <CopyButton text={realCode} label="Copy these lines" />
              {client === 'chatgpt-codex' && (
                <>
                  <button
                    className="btn-primary"
                    onClick={async () => {
                      const r = await api.agent.codexInstall()
                      setS(r.state)
                      setCodexMsg(r.message)
                    }}
                  >
                    {s.codexInstalled ? 'Update in ChatGPT / Codex config' : 'Add to ChatGPT / Codex'}
                  </button>
                  {s.codexInstalled && (
                    <button
                      className="btn-ghost"
                      onClick={async () => {
                        const r = await api.agent.codexRemove()
                        setS(r.state)
                        setCodexMsg(r.message)
                      }}
                    >
                      Remove it
                    </button>
                  )}
                </>
              )}
            </div>
            {client === 'chatgpt-codex' && (
              <div className="mt-2 text-[11px] text-ink/60">
                {codexMsg || (s.codexInstalled ? `Already in ${s.codexConfigPath}.` : `Adds a block to ${s.codexConfigPath}; your other entries are kept and a backup of the file is saved next to it.`)}
              </div>
            )}
            <div className="mt-2 text-[11px] text-ink/50">
              Only programs on this computer can connect, and only with the token. Keep the token private. VideoGen Studio must be open for an assistant to use it.
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
