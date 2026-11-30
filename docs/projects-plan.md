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

- Voice personality, pronunciations and output folder are **saved but not used** by any video. The
  Projects screen says so; remove those sentences as each is wired up.
- No tool filters its lists by project: every app, video and profile still shows everywhere.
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

- [ ] Record an app: "apps" become **flows** inside a project
  - [ ] Grouped list that stays usable with hundreds of flows
  - [ ] Duplicate a flow
  - [ ] Per-flow voice: "project voice" (default) / "project voice + extra notes" / "own voice"
- [ ] Narration uses the project's voice personality and pronunciations
- [ ] Managed output folder
  - [ ] App-owned subfolder per tool
  - [ ] Watch for changes made in Explorer
  - [ ] Delete to the Recycle Bin
  - [ ] Warn when the drive is missing; never silently fall back to C:
- [ ] Link Create, Edit footage and Market my business to projects (filtering and moving work)
- [ ] My videos: show and filter by project
- [ ] Per project: brand kit, shared sign-in, defaults
- [ ] Import a product map and "Discover flows" automatically
