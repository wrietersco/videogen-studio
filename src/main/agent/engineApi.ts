/**
 * ============================================================================================
 * ENGINE ADAPTER — the ONLY file in src/main/agent/ that talks to the Record-an-app engine's
 * new agent API. The engine session will export these from `src/main/appRecon/agentApi.ts`:
 *   parseStepsPreview(app), preflightRun(app, settings), readRun(runId), getBootId(), cancelRun(runId, reason)
 * That file does not exist on this branch, so each function below has a LOCAL FALLBACK.
 * INTEGRATION STEP: replace the bodies with re-exports from '../appRecon/agentApi' (one-file change).
 * ============================================================================================
 */
import { randomBytes } from 'node:crypto'
import { invokeChannel } from './registry'

/** a process-start id: changes every time the app starts (fallback; the engine's own id replaces it) */
const LOCAL_BOOT_ID = `boot-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
export const getBootId = (): string => LOCAL_BOOT_ID

export interface Unavailable {
  unavailable: true
}

/** how the engine will read the app's step lines (action / narration / ignored) */
export async function parseStepsPreview(_app: Record<string, unknown>): Promise<Record<string, unknown> | Unavailable> {
  return { unavailable: true }
}

/** can the run start (providers ready, credit, browser)? ready:false = fail fast */
export async function preflightRun(_app: Record<string, unknown>, _settings?: unknown): Promise<{ ready: boolean; needs?: Record<string, string>; reason?: string; fix?: string } | Unavailable> {
  return { unavailable: true }
}

/** one persisted Record-an-app run record, or null */
export async function readRun(runId: string): Promise<Record<string, any> | null> {
  try {
    const st = (await invokeChannel('apprec:state', [], null)) as { runs?: Array<{ id: string }> } | null
    return (st?.runs ?? []).find((r) => r.id === runId) ?? null
  } catch {
    return null
  }
}

/** stop a run and record why */
export async function cancelRun(_runId: string, _reason: string): Promise<boolean> {
  try {
    await invokeChannel('apprec:cancel', [], null)
    return true
  } catch {
    return false
  }
}
