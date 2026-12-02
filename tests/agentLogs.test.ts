import { describe, it, expect, beforeAll } from 'vitest'
import { installRegistry } from '../src/main/agent/registry'
import { addSecret, capText, pushLog, readAppLog, redact, rendererConsoleListener, LOG_CAP_BYTES } from '../src/main/agent/logs'
import { logTools, attentionNow } from '../src/main/agent/logTools'
import { recordEvent } from '../src/main/agent/events'
import { agentRecentlyActive, markAgentActive, clearAgentActivity, onAgentActive } from '../src/main/agent/activity'
import { Pauser } from '../src/main/appRecon/rehearsal/pauser'
import { REHEARSAL_AGENT_TIMEOUT_MS, REHEARSAL_TIMEOUT_MS } from '../src/shared/rehearsal'

const ctx = { window: () => null, confirm: async () => true }
const tool = (name: string) => logTools().find((t) => t.name === name)!

let apprecState: any = { apps: [], runs: [], current: null }

beforeAll(() => {
  const ipc = { handle: (c: string, h: (e: unknown, ...a: unknown[]) => unknown) => void (reg[c] = h) }
  const reg: Record<string, unknown> = {}
  installRegistry(ipc as never)
  ipc.handle('apprec:state', () => apprecState)
  ipc.handle('project:state', () => ({ stages: { plan: { status: 'done' }, render: { status: 'failed', error: 'boom sk-abcdefghijklmnopqrstuvwx' } }, events: [{ at: '2026-12-02T10:00:00Z', text: 'started' }] }))
})

describe('redaction', () => {
  it('hides planted keys, tokens and passwords', () => {
    addSecret('agenttoken1234567890')
    const planted = [
      'key sk-proj-AbCdEfGhIjKlMnOpQrStUvWx123456',
      'gemini AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q',
      'Authorization: Bearer abc.def.ghi-1234567890',
      '{"apiKey":"super-secret-value-123","name":"ok"}',
      'password=hunter2hunter2',
      'token: agenttoken1234567890',
      'hex ' + 'a1'.repeat(32),
      'ghp_' + 'x'.repeat(30)
    ]
    const out = redact(planted.join('\n'))
    for (const bad of ['sk-proj-AbCd', 'AIzaSyA1b2', 'abc.def.ghi', 'super-secret-value', 'hunter2', 'agenttoken1234567890', 'a1a1a1a1a1', 'ghp_xxxx']) expect(out).not.toContain(bad)
    expect(out).toContain('"name":"ok"')
  })

  it('leaves ordinary text alone', () => {
    const t = 'Step 1 failed: could not find the "Sign up" button on /pricing (12 s)'
    expect(redact(t)).toBe(t)
  })

  it('read_logs hides a planted key from the app log, the project log and a run record', async () => {
    pushLog('main', 'error', 'provider said: invalid key sk-LEAKEDLEAKEDLEAKEDLEAKED1234')
    const app = (await tool('read_logs').run({ source: 'app', level: 'error' }, ctx)) as string
    expect(app).toContain('invalid key')
    expect(app).not.toContain('LEAKEDLEAKED')
    const proj = (await tool('read_logs').run({ source: 'project', id: 'p1' }, ctx)) as string
    expect(proj).toContain('render: failed')
    expect(proj).not.toContain('abcdefghijklmnop')
    apprecState = { runs: [{ id: 'ar-1', status: 'failed', startedAt: '2026-12-02T10:00:00Z', error: 'login failed password: "p4ssw0rd-secret"', notes: [] }], current: null }
    const run = (await tool('read_logs').run({ source: 'recording', id: 'ar-1' }, ctx)) as string
    expect(run).toContain('login failed')
    expect(run).not.toContain('p4ssw0rd-secret')
  })
})

