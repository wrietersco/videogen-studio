import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseStepsPreview, splitNarration } from '../src/main/appRecon/agentApi'
import { scriptFromStepList } from '../src/main/appRecon/stepsPreview'
import { AppReconStore, CLOSED_ERROR, getBootId, STALE_MS } from '../src/main/appRecon/store'
import { stepProblemNotes, stepResultsOf, strictFailure } from '../src/main/appRecon/stepResults'
import { runPreflight } from '../src/main/appRecon/preflight'
import { interpretGuardrails, PolicyGate } from '../src/main/appRecon/policy'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { validateApp, wantsWindow, type AppInput } from '../src/shared/appRecording'
import type { RehearsalBoard, RehearsalStep } from '../src/shared/rehearsal'

const seal = { enc: (s: string) => s, dec: (s: string) => s }

describe('parseStepsPreview', () => {
  it('shows narration mixed into the legacy text as narration, not as steps', () => {
    const context = ['#steps', '', '1. Click the Compare button', '2. Scroll down to the chart', '', '# voiceover', '', 'Voiceover: Ar-Rahman repeats the same refrain thirty one times.', 'Say it slowly and warmly.', '', 'Hook: Did you know?'].join('\n')
    const rows = parseStepsPreview({ context })
    const kind = (needle: string) => rows.find((r) => r.line.includes(needle))?.kind
    expect(kind('Click the Compare')).toBe('action')
    expect(kind('Scroll down')).toBe('action')
    expect(kind('Voiceover: Ar-Rahman')).toBe('narration')
    expect(kind('Say it slowly')).toBe('narration')
    expect(kind('Hook:')).toBe('narration')
    expect(rows.find((r) => r.line.includes('Click the Compare'))?.steps).toHaveLength(1)
  })

  it('keeps a quoted line with commas as one step', () => {
    const steps = ['Type "surah:55, verses 1-13 or 14-26" in the search box', 'Click Show numbers']
    const rows = parseStepsPreview({ steps })
    expect(rows.filter((r) => r.kind === 'action').map((r) => r.steps)).toEqual([[steps[0]], [steps[1]]])
    const script = scriptFromStepList(steps)
    expect(script?.items).toHaveLength(2)
    expect(script?.items[0].said).toBe(steps[0])
  })

  it('lets the steps array win over the context, which becomes background', () => {
    const rows = parseStepsPreview({ steps: ['Open the Compare page'], context: '1. Do something else\n2. And another thing', narration: 'Welcome to the tool.' })
    expect(rows.filter((r) => r.kind === 'action').map((r) => r.line)).toEqual(['Open the Compare page'])
    expect(rows.filter((r) => r.kind === 'ignored').map((r) => r.line)).toEqual(['1. Do something else', '2. And another thing'])
    expect(rows.find((r) => r.kind === 'narration')?.line).toBe('Welcome to the tool.')
  })

  it('splits the narration out of a brief before it is read for steps', () => {
    const { actions, narration } = splitNarration('1. Click Reports\n2. Click Sales\n# narration\nTell them it is fast.')
    expect(actions).toContain('Click Reports')
    expect(actions).not.toContain('fast')
    expect(narration).toContain('fast')
  })

  it('keeps expectText and expectUrl on the step', () => {
    const s = scriptFromStepList([{ do: 'Click Compare', expectText: 'Compare', expectUrl: 'compare.html' }])
    expect(s?.items[0]).toMatchObject({ expectText: 'Compare', expectUrl: 'compare.html' })
  })
})

