import { z } from 'zod'

/**
 * The saved-app object an agent may send to apprec_save / record_app: a real, described schema.
 * Unknown keys are refused with a "did you mean" hint (the engine would silently drop them).
 * Checks (guardrails) may only be switched off after the person clicks Allow in the app.
 */

export const CHECK_KEYS = ['stayOnSites', 'readOnly', 'noDelete', 'noSpend', 'noSettings', 'privacyMode'] as const

const checks = z
  .looseObject({
    stayOnSites: z.boolean().optional().describe('stay on the listed sites (default on). Switching it off needs the person to Allow.'),
    readOnly: z.boolean().optional().describe('look only, change nothing: blocks every POST/PUT/DELETE request. Switching it off needs the person to Allow. Pages that load data with a read-style POST (a compare or search API) need checks.allowPost instead.'),
    noDelete: z.boolean().optional().describe('never delete anything. Switching it off needs the person to Allow.'),
    noSpend: z.boolean().optional().describe('never buy or pay. Switching it off needs the person to Allow.'),
    noSettings: z.boolean().optional().describe('never change settings. Switching it off needs the person to Allow.'),
    privacyMode: z.boolean().optional().describe('blur names and private details. Switching it off needs the person to Allow.'),
    allowPost: z.array(z.string()).optional().describe('with readOnly on: URL parts of read-style POST requests that may go through (e.g. ["/v1/compare"]). Adding entries never needs approval.')
  })
  .describe('guardrails. Merge-saved: only the keys you send change.')

const step = z.union([z.string(), z.object({ do: z.string().describe('the action, as a person would say it'), expectText: z.string().optional().describe('text that must be on the page afterwards'), expectUrl: z.string().optional().describe('part of the address the page must have afterwards') })])

export const APP_SHAPE = {
  id: z.string().optional().describe('id of an existing saved app (leave out to create a new one)'),
  name: z.string().optional().describe('a name for the flow (required for a new app)'),
  url: z.string().optional().describe('web address where the video starts, http or https (required for a new app)'),
  urls: z.array(z.string()).optional().describe('extra web addresses of the same app'),
  context: z.string().optional().describe('what the video should show, as free text (the brief). Put actions in `steps` and what to say in `narration`.'),
  steps: z.array(step).optional().describe('the page ACTIONS to perform, in order: one instruction per item, e.g. "type surah:55 in the search box". Actions only, no narration.'),
  narration: z.string().optional().describe('what the voiceover should say / the hook and facts to narrate. Never treated as steps.'),
  voiceDirection: z.string().optional().describe('how the voice should sound (tone, pace, pronunciation)'),
  styleNotes: z.string().optional().describe('look and feel notes (references, what to focus on)'),
  browser: z.enum(['hidden', 'window']).optional().describe('"hidden" (default) records in a hidden browser; "window" shows a real browser window. Use "window" when the site shows a "checking your browser" page that only clears in a visible window.'),
  signIn: z.enum(['none', 'saved', 'self', 'profile']).optional().describe('how to sign in (credentials only): "none" = the app needs no login, "saved" = stored username/password, "self" = the person signs in themselves, "profile" = reuse another flow\'s browser sign-in. For a public site use "none" and browser:"window" if needed.'),
  username: z.string().optional().describe('login name for signIn "saved" (passwords are set by the person only)'),
  guardrailText: z.string().optional().describe('extra rules in words, e.g. "never click Delete"'),
  checks: checks.optional(),
  onUnmatched: z.enum(['pause', 'skip', 'fail']).optional().describe('what to do when a step cannot be matched on the page: pause (wait for an answer), skip it, or fail the run. Use skip/fail for unattended runs.'),
  strict: z.boolean().optional().describe('true = any skipped or unverified step fails the run'),
  depth: z.enum(['quick', 'standard', 'thorough']).optional(),
  mode: z.enum(['walkthrough', 'launch']).optional(),
  launch: z.object({ feature: z.string().optional(), tagline: z.string().optional(), closing: z.string().optional(), cta: z.string().optional() }).optional().describe('launch-film card texts (mode "launch")'),
  targetSec: z.number().optional().describe('length target in seconds, 20–120'),
  platform: z.enum(['tiktok', 'youtube', 'youtube-shorts', 'instagram-reels', 'instagram-feed', 'facebook-feed', 'square']).optional(),
  useAi: z.boolean().optional().describe('use the AI writer and voice when the plan allows; false = free engine'),
  aiMedia: z.boolean().optional().describe('allow AI-made video clips (costs money)'),
  aiMusic: z.boolean().optional().describe('use AI music'),
  agentMode: z.enum(['ask', 'autopilot']).optional().describe('PARI agent: ask on every model decision, or decide and report'),
  reviewFirst: z.boolean().optional().describe('let the person review the script before the video is made'),
  revealUsername: z.boolean().optional(),
  brandId: z.string().optional(),
  brandSource: z.enum(['none', 'kit', 'site']).optional(),
  styleImages: z.array(z.string()).optional().describe('reference picture paths (up to 3)'),
  styleVideo: z.string().optional(),
  styleLinks: z.array(z.string()).optional().describe('public YouTube links as style references'),
  area: z.string().optional(),
  tags: z.array(z.string()).optional(),
  voiceMode: z.string().optional(),
  voiceNotes: z.string().optional()
} as const

