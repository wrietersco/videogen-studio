# Record an app — Rehearsal feature: handoff plan

Status: **built, all five phases** on branch `claude/rehearsal-p3-38fa9f` (2026-11-28); not merged or released yet, which waits for the owner's approval. (Plan written 2026-11-28, current release v0.3.54+.)
Owner decisions in this document are final — do not re-litigate them.

## 1. The problem

Today **Make video** runs the whole engine (explore → plan → script → record → produce) in one go.
When a step goes wrong (wrong button, missing filter, step that only appears after an earlier
step succeeded) the user finds out only after a full, paid video. They also can't tell what the
engine understood from their description.

## 2. The feature in one paragraph

Before recording, the engine **rehearses**: it runs the user's steps for real in a browser,
without recording or rendering. Every step that works is saved as an exact action. If every
step passes, recording **replays the saved path**. If a step fails or the engine is unsure, the
rehearsal **pauses on that step** and shows the user the live page so they can fix it in place
(point at the right element, describe it, or do it themselves). The fix is saved and the run
carries on from where it is — no rerun of earlier steps.

## 3. Decisions already made

- **Rehearsal is on by default and invisible unless needed.** The user still just clicks
  **Make video**. They only see the rehearsal view when a step fails or is unclear.
- A **"Watch rehearsal"** checkbox (off by default) shows the whole run live.
- **Never stop the video.** If nobody answers a pause within ~90 s, skip that step, note it in
  the report, and continue (existing rule: impossible step = skip + report).
- **No "list of all possible actions" document.** Rejected as too verbose; the step list with a
  status per step is the user-facing view of what the engine understood.
- **Pause-on-failure, not rerun.** The browser is already in the state after the previous steps,
  so later-path problems (path B only reachable after path A) are fixed in place.
- Reruns happen only when the user edits a step that **already passed**; they replay saved
  actions (seconds, no AI) up to the edited step.
- Steps with real-world effects (submit order, send message, delete, pay) are **flagged and
  confirmed** before rehearsal performs them.
- A sign-in done during rehearsal **carries over** to the recording (same browser profile/cookies).
- Models: **Phase 2 on Opus 5.5**, all other phases on **Sonnet 5.5**. Phases run in order.

## 4. What the user sees

```
┌───────────────────────────────┬────────────────────────┐
│                               │ ✓ 1 Scroll to products │
│      their live page          │ ✓ 2 Click "Filter"     │
│   (ring on whatever the       │ ▶ 3 Click OK           │
│    engine is about to click)  │ · 4 Show results       │
│                               │                        │
│ ⚠ I couldn't find "OK".       │ [Point] [Say] [I'll do │
│   Click it for me, or skip.   │  it] [Skip]            │
└───────────────────────────────┴────────────────────────┘
```

Step statuses: ✓ done · ⚠ unsure (shows what it did instead) · ✗ failed/skipped · ▶ running · · pending.
Sub-steps (e.g. open menu → pick "Red") are collapsed under their parent step.
Each step shows the user's own words ("you asked: filter by colour") next to what the engine did,
so a green run of the *wrong* steps is easy to spot.

Three ways to fix a step:
1. **Point** — hover highlights elements on the live page, click picks one. The engine performs
   the action itself (so it is recorded consistently) and saves it as the step's fix.
2. **Say** — typed hint ("it's the blue button at the bottom"); the engine retries that step only.
3. **I'll do it** — user acts manually (sign-in, captcha, awkward widget) and presses **Continue**.

## 5. Phases

| # | Phase | Model | Estimate |
|---|---|---|---|
| 1 | Live rehearsal | Sonnet 5.5 | 2–3 days |
| 2 | Saved path + replay | **Opus 5.5** | 2–3 days |
| 3 | Auto-rehearse by default | Sonnet 5.5 | 1 day |
| 4 | Say + edit earlier steps | Sonnet 5.5 | 1–2 days |
| 5 | Diagnose from report, QA, release | Sonnet 5.5 | 1–2 days |

Total ≈ 7–10 working days. Phases 1–3 alone deliver the main win and can be released on their own.

