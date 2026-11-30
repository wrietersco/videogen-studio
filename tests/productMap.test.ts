import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import schema from '../resources/skills/product-map/product-map.schema.json'
import { CONTROL_KINDS, CONTROL_RISKS, parseProductMap, STEP_ACTIONS, type ProductMapIssue } from '../src/shared/productMap'

const skill = resolve(__dirname, '../resources/skills/product-map')
const fixtures = join(skill, 'tests/fixtures')
const sample = join(skill, 'examples/sample.product-map.json')
const expected = JSON.parse(readFileSync(join(fixtures, 'expected.json'), 'utf8')) as { file: string; path: string; message: string }[]

interface Checked { ok: boolean; errors: ProductMapIssue[]; warnings: ProductMapIssue[] }

function check(file: string, from = skill): Checked & { status: number | null } {
  const run = spawnSync(process.execPath, [join(from, 'scripts/check-map.mjs'), file, '--json'], { encoding: 'utf8' })
  return { ...(JSON.parse(run.stdout) as Checked), status: run.status }
}

const read = (file: string) => readFileSync(file, 'utf8')
const small = () => JSON.parse(read(join(fixtures, 'valid/minimal.json')))

describe('the product-map checker and parser agree', () => {
  for (const file of [sample, ...readdirSync(join(fixtures, 'valid')).map((f) => join(fixtures, 'valid', f))]) {
    it(`accepts ${file.slice(skill.length + 1)}`, () => {
      const cli = check(file)
      const parsed = parseProductMap(read(file))
      expect(cli.errors).toEqual([])
      expect(cli.status).toBe(0)
      expect(parsed.errors).toEqual([])
      expect(parsed.warnings).toEqual(cli.warnings)
      expect(parsed.map?.schemaVersion).toBe(1)
    })
  }

  it('has an expectation for every invalid fixture', () => {
    expect(expected.map((c) => c.file).sort()).toEqual(readdirSync(join(fixtures, 'invalid')).sort())
  })

  for (const c of expected) {
    it(`rejects ${c.file} at ${c.path}`, () => {
      const file = join(fixtures, 'invalid', c.file)
      const cli = check(file)
      const parsed = parseProductMap(read(file))
      expect(cli.status).toBe(1)
      expect(cli.errors.some((e) => e.path === c.path && e.message.includes(c.message)), JSON.stringify(cli.errors)).toBe(true)
      expect(parsed.errors).toEqual(cli.errors)
      expect(parsed.map).toBeUndefined()
    })
  }
})

describe('the format', () => {
  it('has the same enums in the schema and the TypeScript types', () => {
    expect(schema.$defs.control.properties.kind.enum).toEqual([...CONTROL_KINDS])
    expect(schema.$defs.control.properties.risk.enum).toEqual([...CONTROL_RISKS])
    expect(schema.$defs.step.properties.action.enum).toEqual([...STEP_ACTIONS])
  })

  it('gives one clear error for a map made with another version, whatever else it holds', () => {
    const { errors } = parseProductMap({ schemaVersion: 7, anything: true })
    expect(errors).toHaveLength(1)
    expect(errors[0].message).toContain('made with a newer skill')
  })

  it('accepts a byte-order mark and an already-parsed value', () => {
    expect(parseProductMap('﻿' + JSON.stringify(small())).errors).toEqual([])
    expect(parseProductMap(small()).errors).toEqual([])
  })

  it('survives rubbish without throwing', () => {
    for (const junk of [null, 5, 'null', {}, { schemaVersion: 1, pages: [null], jobs: [{ steps: [null, 3] }], areas: 'x', product: { logins: [7] } }]) {
      expect(parseProductMap(junk).errors.length).toBeGreaterThan(0)
    }
  })

  it('warns, without failing, about things that make weak videos', () => {
    const map = small()
    map.pages[1].controls[0].selector = '.css-1x2y3z'
    map.pages[1].route = '/lists/:id'
    map.jobs[0].steps = [{ action: 'open', page: 'page.list' }, { action: 'scroll', note: 'down' }]
    const { errors, warnings } = parseProductMap(map)
    expect(errors).toEqual([])
    expect(warnings.map((w) => w.path)).toEqual(expect.arrayContaining(['pages[1].controls[0].selector', 'jobs', 'jobs[0].steps', 'jobs[0].steps[0].page']))
  })

  it('does not call hand-written selectors generated', () => {
    const map = small()
    map.pages[1].controls[0].selector = '.site-nav a.btn--primary[href^="/join"]'
    expect(parseProductMap(map).warnings.filter((w) => w.path.endsWith('selector'))).toEqual([])
  })

  it('treats pages that share a route as one screen', () => {
    const map = small()
    map.pages[2] = { ...map.pages[2], route: '/tasks', seenBy: ['login.visitor'] }
    map.jobs[0].steps.push({ action: 'open', page: 'page.account' }, { action: 'click', control: 'ctrl.list.add' })
    expect(parseProductMap(map).warnings.filter((w) => w.path.endsWith('control'))).toEqual([])
  })
})

describe('the skill folder', () => {
  const md = read(join(skill, 'SKILL.md'))

  it('has Claude Code frontmatter', () => {
    const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(md)?.[1] ?? ''
    expect(front).toMatch(/^name: product-map$/m)
    expect(front).toMatch(/^description: .*make a product map for VideoGen.*\/product-map/m)
  })

  it('runs on its own when copied into a project as .claude/skills/product-map', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vg-skill-'))
    try {
      const to = join(dir, '.claude/skills/product-map')
      cpSync(skill, to, { recursive: true })
      const run = spawnSync(process.execPath, ['scripts/check-map.mjs', 'examples/sample.product-map.json'], { cwd: to, encoding: 'utf8' })
      expect(run.stdout).toContain('OK: 0 errors')
      expect(run.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
