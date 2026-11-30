import { pronunciationNote } from './flows'
import type { Pronunciation, Workspace } from './workspace'

/**
 * What a project adds to a tool's narration: a voice direction (only when the person gave none of their own
 * for that job) and the terms to say right (always). Create and Market use this; Record an app has its own
 * per-flow choice in `flows.ts` and shares `pronunciationNote`, so every tool says terms the same way.
 */
export interface ProjectVoice {
  /** the project's voice personality, used only when the job has no direction of its own */
  direction?: string
  pronunciations: Pronunciation[]
}

/**
 * `own` is whatever the person said about the voice for this job. When there is any, the project's
 * direction is left out (their own always wins); the pronunciations still go along.
 */
export function projectVoiceOf(w: Pick<Workspace, 'voicePersonality' | 'pronunciations'> | null | undefined, own?: string): ProjectVoice {
  const personality = (w?.voicePersonality ?? '').trim()
  const direction = (own ?? '').trim() ? undefined : personality || undefined
  return { ...(direction ? { direction } : {}), pronunciations: (w?.pronunciations ?? []).filter((p) => p.term.trim()) }
}

/** true when the project has something to add */
export const hasProjectVoice = (v: ProjectVoice | undefined): v is ProjectVoice => !!v && (!!v.direction || v.pronunciations.length > 0)

/** the voice model's instructions: the tool's own tone, or the project's direction in its place, then the terms to say right */
export function toneWithProject(base: string, v: ProjectVoice | undefined): string {
  if (!v) return base
  const d = (v.direction ?? '').replace(/\s+/g, ' ').trim().replace(/[.!\s]+$/, '')
  const main = d ? `${d}. Speak every line in exactly this manner, clearly and at a steady pace.` : base
  const say = pronunciationNote(v.pronunciations)
  return say ? `${main} ${say}` : main
}

/** a line for a writer's prompt: how the narration should sound and the terms to spell and say as given ('' when nothing) */
export function writerNote(v: ProjectVoice | undefined): string {
  if (!v) return ''
  const d = (v.direction ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
  const say = pronunciationNote(v.pronunciations)
  return [d ? `The narrator should sound like this: "${d}". Write every line so it carries that voice when spoken aloud, and stay faithful to the facts.` : '', say ? `${say} Write these terms exactly as given.` : ''].filter(Boolean).join(' ')
}
