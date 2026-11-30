import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { buildPrompt, checkInstalled, claudeSkillsDir, codexZip, crc32, installForClaudeCode, makeZip, resolveSkillDir, skillFiles, skillVersion } from '../src/main/appRecon/productMap/skillKit'

const SRC = resolve(__dirname, '..', 'resources', 'skills', 'product-map')

let tmp: string
beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'vg-skill-')) })
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

/** reads a zip back (central directory), checking each file's CRC */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(end + 10)
  let p = buf.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50)
    const crc = buf.readUInt32LE(p + 16)
    const csize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nlen = buf.readUInt16LE(p + 28)
    const xlen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const lho = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8')
    expect(buf.readUInt32LE(lho)).toBe(0x04034b50)
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28)
    const data = inflateRawSync(buf.subarray(start, start + csize))
    expect(data.length).toBe(size)
    expect(crc32(data)).toBe(crc)
    out.set(name, data)
    p += 46 + nlen + xlen + clen
  }
  return out
}

describe('the skill folder that is handed out', () => {
  it('has a version and leaves out its tests and fixtures', () => {
    expect(skillVersion(SRC)).toBe(1)
    const files = skillFiles(SRC)
    expect(files).toEqual(expect.arrayContaining(['SKILL.md', 'AGENTS.md', 'product-map.schema.json', 'scripts/check-map.mjs', 'scripts/rules.mjs', 'examples/sample.product-map.json']))
    expect(files.some((f) => f.startsWith('tests/') || f.includes('fixtures'))).toBe(false)
  })
  it('falls back to the schema version when SKILL.md names none', () => {
    const d = join(tmp, 's')
    mkdirSync(d)
    writeFileSync(join(d, 'SKILL.md'), '---\nname: product-map\n---\nx')
    cpSync(join(SRC, 'product-map.schema.json'), join(d, 'product-map.schema.json'))
    expect(skillVersion(d)).toBe(1)
  })
})

describe('where the skill is found', () => {
  const mk = (base: string) => {
    mkdirSync(base, { recursive: true })
    writeFileSync(join(base, 'SKILL.md'), '---\nversion: 3\n---')
    return base
  }
  it('uses the source tree in dev', () => {
    expect(resolveSkillDir({ appRoot: resolve(__dirname, '..') })).toBe(SRC)
  })
  it('uses the resources folder of an installed app', () => {
    const res = join(tmp, 'resources')
    const dir = mk(join(res, 'app', 'resources', 'skills', 'product-map'))
    expect(resolveSkillDir({ appRoot: join(tmp, 'nowhere'), resourcesPath: res })).toBe(dir)
    const direct = mk(join(res, 'skills', 'product-map'))
    expect(resolveSkillDir({ appRoot: join(res, 'app'), resourcesPath: res })).toBe(dir) // the app's own folder comes first
    expect(direct).toBeTruthy()
  })
  it('an override wins, and a missing skill is null', () => {
    const o = mk(join(tmp, 'o'))
    expect(resolveSkillDir({ appRoot: resolve(__dirname, '..'), override: o })).toBe(o)
    expect(resolveSkillDir({ appRoot: join(tmp, 'x') })).toBeNull()
  })
  it('only honours the Claude skills override in a test run', () => {
    expect(claudeSkillsDir({ VIDEOGEN_CLAUDE_SKILLS_DIR: '/x' }, '/home/u').replace(/\\/g, '/')).toBe('/home/u/.claude/skills')
    expect(claudeSkillsDir({ VIDEOGEN_TEST_HOOKS: '1', VIDEOGEN_CLAUDE_SKILLS_DIR: '/x' }, '/home/u')).toBe('/x')
  })
})

