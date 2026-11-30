# Handoff: Projects, flows and product maps

_Last updated 2026-11-30. Written by the orchestrating session; implementation runs in separate Sonnet sessions._

## What the user asked for
One **Project** (e.g. one per real web app) that every tool works inside: Create, Record an app, Edit footage, Market my business.
- Today one real web app ends up as many separate Record-an-app "apps", because several links can't be grouped.
- Inside a project, Record an app holds many **flows** (the new name for "apps"), maybe hundreds.
- **Duplicate a flow**: copies the form settings, not the videos.
- **Project AI voice personality** (long free text, e.g. "a deep, commanding BBC documentary narrator…") is the default. Each flow chooses **project voice** (default), **project voice + extra notes**, or **its own voice**.
- **Project output folder** on the user's drive. The app manages its own subfolders there, and the screen mirrors what is in the folder.
- **Discover flows**: given only a link (plus an optional manual), the engine studies the app and suggests flows to click. No brief is required.
- **Product map**: a strict JSON description of an app, written by a coding agent that has the source code. VideoGen imports it and uses it in place of discovery.

## Decisions made
- **Naming:** `project` / `ProjectMeta` already means a Create video in the code, so the new container is called **`workspace` in code** and **"Project" on screen**.
- **"Personal"** is the default project and can't be deleted. Old records without a `workspaceId` count as Personal when read; old files are never rewritten. Saving an existing record never moves it, and only new records join the current project.
- **Project switcher** in the app header, remembered between sessions. Other projects are archived, not deleted, in phase 1.
- **Flows workspace layout:** list on the left, details on the right. Flows are grouped by area, with search, filters and tags. Each flow shows a status (✓ current, ⚠ skipped steps, ○ never recorded, ↻ app changed). You can select several flows and duplicate, move, re-record or delete them. Each flow has Setup / Route / Videos tabs, and the list only draws the rows on screen.
- **Output folder rules:** the app touches only the subfolders it owns, and deletes go to the Recycle Bin. It watches for Explorer changes and shows "missing, locate it?". If the drive is missing it warns and never falls back to C:. Project settings live in the app's data, not in that folder.
- **Product map format:** JSON plus a JSON Schema 2020-12 file, `schemaVersion: 1`.
  - Stable ids: `area.`, `page.`, `login.`, `ctrl.`, `job.`.
  - Fixed choices for anything the engine acts on.
  - Controls are found by **exact visible label**, with a stable selector only as a backup.
  - Risky controls (`destructive`, `payment`, `sends-message`) are never used in job steps.
  - The checker has zero dependencies and ships with the skill.
- **Imported maps are checked first, with no AI:** open each page and confirm the labelled controls exist. Then the jobs become draft flows.
- **Discovery at scale:**
  - Study each page type once (`/item/:id`), reading the condensed page summary (`scout.ts`) rather than raw HTML or JS.
  - Learn behaviour by pressing things.
  - Take one small screenshot per page type.
  - Save the product map and reuse it.
  - Re-discover only changed page types, and mark flows that pass through changed pages with ↻.
- **The skill is handed out by VideoGen:** "Install for Claude Code", "Download for Codex" (`AGENTS.md`), "Copy prompt".

## Build status

### Phase 1 (in progress)
| Piece | Session | Branch | Status |
|---|---|---|---|
| Projects foundation: workspace store, migration, active project, IPC, switcher, Projects page (voice, pronunciations, output folder), "Project: X" label on each tool, `docs/projects-plan.md` | `local_9c549244-0bc8-4e29-b110-fd5e21125b63` | `claude/projects-foundation-a84b1b` (676f3b0) | Committed, typecheck passes, checked in the real app. Full test suite was still running at handoff. |
| Product-map skill (`resources/skills/product-map/`: SKILL.md, schema, `scripts/check-map.mjs`, example, AGENTS.md, fixtures), `src/shared/productMap.ts`, `src/main/appRecon/productMap/liveCheck.ts` + `liveMatch.ts` | `local_b32c244c-0cfb-41c9-a888-4b522529fddf` | `claude/product-map-skill-46cac1` (bf4c2da) | Committed, 63 new tests and typecheck pass. Final report was requested: full suite, Taaweel checker results, live-check summary, schema differences. |

Not merged, pushed or released. Review each diff and its test output before merging.

The orchestrator's first review of the foundation's changes to existing stores (`appRecon/store.ts`, `store/projectStore.ts`, `orchestrator.ts`, `settings.ts`) found them small and correct.

### Phase 2 (next, after phase 1 is merged)
Run these one after another, or in parallel only where they touch different files:
1. **Record an app flows workspace** (`RecordApp.tsx`, `appRecon/store.ts`, IPC):
   - Filter by project; rename "apps" to "flows".
   - Grouped list, search, status, bulk actions, duplicate (with an option to copy the saved route).
   - Voice mode per flow (project / project + notes / own).
   - Pass the project's pronunciations to narration.
   - **Import product map**: parse, run the live check, and create draft flows from jobs.
   - Test with Taaweel.
2. **Managed output folder:**
   - Per-tool subfolders, copy finished media in, watch the folder, Recycle Bin deletes, missing-drive warning.
   - Put the hook at each tool's "finished" point. Keep it out of the files phase 2.1 edits, or run it after 2.1.
3. **Link Create, Edit footage and Market to projects:** filter lists, and new work joins the current project.
4. **Skill hand-out card** in Record an app: install for Claude Code, download the Codex zip, copy prompt, import map.

### Later
- **Discover flows** (automatic product map); after it, **Re-discover** and **Re-record changed**.
- Several logins per project, with maps merged by role.
- Brand kit, shared login and defaults per project; pronunciations used by every tool.
- Version history per flow, spend per project, project templates.
- Learning from accepted and rejected suggestions.

## Test input
- Taaweel product map, made by Claude Code from the source: `D:\quran_nodejs\burhan\product-map\taaweel.product-map.json` (16 areas, 57 pages, 762 controls, 40 jobs; the URL is https://taaweel.snapkodex.com). The same folder holds the schema and scripts that agent used.
- **Private:** read it in place. Never copy it into the VideoGen repo or quote large parts of it.

## Environment notes
- **Stale local `main`:** `main` in `D:\video_generator_app` is on v0.3.54, while the released version is v0.3.62 (origin/main `bee867b`). Base all new work on **`base/v0362`** (a local branch tracking origin/main), or on origin/main after phase 1 merges. The checkout also has an uncommitted `package-lock.json` change that isn't ours.
- **Disk:** D: is nearly full of other projects, and each worktree session needs about 5.4 GB free. It had 17 GB free when phase 1 started.
- **Cleanup done:** removed the merged worktree `inspect-scroll-fix-cd17ec`. `old-worktree-data/` and `samples-out/` were kept.
- **Spare copy:** `C:\vg-work` is a clone made as a fallback, unused now. Delete it after phase 1 unless needed.
- **Worktree test setup:** run your own `npm ci`, copy `vendor/fonts`, copy `.env`, and run tests serially (`--no-file-parallelism`). The full suite takes about 30 minutes.
- **Orchestrator rule** (user's global CLAUDE.md): an Opus or Fable session manages and does not write code. Implementation goes to Sonnet 5.5 sessions, whose diffs and tests the orchestrator reviews.

## For whoever picks this up
1. Collect both phase 1 final reports and check their test results and screenshots.
2. Act on the Taaweel findings: fix the rules if they are too strict, or list fixes for the map.
3. Merge phase 1, starting the foundation first, then the product map, after the user says so.
4. Start phase 2.1 with Taaweel as the test project.
