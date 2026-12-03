import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { sanitize } from './tools'
import { freeFormKeys, normalizeSchema, readJsonTexts } from './schema'
import { markAgentActive } from './activity'
import { isImageResult } from './uiTools'
import type { AgentContext, AgentTool } from './types'

export interface McpHttpOptions {
  port: number
  /** the current token (read on every request, so a new one takes effect at once) */
  token: () => string
  tools: () => AgentTool[]
  ctx: AgentContext
  version?: string
  /** how-to-start text MCP clients show to the model */
  instructions?: string
}

export interface RunningMcp {
  port: number
  close(): Promise<void>
}

const MAX_BODY = 8 * 1024 * 1024

function bearerOk(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? ''
  const m = /^Bearer\s+(.+)$/i.exec(header)
  if (!m || !token) return false
  const a = Buffer.from(m[1].trim())
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('Request too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined)
      } catch {
        reject(new Error('Body is not JSON'))
      }
    })
    req.on('error', reject)
  })
}

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) })

/** what tools/list answers: name, description, JSON schema of the input */
export function listToolDefs(tools: AgentTool[]): Array<{ name: string; description: string; inputSchema: { type: 'object'; [k: string]: unknown } }> {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: normalizeSchema(z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }) as { type: 'object'; [k: string]: unknown })
  }))
}

function mcpFor(opts: McpHttpOptions): Server {
  const server = new Server({ name: 'videogen-studio', version: opts.version ?? '0.0.0' }, { capabilities: { tools: {} }, ...(opts.instructions ? { instructions: opts.instructions } : {}) })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listToolDefs(opts.tools()) }))
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    markAgentActive(opts.ctx.window())
    const tool = opts.tools().find((t) => t.name === req.params.name)
    if (!tool || tool.safety === 'human_only') return text(`There is no tool called "${req.params.name}". Use tools/list to see what is available.`, true)
    const rawArgs = (req.params.arguments ?? {}) as Record<string, unknown>
    const free = freeFormKeys(z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>)
    const parsed = tool.input.safeParse(free.length ? readJsonTexts(rawArgs, free) : rawArgs)
    if (!parsed.success) return text(`Invalid arguments for ${tool.name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`, true)
    try {
      const raw = await tool.run(parsed.data, opts.ctx)
      if (isImageResult(raw)) {
        return { content: [{ type: 'image' as const, data: raw.data, mimeType: raw.mimeType }, { type: 'text' as const, text: `screenshot ${raw.width}x${raw.height}` }] }
      }
      const out = sanitize(raw)
      const json = typeof out === 'string' ? out : JSON.stringify(out, null, 1)
      return text(json ?? 'null')
    } catch (err) {
      return text(`${tool.name} failed: ${err instanceof Error ? err.message : String(err)}`, true)
    }
  })
  return server
}

/** Streamable HTTP MCP server, 127.0.0.1 only, Bearer token on every request, stateless */
export function startMcpHttp(opts: McpHttpOptions): Promise<RunningMcp> {
  const http: HttpServer = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      // a web page must never be able to drive the app: no Origin, and only our own host name
      if (req.headers.origin) return send(res, 403, { error: 'Browser requests are not allowed' })
      const host = (req.headers.host ?? '').replace(/:\d+$/, '')
      if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return send(res, 403, { error: 'Wrong host' })
      if (!bearerOk(req, opts.token())) return send(res, 401, { error: 'Missing or wrong token. Copy it from VideoGen Studio → Settings → AI agents.' }, { 'WWW-Authenticate': 'Bearer' })
      if (url.pathname !== '/mcp') return send(res, 404, { error: 'The MCP address is /mcp' })
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' }, { Allow: 'POST' })
      const body = await readBody(req)
      const server = mcpFor(opts)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (err) {
      send(res, 500, { error: err instanceof Error ? err.message : String(err) })
    }
  })
  return new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port, '127.0.0.1', () => {
      const addr = http.address()
      const port = typeof addr === 'object' && addr ? addr.port : opts.port
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            http.closeAllConnections?.()
            http.close(() => done())
          })
      })
    })
  })
}
