import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import type { OutputService } from '../workspace/outputIpc'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { aiClipsIn, EditPlan, FOOTAGE_DECIDE_CHANNEL, type FootageBrief, type FootageEvent, type FootageProject, type PlanRequest } from '../../shared/footage'
import type { DecisionAnswer, DecisionRequest } from '../../shared/agentBrief'
import { meter } from '../usage/meter'
import { FootageCancelled, type FootageService } from './service'
import { dedupe, type FootageStore } from './store'

export interface FootageIpcDeps {
  store: FootageStore
  /** remember a record's copies in the project folder; the result sends them to the Recycle Bin once the record is deleted */
  claimCopies?: OutputService['claim']
  service: FootageService
  /** the project a Move may go to (null = not available) */
  moveTarget?: (id: unknown) => string | null
  /** the app runs one heavy job at a time (shared with video generation) */
  isBusy: () => boolean
  setBusy: (busy: boolean) => void
  emit: (channel: string, payload: unknown) => void
  window: () => BrowserWindow | null
  /** runs a job that calls AI models as one AI video of the person's plan (starts it, or refuses with the reason) */
  aiJob: <T>(projectKey: string, title: string, fn: () => Promise<T>) => Promise<T>
}

const AUDIO_FILTER = { name: 'Music', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }

/** Footage-project channels. Renderer input is validated here: ids, plans and paths never reach the engine raw. */
export function registerFootageIpc(d: FootageIpcDeps): void {
  /** which project's job is running, so a screen opened mid-job can show it */
  let current: { projectId: string; kind: 'scan' | 'understand' | 'render' } | null = null
  const fail = (err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err) })

  /** one job at a time, with a usage run so paid calls are metered and saved with the project */
  async function job<T>(projectId: string, fn: () => Promise<T>, usesAi = false): Promise<T> {
    if (d.isBusy()) throw new Error('Another job is running. Wait for it to finish, then try again.')
    if (!d.store.exists(projectId)) throw new Error('That footage project no longer exists')
    d.setBusy(true)
    meter.begin('footage')
    try {
      return usesAi ? await d.aiJob(`ft-${projectId}`, d.store.read(projectId)?.name ?? 'Footage edit', fn) : await fn()
    } finally {
      meter.end(d.store.dir(projectId))
      d.setBusy(false)
    }
  }

  /** run without making the caller wait: progress comes back as footage events */
  function background(projectId: string, kind: 'scan' | 'understand' | 'render', fn: () => Promise<void>, usesAi = false) {
    if (d.isBusy()) return { ok: false as const, error: 'Another job is running. Wait for it to finish, then try again.' }
    current = { projectId, kind }
    void job(projectId, fn, usesAi).catch((err) => {
      const error = String((err as Error)?.message ?? err)
      d.emit('footage:event', (kind === 'render' ? { kind, projectId, status: 'failed', error } : { kind, projectId, status: 'failed', error }) satisfies FootageEvent)
    }).finally(() => {
      current = null
    })
    return { ok: true as const }
  }

  const directories = (paths: unknown): string[] =>
    (Array.isArray(paths) ? paths : [])
      .filter((p): p is string => typeof p === 'string' && p.length > 0)
      .map((p) => resolve(p))
      .filter((p) => {
        try {
          return statSync(p).isDirectory()
        } catch {
          return false
        }
      })

  ipcMain.handle('footage:status', () => current)
  ipcMain.handle('footage:capabilities', () => d.service.capabilities())
  ipcMain.handle('footage:list', () => d.store.list())
  /** moves a footage project to another project: only ever done here, on the person's say-so */
  ipcMain.handle('footage:move', (_e, id: unknown, workspaceId: unknown) => {
    const target = d.moveTarget?.(workspaceId)
    if (!target) return { ok: false as const, error: 'That project is not available' }
    if (d.isBusy()) return { ok: false as const, error: 'The app is busy with a video right now. Try again when it has finished.' }
    try {
      return d.store.move(String(id), target) ? { ok: true as const } : { ok: false as const, error: 'That footage project no longer exists' }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('footage:get', (_e, id: string): FootageProject | null => d.store.read(String(id)))
  ipcMain.handle('footage:posters', (_e, id: string) => {
    try {
      return d.service.posters(String(id))
    } catch {
      return {}
    }
  })

  ipcMain.handle('footage:pickFolders', async () => {
    const win = d.window()
    const pick = await dialog.showOpenDialog(win!, { title: 'Choose the folders with your videos', properties: ['openDirectory', 'multiSelections'] })
    return pick.canceled ? [] : pick.filePaths
  })

  ipcMain.handle('footage:pickMusic', async () => {
    const win = d.window()
    const pick = await dialog.showOpenDialog(win!, { title: 'Choose a music track', properties: ['openFile'], filters: [AUDIO_FILTER] })
    return pick.canceled ? null : pick.filePaths[0]
  })

  ipcMain.handle('footage:create', (_e, name: string, folders: string[]) => {
    try {
      const dirs = directories(folders)
      if (!dirs.length) return { ok: false, error: 'Choose at least one folder that exists.' }
      return { ok: true, project: d.store.create(String(name || 'My footage'), dirs) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:addFolders', (_e, id: string, folders: string[]) => {
    try {
      const dirs = directories(folders)
      if (!dirs.length) return { ok: false, error: 'Choose a folder that exists.' }
      return { ok: true, project: d.store.update(String(id), (p) => { p.folders = dedupe([...p.folders, ...dirs]) }) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:removeFolder', (_e, id: string, folder: string) => {
    try {
      const target = resolve(String(folder)).toLowerCase()
      // forget the folder and its clips; the files themselves are never touched
      return {
        ok: true,
        project: d.store.update(String(id), (p) => {
          p.folders = p.folders.filter((f) => resolve(f).toLowerCase() !== target)
          p.clips = p.clips.filter((c) => resolve(c.folder).toLowerCase() !== target)
        })
      }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:rename', (_e, id: string, name: string) => {
    try {
      return { ok: true, project: d.store.update(String(id), (p) => { p.name = String(name).trim().slice(0, 80) || p.name }) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:scan', (_e, id: string) => background(String(id), 'scan', () => d.service.scan(String(id))))
  ipcMain.handle('footage:understand', (_e, id: string) => background(String(id), 'understand', () => d.service.understand(String(id)), true))
  ipcMain.handle('footage:estimate', (_e, id: string) => {
    try {
      return d.service.estimate(String(id))
    } catch {
      return { shots: 0, clips: 0, speechMinutes: 0, usd: 0 }
    }
  })

  ipcMain.handle('footage:plan', async (_e, id: string, req: PlanRequest) => {
    try {
      if (!req || typeof req.prompt !== 'string' || !req.prompt.trim()) return { ok: false, error: 'Describe the video you want first.' }
      const result = await job(String(id), () => d.service.plan(String(id), { ...req, prompt: req.prompt.trim().slice(0, 4000) }), true)
      return { ok: true, result }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:tighten', async (_e, id: string, rawPlan: unknown) => {
    try {
      const parsed = EditPlan.safeParse(rawPlan)
      if (!parsed.success) return { ok: false, error: 'Those changes do not make a valid edit.' }
      const result = await job(String(id), () => d.service.tighten(String(id), parsed.data), true)
      return { ok: true, result }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:render', (_e, id: string, rawPlan: unknown, prompt: string) => {
    const parsed = EditPlan.safeParse(rawPlan)
    if (!parsed.success) return { ok: false, error: 'Those changes do not make a valid edit. Plan it again.' }
    const plan = parsed.data
    return background(String(id), 'render', async () => {
      const projectId = String(id)
      d.emit('footage:event', { kind: 'render', projectId, status: 'started' } satisfies FootageEvent)
      try {
        const edit = await d.service.render(projectId, plan, String(prompt ?? ''), (pct, phase) => d.emit('footage:event', { kind: 'render', projectId, status: 'progress', pct, phase } satisfies FootageEvent))
        d.emit('footage:event', { kind: 'render', projectId, status: 'done', edit } satisfies FootageEvent)
      } catch (err) {
        if (err instanceof FootageCancelled) d.emit('footage:event', { kind: 'render', projectId, status: 'cancelled' } satisfies FootageEvent)
        else d.emit('footage:event', { kind: 'render', projectId, status: 'failed', error: String((err as Error)?.message ?? err) } satisfies FootageEvent)
      }
    }, aiClipsIn(plan) > 0)
  })

  ipcMain.handle('footage:cancel', () => {
    d.service.cancel()
    // a pending question is answered "stop" so the agent ends cleanly instead of waiting forever
    if (agentCtl?.decide) {
      const resolve = agentCtl.decide
      agentCtl.decide = null
      resolve(null)
    }
    return true
  })

  // ---------------------------------------------------------------- the PARI agent

  /** the agent run's live channel: the pending decision's answer and the midway instructions queue */
  let agentCtl: { decide: ((answers: DecisionAnswer[] | null) => void) | null; instructions: string[] } | null = null

  ipcMain.handle(FOOTAGE_DECIDE_CHANNEL, (_e, raw: unknown) => {
    if (!agentCtl?.decide) return false
    const resolve = agentCtl.decide
    agentCtl.decide = null
    const answers =
      raw === null
        ? null
        : (Array.isArray(raw) ? raw : [])
            .filter((a): a is DecisionAnswer => !!a && typeof (a as DecisionAnswer).id === 'string' && typeof (a as DecisionAnswer).option === 'string')
            .map((a) => ({ id: a.id, option: a.option, auto: Boolean(a.auto) }))
    resolve(answers?.length ? answers : null)
    return true
  })

  ipcMain.handle('footage:instruct', (_e, text: string) => {
    const t = String(text ?? '').trim().slice(0, 1000)
    if (!t) return { ok: false, error: 'Type an instruction first.' }
    if (!agentCtl) return { ok: false, error: 'The agent is not running right now.' }
    agentCtl.instructions.push(t)
    return { ok: true, queued: agentCtl.instructions.length }
  })

  ipcMain.handle('footage:run', (_e, id: string, rawReq: unknown) => {
    const req = (rawReq ?? {}) as PlanRequest
    const prompt = typeof req.prompt === 'string' ? req.prompt.trim().slice(0, 4000) : ''
    if (!prompt) return { ok: false, error: 'Describe the video you want first.' }
    const projectId = String(id)
    agentCtl = { decide: null, instructions: [] }
    const ctl = {
      decide: (requests: DecisionRequest[]) => new Promise<DecisionAnswer[] | null>((resolve) => { agentCtl!.decide = resolve }),
      takeInstructions: () => {
        const queue = [...agentCtl!.instructions]
        agentCtl!.instructions.length = 0
        return queue
      }
    }
    return background(
      projectId,
      'render',
      async () => {
        try {
          await d.service.runAgent(projectId, { ...req, prompt }, ctl)
        } finally {
          if (agentCtl?.decide) {
            const resolve = agentCtl.decide
            agentCtl.decide = null
            resolve(null)
          }
          agentCtl = null
        }
      },
      true
    )
  })

  ipcMain.handle('footage:pariReport', (_e, id: string) => {
    try {
      return d.service.pariReport(String(id))
    } catch {
      return null
    }
  })

  ipcMain.handle('footage:setAgentMode', (_e, id: string, mode: unknown) => {
    try {
      return { ok: true, project: d.store.update(String(id), (p) => { p.agentMode = mode === 'autopilot' ? 'autopilot' : 'ask' }) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:pickReferences', async () => {
    const win = d.window()
    const pick = await dialog.showOpenDialog(win!, { title: 'Choose reference files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Notes and pictures', extensions: ['md', 'txt', 'jpg', 'jpeg', 'png'] }] })
    return pick.canceled ? [] : pick.filePaths
  })

  /** the person's standing brief, validated and stored; reference files are copied into the project so later edits still find them */
  ipcMain.handle('footage:setBrief', (_e, id: string, raw: unknown) => {
    try {
      const src = (raw ?? {}) as Partial<FootageBrief>
      const words = (xs: unknown): string[] =>
        (Array.isArray(xs) ? xs : [])
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 20)
      const brief: FootageBrief = { focus: words(src.focus), avoid: words(src.avoid), references: String(src.references ?? '').slice(0, 8000), referenceFiles: [] }
      const files = (Array.isArray(src.referenceFiles) ? src.referenceFiles : []).filter((x): x is string => typeof x === 'string').slice(0, 12)
      for (const f of files) {
        try {
          const refsDir = join(d.store.dir(String(id)), 'refs')
          const target = join(refsDir, basename(f))
          if (!existsSync(target)) {
            mkdirSync(refsDir, { recursive: true })
            copyFileSync(f, target)
          }
          const rel = `refs/${basename(f)}`
          if (!brief.referenceFiles.includes(rel)) brief.referenceFiles.push(rel)
        } catch {
          /* a file that could not be copied is simply left out of the brief */
        }
      }
      return { ok: true, project: d.store.update(String(id), (p) => { p.brief = brief }) }
    } catch (err) {
      return fail(err)
    }
  })

  ipcMain.handle('footage:removeEdit', async (_e, id: string, editId: string, removeCopy?: unknown) => {
    try {
      const release = d.claimCopies?.('footage', `${String(id)}/${String(editId)}`)
      d.store.removeEdit(String(id), String(editId))
      await release?.(removeCopy !== false)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('footage:delete', (_e, id: string) => {
    if (d.isBusy()) return { ok: false, error: 'A job is running: stop it first.' }
    try {
      return { ok: d.store.delete(String(id)) }
    } catch (err) {
      return fail(err)
    }
  })

  /** only files inside the footage store (rendered edits) can be opened from the renderer */
  const inStore = (file: unknown): string | null => {
    if (typeof file !== 'string') return null
    const p = resolve(file)
    return p.startsWith(resolve(d.store.rootDir) + sep) && existsSync(p) ? p : null
  }
  ipcMain.handle('footage:play', (_e, file: string) => {
    const p = inStore(file)
    if (!p) return false
    void shell.openPath(p)
    return true
  })
  ipcMain.handle('footage:reveal', (_e, file: string) => {
    const p = inStore(file)
    if (!p) return false
    shell.showItemInFolder(p)
    return true
  })
}
