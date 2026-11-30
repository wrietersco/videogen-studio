#!/usr/bin/env node
// Checks a VideoGen product map. Plain Node >= 18, nothing to install.
//
//   node check-map.mjs <map.json> [--json]
//
// Exit code 0 when there are no errors (warnings are allowed), 1 otherwise.
import { readFileSync } from 'node:fs'
import { formatIssue, readMapText, validateProductMap } from './rules.mjs'

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const file = args.find((a) => !a.startsWith('--'))

function run() {
  if (!file) return { errors: [{ path: '(usage)', message: 'node check-map.mjs <map.json> [--json]' }], warnings: [], counts: null }
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    return { errors: [{ path: '(file)', message: `cannot read ${file}: ${e.code ?? e.message}` }], warnings: [], counts: null }
  }
  const read = readMapText(text)
  if (read.error) return { errors: [read.error], warnings: [], counts: null }
  const schema = JSON.parse(readFileSync(new URL('../product-map.schema.json', import.meta.url), 'utf8'))
  return validateProductMap(read.data, schema)
}

const result = run()
const ok = result.errors.length === 0

if (asJson) {
  process.stdout.write(JSON.stringify({ ok, file: file ?? null, ...result }, null, 2) + '\n')
} else {
  for (const issue of result.errors) console.log(`ERROR   ${formatIssue(issue)}`)
  for (const issue of result.warnings) console.log(`warning ${formatIssue(issue)}`)
  const c = result.counts
  if (c) {
    console.log(`${c.logins} logins, ${c.areas} areas, ${c.pages} pages, ${c.controls} controls, ${c.jobs} jobs (priority 1: ${c.priority1}, 2: ${c.priority2}, 3: ${c.priority3})`)
    console.log(`notes: ${c.manualMismatches} manual mismatches, ${c.unsure} unsure, ${c.notDocumented} not documented`)
  }
  console.log(`${ok ? 'OK' : 'FAILED'}: ${result.errors.length} errors, ${result.warnings.length} warnings`)
}
// not process.exit(): that can cut off a long report that is piped to another program
process.exitCode = ok ? 0 : 1
