import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * App-root resolution that works in every layout:
 *  - CLI via tsx      → src/main/pipeline/…   (3 levels deep)
 *  - electron-vite dev→ out/main/index.js      (bundled, 2 levels deep)
 *  - packaged app     → inside the asar/app bundle
 * Strategy: walk up from this file until we find the project's package.json.
 */

function findAppRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string }
      if (pkg.name === 'videogen-studio') return dir
    } catch {
      /* no package.json here — keep walking */
    }
    const up = resolve(dir, '..')
    if (up === dir) break
    dir = up
  }
  // last resort: source-tree relative (CLI dev)
  return resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
}

export const appRoot = findAppRoot()
export const vendorDir = resolve(appRoot, 'vendor')
export const fontsDir = resolve(appRoot, 'vendor', 'fonts')
export const musicDir = resolve(appRoot, 'music')
/** true inside an installed build (code lives under Electron's resources dir) */
export const isPackaged =
  typeof (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath === 'string' &&
  appRoot.startsWith((process as NodeJS.Process & { resourcesPath: string }).resourcesPath)
export const projectsDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'projects') : resolve(appRoot, 'projects')
/** the user's asset library (generated, uploaded, downloaded) — outlives projects */
export const libraryDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'library') : resolve(appRoot, 'library')
/** brand kits (logos, colors) — kept apart from the library so logos are never in share packs */
export const brandDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'brand') : resolve(appRoot, 'brand')
/** read-only starter pack shipped with the app */
export const builtinPackDir = resolve(appRoot, 'resources', 'asset-pack')
/** footage projects: indexes, keyframes and rendered edits (the user's own video folders stay where they are) */
export const footageDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'footage') : resolve(appRoot, 'footage')
/** recorded apps: saved apps, their sealed logins, and every run (scout notes, playbook, finished video) */
export const appReconDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'app-recordings') : resolve(appRoot, 'app-recordings')
/** business profiles: the site read, the brand taken from it, the video cards and their films */
export const marketingDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'business-profiles') : resolve(appRoot, 'business-profiles')
/** the person's projects (called workspaces in code): names, voices, pronunciations and output folders */
export const workspacesDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'workspaces') : resolve(appRoot, 'workspaces')
/** AI-designed intro/outro backgrounds kept for later films on similar topics (index.json + one folder each: index.html, source.json, meta.json) */
export const introBackgroundsDir = isPackaged ? join(homedir(), 'Documents', 'VideoGen Studio', 'intro-backgrounds') : resolve(appRoot, 'intro-backgrounds')