describe('app log buffer', () => {
  it('filters by level and since, and caps the size', () => {
    pushLog('renderer', 'warn', 'a warning')
    const first = readAppLog({ level: 'error' })
    expect(first.lines.every((l) => l.includes('ERROR'))).toBe(true)
    const all = readAppLog({})
    expect(readAppLog({ since: all.latest }).lines).toEqual([])
    const big = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(50)}`)
    const { text, cut } = capText(big, 5000)
    expect(text.length).toBeLessThanOrEqual(LOG_CAP_BYTES)
    expect(cut).toBe(true)
    expect(text.endsWith('line 4999 ' + 'x'.repeat(50))).toBe(true)
  })

  it('keeps screen errors and warnings only, from either Electron event style', () => {
    const l = rendererConsoleListener()
    const before = readAppLog({}).latest
    l({ level: 'error', message: 'Uncaught TypeError: x is undefined', sourceId: 'http://a/b/App.tsx', lineNumber: 7 })
    l({}, 2, 'old-style warning', 3, 'file.js')
    l({ level: 'info', message: 'chatty' })
    const lines = readAppLog({ since: before }).lines
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('TypeError')
    expect(lines[1]).toContain('old-style warning')
  })
})

describe('longer wait while an agent is around', () => {
  it('the wait follows the agent, and a pause already open is extended', async () => {
    clearAgentActivity()
    expect(agentRecentlyActive()).toBe(false)
    let hits = 0
    const off = onAgentActive(() => hits++)
    markAgentActive(null)
    expect(agentRecentlyActive()).toBe(true)
    expect(hits).toBe(1)
    off()
    expect(REHEARSAL_AGENT_TIMEOUT_MS).toBe(180_000)
    expect(REHEARSAL_TIMEOUT_MS).toBe(90_000)

    let ms = 1500
    const pauser = new Pauser({ timeoutMs: () => ms, pollMs: 20 })
    const deadlines: number[] = []
    const p = pauser.wait({ id: 'x', accept: ['skip'], onDeadline: (d) => deadlines.push(d) })
    expect(pauser.timeoutMs).toBe(1500)
    ms = 6000 // an agent shows up
    await new Promise((r) => setTimeout(r, 1200))
    pauser.extend()
    expect(deadlines.length).toBe(2)
    expect(deadlines[1] - Date.now()).toBeGreaterThan(5000) // the real time left, shown on screen, is now longer
    expect(pauser.answer('x', 'skip')).toBe(true)
    expect((await p).type).toBe('answer')
  })

  it('a pause with no agent still times out at the short wait', async () => {
    const pauser = new Pauser({ timeoutMs: () => 150 })
    expect((await pauser.wait({ id: 'y', accept: ['skip'] })).type).toBe('timeout')
  })
})

describe('wait_for_attention', () => {
  it('returns nothing when nothing waits', async () => {
    apprecState = { runs: [], current: null }
    const r = (await tool('wait_for_attention').run({ timeout_s: 1 }, ctx)) as { attention: unknown[] }
    expect(r.attention).toEqual([])
  })

  it('returns a paused step with its pauseId, the problem, the time left and the exact tools', async () => {
    apprecState = {
      runs: [],
      current: {
        runId: 'ar-7',
        rehearsal: {
          board: { steps: [{ id: 's1', n: 1, asked: 'click the thing', status: 'failed', did: '' }], finished: false, report: [] },
          pause: { id: 'p-1', kind: 'problem', mode: 'asking', stepId: 's1', status: 'failed', message: 'This step needs you', deadline: Date.now() + 170_000 }
        }
      }
    }
    const r = (await tool('wait_for_attention').run({ timeout_s: 1 }, ctx)) as { attention: Array<Record<string, any>> }
    expect(r.attention).toHaveLength(1)
    const a = r.attention[0]
    expect(a.pauseId).toBe('p-1')
    expect(a.problem).toBe('This step needs you')
    expect(a.secondsLeft).toBeGreaterThan(160)
    const how = a.answerWith.join(' ')
    for (const t of ['apprec_rehearsal_say', 'apprec_rehearsal_answer', 'apprec_rehearsal_edit', 'apprec_reopen', 'apprec_rehearsal_touch']) expect(how).toContain(t)
  })

  it('reports agent questions and hand-offs until the job moves on', async () => {
    apprecState = { runs: [], current: null }
    recordEvent('footage:event', { kind: 'pari-decide', projectId: 'f-1', requests: [{ id: 'q1', question: 'Which music?' }] })
    recordEvent('apprec:event', { kind: 'handoff', runId: 'ar-9', reason: 'captcha', message: 'Please solve the check' })
    let items = (await attentionNow(ctx)) as Array<Record<string, any>>
    expect(items.map((i) => i.type).sort()).toEqual(['decision', 'handoff'])
    expect(items.find((i) => i.type === 'decision')!.answerWith[0]).toContain('footage_decide')
    recordEvent('footage:event', { kind: 'pari-check', projectId: 'f-1' })
    recordEvent('apprec:event', { kind: 'done', runId: 'ar-9' })
    items = (await attentionNow(ctx)) as Array<Record<string, any>>
    expect(items).toEqual([])
  })
})