describe('validateApp: steps, narration, browser and friends', () => {
  const base = { url: 'https://site.example.com/', signIn: 'none' }
  it('accepts the new fields and keeps them', () => {
    const v = validateApp({ ...base, steps: ['Click A', { do: 'Type 55', expectText: '55' }], narration: 'Say this', voiceDirection: 'Warm', browser: 'window', onUnmatched: 'skip', strict: true, checks: { readOnly: true, allowPost: ['/v1/compare', ' ', '/v1/compare'] } })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.value).toMatchObject({ steps: ['Click A', { do: 'Type 55', expectText: '55' }], narration: 'Say this', voiceDirection: 'Warm', browser: 'window', onUnmatched: 'skip', strict: true, signIn: 'none' })
    expect(v.value.checks.allowPost).toEqual(['/v1/compare'])
    expect(wantsWindow(v.value)).toBe(true)
  })
  it('leaves an old app byte-for-byte as it was, and a legacy self sign-in still means a window', () => {
    const v = validateApp({ ...base, signIn: 'self', context: '1. a\n2. b' })
    expect(v.ok && Object.keys(v.value)).not.toContain('steps')
    expect(v.ok && Object.keys(v.value)).not.toContain('browser')
    expect(v.ok && wantsWindow(v.value)).toBe(true)
    expect(wantsWindow({ signIn: 'none' })).toBe(false)
  })
  it('refuses a bad step, browser or onUnmatched instead of dropping it', () => {
    expect(validateApp({ ...base, steps: [3] }).ok).toBe(false)
    expect(validateApp({ ...base, steps: [{ expectText: 'x' }] }).ok).toBe(false)
    expect(validateApp({ ...base, browser: 'visible' }).ok).toBe(false)
    expect(validateApp({ ...base, onUnmatched: 'ignore' }).ok).toBe(false)
  })
})

describe('the stale-run sweep', () => {
  let dir: string
  let store: AppReconStore
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vg-sweep-'))
    store = new AppReconStore(dir, seal)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const app = () => {
    const v = validateApp({ name: 'A', url: 'https://a.example.com/', signIn: 'none' })
    return store.save((v as { ok: true; value: AppInput }).value)
  }

  it('stamps a boot id and a heartbeat on a new run', () => {
    const run = store.newRun(app().id)
    expect(run.bootId).toBe(getBootId())
    expect(Date.parse(run.heartbeatAt!)).toBeGreaterThan(0)
  })
  it('keeps a fresh run, fails one with no heartbeat for 3 minutes', () => {
    const run = store.newRun(app().id)
    expect(store.sweepStale({ now: Date.now() + 60_000 })).toEqual([])
    expect(store.sweepStale({ now: Date.now() + STALE_MS + 1000 })).toEqual([run.id])
    expect(store.run(run.id)).toMatchObject({ status: 'failed', error: CLOSED_ERROR })
  })
  it('fails a running run from an older boot at once, but not the one being made now', () => {
    const a = app()
    const old = store.newRun(a.id)
    store.saveRun({ ...old, bootId: 'boot-older' })
    const mine = store.newRun(a.id)
    expect(store.sweepStale({ except: mine.id })).toEqual([old.id])
    expect(store.run(mine.id)?.status).toBe('running')
    expect(store.run(old.id)?.error).toBe(CLOSED_ERROR)
  })
  it('does not touch a finished run', () => {
    const run = store.newRun(app().id)
    store.saveRun({ ...run, status: 'done', finishedAt: new Date().toISOString(), bootId: 'boot-older' })
    expect(store.sweepStale()).toEqual([])
  })
  it('stores steps, blocked requests and a cancel reason in run.json', () => {
    const run = store.newRun(app().id)
    store.saveRun({ ...run, status: 'cancelled', cancelReason: 'agent gave up', steps: [{ n: 1, asked: 'a', did: 'b', result: 'ok' }], blocked: [{ method: 'POST', url: 'https://a.example.com/v1/compare', reason: 'readOnly' }] })
    const saved = JSON.parse(readFileSync(join(store.runDir(run.id), 'run.json'), 'utf8'))
    expect(saved).toMatchObject({ cancelReason: 'agent gave up', blocked: [{ reason: 'readOnly' }], steps: [{ result: 'ok' }] })
    writeFileSync(join(dir, 'x'), '')
  })
})

