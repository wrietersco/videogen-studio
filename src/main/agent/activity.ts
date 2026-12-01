/**
 * Lets the window show "An AI agent is using the app" and gives the person a Stop button.
 *
 * Wiring (done by the MCP server, not here):
 *   1. once at startup:            registerAgentActivityIpc()
 *   2. when the server is created: setAgentStopHandler(fn)  - fn disconnects every client and switches agent control off
 *   3. on every tool call:         markAgentActive(win)   (uiTools already does this for its own tools)
 */
import { ipcMain, type BrowserWindow } from 'electron'

let stopHandler: (() => void | Promise<void>) | null = null
let lastPulse = 0

export function setAgentStopHandler(fn: (() => void | Promise<void>) | null): void {
  stopHandler = fn
}

/** the renderer's Stop button calls this; it runs the handler the server registered */
export function registerAgentActivityIpc(): void {
  ipcMain.handle('agent:stop', async () => {
    if (!stopHandler) return false
    await stopHandler()
    return true
  })
}

/** tell the window an agent just acted (the banner stays up for ~10 s after the last one) */
export function markAgentActive(win: BrowserWindow | null | undefined): void {
  if (!win || win.isDestroyed()) return
  const now = Date.now()
  if (now - lastPulse < 1000) return
  lastPulse = now
  win.webContents.executeJavaScript('window.__agentBridge && window.__agentBridge.pulse()').catch(() => undefined)
}
