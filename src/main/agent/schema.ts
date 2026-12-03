/**
 * Tool input schemas for strict MCP clients (the ChatGPT desktop app and Codex turn
 * them into function definitions and default a property with no `type` to a string,
 * which would make an assistant send an object as text).
 *
 *  - a property with no type (zod `any`)           -> `type: object` (free-form), and the server
 *    reads a JSON text sent in its place as the object
 *  - `type: ['string','number']`                   -> `anyOf` of single types
 *  - `additionalProperties: {}`                    -> `true`
 */
type J = Record<string, unknown>

const isObj = (v: unknown): v is J => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

const MEANINGFUL = ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', '$ref', 'properties', 'items'] as const

function fix(node: unknown): unknown {
  if (!isObj(node)) return node
  const out: J = { ...node }
  if (Array.isArray(out.type)) {
    const types = out.type as string[]
    delete out.type
    out.anyOf = types.map((t) => ({ type: t }))
  }
  if (!MEANINGFUL.some((k) => k in out)) {
    out.type = 'object'
    out.additionalProperties = true
  }
  if (isObj(out.properties)) out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, fix(v)]))
  if (isObj(out.items)) out.items = fix(out.items)
  if (Array.isArray(out.anyOf)) out.anyOf = out.anyOf.map(fix)
  if (Array.isArray(out.oneOf)) out.oneOf = out.oneOf.map(fix)
  if (isObj(out.additionalProperties)) {
    const ap = fix(out.additionalProperties) as J
    // `{type:object, additionalProperties:true}` produced for an untyped value: say it as plain `true`
    out.additionalProperties = Object.keys(ap).length === 2 && ap.type === 'object' && ap.additionalProperties === true ? true : ap
  }
  return out
}

export function normalizeSchema<T extends J>(schema: T): T {
  return fix(schema) as T
}

/** names of the top-level properties that had no type (free-form), so a JSON text sent for one can be read as the object */
export function freeFormKeys(schema: J): string[] {
  const props = schema.properties
  if (!isObj(props)) return []
  return Object.entries(props)
    .filter(([, v]) => isObj(v) && !MEANINGFUL.some((k) => k in v))
    .map(([k]) => k)
}

/** `{"a":1}` sent as text for a free-form property becomes the object */
export function readJsonTexts(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out = { ...args }
  for (const k of keys) {
    const v = out[k]
    if (typeof v === 'string' && /^\s*[{[]/.test(v)) {
      try {
        out[k] = JSON.parse(v)
      } catch {
        /* leave the text as it is */
      }
    }
  }
  return out
}
