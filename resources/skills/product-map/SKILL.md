---
name: product-map
version: 1
description: Make a product map for VideoGen from an app's source code. Use when asked to "make a product map for VideoGen", "map this app for VideoGen", "update the product map", or for /product-map. Writes product-map/<app>.product-map.json (areas, pages, controls, and ready-made video jobs) and checks it.
---

# Make a VideoGen product map

VideoGen records product videos by driving the real app in a browser. A product map tells it
what the app is, which pages and controls exist, and which tasks ("jobs") make good videos.
VideoGen finds every control on the live page **by its visible label**, then performs each
job's steps. A wrong label or an invented feature makes a broken video, so **accuracy
matters more than length**.

You have the app's source code. Do not change the app: the only thing you write is the map.

Files next to this one:

- `product-map.schema.json`: the exact format (JSON Schema 2020-12). No other properties are allowed.
- `examples/sample.product-map.json`: a small, complete, valid map of an invented app. Read it first.
- `scripts/check-map.mjs`: the checker. Plain Node 18 or newer, nothing to install.

## 1. Sources, in order of trust

1. **Source code. It is the truth.** Routes, templates and components, translation files,
   auth and role checks, and what each button calls on the server.
2. **The user manual**, if you were given one: purpose, audience, workflows and wording.
3. Anything else (README, tickets, screenshots): hints only.

- Code and manual disagree: follow the code and write one line in `notes.manualMismatches`.
- Something depends on database content, feature flags, server settings or other runtime
  data you cannot see: do not guess. Write one line in `notes.unsure`.
- A feature is in the code but not in the manual: `notes.notDocumented`.

## 2. How to work

Plan before writing. Read, in this order:

1. The router files (every route and its parameters).
2. The locale or translation files (the real labels, and which language is the default).
3. The auth and role checks (who can see what).
4. The main page components or templates, page by page.

Then list the logins, the areas and the pages, and only then fill in controls and jobs.

For a big app, give **one subagent per area**. First agree and tell each of them: the login
ids, the id prefix that area owns (so two areas never use the same id), and the field rules
below. Each returns its areas, pages, jobs and notes. **Merge them yourself**: join pages
that are the same screen, repoint `leadsTo` and job steps to the surviving ids, then run the
checker on the whole file.

## 3. The fields

Ids are stable, lowercase letters, digits and hyphens, with dots between parts:
`login.admin`, `area.billing`, `page.invoice-list`, `ctrl.invoice-list.new`,
`job.send-first-invoice`. When you update an existing map, keep the ids that still mean the
same thing.

### Top level

`schemaVersion` is `1`. Then `product`, `areas`, `pages`, `jobs`, `notes`.

### product

- `name`, `url` (the live address, `https://…`), `summary` (what it does, in plain words),
  `audience` (who uses it), `languages` (codes such as `en`, `ar`; default language first).
- `logins`: one per kind of user, including `login.visitor` (not signed in) if anything is
  public. `role` is the name the code uses; `description` says what that user can open.
  **No user names or passwords.**

### areas

The parts a user would name: `id`, `name`, `summary`.

### pages

- `id`, `area`, `name` (what a user calls it), `purpose`.
- `route`: the router's own pattern, starting with `/`, parameters kept (`/runs/:id`).
- `exampleRoute`: a real address that opens without guessing. Add it for a route with
  parameters **only** when the value is obviously an example or public fixed content
  (`/docs/getting-started`, `/verses/2/255`). Never a production record id. Otherwise
  leave it out.
- `seenBy`: the login ids that can open it, from the auth checks.
- `dataNeeded`: what must exist for the page to be worth filming. `emptyState`: what an
  empty page says.
- `controls`: everything a user would use for real work. Skip footers, cookie banners and
  decoration.

### controls

