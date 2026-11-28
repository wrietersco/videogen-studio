import { readFileSync, writeFileSync } from 'node:fs'
import { Step } from '../../../shared/appRecon'
import type { RehearsalBoard, RehearsalStep } from '../../../shared/rehearsal'
import type { LeftOut } from '../../../shared/appRecording'
import { scrubText } from '../detect'
import type { ItemResult } from '../script'
import type { StepScript } from '../stepScript'

/**
 * What a check leaves behind for "Open in rehearsal": the steps as they were read, and what each one turned into, with
 * the exact controls used. Nothing signed-in is kept (that goes when the video is made), and no password is in it.
 */

export const PATH_FILE = 'path.json'

export interface SavedPath {
  script: StepScript
  results: ItemResult[][]
  board: RehearsalBoard
}

/** (the words read off the page are cleaned of private things before they reach the disk) */
export function writeSavedPath(file: string, path: SavedPath, secrets: string[]): void {
  const s = (t: string) => scrubText(t, { values: secrets })
  const clean = (r: ItemResult): ItemResult => ({
    ...r,
    areaText: s(r.areaText),
    ...(r.beforeText !== undefined ? { beforeText: s(r.beforeText) } : {}),
    seen: r.seen.map(s),
    picks: r.picks.map((p) => ({ ...p, option: s(p.option), areaText: s(p.areaText) }))
  })
  writeFileSync(file, JSON.stringify({ version: 1, ...path, results: path.results.map((rs) => rs.map(clean)) }, null, 2))
}

/** null: there is none, or it cannot be used */
export function readSavedPath(file: string): SavedPath | null {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8')) as SavedPath & { version?: number }
    if (p.version !== 1 || !Array.isArray(p.script?.items) || !Array.isArray(p.results) || p.results.length !== p.script.items.length || !Array.isArray(p.board?.steps) || p.board.steps.length !== p.script.items.length) return null
    // every saved action has to be one the recorder knows
    const ok = p.results.every((rs) => Array.isArray(rs) && rs.every((r) => Array.isArray(r?.steps) && r.steps.every((st) => Step.omit({ id: true, beat: true }).safeParse(st).success)))
    return ok ? { script: p.script, results: p.results, board: p.board } : null
  } catch {
    return null
  }
}

/** the steps a finished video left out (while checking them, or while filming), for the report */
export function leftOutOf(board: RehearsalBoard, filmSkips: Array<{ n: number; why: string }> = []): LeftOut[] {
  const missed = (s: RehearsalStep) => s.status === 'skipped' || s.status === 'failed' || s.parts.some((p) => p.status === 'skipped' || p.status === 'failed')
  return board.steps.flatMap((s): LeftOut[] => {
    if (missed(s)) {
      const why = [...s.parts.filter((p) => p.status === 'skipped' || p.status === 'failed').map((p) => p.did), s.did].find(Boolean) ?? 'Skipped'
      return [{ stepId: s.id, n: s.n, asked: s.asked, why, when: 'check' }]
    }
    const filmed = filmSkips.find((k) => k.n === s.n)
    return filmed ? [{ stepId: s.id, n: s.n, asked: s.asked, why: `Skipped while filming: ${filmed.why}`, when: 'filming' }] : []
  })
}
