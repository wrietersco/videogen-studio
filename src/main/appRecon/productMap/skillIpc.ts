import { join } from 'node:path'
import { app, clipboard, dialog, ipcMain, type BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { appRoot } from '../../paths'
import { buildPrompt, checkInstalled, claudeSkillsDir, codexZip, installForClaudeCode, resolveSkillDir, skillFiles, skillVersion } from './skillKit'

const fail = (err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err) })

/** where the shipped skill is (the folder may be pointed elsewhere only in a test run) */
export function shippedSkillDir(): string | null {
  const testRun = process.env.VIDEOGEN_TEST_HOOKS === '1'
  return resolveSkillDir({
    appRoot,
    resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    override: testRun ? process.env.VIDEOGEN_SKILL_DIR : undefined
  })
}

/** the hand-out of the product-map skill: install for Claude Code, a zip for Codex, a prompt on the clipboard */
export function registerSkillIpc(d: { window: () => BrowserWindow | null }): void {
  const testRun = () => process.env.VIDEOGEN_TEST_HOOKS === '1'
  const NO_SKILL = 'The product-map skill is missing from this copy of the app. Reinstall VideoGen Studio.'

  ipcMain.handle('apprec:skillInfo', () => {
    const dir = shippedSkillDir()
    if (!dir) return fail(NO_SKILL)
    try {
      const root = claudeSkillsDir()
      return { ok: true as const, version: skillVersion(dir), files: skillFiles(dir).length, installed: checkInstalled(dir, root) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:skillInstall', (_e, replace?: unknown) => {
    const dir = shippedSkillDir()
    if (!dir) return fail(NO_SKILL)
    try {
      return { ok: true as const, result: installForClaudeCode(dir, claudeSkillsDir(), { replace: replace === true }) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:skillZip', async (_e, testPath?: unknown) => {
    const dir = shippedSkillDir()
    if (!dir) return fail(NO_SKILL)
    try {
      let file: string
      if (typeof testPath === 'string' && testPath && testRun()) file = testPath
      else {
        const opts = { title: 'Save the product-map skill for Codex', defaultPath: join(app.getPath('downloads'), 'videogen-product-map-for-codex.zip'), filters: [{ name: 'Zip file', extensions: ['zip'] }] }
        const w = d.window()
        const res = await (w ? dialog.showSaveDialog(w, opts) : dialog.showSaveDialog(opts))
        if (res.canceled || !res.filePath) return { ok: false as const, cancelled: true as const, error: '' }
        file = res.filePath
      }
      writeFileSync(file, codexZip(dir))
      return { ok: true as const, path: file, version: skillVersion(dir) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('apprec:skillPrompt', (_e, o?: unknown) => {
    const dir = shippedSkillDir()
    if (!dir) return fail(NO_SKILL)
    try {
      const x = (o && typeof o === 'object' ? o : {}) as { projectName?: unknown; url?: unknown }
      const text = buildPrompt(dir, { projectName: typeof x.projectName === 'string' ? x.projectName : '', url: typeof x.url === 'string' ? x.url : '' })
      clipboard.writeText(text)
      return { ok: true as const, chars: text.length, text: testRun() ? text : undefined }
    } catch (err) {
      return fail(err)
    }
  })
}