const board = (steps: Array<Partial<RehearsalStep> & { n: number; asked: string; status: RehearsalStep['status'] }>): RehearsalBoard => ({
  finished: true,
  report: [],
  steps: steps.map((s) => ({ id: `s${s.n}`, did: s.did ?? '', parts: [], ...s }))
})

describe('step results and strict', () => {
  it('maps the board to ok / unverified / skipped / failed', () => {
    const r = stepResultsOf(board([
      { n: 1, asked: 'Click Compare', status: 'done', did: 'Clicked it' },
      { n: 2, asked: 'Scroll to the chart', status: 'unsure', did: 'nothing changed' },
      { n: 3, asked: 'Click Help', status: 'skipped', did: 'Skipped: no such link' },
      { n: 4, asked: 'Click Save', status: 'failed', did: 'could not' }
    ]))
    expect(r.map((x) => x.result)).toEqual(['ok', 'unverified', 'skipped', 'failed'])
  })
  it('counts a skipped or unverified typing step as failed, and a missed expectation as failed', () => {
    const r = stepResultsOf(board([
      { n: 1, asked: 'type surah:55 in the box', status: 'skipped', did: 'Skipped: no box' },
      { n: 2, asked: 'Type 55', status: 'unsure', did: 'nothing changed' },
      { n: 3, asked: 'Click Show numbers', status: 'done', expect: { ok: false, why: 'the page does not show "55"' } }
    ]))
    expect(r.map((x) => x.result)).toEqual(['failed', 'failed', 'failed'])
    expect(r[2].evidence).toContain('55')
  })
  it('strict names the first step that is not ok; a clean run passes', () => {
    expect(strictFailure(stepResultsOf(board([{ n: 1, asked: 'a', status: 'done' }, { n: 2, asked: 'Click Help', status: 'skipped', did: 'no link' }])))).toMatch(/step 2 .*skipped/)
    expect(strictFailure(stepResultsOf(board([{ n: 1, asked: 'a', status: 'done' }])))).toBeNull()
    expect(stepProblemNotes(stepResultsOf(board([{ n: 1, asked: 'type x', status: 'skipped' }])))[0]).toContain('did not work')
  })
})

describe('preflight', () => {
  const provider = (id: string, fail?: Error) => ({ id, label: id, generateText: async () => { if (fail) throw fail; return 'ok' } }) as never
  const voice = (id: string, fail?: Error) => ({ id, label: id, model: 'm', voices: ['a'], defaultVoice: () => 'a', tts: async () => { if (fail) throw fail; return { audio: Buffer.alloc(1), mimeType: 'audio/wav' } } }) as never

  it('is ready, and says which provider each role uses', async () => {
    const r = await runPreflight({ useAi: true, chat: provider('deepseek'), speech: voice('gemini') })
    expect(r).toMatchObject({ ready: true, needs: { text: 'deepseek', voice: 'gemini' } })
  })
  it('stops at the start when the voice provider has no credit, naming the provider and the exclusive setting', async () => {
    const err = Object.assign(new Error('[gemini] Your prepayment credits are depleted.'), { kind: 'rate-limit' })
    const r = await runPreflight({ useAi: true, chat: provider('gemini'), speech: voice('gemini', err), roleMode: 'exclusive' })
    expect(r.ready).toBe(false)
    expect(r.reason).toContain('gemini')
    expect(r.reason).toContain('no credit')
    expect(r.fix).toContain('roleMode')
  })
  it('stops on a rejected key, but not on an offline probe', async () => {
    const bad = await runPreflight({ useAi: true, chat: provider('openai', Object.assign(new Error('Incorrect API key'), { kind: 'auth' })), speech: null })
    expect(bad.ready).toBe(false)
    expect(bad.fix).toContain('openai')
    const offline = await runPreflight({ useAi: true, chat: provider('openai', Object.assign(new Error('fetch failed'), { kind: 'network' })), speech: null })
    expect(offline.ready).toBe(true)
    expect(offline.warnings?.length).toBe(1)
  })
  it('asks nothing when the free engine is used', async () => {
    expect(await runPreflight({ useAi: false, chat: provider('x', new Error('credit')), speech: null })).toEqual({ ready: true, needs: {} })
  })
})

