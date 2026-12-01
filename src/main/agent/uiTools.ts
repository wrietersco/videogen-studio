/**
 * Layer 2 of agent control: the live screen. These tools drive the real window the person is looking at
 * (renderer half: src/renderer/src/agentBridge.ts).
 */
import { z } from 'zod'
import { statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { AgentContext, AgentTool } from './types'
import { markAgentActive } from './activity'
import { AGENT_TABS } from '../../shared/agentTabs'

/** what screenshot() returns; the MCP server turns it into an image content block */
export interface AgentImageResult {
  type: 'image'
  mimeType: 'image/png'
  /** base64, no data: prefix */
  data: string
  width: number
  height: number
}

export function isImageResult(r: unknown): r is AgentImageResult {
  return !!r && typeof r === 'object' && (r as AgentImageResult).type === 'image' && typeof (r as AgentImageResult).data === 'string'
}

const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.pdf': 'application/pdf', '.json': 'application/json', '.txt': 'text/plain'
}

export function mimeFor(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

async function bridge(ctx: AgentContext, fn: string, ...args: unknown[]): Promise<any> {
  const win = ctx.window()
  if (!win || win.isDestroyed()) throw new Error('the app window is not open')
  markAgentActive(win)
  const call = `(window.__agentBridge ? window.__agentBridge.${fn}(...${JSON.stringify(args)}) : { ok: false, error: 'the screen is not ready yet; try again in a second' })`
  // a native "Are you sure?" dialog freezes the page until the person answers; don't hang the agent forever
  let timer: ReturnType<typeof setTimeout> | undefined
  const r = await Promise.race([
    win.webContents.executeJavaScript(call),
    new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('the screen did not answer in 60 s: the app may be showing a question to the person (an Are-you-sure dialog). Wait for them to answer, then call get_screen.')), 60_000)
    })
  ]).finally(() => clearTimeout(timer))
  if (r && typeof r === 'object' && r.ok === false) throw new Error(String(r.error ?? 'that did not work'))
  return r
}

const tabNames = AGENT_TABS.map((t) => t.name).join(', ')

export function uiTools(): AgentTool[] {
  return [
    {
      name: 'get_screen',
      description:
        'Look at the app window the person is looking at. Returns the current tab, its headings, any messages/errors, other visible text, and every visible control with a stable id (e.g. "studio.prompt"), role, label, value and whether it is enabled (with the reason if not). Call this before click/set_field, and again after the screen changes. Controls marked offscreen need a scroll first.',
      input: z.object({}),
      safety: 'open',
      run: (_a, ctx) => bridge(ctx, 'getScreen')
    },
    {
      name: 'click',
      description:
        'Click a control by its id from get_screen (buttons, links, tabs, cards). Returns what changed on screen. Fails with the on-screen reason if the control is disabled. Sign-in, password, payment and window controls are left to the person.',
      input: z.object({ id: z.string().describe('control id from get_screen') }),
      safety: 'open',
      run: (a, ctx) => bridge(ctx, 'click', a.id)
    },
    {
      name: 'set_field',
      description:
        'Set a form control by id: text boxes, text areas, numbers, sliders (a number), dropdowns (option text or value), checkboxes and switches (true/false), radio buttons (true), editable text. Updates the app exactly as typing would. Returns the value before/after and what changed. Passwords and API keys are never typed by an agent.',
      input: z.object({ id: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) }),
      safety: 'open',
      run: (a, ctx) => bridge(ctx, 'setField', a.id, a.value)
    },
    {
      name: 'open_tab',
      description: `Switch the app to a tab. Names: ${tabNames}.`,
      input: z.object({ name: z.string().describe(`one of: ${tabNames}`) }),
      safety: 'open',
      run: (a, ctx) => bridge(ctx, 'openTab', a.name)
    },
    {
      name: 'scroll',
      description:
        'Scroll the screen. target is "page" (the main area) or a control id; direction is up, down, top, bottom, left, right, or into_view (brings the control with that id to the middle of the screen). Returns how far it moved and whether it hit the end.',
      input: z.object({
        target: z.string().default('page'),
        direction: z.enum(['up', 'down', 'top', 'bottom', 'left', 'right', 'into_view'])
      }),
      safety: 'open',
      run: (a, ctx) => bridge(ctx, 'scroll', a.target ?? 'page', a.direction)
    },
    {
      name: 'screenshot',
      description: 'A picture (PNG) of the app window as the person sees it. Use it when get_screen text is not enough, e.g. to judge a preview or layout.',
      input: z.object({}),
      safety: 'open',
      run: async (_a, ctx): Promise<AgentImageResult> => {
        const win = ctx.window()
        if (!win || win.isDestroyed()) throw new Error('the app window is not open')
        markAgentActive(win)
        let img = await win.webContents.capturePage()
        if (img.isEmpty()) throw new Error('the window cannot be captured right now (is it minimised?). Ask the person to restore it.')
        const size = img.getSize()
        if (size.width > 1280) img = img.resize({ width: 1280 })
        const out = img.getSize()
        return { type: 'image', mimeType: 'image/png', data: img.toPNG().toString('base64'), width: out.width, height: out.height }
      }
    },
    {
      name: 'drop_files',
      description:
        'Drop files from this computer onto a drop zone shown in get_screen (role "dropzone", e.g. the Library upload area, brand logo, reference images, video to learn from). Paths must be absolute and exist. Returns what changed on screen.',
      input: z.object({ target_id: z.string().describe('id of a dropzone from get_screen'), paths: z.array(z.string()).min(1).max(50) }),
      safety: 'open',
      run: async (a, ctx) => {
        const files = (a.paths as string[]).map((p) => {
          let st
          try {
            st = statSync(p)
          } catch {
            throw new Error(`file not found: ${p}`)
          }
          if (!st.isFile()) throw new Error(`not a file: ${p}`)
          return { path: p, name: basename(p), type: mimeFor(p) }
        })
        return bridge(ctx, 'dropFiles', a.target_id, files)
      }
    }
  ]
}
