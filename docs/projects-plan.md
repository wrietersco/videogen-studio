# Projects

One place every tool works inside — for example one project per real web app, so many "Record an app"
links sit together.

**Naming.** The screen says **Project**. The code says **workspace** (types, files, IPC), because
`project` / `ProjectMeta` already means one video made on the Create screen (and Edit footage has its
own "footage projects").

## Agreed design

1. Projects are shared by all tools (Create, Edit footage, Record an app, Market my business).
2. A default **Personal** project always exists, and all existing work belongs to it. Nobody is ever
   forced to pick a project.
3. A project switcher sits at the top of the app and the choice is remembered between sessions.
4. Project settings: name, **AI voice personality** (long free text used as the narrator direction,
   e.g. "a deep, commanding documentary narrator, calm British English…"), a **pronunciation list**
   (term → how to say it / what it means) and an **output folder** on the person's drive.
5. Later phases build on this (see the checklist).

## How phase 1 works

| What | Where |
| --- | --- |
| Types and helpers | `src/shared/workspace.ts` |
| Storage | `src/main/workspace/store.ts` → `<workspacesDir>/workspaces.json` (`{ version: 1, workspaces: [] }`) |
| IPC | `src/main/workspace/ipc.ts` (`workspace:*`), preload `window.api.workspace` |
| Current project | `settings.json` → `activeWorkspaceId`; every change is announced as `workspace:changed` |
| Screen | `components/ProjectSwitcher.tsx`, `components/workspace.tsx` (`useWorkspaces`, `ProjectLabel`), `views/Projects.tsx` |

- `workspacesDir`: `Documents\VideoGen Studio\workspaces` when installed, `<repo>/workspaces` in development.
- `SavedApp`, `ProjectMeta`, `FootageProject` and `BusinessProfile` have an optional `workspaceId`.
  **Missing means Personal.** Old files are never rewritten to add it.
- Only **new** records are stamped with the current project. Saving an existing one never moves it.
  A Create video joins the project that was current when Generate was pressed.
- A tool that filters uses `inWorkspace(records, activeId, knownIds)`; passing the known ids sends
  records of a project that no longer exists to Personal, so nothing is ever hidden.
- Projects are never deleted, only archived. Personal cannot be renamed or archived.
- The file is written atomically, unknown fields are kept, a file from a newer version is never
  written over, and a damaged file is copied aside before the first write.
- New fields (brand kit id, shared sign-in, defaults) must be optional. Raise `version` only for a
  change older versions cannot safely rewrite.

## Not yet true in phase 1

- The **output folder** is saved but not used by any video (phase 2.2). Voice personality and
  pronunciations are used by **Record an app** (phase 2.1) but not yet by Create, Edit footage or Market.
  The Projects screen still says "not used yet": reword it when 2.2 lands.
- Only **Record an app** filters its list by project (it shows flows); the other tools still show everything.
- Saving an app with the same name and address as one in another project updates that one (the
  existing "same app" rule). The same applies to a business profile with the same domain. Decide this
  when those screens start filtering.

## Checklist

### Phase 1 — foundation

- [x] Workspace types, id check and stored-file version
- [x] Store: list, get, create, rename, update, archive, restore; Personal always there
- [x] `workspaceId` on every tool's records, read-time default of Personal, new records stamped
- [x] Current project remembered in settings, with a change event
- [x] IPC, preload and renderer API
- [x] Project switcher, Projects screen, "Project: X" label on each tool
- [x] This plan

### Later phases

- [x] Record an app: "apps" become **flows** inside a project (phase 2.1)
  - [x] Grouped list that stays usable with hundreds of flows (rows drawn on screen only; searched, filtered by status and tag)
  - [x] Duplicate a flow (and several at once), move, record again one after another, delete
  - [x] Per-flow voice: "project voice" (default) / "project voice + extra notes" / "own voice"
  - [x] Import a product map: checked, optionally compared with the live app, one draft flow per job
- [x] Record an app narration uses the project's voice personality and pronunciations
- [ ] The same for Create, Edit footage and Market
- [ ] Managed output folder
  - [ ] App-owned subfolder per tool
  - [ ] Watch for changes made in Explorer
  - [ ] Delete to the Recycle Bin
  - [ ] Warn when the drive is missing; never silently fall back to C:
- [ ] Link Create, Edit footage and Market my business to projects (filtering and moving work)
- [ ] My videos: show and filter by project
- [ ] Per project: brand kit, shared sign-in, defaults
- [x] Import a product map (phase 2.1)
- [ ] "Discover flows" automatically

## Flows (phase 2.1)

| What | Where |
| --- | --- |
| Status, search, grouping, rows on screen, voice choice, copy names | `src/shared/flows.ts` |
| Map jobs → draft flows | `src/shared/productMapFlows.ts` (`mapToFlows`) |
| Read a map file in place, live check | `src/main/appRecon/productMap/importer.ts` |
| Store: `duplicate`, `move`, `importDrafts`, `removeMany` | `src/main/appRecon/store.ts` |
| Screen | `views/RecordApp.tsx`, `components/FlowList.tsx`, `components/ImportMapDialog.tsx` |

- A flow (`SavedApp`) gained optional `area`, `tags`, `voiceMode`, `voiceNotes`, `draft`, `source`, `changed`, `profileFrom`.
  Nothing is written until the person saves; `voiceMode` is worked out when listing (a flow whose brief already says how
  the voice should sound reads as "own", the rest as "project").
- **Voice:** the project's `voicePersonality` is the narrator direction (`voiceDirection`), the flow's notes are appended
  for "project + notes", and "own" keeps today's behaviour (the voice sentence in the brief). The project's
  pronunciations go to the narration writer and to the voice instructions of every film (`RunInput.voice`).
- **Import:** the file is read where it is and never copied. A job becomes `Create a video on "<title>".`, its steps as
  numbered plain steps (labels, typed text, chosen options), and what the video should make clear as one last
  `explain that …` step. Free sentences anywhere else in a brief are read by the engine as steps it cannot place, so none
  are written. `wait` steps are left out (the engine waits for the page itself). A job that needs a login starts with
  "log into the app", and its flow signs in like the flow picked in the dialog (copied, nothing shown).
- **Re-import** updates a draft only while it is untouched (`draft` and `updatedAt === source.importedAt`); a flow the person
  saved is listed as left alone. "Make my video" on an unchanged draft does not save it.
- A flow copied from, or imported with, a "sign in once" flow shares that flow's browser profile (`profileFrom`); the profile
  goes when the last flow using it is deleted.
- Test hook: with `VIDEOGEN_TEST_HOOKS=1`, `apprec:mapOpen(path)` skips the file dialog.
- Not yet: ↻ is only drawn when `changed` is set (discovery, a later phase); no output-folder copying (phase 2.2).
