import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { deflateRawSync } from 'node:zlib'

/**
 * The product-map skill as VideoGen hands it out: install for Claude Code, a zip for Codex, and a prompt any
 * coding agent can follow. The skill's own tests and fixtures are never handed out.
 */

export const SKILL_NAME = 'product-map'

/** where the skill folder lives: in the source tree while developing, next to the app's files once installed */
export function resolveSkillDir(o: { appRoot: string; resourcesPath?: string; override?: string }): string | null {
  const candidates = [
    o.override,
    join(o.appRoot, 'resources', 'skills', SKILL_NAME),
    o.resourcesPath ? join(o.resourcesPath, 'skills', SKILL_NAME) : undefined,
    o.resourcesPath ? join(o.resourcesPath, 'app', 'resources', 'skills', SKILL_NAME) : undefined
  ]
  for (const c of candidates) if (c && existsSync(join(c, 'SKILL.md'))) return c
  return null
}

/** Claude Code's skills folder. Tests and dev runs may point it elsewhere; a real run never reads the override. */
export function claudeSkillsDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const o = env.VIDEOGEN_TEST_HOOKS === '1' ? env.VIDEOGEN_CLAUDE_SKILLS_DIR : undefined
  return o && o.trim() ? o : join(home, '.claude', 'skills')
}

/** the folders that are not handed out */
const LEFT_OUT = new Set(['tests', 'node_modules'])

/** every file of the skill that is handed out, as forward-slash paths relative to the skill folder */
export function skillFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) {
        if (LEFT_OUT.has(e.name)) continue
        walk(full)
      } else if (e.isFile()) out.push(relative(dir, full).split(sep).join('/'))
    }
  }
  walk(dir)
  return out.sort()
}

/** the skill's version: `version:` in SKILL.md's frontmatter, else the map format's `schemaVersion` */
export function skillVersion(dir: string): number | null {
  try {
    const md = readFileSync(join(dir, 'SKILL.md'), 'utf8')
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? ''
    const v = /^version:\s*(\d+)\s*$/m.exec(fm)
    if (v) return Number(v[1])
  } catch {
    return null
  }
  try {
    const s = JSON.parse(readFileSync(join(dir, 'product-map.schema.json'), 'utf8')) as { properties?: { schemaVersion?: { const?: number } } }
    const c = s.properties?.schemaVersion?.const
    return typeof c === 'number' ? c : null
  } catch {
    return null
  }
}

function sameFiles(src: string, dst: string): boolean {
  for (const f of skillFiles(src)) {
    const a = join(dst, f)
    try {
      if (!statSync(a).isFile() || !readFileSync(a).equals(readFileSync(join(src, f)))) return false
    } catch {
      return false
    }
  }
  return true
}

export type InstallResult =
  | { status: 'installed'; path: string; version: number | null }
  | { status: 'identical'; path: string; version: number | null }
  | { status: 'needs-replace'; path: string; installedVersion: number | null; version: number | null }
  | { status: 'replaced'; path: string; version: number | null; backup: string }

const stamp = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function copySkill(src: string, dst: string): void {
  for (const f of skillFiles(src)) {
    const to = join(dst, f)
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(join(src, f), to)
  }
}

/** looks at what is installed without changing anything */
export function checkInstalled(src: string, skillsRoot: string): InstallResult {
  const path = join(skillsRoot, SKILL_NAME)
  const version = skillVersion(src)
  if (!existsSync(path)) return { status: 'installed', path, version }
  if (sameFiles(src, path)) return { status: 'identical', path, version }
  return { status: 'needs-replace', path, installedVersion: skillVersion(path), version }
}

/**
 * Copies the skill into Claude Code's skills folder. A different copy already there is only replaced when
 * `replace` is true, and then it is kept first as `product-map.bak-<date>`.
 */
export function installForClaudeCode(src: string, skillsRoot: string, o: { replace?: boolean; now?: Date } = {}): InstallResult {
  const path = join(skillsRoot, SKILL_NAME)
  const version = skillVersion(src)
  if (!existsSync(path)) {
    copySkill(src, path)
    return { status: 'installed', path, version }
  }
  if (sameFiles(src, path)) return { status: 'identical', path, version }
  if (!o.replace) return { status: 'needs-replace', path, installedVersion: skillVersion(path), version }
  const day = stamp(o.now ?? new Date())
  let backup = join(skillsRoot, `${SKILL_NAME}.bak-${day}`)
  for (let n = 2; existsSync(backup); n++) backup = join(skillsRoot, `${SKILL_NAME}.bak-${day}-${n}`)
  try {
    renameSync(path, backup)
  } catch {
    cpSync(path, backup, { recursive: true })
    rmSync(path, { recursive: true, force: true })
  }
  copySkill(src, path)
  return { status: 'replaced', path, version, backup }
}

