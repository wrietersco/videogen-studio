import type { IpcMain, IpcMainInvokeEvent, BrowserWindow } from 'electron'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const handlers = new Map<string, Handler>()
let installed = false

/**
 * Record every `ipcMain.handle` channel and its handler. Must run before any
 * register*Ipc(). The renderer's behaviour is unchanged — the original
 * `handle` is still called with the same arguments.
 */
export function installRegistry(ipc: Pick<IpcMain, 'handle'>): void {
  if (installed) return
  installed = true
  const original = ipc.handle.bind(ipc)
  ipc.handle = ((channel: string, listener: Handler) => {
    handlers.set(channel, listener)
    return original(channel, listener as never)
  }) as IpcMain['handle']
}

export const registeredChannels = (): string[] => [...handlers.keys()]
export const hasChannel = (channel: string): boolean => handlers.has(channel)

/** call a channel's handler the way the renderer would, as the main window */
export async function invokeChannel(channel: string, args: unknown[], window: BrowserWindow | null): Promise<unknown> {
  const h = handlers.get(channel)
  if (!h) throw new Error(`The app has no handler for ${channel}`)
  const sender = window?.webContents
  const event = { sender, senderFrame: sender?.mainFrame ?? null, processId: sender?.getProcessId?.() ?? 0, frameId: 0 } as unknown as IpcMainInvokeEvent
  return h(event, ...args)
}
