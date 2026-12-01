# Letting an AI assistant use VideoGen Studio

Any AI assistant that speaks MCP (Claude Code, Claude Desktop, Cursor, ChatGPT, Gemini CLI…) can do what you can do in the app, while you keep using it. You see a purple banner, **"An AI agent is using the app"**, with a **Stop** button.

## Turn it on

1. Open VideoGen Studio → **Settings → AI agents**.
2. Switch on **Let AI assistants use VideoGen Studio**. It is off until you do this.
3. Pick your assistant (Claude Code, Claude Desktop, Cursor, other) and copy the setup it shows. Press **Show** first so the copied lines contain your secret token.

The app must be open for an assistant to use it. Only programs on your own computer can connect (address `http://127.0.0.1:47821/mcp`), and only with the secret token. **New token…** makes the old one stop working.

### Claude Code
Paste the line from the panel into PowerShell: `claude mcp add --transport http videogen-studio <address> --header "Authorization: Bearer <token>"`.

### Claude Desktop
Claude Desktop only talks to programs it starts itself, so it uses a small relay (`resources/agent/mcp-stdio.mjs`) that the panel's JSON points at. The relay reads your token itself and starts VideoGen Studio if it is not open. "AI agents" must still be switched on in Settings.

### Cursor / others
Use the address and the `Authorization: Bearer <token>` header from the panel.

## What an assistant can do

- **Outcome tools:** `create_video`, `record_app`, `market_business`, `edit_footage`, `revise_video`, `get_video`, `list_projects`, `list_styles_and_voices`. They start work and return a job id; `wait_for_job` follows it.
- **The live screen:** `get_screen`, `click`, `set_field`, `open_tab`, `scroll`, `screenshot`, `drop_files` — it works the same window you see.
- **Every app action** as its own tool (`project_get`, `brand_create`, `settings_get`, `footage_scan`…). A new feature cannot ship without one: `tests/agentParity.test.ts` fails if an app action is missing from `src/main/agent/catalog.ts`.

## What stays with you

- Signing in or up, passwords, licence keys, API keys, payments and plan changes, removing devices, and the AI-agent settings themselves. These are never offered to an assistant, and their buttons on screen refuse its clicks.
- **Deleting** a video, project, recording, business, brand kit or asset: the app asks you **Allow / Deny** first, and the assistant gets your answer.
- **Money:** assistants go through the same plan, credits and spending checks as you. For tests, ask for the free programmatic engine (`create_video` with `free: true`).

## Stop it

Press **Stop** in the banner, or switch the setting off. The assistant is disconnected at once and the switch stays off.

## For developers

- `src/main/agent/registry.ts` wraps `ipcMain.handle` at startup, so every channel is recorded.
- `src/main/agent/catalog.ts` names every channel as a tool, with a zod input schema and a safety class (`open`, `confirm`, `human_only`).
- `src/main/agent/shortcuts.ts` (outcome tools), `uiTools.ts` (live screen), `events.ts` (event buffer, `get_events`, `wait_for_job`), `server.ts` (Streamable HTTP MCP server), `control.ts` (on/off, port, token).
- `src/main/agent/guide.ts` is the instruction text every connecting assistant receives.
- To make a control unreachable by screen tools, put `data-agent-human` on it or an ancestor.
