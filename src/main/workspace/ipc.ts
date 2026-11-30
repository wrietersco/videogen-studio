import { dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { statSync } from 'node:fs'
import { PERSONAL_WORKSPACE_ID, type Workspace, type WorkspacePatch, type WorkspaceResult, type WorkspaceState } from '../../shared/workspace'
import type { WorkspaceStore } from './store'

/**
 * Projects (workspaces) IPC. Every change is announced as `workspace:changed` with the whole state,
 * so any open screen can follow along.
 */

export interface WorkspaceIpcDeps {
  store: WorkspaceStore
  /** the remembered choice, as stored in settings */
  remembered: () => string | undefined
  remember: (id: string) => void
  emit: (channel: string, payload: unknown) => void
  window: () => BrowserWindow | null
}

/** the project new work joins; a projects file that cannot be read must never stop a video being made */
export function activeWorkspace(store: WorkspaceStore, remembered: string | undefined): string {
  try {
    return store.usable(remembered)
  } catch (err) {
    console.warn('[workspace] could not read projects', err)
    return remembered ?? PERSONAL_WORKSPACE_ID
  }
}

export function registerWorkspaceIpc(d: WorkspaceIpcDeps): void {
  const state = (): WorkspaceState => ({ activeId: d.store.usable(d.remembered()), workspaces: d.store.list() })
  const announce = () => d.emit('workspace:changed', state())
  const fail = (e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) })
  const choose = (id: string): void => {
    d.store.touch(id)
    d.remember(id)
  }
  const changed = (fn: () => Workspace): WorkspaceResult => {
    try {
      const workspace = fn()
      announce()
      return { ok: true, workspace }
    } catch (e) {
      return fail(e)
    }
  }

  ipcMain.handle('workspace:state', () => state())
  ipcMain.handle('workspace:get', (_e, id: unknown) => d.store.get(String(id)))
  ipcMain.handle('workspace:setActive', (_e, id: unknown) =>
    changed(() => {
      const w = d.store.get(String(id))
      if (!w) throw new Error('That project no longer exists.')
      if (w.archived) throw new Error('Restore this project before using it.')
      choose(w.id)
      return d.store.get(w.id) ?? w
    })
  )
  /** a new project is also the one switched to */
  ipcMain.handle('workspace:create', (_e, name: unknown) =>
    changed(() => {
      const w = d.store.create(String(name ?? ''))
      choose(w.id)
      return d.store.get(w.id) ?? w
    })
  )
  ipcMain.handle('workspace:rename', (_e, id: unknown, name: unknown) => changed(() => d.store.rename(String(id), String(name ?? ''))))
  ipcMain.handle('workspace:update', (_e, id: unknown, patch: unknown) =>
    changed(() => d.store.update(String(id), (patch && typeof patch === 'object' ? patch : {}) as WorkspacePatch))
  )
  ipcMain.handle('workspace:archive', (_e, id: unknown) =>
    changed(() => {
      const wasActive = d.store.usable(d.remembered()) === String(id)
      const w = d.store.archive(String(id))
      if (wasActive) choose(PERSONAL_WORKSPACE_ID)
      return w
    })
  )
  ipcMain.handle('workspace:restore', (_e, id: unknown) => changed(() => d.store.restore(String(id))))

  ipcMain.handle('workspace:pickFolder', async (_e, current: unknown) => {
    const opts = {
      title: 'Choose the folder for this project’s videos',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
      defaultPath: typeof current === 'string' && current ? current : undefined
    }
    const w = d.window()
    const pick = await (w ? dialog.showOpenDialog(w, opts) : dialog.showOpenDialog(opts))
    return pick.canceled ? null : (pick.filePaths[0] ?? null)
  })

  /** opens the project's saved folder (never a path sent by the screen); it is not created if it is missing */
  ipcMain.handle('workspace:revealFolder', async (_e, id: unknown) => {
    try {
      const dir = d.store.get(String(id))?.outputDir
      if (!dir) return fail('No folder is chosen yet.')
      let isDir = false
      try {
        isDir = statSync(dir).isDirectory()
      } catch {
        /* missing folder or drive */
      }
      if (!isDir) return fail('That folder cannot be found. Check that its drive is connected, or choose another folder.')
      const problem = await shell.openPath(dir)
      return problem ? fail(problem) : { ok: true as const }
    } catch (e) {
      return fail(e)
    }
  })
}