describe('checks.allowPost and blocked requests', () => {
  const gate = (allowPost?: string[]) => new PolicyGate(interpretGuardrails('', 'https://site.example.com/', { readOnly: true, ...(allowPost ? { allowPost } : {}) }).guardrails)
  const post = (g: PolicyGate, url: string) => g.checkRequest({ method: 'POST', url, resourceType: 'fetch', postData: '{"a":1}' })

  it('blocks a POST in read-only mode and records it with its reason', () => {
    const g = gate()
    expect(post(g, 'https://site.example.com/api/v1/compare').allow).toBe(false)
    expect(g.blockedRequests).toEqual([{ method: 'POST', url: 'https://site.example.com/api/v1/compare', reason: 'readOnly' }])
    post(g, 'https://site.example.com/api/v1/compare')
    expect(g.blockedRequests).toHaveLength(1)
  })
  it('lets a POST through that allowPost names, by path or by part of the address', () => {
    expect(post(gate(['/v1/compare']), 'https://site.example.com/api/v1/compare').allow).toBe(true)
    expect(post(gate(['numerical_analysis/api']), 'https://site.example.com/numerical_analysis/api/save').allow).toBe(true)
    const g = gate(['/v1/compare'])
    expect(post(g, 'https://site.example.com/api/v1/delete').allow).toBe(false)
    expect(g.blockedRequests.map((b) => b.reason)).toEqual(['readOnly'])
  })
})

describe('onUnmatched: skip', () => {
  it('a problem waits no time at all, while another question keeps the usual time', async () => {
    const p = new Pauser({ timeoutMs: () => 60_000, problemMs: () => 0 })
    const t0 = Date.now()
    const got = await p.wait({ id: 'x', accept: ['skip'], problem: true })
    expect(got.type).toBe('timeout')
    expect(Date.now() - t0).toBeLessThan(500)
    expect(p.timeoutMs).toBe(60_000)
  })
})

describe('product-map drafts use steps', () => {
  it('an untouched draft is refreshed with new steps and narration on re-import; an edited one is left alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-draft-'))
    try {
      const store = new AppReconStore(dir, seal)
      const mk = (steps: string[], narration?: string): AppInput => {
        const v = validateApp({ name: 'Find a book', url: 'https://shelf.example.com/', signIn: 'none', context: 'Create a video on "Find a book".', steps, ...(narration ? { narration } : {}) })
        return (v as { ok: true; value: AppInput }).value
      }
      const source = { kind: 'product-map' as const, jobId: 'job.1', mapName: 'Shelf', importedAt: '2026-12-01T00:00:00.000Z' }
      const first = store.importDrafts([{ input: mk(['click Search'], 'Make clear that it is fast'), source }])
      expect(first.created[0].steps).toEqual(['click Search'])
      const again = store.importDrafts([{ input: mk(['click Search', 'click Books']), source: { ...source, importedAt: '2026-12-02T00:00:00.000Z' } }])
      expect(again.updated[0].steps).toEqual(['click Search', 'click Books'])
      expect(again.updated[0].narration).toBeUndefined()
      // the person edits it: a later import leaves it alone
      store.save({ ...mk(['mine']), id: first.created[0].id })
      expect(store.importDrafts([{ input: mk(['other']), source }]).skipped).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a typed value with no spaces needs no quotes', () => {
  it('reads "type surah:55 in the Verse/surah/word box" as one typing action', () => {
    const it0 = scriptFromStepList(['type surah:55 in the Verse/surah/word box'])!.items[0]
    expect(it0.unread).toEqual([])
    expect(it0.atoms[0]).toMatchObject({ action: 'type', text: 'surah:55' })
    expect(String((it0.atoms[0] as { label: string }).label).toLowerCase()).toContain('verse')
  })
})
