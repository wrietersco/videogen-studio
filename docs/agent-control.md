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

### ChatGPT desktop app / Codex
The ChatGPT desktop app's Codex side and the Codex CLI read the same file, `C:\Users\<you>\.codex\config.toml` (OpenAI's Codex docs, "MCP"; the app's Settings → MCP servers screen only takes a name and a command or URL, so environment variables are set in the file). In Settings → AI agents choose **ChatGPT desktop / Codex** and press **Add to ChatGPT / Codex**. It adds a `[mcp_servers.videogen-studio]` block (plus a `.env` table) at the end of the file, replaces an older copy of itself, leaves every other line alone, and saves a backup (`config.toml.videogen-backup-<time>`) first. **Remove it** takes the block out again. Restart the app or Codex afterwards.

The block runs the same relay as Claude Desktop (stdio), so it holds no secret: the relay reads the token from the app's `agent-token` file and starts VideoGen Studio when it is closed (`startup_timeout_sec = 120`). A direct HTTP entry also works: `url = "http://127.0.0.1:47821/mcp"` with `http_headers = { Authorization = "Bearer <token>" }` (or `bearer_token_env_var`); the token then lives in the file, and a new token means editing it.

Notes: ChatGPT on the web and the phone apps cannot reach a program on your computer (they need a public HTTPS address), so only the desktop app and Codex are supported. Codex asks before using a tool unless `default_tools_approval_mode = "approve"` is set for the server. Codex shortens tool schemas over about 5000 bytes; VideoGen's tools use plain typed schemas, and values the app takes as free-form objects are declared `object` (a JSON text sent instead is read as the object).

### Cursor / others
Use the address and the `Authorization: Bearer <token>` header from the panel.

## What an assistant can do

- **Outcome tools:** `create_video`, `record_app`, `market_business`, `edit_footage`, `revise_video`, `get_video`, `list_projects`, `list_styles_and_voices`. They start work and return a job id; `wait_for_job` follows it.
- **The live screen:** `get_screen`, `click`, `set_field`, `open_tab`, `scroll`, `screenshot`, `drop_files` — it works the same window you see.
- **Every app action** as its own tool (`project_get`, `brand_create`, `settings_get`, `footage_scan`…). A new feature cannot ship without one: `tests/agentParity.test.ts` fails if an app action is missing from `src/main/agent/catalog.ts`.

## When something goes wrong or waits for an answer