- `id`, `kind`: one of `field button link tab menu toggle select upload table chart panel dialog`.
- `label`: **the exact visible text**, copied from the code or the translation file, in the
  app's own default language. Keep Arabic as Arabic, French as French. Never translate,
  shorten, paraphrase or fix spelling.
  - A field with a label: the label's text. With no label: its placeholder.
  - An icon button with no text: its `aria-label` or `title`.
  - A dropdown with no label: its `aria-label` or `title`, never the option it happens to show.
  - A button or field with a title and a hint under it: the title only.
  - A control that appears only after an action (results, a dialog): map it, and say in
    `does` what makes it appear.
  - A table, chart or panel: its visible heading or caption.
  - Text that changes with data ("3 new messages"): use the fixed element name if there is
    one, give a stable selector, and note it in `notes.unsure`.
  - No visible or accessible text at all: leave the control out and note it in `notes.unsure`.
- `selector`: optional backup, only a **stable** one: `#id`, `[data-testid="…"]`,
  `[name="…"]`, or a class the developers wrote by hand. Never a generated class
  (`.css-1x2y3z`, `.sc-bdVaJa`, `Button_root__a1B2c`) and never a long `nth-child` chain.
- `does`: what happens when it is used, from the code.
- `risk`: be strict.

  | risk | when |
  |---|---|
  | `none` | only looks, filters, opens or navigates |
  | `changes-data` | saves, creates, edits, uploads, starts a job that costs credits (say the cost in `does`) |
  | `destructive` | deletes, resets, revokes, overwrites, cannot be undone |
  | `payment` | pays, subscribes, charges, refunds |
  | `sends-message` | emails, texts, invites, notifies, publishes to other people |

  When in doubt, pick the stronger one.
- `leadsTo`: the page id the user lands on after using it.
- `sampleInput`: a realistic value for a field. `options`: the visible choices of a select,
  menu or toggle.

### jobs

Each job is one real task that makes one video.

- **15 to 40 jobs.** `priority` 1 = the core jobs the app exists for, 2 = other features,
  3 = admin and settings.
- `id`, `title` (what the viewer learns), `area`, `for` (the kind of person), `login`,
  `priority`, `summary`, `showsOff` (why this is worth watching), `needsData` (what must
  exist before recording), `manualRef`, `narrationHints` (short true lines, from the
  manual's point of view), `expectedResult` (what is visible on screen at the end).
- `steps`: **3 to 12, the first is `open`.**

  | action | needs | meaning |
  |---|---|---|
  | `open` | `page` | go to the page by its address |
  | `click` | `control` | click it |
  | `type` | `control`, `text` | type realistic sample text |
  | `select` | `control`, `option` | choose that option |
  | `press` | `key` | press a key, e.g. `Enter` |
  | `upload` | `control` | choose a file |
  | `wait` | `for` (say what appears) | wait for it |
  | `scroll` | `note` (say what to show) | scroll the page |

Rules the checker enforces:

- A step's control must be on a page the job has already opened, or one it reached by
  using a control with `leadsTo`.
- **No job uses a `destructive`, `payment` or `sends-message` control.** End the job before
  that button, or leave the job out.
- The job's `login` is in `seenBy` of every page it opens.
- A page with parameters and no `exampleRoute` cannot be opened by address: reach it by
  clicking a control with `leadsTo`.

Sample `text` must look real and fit the app's subject and language ("Quarterly report for
Harbour Cafe", not "test" or "asdf"). Use invented people and example.com addresses.

## 4. Never include

Real passwords, API keys, tokens, personal data, real customer names or email addresses,
production record ids, or anything from files that hold credentials. Do not invent
features, pages, labels or results.

## 5. Output

Write `product-map/<app>.product-map.json` at the root of the app's repository
(`<app>` is a short lowercase name). UTF-8, with non-Latin text written as itself.

## 6. Before you finish

Run the checker from this skill's folder (the one holding this file):

```bash
node <this-skill-folder>/scripts/check-map.mjs product-map/<app>.product-map.json
```

Fix every error and run it again until it says **0 errors**. Read each warning and fix the
ones that are real mistakes. Never silence an error by deleting a true page or by lowering
a risk level.

Then report to the user:

1. The file path.
2. The counts the checker printed (logins, areas, pages, controls, jobs by priority).
3. Every line of `notes.unsure` and `notes.manualMismatches`.
4. Any warnings you left, and why.
