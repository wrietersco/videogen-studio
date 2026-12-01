import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { installRegistry } from '../src/main/agent/registry'
import { buildTools } from '../src/main/agent/tools'
import { startMcpHttp, type RunningMcp } from '../src/main/agent/server'
import { recordEvent, getEvents, waitForJob } from '../src/main/agent/events'
import { CHANNELS } from '../src/main/agent/catalog'

const TOKEN = 'a'.repeat(64)
const fakeIpc: Record<string, (e: unknown, ...a: unknown[]) => unknown> = {}
let answer = true
let deleted: unknown[] = []
let server: RunningMcp
let base = ''

beforeAll(async () => {
  // the app wraps ipcMain.handle once at startup; here a stand-in plays ipcMain
  const ipc = { handle: (c: string, h: (e: unknown, ...a: unknown[]) => unknown) => void (fakeIpc[c] = h) }
  installRegistry(ipc as never)
  ipc.handle('projects:list', () => [{ id: 'p-1', title: 'Demo' }])
  ipc.handle('project:get', (_e, id) => ({ id, html: '<p/>', frames: ['data:image/png;base64,' + 'A'.repeat(5000)] }))
  ipc.handle('project:delete', (_e, ...a) => (deleted.push(a), { ok: true }))
  ipc.handle('settings:set', (_e, patch) => ({ patch }))
  ipc.handle('account:signIn', () => 'should never be reachable')
  server = await startMcpHttp({
    port: 0,
    token: () => TOKEN,
    tools: buildTools,
    ctx: { window: () => null, confirm: async () => answer }
  })
  base = `http://127.0.0.1:${server.port}/mcp`
})
afterAll(async () => {
  await server.close()
})

const connect = async (token = TOKEN) => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return client
}
const textOf = (r: unknown): string => ((r as { content: Array<{ text: string }> }).content[0]?.text ?? '')

describe('agent server: token', () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  it('no token → 401', async () => {
    const r = await fetch(base, { method: 'POST', headers, body })
    expect(r.status).toBe(401)
  })
  it('wrong token → 401', async () => {
    const r = await fetch(base, { method: 'POST', headers: { ...headers, Authorization: 'Bearer nope' }, body })
    expect(r.status).toBe(401)
  })
  it('a browser Origin is refused even with the token', async () => {
    const r = await fetch(base, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${TOKEN}`, Origin: 'https://evil.example' }, body })
    expect(r.status).toBe(403)
  })
  it('the right token → tools', async () => {
    const r = await fetch(base, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${TOKEN}` }, body })
    expect(r.status).toBe(200)
  })
})

describe('agent server: tools', () => {
  it('lists tools but never the human-only ones', async () => {
    const client = await connect()
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('projects_list')
    expect(names).toContain('get_events')
    expect(names).toContain('wait_for_job')
    const humanOnly = CHANNELS.filter((c) => c.safety === 'human_only').map((c) => c.name)
    expect(humanOnly.length).toBeGreaterThan(10)
    for (const n of humanOnly) expect(names).not.toContain(n)
    expect(names).not.toContain('account_sign_in')
    await client.close()
  })

  it('calling a human-only tool by name fails', async () => {
    const client = await connect()
    const r = await client.callTool({ name: 'account_sign_in', arguments: {} })
    expect(r.isError).toBe(true)
    await client.close()
  })

  it('calls projects_list through a real MCP client', async () => {
    const client = await connect()
    const r = await client.callTool({ name: 'projects_list', arguments: {} })
    expect(JSON.parse(textOf(r))).toEqual([{ id: 'p-1', title: 'Demo' }])
    await client.close()
  })

  it('maps named arguments to the handler and trims big pictures', async () => {
    const client = await connect()
    const r = await client.callTool({ name: 'project_get', arguments: { id: 'p-9' } })
    const out = JSON.parse(textOf(r))
    expect(out.id).toBe('p-9')
    expect(out.frames[0]).toMatch(/data omitted/)
    const bad = await client.callTool({ name: 'project_get', arguments: {} })
    expect(bad.isError).toBe(true)
    await client.close()
  })

  it('permanent delete asks the person, and Deny stops it', async () => {
    const client = await connect()
    answer = false
    const denied = await client.callTool({ name: 'project_delete', arguments: { id: 'p-1' } })
    expect(JSON.parse(textOf(denied)).denied).toBe(true)
    expect(deleted).toEqual([])
    answer = true
    await client.callTool({ name: 'project_delete', arguments: { id: 'p-1' } })
    expect(deleted).toEqual([['p-1']])
    await client.close()
  })
})

describe('agent events', () => {
  it('keeps events and answers get_events', async () => {
    const before = getEvents(0).latest
    recordEvent('gen:event', { stage: 'plan', status: 'started', projectId: 'p-7', jobId: 'j-7' })
    const client = await connect()
    const r = await client.callTool({ name: 'get_events', arguments: { since: before } })
    const out = JSON.parse(textOf(r))
    expect(out.events.map((e: { channel: string }) => e.channel)).toContain('gen:event')
    await client.close()
  })

  it('wait_for_job returns when the job leaves gen:jobs', async () => {
    recordEvent('gen:jobs', [{ id: 'j-8', projectId: 'p-8' }])
    recordEvent('gen:event', { stage: 'compose', status: 'started', projectId: 'p-8', jobId: 'j-8' })
    const waiting = waitForJob('j-8', 10)
    setTimeout(() => recordEvent('gen:jobs', []), 100)
    const r = await waiting
    expect(r.done).toBe(true)
    const none = await waitForJob('never-seen', 1)
    expect(none.timedOut).toBe(true)
  })
})

describe('agent guide and shortcuts', () => {
  it('lists the outcome tools first and sends instructions', async () => {
    const { AGENT_INSTRUCTIONS } = await import('../src/main/agent/guide')
    const s2 = await startMcpHttp({ port: 0, token: () => TOKEN, tools: buildTools, ctx: { window: () => null, confirm: async () => true }, instructions: AGENT_INSTRUCTIONS })
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${s2.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }))
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names.slice(0, 8)).toEqual(['create_video', 'record_app', 'market_business', 'edit_footage', 'revise_video', 'get_video', 'list_projects', 'list_styles_and_voices'])
    expect(client.getInstructions()).toMatch(/wait_for_job/)
    await client.close()
    await s2.close()
  })
})