describe('Install for Claude Code', () => {
  it('copies a fresh install without the tests', () => {
    const root = join(tmp, 'skills')
    const r = installForClaudeCode(SRC, root)
    expect(r.status).toBe('installed')
    const dir = join(root, 'product-map')
    expect(skillFiles(dir)).toEqual(skillFiles(SRC))
    expect(existsSync(join(dir, 'tests'))).toBe(false)
    expect(readFileSync(join(dir, 'SKILL.md'))).toEqual(readFileSync(join(SRC, 'SKILL.md')))
  })
  it('says so when the same copy is already there', () => {
    const root = join(tmp, 'skills')
    installForClaudeCode(SRC, root)
    expect(installForClaudeCode(SRC, root).status).toBe('identical')
    expect(checkInstalled(SRC, root).status).toBe('identical')
  })
  it('asks before replacing a different version, then keeps a backup', () => {
    const root = join(tmp, 'skills')
    installForClaudeCode(SRC, root)
    const dir = join(root, 'product-map')
    writeFileSync(join(dir, 'SKILL.md'), readFileSync(join(SRC, 'SKILL.md'), 'utf8').replace('version: 1', 'version: 0'))
    writeFileSync(join(dir, 'mine.txt'), 'my note')
    const ask = installForClaudeCode(SRC, root)
    expect(ask).toMatchObject({ status: 'needs-replace', installedVersion: 0, version: 1 })
    expect(readFileSync(join(dir, 'mine.txt'), 'utf8')).toBe('my note') // untouched until the person agrees
    const done = installForClaudeCode(SRC, root, { replace: true, now: new Date(2026, 10, 30) })
    expect(done.status).toBe('replaced')
    if (done.status !== 'replaced') return
    expect(done.backup).toBe(join(root, 'product-map.bak-2026-11-30'))
    expect(readFileSync(join(done.backup, 'mine.txt'), 'utf8')).toBe('my note')
    expect(skillVersion(dir)).toBe(1)
    expect(existsSync(join(dir, 'mine.txt'))).toBe(false)
    // a second replacement the same day does not overwrite the first backup
    writeFileSync(join(dir, 'SKILL.md'), 'changed')
    const again = installForClaudeCode(SRC, root, { replace: true, now: new Date(2026, 10, 30) })
    expect(again.status === 'replaced' && again.backup).toBe(join(root, 'product-map.bak-2026-11-30-2'))
    expect(readdirSync(root).sort()).toEqual(['product-map', 'product-map.bak-2026-11-30', 'product-map.bak-2026-11-30-2'])
  })
})

describe('the Codex zip', () => {
  it('has AGENTS.md at the root, the schema, scripts and example, and unzips back exactly', () => {
    const files = unzip(codexZip(SRC))
    const names = [...files.keys()]
    expect(names[0]).toBe('AGENTS.md')
    expect(names).toEqual(expect.arrayContaining(['product-map.schema.json', 'scripts/check-map.mjs', 'scripts/rules.mjs', 'examples/sample.product-map.json']))
    expect(names.some((n) => n.includes('tests') || n.includes('fixtures'))).toBe(false)
    for (const [n, data] of files) expect(data.equals(readFileSync(join(SRC, n)))).toBe(true)
  })
  it('handles empty and non-ASCII files', () => {
    const files = unzip(makeZip([{ name: 'a/ملف.txt', data: Buffer.from('مرحبا') }, { name: 'empty.txt', data: Buffer.alloc(0) }]))
    expect(files.get('a/ملف.txt')?.toString('utf8')).toBe('مرحبا')
    expect(files.get('empty.txt')?.length).toBe(0)
  })
})

describe('the prompt for any coding agent', () => {
  const text = buildPrompt(SRC, { projectName: 'Taaweel', url: 'https://taaweel.example.com' })
  it('names the project and the app address', () => {
    expect(text).toContain('“Taaweel”')
    expect(text).toContain('https://taaweel.example.com')
  })
  it('without a name or address it still reads well', () => {
    const t = buildPrompt(SRC, {})
    expect(t).not.toContain('undefined')
    expect(t).toContain('Put the live address of the app in `product.url`')
  })
  it('carries the strict rules, the schema inline, the file name and the checker command', () => {
    expect(text).toContain('Accuracy matters more than length')
    expect(text).toContain('source code is the truth')
    expect(text).toContain('Never include')
    expect(text).toContain('destructive')
    expect(text).toContain('product-map/<app>.product-map.json')
    expect(text).toContain('node scripts/check-map.mjs')
    const schema = readFileSync(join(SRC, 'product-map.schema.json'), 'utf8')
    const parsed = JSON.parse(schema) as { $schema: string }
    expect(text).toContain(JSON.stringify(parsed, null, 2))
    expect(text).not.toContain('<this-folder>')
  })
  it('holds no fixture or example data', () => {
    const sample = JSON.parse(readFileSync(join(SRC, 'examples', 'sample.product-map.json'), 'utf8')) as { product: { name: string } }
    expect(text).not.toContain(sample.product.name)
    for (const f of readdirSync(join(SRC, 'tests', 'fixtures', 'valid'))) {
      const j = JSON.parse(readFileSync(join(SRC, 'tests', 'fixtures', 'valid', f), 'utf8')) as { product?: { name?: string } }
      if (j.product?.name) expect(text).not.toContain(j.product.name)
    }
  })
})