### Phase 1 — Live rehearsal (Sonnet)
- A **Rehearse** run mode for Record an app: runs explore/plan/script and executes the steps in
  the browser, **no frame capture, no produce stage**.
- Live view of the page in the app (reuse the browser the recorder already drives — see
  `src/main/appRecon/browser.ts`, `canShowWindow`; a visible window or a CDP screencast into the
  renderer are both acceptable — pick the simpler one that works on Windows and say why).
- Step list panel beside it with live statuses and collapsed sub-steps.
- Ring/highlight on the target element ~0.5 s before each action.
- Pause on ✗/⚠ with **Point**, **I'll do it**, **Skip**; timeout → skip + report.
- Confirm before real-world-effect steps.
- **Done when:** on at least 2 of the 5 QA sites a deliberately broken step can be fixed with
  Point and the rehearsal finishes; unit tests for step-status state and the timeout rule.

### Phase 2 — Saved path + replay (Opus)
- Every passed step is stored as an exact action: target element (several locators: role+name,
  text, CSS path, position as last resort), action, typed value, wait condition. Point fixes are
  stored the same way.
- **Record replays the saved path** instead of re-deciding each step. Start from the existing
  `Playbook` / `runPlaybook` in `src/main/appRecon/recorder.ts` before inventing a new format.
- **Stale-path fallback:** if a saved locator no longer matches (pop-up, changed data, A/B test),
  re-decide that step with the agent; if that fails too, behave like a rehearsal pause
  (ask → timeout → skip + report). Never fail silently.
- Sign-in session from rehearsal reused for recording.
- **Done when:** replay of a passed rehearsal records the same path on all 5 QA sites; stale-
  locator fallback covered by tests (simulated DOM change); no regression in existing tests.

### Phase 3 — Auto-rehearse by default (Sonnet)
- **Make video** = rehearse silently → if all ✓, record by replay → produce.
- Rehearsal view opens only on a pause. "Watch rehearsal" checkbox opens it from the start.
- Progress text in plain language ("Checking your steps… 3 of 6").
- **Done when:** an all-green site produces a video with no extra clicks; a broken step opens
  the view at that step; ignoring the pause still yields a video with the skip in the report.

### Phase 4 — Say + edit (Sonnet)
- **Say** hint per step (retry that step only, using the hint as extra context for the agent).
- Edit an earlier, already-passed step (change its text or target) → replay saved actions up to
  it, then continue live from there.
- **Done when:** editing step 2 of 5 replays step 1 from cache (no AI call) and re-runs 2–5.

### Phase 5 — Diagnose from report, QA, release (Sonnet)
- In the finished video's report, **Open in rehearsal** on any skipped/failed step: replays the
  saved path up to it and pauses there.
- Full run on the 5 QA sites (see `Documents\VideoGen QA\REPORT.md`); compare step scores with
  the last results; fix what regressed.
- Delete scratch/test files, then release using the normal release recipe.

## 6. Rules for whoever builds this

- Other sessions may edit `main` at the same time: stage explicit paths only, never `git add -A`.
- Tests that spend API money use the cheapest models; state the expected cost first.
- Don't change LLM provider, model ids or keys chosen by the user.
- The free/programmatic path must keep working without any AI key.
- Plain-language UI text; the user is a beginner.
- Each phase ends with: diff, test output, and a real run on at least one QA site, reviewed
  before the next phase starts.

## 7. Key files (starting points)

- `src/main/appRecon/run.ts` — `runAppRecording`, stages `explore | plan | script | record | produce`
- `src/main/appRecon/recorder.ts` — `FrameRecorder`, `Playbook`, `runPlaybook`
- `src/main/appRecon/browser.ts` — Chrome launch, visible window support
- `src/main/appRecon/agent/` — `decide.ts`, `act.ts`, `loop.ts` (step agent)
- `src/main/appRecon/stepScript.ts` — parsed user steps (`ScriptItem`, `plainStep`)
- `src/main/appRecon/ipc.ts` — main ↔ renderer
- `src/renderer/src/views/RecordApp.tsx` — the Record an app screen
