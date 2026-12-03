import { describe, it, expect, beforeAll } from 'vitest'
import { installRegistry } from '../src/main/agent/registry'
import { CHANNELS } from '../src/main/agent/catalog'
import { buildTools } from '../src/main/agent/tools'
import { listToolDefs } from '../src/main/agent/server'
import { normalizeSchema, readJsonTexts } from '../src/main/agent/schema'

type J = Record<string, unknown>

/** what a strict function-calling client trips on: a property with no type, a type list, a bare boolean schema */
function walk(node: unknown, path: string, out: string[]): void {
  if (node === true || node === false) return void out.push(`${path}: boolean schema`)
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) return node.forEach((v, i) => walk(v, `${path}[${i}]`, out))
  const n = node as J
  if (n.$ref) out.push(`${path}: $ref`)
  if (Array.isArray(n.type)) out.push(`${path}: type list`)
  const typed = ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf'].some((k) => k in n)
  if (!typed && path.includes('.properties.')) out.push(`${path}: no type`)
  for (const [k, v] of Object.entries(n)) {
    if (k === 'properties' && v && typeof v === 'object') for (const [pk, pv] of Object.entries(v as J)) walk(pv, `${path}.properties.${pk}`, out)
    else if (k === 'anyOf' || k === 'oneOf') walk(v, `${path}.${k}`, out)
    else if (k === 'items' || (k === 'additionalProperties' && typeof v !== 'boolean')) walk(v, `${path}.${k}`, out)
  }
}

describe('MCP tool definitions for strict clients (ChatGPT desktop app, Codex)', () => {
  beforeAll(() => {
    const ipc = { handle: (_c: string, _h: () => void) => undefined }
    installRegistry(ipc as never)
    // every catalogued channel exists, so every tool is listed
    for (const c of CHANNELS) ipc.handle(c.channel, () => undefined)
  })
  const defs = () => listToolDefs(buildTools())

  it('every tool has a plain, typed schema and a name ChatGPT accepts', () => {
    const problems: string[] = []
    let total = 0
    let big = 0
    for (const d of defs()) {
      const size = JSON.stringify(d.inputSchema).length
      total += size
      if (size > 5000) big++
      walk(d.inputSchema, d.name, problems)
    }
    expect(problems).toEqual([])
    expect(defs().length).toBeGreaterThan(150)
    for (const d of defs()) {
      expect(d.name, d.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
      expect(d.inputSchema.type, d.name).toBe('object')
      expect(d.description.length, d.name).toBeGreaterThan(5)
    }
    // size is watched, not capped hard: Codex shortens a schema over its 5000-byte budget instead of refusing it
    expect(total).toBeLessThan(120_000)
    expect(big).toBeLessThan(10)
  })

  it('a free-form property with no type is an object, and JSON text sent for it is read as the object', () => {
    const t = defs().find((d) => d.name === 'settings_set')!
    expect((t.inputSchema.properties as Record<string, J>).patch.type).toBe('object')
    expect(readJsonTexts({ patch: '{"a":1}', other: '{"b":2}' }, ['patch'])).toEqual({ patch: { a: 1 }, other: '{"b":2}' })
    expect(readJsonTexts({ patch: '{oops' }, ['patch'])).toEqual({ patch: '{oops' })
  })

  it('normalizeSchema fixes untyped nodes and type lists', () => {
    const out = normalizeSchema({ type: 'object', properties: { a: { description: 'x' }, b: { type: ['string', 'number'] }, c: { type: 'object', additionalProperties: {} } } } as J) as { properties: Record<string, J> }
    expect(out.properties.a).toMatchObject({ type: 'object', additionalProperties: true })
    expect(out.properties.b).toEqual({ anyOf: [{ type: 'string' }, { type: 'number' }] })
    expect(out.properties.c.additionalProperties).toBe(true)
  })
})
