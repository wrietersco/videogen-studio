#!/usr/bin/env node
// VideoGen Studio — stdio relay for assistants that only speak stdio (Claude Desktop).
// It passes every message between stdin/stdout and the app's local MCP server, reading the
// token itself. If the app is not running and VIDEOGEN_APP_EXE is set, it starts the app.
//
//   VIDEOGEN_AGENT_URL         default http://127.0.0.1:47821/mcp
//   VIDEOGEN_AGENT_TOKEN_FILE  path of the app's `agent-token` file (in its user-data folder)
//   VIDEOGEN_APP_EXE           the app to start when it is not running (optional)
//   VIDEOGEN_APP_ARGS          JSON array of arguments for it (optional)
//
// Run it with the app's own program as Node: ELECTRON_RUN_AS_NODE=1 "VideoGen Studio.exe" mcp-stdio.mjs

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const URL_ = process.env.VIDEOGEN_AGENT_URL || 'http://127.0.0.1:47821/mcp'
const TOKEN_FILE = process.env.VIDEOGEN_AGENT_TOKEN_FILE || ''
const APP_EXE = process.env.VIDEOGEN_APP_EXE || ''
// optional: arguments for the app (a JSON array), e.g. when starting a development copy
const APP_ARGS = (() => {
  try {
    const a = JSON.parse(process.env.VIDEOGEN_APP_ARGS || '[]')
    return Array.isArray(a) ? a.map(String) : []
  } catch {
    return []
  }
})()

let launched = false

const readToken = () => {
  try {
    return readFileSync(TOKEN_FILE, 'utf8').trim()
  } catch {
    return process.env.VIDEOGEN_AGENT_TOKEN || ''
  }
}

const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const fail = (id, text) => {
  if (id !== undefined && id !== null) out({ jsonrpc: '2.0', id, error: { code: -32000, message: text } })
  else process.stderr.write(`${text}\n`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function startApp() {
  if (launched || !APP_EXE) return false
  launched = true
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  spawn(APP_EXE, APP_ARGS, { detached: true, stdio: 'ignore', env }).unref()
  return true
}

async function post(body, id) {
  const deadline = Date.now() + 90_000
  for (;;) {
    let res
    try {
      res = await fetch(URL_, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${readToken()}` },
        body
      })
    } catch {
      // the app is not running (or not switched on yet)
      if (startApp() || (launched && Date.now() < deadline)) {
        await sleep(1500)
        if (Date.now() < deadline) continue
      }
      return fail(id, 'VideoGen Studio is not running, or "AI agents" is switched off. Open the app → Settings → AI agents → turn it on.')
    }
    if (res.status === 401) return fail(id, 'VideoGen Studio rejected the token. Copy the setup again from Settings → AI agents.')
    if (res.status === 202) return
    const text = await res.text()
    if (!text.trim()) return
    const type = res.headers.get('content-type') || ''
    const payloads = type.includes('text/event-stream')
      ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim())
      : [text]
    for (const p of payloads) {
      try {
        const parsed = JSON.parse(p)
        for (const m of Array.isArray(parsed) ? parsed : [parsed]) out(m)
      } catch {
        fail(id, `Unreadable answer from VideoGen Studio (HTTP ${res.status})`)
      }
    }
    return
  }
}

const pending = new Set()
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  let id
  try {
    id = JSON.parse(line).id
  } catch {
    return fail(undefined, 'Not JSON-RPC: ignored a line')
  }
  const job = post(line, id).catch((err) => fail(id, String(err?.message || err)))
  pending.add(job)
  job.finally(() => pending.delete(job))
})
rl.on('close', async () => {
  await Promise.allSettled([...pending])
  process.exitCode = 0
})
