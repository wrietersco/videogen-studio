/**
 * The renderer half of the AI-agent "live screen" tools. The main process calls these through
 * webContents.executeJavaScript('window.__agentBridge.<fn>(...)'). Reading and clicking happen on the
 * real screen the person is looking at, and every element an agent touches is briefly outlined.
 */
import { AGENT_TABS, resolveAgentTab } from '@shared/agentTabs'
import { rememberAgentFile } from './agentPaths'
import { buildScreen, compactScreen, diffScreens, humanOnly, isDisabled, disabledReason, roleOf, setField, type Screen, type ScreenEnv } from './agentCore'

interface TabApi {
  get(): string
  set(tab: string): void
}
let tabApi: TabApi | null = null

/** App.tsx tells the bridge how to read and change the current tab */
export function registerAgentTabs(api: TabApi | null): void {
  tabApi = api
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const env: ScreenEnv = {
  isVisible(el) {
    if (!el.getClientRects().length) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none'
  },
  inView(el) {
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
  }
}

function tabName(id: string): string {
  return AGENT_TABS.find((t) => t.id === id)?.name ?? (id === 'editor' ? 'My videos (scene editor)' : id)
}

function read(): { screen: Screen; elements: Map<string, Element> } {
  const tab = tabApi?.get() ?? 'studio'
  return buildScreen(document.body, tab, tabName(tab), env)
}

function pulse(): void {
  window.dispatchEvent(new CustomEvent('videogen:agent-active'))
}

function flash(el: Element): void {
  const h = el as HTMLElement
  if (!h.style) return
  const prev = [h.style.outline, h.style.outlineOffset]
  h.style.outline = '3px solid #7c3aed'
  h.style.outlineOffset = '2px'
  setTimeout(() => {
    h.style.outline = prev[0]
    h.style.outlineOffset = prev[1]
  }, 900)
}

type Fail = { ok: false; error: string }

function find(id: string): { el: Element } | Fail {
  const { screen, elements } = read()
  const el = elements.get(id)
  if (el) return { el }
  const tail = id.split('.').pop() || id
  const near = screen.controls
    .filter((c) => c.id.includes(tail))
    .slice(0, 6)
    .map((c) => c.id)
  return {
    ok: false,
    error: `no visible control with id "${id}" on the ${screen.tabName} tab${near.length ? `. Similar ids: ${near.join(', ')}` : ''}. Call get_screen for the current list.`
  }
}

async function settle(before: Screen, ms = 400): Promise<{ changed: string[]; messages: string[] }> {
  await sleep(ms)
  const after = read().screen
  return { changed: diffScreens(before, after), messages: after.messages.filter((m) => !before.messages.includes(m)).slice(0, 5) }
}

const api = {
  getScreen() {
    pulse()
    return compactScreen(read().screen)
  },

  async click(id: string) {
    pulse()
    const f = find(id)
    if ('ok' in f) return f
    const { el } = f
    const role = roleOf(el)
    if (humanOnly(el)) return { ok: false, error: `"${id}" is for the person to use themselves (sign-in, passwords, payments, window controls)` }
    if (isDisabled(el)) {
      const why = disabledReason(el)
      const msgs = read().screen.messages.slice(0, 5)
      return { ok: false, error: `${role} "${id}" is disabled${why ? `: ${why}` : ''}${msgs.length ? `. On screen: ${msgs.join(' / ')}` : ''}` }
    }
    if (role === 'dropzone') return { ok: false, error: `"${id}" is a drop zone; use drop_files` }
    const before = read().screen
    ;(el as HTMLElement).scrollIntoView?.({ block: 'nearest' })
    flash(el)
    ;(el as HTMLElement).click()
    return { ok: true, clicked: id, ...(await settle(before)) }
  },

  async setField(id: string, value: string | number | boolean) {
    pulse()
    const f = find(id)
    if ('ok' in f) return f
    const before = read().screen
    ;(f.el as HTMLElement).scrollIntoView?.({ block: 'nearest' })
    flash(f.el)
    let r = setField(f.el, value)
    if (!r.ok && r.pending) {
      // many switches save first and update a moment later: look again before calling it a failure
      await sleep(600)
      const again = find(id)
      if (!('ok' in again)) {
        const want = typeof value === 'string' ? !/^(false|0|no|off|)$/i.test(value.trim()) : !!value
        const now = (again.el as HTMLInputElement).checked
        if (now === want) r = { ok: true, before: r.before, after: now }
      }
    }
    if (!r.ok) return { ...r, id }
    return { ...r, id, ...(await settle(before, 250)) }
  },

  async openTab(name: string) {
    pulse()
    const id = resolveAgentTab(name)
    if (!id) return { ok: false, error: `unknown tab "${name}". Tabs: ${AGENT_TABS.map((t) => t.name).join(', ')}` }
    if (!tabApi) return { ok: false, error: 'the app is not ready yet' }
    const before = read().screen
    tabApi.set(id)
    await sleep(500)
    const after = read().screen
    return { ok: true, tab: after.tab, tabName: after.tabName, headings: after.headings.slice(0, 5), changed: diffScreens(before, after).slice(0, 6), controls: after.controls.length }
  },

  async scroll(target: string, direction: string) {
    pulse()
    const dir = direction.toLowerCase()
    let el: Element | null = null
    if (target && target !== 'page') {
      const f = find(target)
      if ('ok' in f) return f
      el = f.el
      if (dir === 'into_view' || dir === 'into-view') {
        ;(el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
        flash(el)
        return { ok: true, target, scrolled: 'into view' }
      }
    }
    const scrollable = (e: Element | null): HTMLElement | null => {
      for (let n = e as HTMLElement | null; n; n = n.parentElement) {
        const o = getComputedStyle(n).overflowY
        if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight + 4) return n
      }
      return null
    }
    let box: HTMLElement | null = el ? scrollable(el) : null
    if (!box) {
      // the page's main scrolling area: the biggest scrollable element on screen
      let best = 0
      for (const e of Array.from(document.querySelectorAll<HTMLElement>('*'))) {
        if (e.scrollHeight <= e.clientHeight + 4) continue
        const o = getComputedStyle(e).overflowY
        if (o !== 'auto' && o !== 'scroll') continue
        const area = e.clientWidth * e.clientHeight
        if (area > best) {
          best = area
          box = e
        }
      }
    }
    const scroller: HTMLElement = box ?? (document.scrollingElement as HTMLElement)
    const startY = scroller.scrollTop
    const startX = scroller.scrollLeft
    const page = Math.round(scroller.clientHeight * 0.8)
    if (dir === 'down') scroller.scrollBy({ top: page })
    else if (dir === 'up') scroller.scrollBy({ top: -page })
    else if (dir === 'top') scroller.scrollTo({ top: 0 })
    else if (dir === 'bottom') scroller.scrollTo({ top: scroller.scrollHeight })
    else if (dir === 'left') scroller.scrollBy({ left: -Math.round(scroller.clientWidth * 0.8) })
    else if (dir === 'right') scroller.scrollBy({ left: Math.round(scroller.clientWidth * 0.8) })
    else return { ok: false, error: 'direction must be up, down, top, bottom, left, right or into_view' }
    await sleep(250)
    return {
      ok: true,
      target: target || 'page',
      movedY: Math.round(scroller.scrollTop - startY),
      movedX: Math.round(scroller.scrollLeft - startX),
      atTop: scroller.scrollTop <= 0,
      atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2
    }
  },

  async dropFiles(targetId: string, files: Array<{ path: string; name: string; type: string }>) {
    pulse()
    const f = find(targetId)
    if ('ok' in f) return f
    const el = f.el
    if (roleOf(el) !== 'dropzone') {
      return { ok: false, error: `"${targetId}" is not a drop zone. Drop zones show role "dropzone" in get_screen.` }
    }
    const before = read().screen
    const dt = new DataTransfer()
    for (const p of files) {
      const file = new File([], p.name, { type: p.type })
      rememberAgentFile(file, p.path)
      dt.items.add(file)
    }
    flash(el)
    for (const type of ['dragenter', 'dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    }
    return { ok: true, dropped: files.map((x) => x.name), ...(await settle(before, 600)) }
  },

  pulse
}

export type AgentBridge = typeof api

declare global {
  interface Window {
    __agentBridge?: AgentBridge
  }
}

export function installAgentBridge(): void {
  window.__agentBridge = api
}
