import type { LLMProvider, SpeechProvider } from '../providers/types'
import type { AppInput, RunRecord } from '../../shared/appRecording'
import type { AppReconStore } from './store'
import { getBootId } from './store'
import { runPreflight, type PreflightResult } from './preflight'

/**
 * What the agent layer (src/main/agent) may call into Record an app with: plain functions, no Electron.
 * The app registers its store and providers once at startup (registerAppReconIpc does it).
 */

export { parseStepsPreview, splitNarration } from './stepsPreview'
export type { PreviewLine, PreviewApp } from './stepsPreview'
export { getBootId } from './store'
export type { PreflightResult } from './preflight'

interface Deps {
  store: AppReconStore
  /** the writer and the voice a run would use right now */
  providers: () => { chat: LLMProvider | null; speech: SpeechProvider | null }
  /** AI is on for this account */
  aiAvailable: () => boolean
  /** stops the run being made (false: it is not the current one) with a reason to keep */
  cancel: (runId: string, reason?: string) => boolean
  /** a key for the AI music is there */
  musicKey?: () => boolean
}

let deps: Deps | null = null

export function registerAgentApi(d: Deps): void {
  deps = d
}

/** the run as saved (null: no such run). A running run that nothing writes to any more is marked failed first. */
export function readRun(runId: string): RunRecord | null {
  if (!deps) return null
  deps.store.sweepStale()
  return deps.store.run(runId)
}

/** stops a run and keeps why. false: no run of that id is being made. */
export function cancelRun(runId: string, reason?: string): boolean {
  return deps?.cancel(runId, reason) ?? false
}

/**
 * Can the writer and the voice this app would use answer? Cheap (one word each). `settings` only says how roles are
 * routed ('exclusive' means no provider takes over when one fails), for the wording of the fix.
 */
export async function preflightRun(app: Pick<AppInput, 'useAi' | 'aiMusic'>, settings?: { roleMode?: 'order' | 'exclusive' }): Promise<PreflightResult> {
  if (!deps) return { ready: true, needs: {} }
  const useAi = app.useAi !== false && deps.aiAvailable()
  const p = useAi ? deps.providers() : { chat: null, speech: null }
  return runPreflight({ useAi, chat: p.chat, speech: p.speech, roleMode: settings?.roleMode, music: app.aiMusic && deps.musicKey?.() ? { providerId: 'gemini' } : null })
}

export const bootId = getBootId
