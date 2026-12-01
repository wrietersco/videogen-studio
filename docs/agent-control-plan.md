# Agent control (MCP) — plan

Goal: any AI agent (Claude Code, Claude Desktop, Cursor, ChatGPT, Gemini CLI…) can do **everything a person can do in VideoGen Studio**, and the person can keep using the app at the same time and see what the agent does. Built on MCP (Model Context Protocol).

## How it is reached

- The app runs an MCP server inside the main process: **Streamable HTTP on `127.0.0.1` only**, default port `47821` (changeable), path `/mcp`.
- Every request needs `Authorization: Bearer <token>`. The token is random, stored in userData (`agent-token`), and can be regenerated from Settings.
- **Off by default.** One switch in Settings → "AI agents" turns it on. That panel shows the address, the token (copy button), a "new token" button, and ready-to-paste setup lines for Claude Code, Claude Desktop, Cursor and a generic JSON config.
- Clients that only speak stdio (Claude Desktop) get a launcher: `"VideoGen Studio.exe" --mcp-stdio` (or a small bundled script) that relays stdio ⇄ the local HTTP server and reads the token itself. The app must already be running; if not, the relay starts it.
- Use the official `@modelcontextprotocol/sdk`.

## Layer 1 — every action is a tool (auto-generated)

- At startup, before any `register*Ipc()` runs, wrap `ipcMain.handle` so every channel and its handler is recorded in a registry (handlers still work for the renderer exactly as before).
- `src/main/agent/catalog.ts` gives each channel: tool name (snake_case, e.g. `project_get`), plain-English description written for an agent, input schema (zod) naming the arguments, and a safety class: `open` | `confirm` (the person must say yes in the app) | `human_only` (never exposed).
- Handlers that open a native file/folder picker get an agent variant that takes the path(s) directly.
- Events the app pushes to the window (`gen:event`, `gen:jobs`, `usage:entry`, …) are also kept in a ring buffer; tools `get_events(since)` and `wait_for_job(job_id, timeout)` let an agent follow long jobs.
- **Parity test** (in `npm test`): scans `src/main` for every `ipcMain.handle('…')` channel and fails if one is missing from the catalog (either as a tool or with an explicit `human_only` reason). New features can't ship without agent access.

## Layer 2 — the live screen (shared control)

- Renderer bridge (`src/renderer/src/agentBridge.ts`) exposes functions the main process calls through `webContents.executeJavaScript`.
- Tools: `get_screen` (current tab, every visible control with a stable id, role, label, value, enabled/disabled, plus visible text/messages), `click(id)`, `set_field(id, value)` (works with React inputs, selects, checkboxes, sliders), `open_tab(name)`, `scroll(id|page, direction)`, `screenshot()` (PNG of the window via `capturePage`), `drop_files(target_id, paths)` for drop zones.
- Stable ids come from `data-agent` attributes where present, else aria-label/label/text + tab. Add `data-agent` to important controls as found.
- While an agent is acting, the app shows a small banner "An AI agent is using the app" with a **Stop** button that disconnects it and turns the switch off.

## Shortcuts (outcome tools)

On top of Layer 1: `create_video`, `record_app`, `market_business`, `edit_footage`, `revise_video`, `get_video`, `list_projects`, `list_styles_and_voices`. Each returns a job id at once; the agent follows it with `wait_for_job`.

## Human-only (never exposed)

Account password / sign-in / sign-up / Google sign-in / password reset, licence key entry, provider API key entry (`settings:setKey`), anything involving payment, removing a device from the licence, turning the agent switch on/off or changing its token, and window minimise/close. Permanent project delete is `confirm`: the agent may ask, the app shows Allow / Deny to the person, and the tool returns the answer.

## Money

Agents go through the same plan, credit and money-guard checks as the person. No bypass.

## Delivery order

1. **A — server core + Layer 1** (main process, settings panel, launcher, parity test). Also defines the tool interface below.
2. **B — Layer 2 screen control** (renderer bridge + `src/main/agent/uiTools.ts` + banner). Runs alongside A using the shared interface.
3. **C — shortcuts + agent-facing docs**, after A merges.
4. End-to-end check: connect Claude Code to the running app and make a cheap video only through MCP.

## Shared interface (A and B both code to this)

```ts
// src/main/agent/types.ts  (A creates it; B copies it verbatim if A has not merged yet)
import type { ZodTypeAny } from 'zod'
export type Safety = 'open' | 'confirm' | 'human_only'
export interface AgentTool {
  name: string                // snake_case, unique
  description: string         // written for an AI agent
  input: ZodTypeAny           // zod object schema
  safety: Safety
  run(args: any, ctx: AgentContext): Promise<unknown>
}
export interface AgentContext {
  window(): Electron.BrowserWindow | null
  confirm(question: string): Promise<boolean>   // Allow/Deny shown to the person
}
```

B exports `export function uiTools(): AgentTool[]` from `src/main/agent/uiTools.ts`; A's server includes it (`import { uiTools } from './uiTools'`, with a stub file returning `[]` until B lands).
