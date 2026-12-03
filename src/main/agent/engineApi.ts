/**
 * The agent layer's one door into the Record-an-app engine (src/main/appRecon/agentApi.ts).
 * The engine registers its store and providers when the app starts; these are plain functions.
 */
export { parseStepsPreview, preflightRun, readRun, getBootId, cancelRun } from '../appRecon/agentApi'

/** kept for callers that still test `'unavailable' in result`: the engine is always there now */
export interface Unavailable {
  unavailable: true
}
