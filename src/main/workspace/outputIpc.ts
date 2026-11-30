import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { OUTPUT_FOLDERS, OUTPUT_TOOLS, type OutputListing, type OutputRecordRef, type OutputTool } from '../../shared/output'
import { PERSONAL_WORKSPACE_ID } from '../../shared/workspace'
import { canLink, checkRoot, isOwnedFile, OutputWatcher, recreateRoot, scanOutput, trashCopy, type TrashFn } from './output'
import type { OutputRecords } from './outputRecords'
import type { WorkspaceStore } from './store'

/**
 * The managed output folder's IPC and its watcher. Only the owned subfolders are ever read or changed,
 * and the screen never sends a path the main process has not issued itself (copies are found by record).
 */

export interface OutputDeps {
  workspaces: WorkspaceStore
  records: OutputRecords
  /** the project new work joins */
  active: () => string
  emit: (channel: string, payload: unknown) => void
  window: () => BrowserWindow | null
  /** the Recycle Bin (`shell.trashItem`); replaceable for tests */
  trash?: TrashFn
}

const isTool = (v: unknown): v is OutputTool => typeof v === 'string' && (OUTPUT_TOOLS as string[]).includes(v)

export interface OutputService {
  /** remember a record's copies now; call the result once the record is gone to send them to the Recycle Bin */
  claim: (tool: OutputTool, id: string) => (removeCopy: boolean) => Promise<{ trashed: number; error?: string }>
  retarget: () => void
  stop: () => void
}

export function registerOutputIpc(d: OutputDeps): OutputService {
  const trash: TrashFn = d.trash ?? ((p) => shell.trashItem(p))
  const known = () => d.workspaces.list().map((w) => w.id)
  const listFor = (id: string): OutputListing | null => {
    const ws = d.workspaces.get(id)
    return ws ? scanOutput(ws, d.records.links(ws.id, known())) : null
  }
  const announce = (id: string) => {
    const l = listFor(id)
    if (l) d.emit('output:changed', l)
  }
  const activeWs = () => d.workspaces.get(d.active())

  const watcher = new OutputWatcher({
    dirs: () => {
      const ws = activeWs()
      if (!ws?.outputDir) return []
      return [resolve(ws.outputDir), ...OUTPUT_TOOLS.map((t) => join(resolve(ws.outputDir as string), OUTPUT_FOLDERS[t]))]
    },
    // only what is on the drive decides whether the screen changes: the records change through this file, which announces itself
    snapshot: () => {
      const ws = activeWs()
      return ws ? JSON.stringify([ws.id, ws.outputDir, scanOutput(ws, [])]) : ''
    },
    onChange: () => announce(d.active())
  })

  const claim: OutputService['claim'] = (tool, id) => {
    const paths = d.records.copiesOf(tool, id)
    return async (removeCopy) => {
      if (!removeCopy || !paths.length) return { trashed: 0 }
      let trashed = 0
      let error: string | undefined
      for (const p of paths) {
        const r = await trashCopy(p, trash)
        if (r.trashed) trashed += 1
        if (!r.ok) error = r.error
      }
      watcher.retarget()
      return { trashed, ...(error ? { error } : {}) }
    }
  }

  ipcMain.handle('output:list', (_e, id: unknown) => listFor(typeof id === 'string' ? id : PERSONAL_WORKSPACE_ID))

  /** open the project's folder, or one of its subfolders; nothing is created and a missing folder is reported */
  ipcMain.handle('output:open', async (_e, id: unknown, tool: unknown) => {
    try {
      const ws = d.workspaces.get(String(id))
      if (!ws?.outputDir) return { ok: false as const, error: 'No folder is chosen for this project yet.' }
      const root = checkRoot(ws.outputDir)
      if (root.state !== 'ok') return { ok: false as const, error: listFor(ws.id)?.message ?? 'That folder cannot be found.' }
      let target = resolve(ws.outputDir)
      if (isTool(tool)) {
        const sub = join(target, OUTPUT_FOLDERS[tool])
        if (existsSync(sub)) target = sub
      }
      const problem = await shell.openPath(target)
      return problem ? { ok: false as const, error: problem } : { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: String((e as Error)?.message ?? e) }
    }
  })

  /** show one saved copy in Explorer: only a file in a folder this app manages */
  ipcMain.handle('output:show', (_e, file: unknown) => {
    if (typeof file !== 'string' || !existsSync(file) || !isOwnedFile(file)) return false
    shell.showItemInFolder(resolve(file))
    return true
  })

  ipcMain.handle('output:recreate', async (_e, id: unknown) => {
    const ws = d.workspaces.get(String(id))
    if (!ws) return { ok: false as const, error: 'That project no longer exists.' }
    const r = await recreateRoot(ws)
    watcher.retarget()
    announce(ws.id)
    return r.ok ? { ok: true as const } : { ok: false as const, error: r.error ?? 'The folder could not be made.' }
  })

  /** "missing, locate it?": pick the file again and point the record at it */
  ipcMain.handle('output:locate', async (_e, id: unknown, ref: unknown) => {
    try {
      const ws = d.workspaces.get(String(id))
      const r = ref as OutputRecordRef
      if (!ws?.outputDir || !r || !isTool(r.tool) || typeof r.id !== 'string') return { ok: false as const, error: 'That video could not be found.' }
      const start = join(resolve(ws.outputDir), OUTPUT_FOLDERS[r.tool])
      const opts = { title: 'Find the video', defaultPath: existsSync(start) ? start : resolve(ws.outputDir), properties: ['openFile' as const], filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'webm'] }] }
      const w = d.window()
      const pick = await (w ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts))
      if (pick.canceled || !pick.filePaths[0]) return { ok: false as const, cancelled: true }
      const file = resolve(pick.filePaths[0])
      if (!(await canLink(ws, r.tool, file))) return { ok: false as const, error: `Pick a video inside the “${OUTPUT_FOLDERS[r.tool]}” folder of this project, so VideoGen Studio can keep track of it.` }
      if (!d.records.relink(r, file)) return { ok: false as const, error: 'That video is not in your list any more.' }
      announce(ws.id)
      return { ok: true as const }
    } catch (e) {
      return { ok: false as const, error: String((e as Error)?.message ?? e) }
    }
  })

  /** which copies a record has on the drive right now (for the delete question) */
  ipcMain.handle('output:copiesFor', (_e, tool: unknown, id: unknown) => {
    if (!isTool(tool) || typeof id !== 'string') return 0
    return d.records.copiesOf(tool, id).filter((p) => existsSync(p) && isOwnedFile(p)).length
  })

  /** the delete question when copies exist: one dialog, with the Recycle Bin choice ticked by default */
  ipcMain.handle('output:confirmDelete', async (_e, message: unknown, copies: unknown) => {
    const n = Number(copies) || 1
    const opts = {
      type: 'warning' as const,
      buttons: ['Delete', 'Keep it'],
      defaultId: 1,
      cancelId: 1,
      message: String(message ?? 'Delete this video?'),
      detail: 'Nothing else is touched.',
      checkboxLabel: n > 1 ? 'Also move the copies in my project folder to the Recycle Bin' : 'Also move the copy in my project folder to the Recycle Bin',
      checkboxChecked: true
    }
    const w = d.window()
    const r = await (w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts))
    return { yes: r.response === 0, removeCopy: r.checkboxChecked }
  })

  watcher.start()
  return { claim, retarget: () => watcher.retarget(), stop: () => watcher.stop() }
}
