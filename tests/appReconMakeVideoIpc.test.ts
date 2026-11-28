import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  BrowserWindow: class {},
  Notification: { isSupported: () => false },
  dialog: {},
  shell: {},
  default: {}
}))

import { registerAppReconIpc, type AppReconIpcDeps } from '../src/main/appRecon/ipc'
import type { RunInput, RunOutput } from '../src/main/appRecon/run'
import { AppReconStore } from '../src/main/appRecon/store'
import type { RunEvent, RunRecord } from '../src/shared/appRecording'
import type { RehearsalBoard } from '../src/shared/rehearsal'

/** the "Make video" button through the app's own channel: one video of the plan, the step report, the view's events */

let root: string
beforeEach(() => {
  handlers.clear()
  root = mkdtempSync(join(tmpdir(), 'vg-ipc-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const call = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as T

function setup(more: Partial<AppReconIpcDeps> = {}) {
  const store = new AppReconStore(root, { enc: (s) => s, dec: (s) => s })
  const app = store.save({ name: 'Shop', url: 'http://shop.test/', context: '1. click A\n2. click B', document: null, signIn: 'none', guardrailText: '', checks: { stayOnSites: true } as never, depth: 'quick', revealUsername: false, mode: 'walkthrough', targetSec: 30, useAi: true, reviewFirst: false, styleImages: [] })
  const events: RunEvent[] = []
  const calls: RunInput[] = []
  const jobs: string[] = []
  const board: RehearsalBoard = { steps: [{ id: 's1', n: 1, asked: 'click A', status: 'done', did: '', parts: [] }, { id: 's2', n: 2, asked: 'click B', status: 'skipped', did: '', parts: [] }], finished: true, report: ['Step 2 ("click B") was skipped: not found.'] }
  const out: RunOutput = { plan: { playbook: { version: 1, title: 't', startUrl: app.url, steps: [] }, beats: [], loginFocus: false, notes: ['one note'] }, map: {} as never, compat: { level: 'good', reason: '' }, stoppedBy: 'done', pages: 2, actions: 0, blockedHosts: [], enforced: [], advisory: [], redactionMisses: 0, runDir: '' }
  registerAppReconIpc({
    store,
    emit: (_c, e) => events.push(e as RunEvent),
    window: () => null,
    isBusy: () => false,
    setBusy: () => undefined,
    ai: () => ({ available: true }),
    providers: () => ({ chat: {} as never, speech: null }),
    aiJob: (key, _title, fn) => {
      jobs.push(key)
      return fn()
    },
    canRehearse: () => true,
    runner: async (inp) => {
      calls.push(inp)
      if (inp.rehearse) {
        inp.rehearse.board(board)
        return { ...out, rehearsal: { board, fixes: [] }, partial: { reason: '1 of 2 steps were skipped.' } }
      }
      return { ...out, video: join(inp.runDir, 'v.mp4') }
    },
    ...more
  })
  const finished = async (): Promise<RunRecord> => {
    await vi.waitFor(() => expect(events.some((e) => e.kind === 'done' || e.kind === 'failed')).toBe(true))
    const e = events.find((x) => x.kind === 'done' || x.kind === 'failed') as Extract<RunEvent, { kind: 'done' }>
    return e.run
  }
  return { app, store, events, calls, jobs, finished }
}

describe('Make video through the app', () => {
  it('counts one video on the plan: the check and the recording share one AI job', async () => {
    const s = setup()
    expect(await call('apprec:start', s.app.id)).toMatchObject({ ok: true })
    const record = await s.finished()
    expect(s.jobs).toHaveLength(1)
    expect(s.calls).toHaveLength(2)
    // both halves have the AI the person chose
    expect(s.calls.every((c) => !!c.chat)).toBe(true)
    expect(record.status).toBe('done')
    expect(record.video).toContain('v.mp4')
    expect(record.notes).toContain('Step 2 ("click B") was skipped: not found.')
    expect(record.rehearsal?.report).toHaveLength(1)
    expect(record.partial?.reason).toContain('skipped')
    expect(s.store.runs()).toHaveLength(1)
    expect(s.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['started', 'rehearsal', 'phase', 'done']))
    expect(s.events.findIndex((e) => e.kind === 'phase')).toBeGreaterThan(s.events.findIndex((e) => e.kind === 'rehearsal'))
    expect((s.events[0] as { watch?: boolean }).watch).toBeUndefined()
  })

  it('works on the free path: no AI job, no AI, still checked and recorded', async () => {
    const s = setup({ ai: () => ({ available: false, reason: 'No key.' }) })
    await call('apprec:start', s.app.id)
    expect((await s.finished()).status).toBe('done')
    expect(s.jobs).toEqual([])
    expect(s.calls).toHaveLength(2)
    expect(s.calls.every((c) => c.chat === null && c.speech === null)).toBe(true)
  })

  it('"Watch rehearsal" reaches the screen and the browser', async () => {
    const s = setup()
    await call('apprec:start', s.app.id, { watch: true })
    await s.finished()
    expect(s.events[0]).toMatchObject({ kind: 'started', watch: true })
    expect(s.calls[0].rehearse?.hidden).toBe(false)
  })

  it('the two temporary channels are gone', () => {
    setup()
    expect(handlers.has('apprec:rehearse')).toBe(false)
    expect(handlers.has('apprec:replay')).toBe(false)
  })
})