// ---- a minimal zip writer (deflate), so no new dependency is needed

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export function makeZip(entries: Array<{ name: string; data: Buffer }>, now: Date = new Date()): Buffer {
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)
  const dosDate = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const packed = deflateRawSync(e.data)
    const crc = crc32(e.data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6) // names are UTF-8
    lh.writeUInt16LE(8, 8)
    lh.writeUInt16LE(dosTime, 10)
    lh.writeUInt16LE(dosDate, 12)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(packed.length, 18)
    lh.writeUInt32LE(e.data.length, 22)
    lh.writeUInt16LE(name.length, 26)
    parts.push(lh, name, packed)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt16LE(dosTime, 12)
    ch.writeUInt16LE(dosDate, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(packed.length, 20)
    ch.writeUInt32LE(e.data.length, 24)
    ch.writeUInt16LE(name.length, 28)
    ch.writeUInt32LE(offset, 42)
    central.push(ch, name)
    offset += lh.length + name.length + packed.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cd, end])
}

/** the Codex hand-out: AGENTS.md at the root of the zip, with the schema, scripts and example beside it */
export function codexZip(dir: string, now?: Date): Buffer {
  const files = skillFiles(dir)
  const ordered = ['AGENTS.md', ...files.filter((f) => f !== 'AGENTS.md')].filter((f) => files.includes(f))
  return makeZip(ordered.map((name) => ({ name, data: readFileSync(join(dir, name)) })), now)
}

// ---- the prompt for any coding agent

export function buildPrompt(dir: string, o: { projectName?: string; url?: string }): string {
  const read = (f: string): string => {
    try {
      return readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim()
    } catch {
      return ''
    }
  }
  const name = (o.projectName ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const url = (o.url ?? '').replace(/\s+/g, '').slice(0, 300)
  const rules = read('AGENTS.md')
    .replace(/^# Task:.*\n+/, '')
    .replace(/^For coding agents[\s\S]*?\n\n/, '')
    .replace(/^VideoGen records videos[\s\S]*?\n\n/, '')
    .replace(/^\*\*Format:\*\*[\s\S]*?\n\n/m, '')
    .replace(/\*\*Before you finish\*\*[\s\S]*$/, '')
    .trim()
  let schema = '{}'
  try {
    schema = JSON.stringify(JSON.parse(read('product-map.schema.json')), null, 2)
  } catch {
    /* the schema is shipped with the app; an empty one is better than a crash */
  }
  const file = 'product-map/<app>.product-map.json'
  return [
    `Make a VideoGen product map for this app${name ? ` (the VideoGen project is called “${name}”)` : ''}.`,
    url ? `The live app is at ${url}. Use it as \`product.url\`, unless the code shows a different address.` : 'Put the live address of the app in `product.url`.',
    '',
    'You have the app’s source code open. Do not change the app: the only thing you write is one file,',
    `\`${file}\`, and then you check it.`,
    '',
    'VideoGen records product videos by driving the real app in a browser. A product map tells it what the app is,',
    'which pages and controls exist, and which tasks (“jobs”) make good videos. VideoGen finds every control by its',
    'visible label, so a wrong label or an invented feature makes a broken video. Accuracy matters more than length.',
    '',
    '## The rules',
    '',
    rules,
    '',
    '## The exact format (JSON Schema 2020-12, no other properties allowed)',
    '',
    '```json',
    schema,
    '```',
    '',
    '## Check it',
    '',
    `Write the map to \`${file}\`. If you have the VideoGen skill files, run`,
    `\`node scripts/check-map.mjs ${file}\` (Node 18 or newer) and repeat until it reports 0 errors. If you do not have`,
    'them, check the file against the schema above yourself and re-read every label against the code.',
    'Then report the counts, `notes.unsure` and `notes.manualMismatches`.'
  ].join('\n')
}