- **`read_logs`** shows messages, errors and logs as short text: `app` (the app's own output, plus errors and warnings from the screen), `recording` (a Record-an-app run: status, error, notes, every rehearsal step and what happened to it), `project` (a video made with Create), `footage` and `market`. API keys, tokens and passwords are hidden, and the answer is cut to about 30 KB.
- **`wait_for_attention`** waits until something needs an answer — a recording step that is paused ("This step needs you"), a question from the recording, editing or marketing agent, or a hand-off — and returns the pause id, what failed, the seconds left, and the exact tools that answer it (`apprec_rehearsal_say` with clearer words, `apprec_rehearsal_point`, `apprec_rehearsal_answer` "skip", or `apprec_rehearsal_edit` + `apprec_reopen`).
- **More time for assistants:** while an assistant has used the app in the last five minutes, a paused step waits **3 minutes** instead of 90 seconds, and the countdown on screen shows the real time left. If nobody answers, the step is skipped and the recording carries on.

## Following jobs (compact answers)

- **`wait_for_job`** returns a small object (under about 2 KB): `{done, timedOut, status (running|done|failed|cancelled|unknown), stage, pct, pause, error, video, steps?, blocked?, bootId, message}`. `pause` is `{id, step, question, autoSkipInSec}` when a rehearsal waits for an answer; `message` then says `PAUSED on step N "…": answer with apprec_rehearsal_say/point/answer or apprec_rehearsal_skip; auto-skips in Ns`. Raw events only with `verbose:true`; the rehearsal board is never included.
- **After a restart** the saved record answers: a run that was still "running" when the app closed comes back at once as `failed` with `restarted:true`; an id nobody has a record of comes back `unknown`. `bootId` changes every time the app starts.
- **`get_events`** returns the newest 30 events (set `limit`, or `verbose:true` for 200) with boards and page pictures left out.
- **`apprec_run({run_id})`** is a ~1 KB summary of one run: status, stage, error, video path, notes, per-step results (`ok`, `unverified`, `skipped`, `failed`), blocked requests, cancel reason.
- **`apprec_state`** is small by default (apps without pictures, last 10 runs as one line each). Params: `app_id` (one app in full), `run_id`, `limit`, `summary:false` (everything).

## How to record an app as an agent

1. `apprec_save({app:{name, url, steps:[…], narration, voiceDirection}})`. Page actions go in `steps`, spoken text in `narration`, tone in `voiceDirection`. Fields are typed; an unknown field is refused with a hint (`unknown field "goals"; did you mean "context"?`). Saving **merges** into the saved app (`replace:true` overwrites) and returns `{app, changed, ignored}`.
2. `record_app({app_id, dry_parse:true})` shows how the steps will be read (action / narration / ignored) without starting anything.
3. `record_app({app_id})` checks the providers first and fails at once with `ready:false` and the fix, instead of failing at the script stage after minutes of recording. It returns `{job_id, run_id}`; `apprec_start` answers the same way.
4. `wait_for_job(job_id)` until `done`. On a `pause`, answer with `apprec_rehearsal_say` (clearer words), `_point`, `_answer`, or `apprec_rehearsal_skip(pause_id)`; if nobody answers the step is skipped after the countdown.
5. `apprec_run(run_id)` gives the video path and the per-step results. A finished run can still list `skipped` or `unverified` steps: check them. `strict:true` on the app fails the run on any such step.
6. After a failed run: `watch:true` rehearses the steps first; `reuse:true` skips exploring and re-recording and reuses the last saved route (use it after a late failure such as `script`, once the provider is fixed). A site that shows "checking your browser" to the hidden browser needs `browser:"window"` (this is not a sign-in: `signIn` is for credentials only).

## Importing a product map as an agent

`import_product_map({map_json | path})` does open → optional live check → import in one call and returns `{token, product, jobs:[{id,name}], created, updated, skipped, dropped, appIds}`. Pass the map you just wrote as `map_json` (object or JSON string; no file or dialog needed) or a `path`. An invalid map returns `{ok:false, stage:"open", errors:[…]}` as readable lines; `apprec_skill_prompt` gives the text that teaches an AI to write a valid map. `live_check:true` opens the map's pages in the recorder's browser first and may need a second call with the returned `token` (it can take minutes). Importing the same map again refreshes drafts nobody edited and leaves edited ones (`skipped`). The same works step by step: `apprec_map_open` (also takes `map_json`) → optional `apprec_map_live` → `apprec_map_import`.

## What stays with you

- Signing in or up, passwords, licence keys, API keys, payments and plan changes, removing devices, and the AI-agent settings themselves. These are never offered to an assistant, and their buttons on screen refuse its clicks.
- **Switching a guardrail off:** saving an app (`apprec_save`, `record_app`) that turns any `checks.*` (`stayOnSites`, `readOnly`, `noDelete`, `noSpend`, `noSettings`) off compared with the saved app asks you **Allow / Deny**. If you deny, the assistant gets `{denied, fields, alternative}`; for a page that needs a read-style POST while "look only" is on, it can add the URL to `checks.allowPost` instead, which needs no approval. Passwords are never set by an assistant.
- **Deleting** a video, project, recording, business, brand kit or asset: the app asks you **Allow / Deny** first, and the assistant gets your answer.
- **Money:** assistants go through the same plan, credits and spending checks as you. For tests, ask for the free programmatic engine (`create_video` with `free: true`).

## Stop it

Press **Stop** in the banner, or switch the setting off. The assistant is disconnected at once and the switch stays off.

## For developers

- `src/main/agent/registry.ts` wraps `ipcMain.handle` at startup, so every channel is recorded.
- `src/main/agent/catalog.ts` names every channel as a tool, with a zod input schema and a safety class (`open`, `confirm`, `human_only`).
- `src/main/agent/shortcuts.ts` (outcome tools), `uiTools.ts` (live screen), `events.ts` (event buffer, `get_events`, `wait_for_job`), `server.ts` (Streamable HTTP MCP server), `control.ts` (on/off, port, token).
- `src/main/agent/appSchema.ts` (typed saved-app schema, merge, checks diff), `appTools.ts` (`apprec_state`, `apprec_run`, `apprec_save`, `apprec_start`, `apprec_rehearsal_skip`), `jobStatus.ts` (compact job summaries, saved-record fallback), `mapTools.ts` (`import_product_map`, `apprec_map_open` with inline JSON), `pick.ts` (answers native pickers with an agent's paths), `engineApi.ts` (the one adapter to the recording engine's agent API: `parseStepsPreview`, `preflightRun`, `readRun`, `getBootId`, `cancelRun`, re-exported from `appRecon/agentApi.ts`).
- `src/main/agent/guide.ts` is the instruction text every connecting assistant receives.
- To make a control unreachable by screen tools, put `data-agent-human` on it or an ancestor.
