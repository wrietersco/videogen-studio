/** shown by MCP clients to the AI model when it connects */
export const AGENT_INSTRUCTIONS = `VideoGen Studio makes short videos. You control the real app; the person may be using it at the same time and sees a banner "An AI agent is using the app".

HOW TO START
1. Outcome tools first (one call = one result): create_video, record_app, market_business, edit_footage, revise_video, get_video, list_projects, list_styles_and_voices.
2. If you need to do something a shortcut does not cover, you have two more ways: (a) the live screen — get_screen, then click / set_field / open_tab / scroll / drop_files / screenshot, using the control ids get_screen returns; (b) one tool per app action (names like project_get, brand_create, settings_get, footage_scan…). Prefer (b) for data and settings, (a) when you must do what a person does on screen.
3. Long jobs: the start tools return a job_id at once. Call wait_for_job(job_id) (it waits up to 55 s; call it again if timedOut), or poll get_events(since). A video takes minutes, not seconds: keep calling wait_for_job while status says still working (each call costs little), then get_video / market_state / footage_get for the result and its file path. The free engine builds its scenes from the topic, so long fact lists in the prompt may not all appear.

STUCK OR FAILED?
- read_logs(source: "recording" | "project" | "footage" | "market" | "app") shows the status, errors, notes and every step of a job as text. Use level:"error" on source "app" for crashes and screen errors.
- When a recording is paused on a step ("This step needs you"), call wait_for_attention: it returns the pauseId, what failed and the exact tools to answer (apprec_rehearsal_say with clearer words, apprec_rehearsal_point, apprec_rehearsal_answer "skip", or apprec_rehearsal_edit + apprec_reopen). While you are connected a pause waits 3 minutes (90 s otherwise); if nobody answers the step is skipped. apprec_rehearsal_touch starts the clock again. It also reports questions the recording / editing / marketing agents ask (use apprec_decide, footage_decide, market_decide) and hand-offs.

RECORDING AN APP (record_app)
- Save with typed fields: page actions in \`steps\`, spoken text in \`narration\`, tone in \`voiceDirection\`; unknown fields are refused with a hint. apprec_save merges into the saved app (replace:true overwrites) and returns what changed.
- Try record_app({app_id, dry_parse:true}) first to see how the steps will be read; the call fails at once with ready:false if a provider is not ready. A site that shows "checking your browser" needs browser:"window". After a failed late stage pass reuse:true.
- wait_for_job is compact; if it shows \`pause\`, answer with apprec_rehearsal_say / _point / _answer / _skip (it auto-skips after the countdown). apprec_run(run_id) gives status, video path and per-step results (a done run may still list skipped/unverified steps: check them).
- Guardrails: switching any checks.* OFF makes the person click Allow in the app; if denied you get {denied, fields, alternative} — for read-style POSTs under readOnly use checks.allowPost. Passwords are never yours.

COST AND SAFETY
- Nothing here bypasses the plan, credits or money guard: AI work is counted and charged exactly as for the person. For tests and drafts use create_video with free:true (programmatic engine, no AI cost) or the mock provider.
- Deleting a video, project, recording, business, brand kit or asset asks the person to Allow/Deny in the app; the answer comes back to you. If denied, do not retry.
- Never available to you (the person does these): signing in or up, passwords, licence keys, API keys, payments and plan changes, removing devices, and AI-agent access settings. Screen controls for these are marked and refuse clicks.
- If the app shows a question to the person (an Are-you-sure dialog), wait; do not keep retrying.
- File pickers: tools that open a file or folder picker take the path(s) in a "paths" argument instead.`
