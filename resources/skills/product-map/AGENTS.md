# Task: make a VideoGen product map

For coding agents (Codex and others) that do not read `SKILL.md`. This is the short form;
`SKILL.md` in this folder has the full detail and wins if the two differ.

VideoGen records videos by driving the real app and finding controls by their visible
label. A wrong label or invented feature breaks a video. You have the app's source code.
Write one file, `product-map/<app>.product-map.json`, and change nothing else.

**Format:** `product-map.schema.json` (no extra properties). Example:
`examples/sample.product-map.json`.

**Trust:** source code is the truth. A user manual, if given, supplies purpose, audience,
workflows and wording. Code beats manual: note it in `notes.manualMismatches`. Anything
that depends on runtime data or flags: `notes.unsure`. In code but not the manual:
`notes.notDocumented`.

**Order of work:** routers, then translation files, then auth/role checks, then page
components. Plan logins, areas and pages first. Big app: split by area (give each part its
own id prefix) and merge yourself.

**Fields**

- `schemaVersion: 1`; `product {name, url, summary, audience, languages?, logins[{id, role, description}]}`.
- Ids: `login.… area.… page.… ctrl.… job.…` (lowercase, digits, hyphens, dots), stable.
- Page: `id, area, name, route` (router pattern, `/x/:id`), `exampleRoute?` (only obviously
  example or public values), `seenBy[]`, `purpose`, `dataNeeded?`, `emptyState?`, `controls[]`.
- Control: `id, kind` (`field button link tab menu toggle select upload table chart panel dialog`),
  `label` = exact visible text in the app's own language (keep Arabic as Arabic; placeholder
  if there is no label; aria-label for icon buttons; never paraphrase), `selector?` (only
  `id`, `data-testid`, `name` or hand-written classes; never generated ones), `does`,
  `risk` (`none | changes-data | destructive | payment | sends-message`, pick the stronger
  when unsure), `leadsTo?`, `sampleInput?`, `options?`.
- Job: `id, title, area, for, login, priority` (1 core, 2 other features, 3 admin/settings),
  `summary, showsOff, needsData?, manualRef?, narrationHints?, steps, expectedResult`
  (what is on screen at the end). Write **15 to 40 jobs** of **3 to 12 steps**.
- Step actions: `open`(page) `click`(control) `type`(control, text) `select`(control, option)
  `press`(key) `upload`(control) `wait`(for) `scroll`(note). First step is `open`. Use
  realistic sample text.
- `notes {manualMismatches[], unsure[], notDocumented?[]}`.

**Job rules:** a control must be on a page already opened or reached through `leadsTo`;
never use a `destructive`, `payment` or `sends-message` control; the job's login is in
`seenBy` of every page it opens.

**Never include** passwords, keys, tokens, personal data or production record ids. Never
invent.

**Before you finish** (Node 18+, nothing to install):

```bash
node <this-folder>/scripts/check-map.mjs product-map/<app>.product-map.json
```

Repeat until 0 errors. Then report the counts, `notes.unsure` and `notes.manualMismatches`.