export const APP_KEYS = Object.keys(APP_SHAPE)

/** things agents try that are not fields, and where they belong */
const ALIASES: Record<string, string> = {
  goals: 'context',
  goal: 'context',
  description: 'context',
  brief: 'context',
  notes: 'styleNotes',
  style: 'styleNotes',
  voice: 'voiceDirection',
  voiceover: 'voiceDirection',
  voiceOver: 'voiceDirection',
  script: 'narration',
  hook: 'narration',
  headless: 'browser',
  visible: 'browser',
  window: 'browser',
  login: 'signIn',
  signin: 'signIn',
  title: 'name',
  address: 'url',
  website: 'url',
  site: 'url',
  guardrails: 'checks',
  safety: 'checks',
  readOnly: 'checks.readOnly',
  noDelete: 'checks.noDelete',
  noSpend: 'checks.noSpend',
  noSettings: 'checks.noSettings',
  allowPost: 'checks.allowPost',
  duration: 'targetSec',
  durationSec: 'targetSec',
  length: 'targetSec',
  password: '(none: passwords are typed by the person in the app; use signIn "self" or "saved" with username)'
}

function lev(a: string, b: string): number {
  const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) m[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return m[a.length][b.length]
}

export function suggestKey(key: string, keys: readonly string[] = APP_KEYS): string | null {
  if (ALIASES[key]) return ALIASES[key]
  const lower = key.toLowerCase()
  let best: string | null = null
  let bestD = 4
  for (const k of keys) {
    const d = lev(lower, k.toLowerCase())
    if (d < bestD) {
      bestD = d
      best = k
    }
  }
  return best
}

const unknownKeys = (v: Record<string, unknown>, ctx: z.RefinementCtx, keys: readonly string[], prefix: string[] = []): void => {
  for (const k of Object.keys(v)) {
    if (keys.includes(k)) continue
    const hint = suggestKey(k, keys)
    ctx.addIssue({ code: 'custom', path: [...prefix, k], message: `unknown field "${k}"${hint ? `; did you mean "${hint}"?` : ''}${hint ? '' : ` (valid fields: ${keys.join(', ')})`}` })
  }
}

const CHECKS_ALL = [...CHECK_KEYS, 'allowPost'] as const

/** the app object: described fields, unknown keys refused with a hint */
export const appInputSchema = z
  .looseObject(APP_SHAPE)
  .superRefine((v, ctx) => {
    unknownKeys(v as Record<string, unknown>, ctx, APP_KEYS)
    const c = (v as { checks?: Record<string, unknown> }).checks
    if (c && typeof c === 'object') unknownKeys(c, ctx, CHECKS_ALL, ['checks'])
  })

export type AppObject = z.infer<typeof appInputSchema> & Record<string, any>

/** which checks does `next` switch OFF compared with `before` (a saved app, or none)? */
export function checksSwitchedOff(before: Record<string, any> | null | undefined, next: Record<string, any>): string[] {
  const b = (before?.checks ?? {}) as Record<string, unknown>
  const n = (next.checks ?? {}) as Record<string, unknown>
  const off: string[] = []
  for (const k of CHECK_KEYS) {
    // stayOnSites is on unless it says false; the others are off unless they say true
    const was = k === 'stayOnSites' ? b[k] !== false : b[k] === true
    const now = k === 'stayOnSites' ? n[k] !== false : n[k] === true
    if (was && !now) off.push(`checks.${k}`)
  }
  return off
}

/** merge `patch` into a saved app (checks merged key by key); replace = the patch is the whole app */
export function mergeApp(existing: Record<string, any> | null | undefined, patch: Record<string, any>, replace = false): Record<string, any> {
  if (!existing || replace) return { ...(replace && existing?.id ? { id: existing.id } : {}), ...patch }
  const out: Record<string, any> = { ...existing, ...patch }
  if (patch.checks || existing.checks) out.checks = { ...(existing.checks ?? {}), ...(patch.checks ?? {}) }
  if (patch.launch || existing.launch) out.launch = { ...(existing.launch ?? {}), ...(patch.launch ?? {}) }
  return out
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** top-level (and checks.*) fields whose value differs */
export function diffApp(before: Record<string, any> | null | undefined, after: Record<string, any>): string[] {
  const out: string[] = []
  for (const k of Object.keys(after)) {
    if (['updatedAt', 'createdAt', 'hasPassword', 'hasPlan'].includes(k)) continue
    if (k === 'checks') {
      const bc = before?.checks ?? {}
      const ac = after.checks ?? {}
      for (const ck of new Set([...Object.keys(bc), ...Object.keys(ac)])) if (!same(bc[ck], ac[ck])) out.push(`checks.${ck}`)
    } else if (!same(before?.[k], after[k])) out.push(k)
  }
  return out
}
