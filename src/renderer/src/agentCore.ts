/**
 * The screen-reading and field-setting logic behind the AI-agent "live screen" tools.
 * Everything here takes the DOM (or a stand-in) as an argument and has no React or Electron imports, so it can be unit tested.
 */

export type ControlRole =
  | 'button' | 'link' | 'tab' | 'textbox' | 'textarea' | 'number' | 'select' | 'checkbox' | 'radio'
  | 'switch' | 'range' | 'editable' | 'file' | 'dropzone' | 'password'

export interface ControlInfo {
  id: string
  role: ControlRole
  label: string
  value?: string
  checked?: boolean
  enabled: boolean
  /** why it can't be used (the reason the screen shows, or that the person does it themselves) */
  why?: string
  options?: string[]
  offscreen?: boolean
}

export interface Screen {
  tab: string
  tabName: string
  headings: string[]
  messages: string[]
  text: string[]
  controls: ControlInfo[]
}

export interface ScreenEnv {
  /** is the element actually shown (not display:none, not zero-size)? */
  isVisible(el: Element): boolean
  /** is it inside the window right now? (absent = assume yes) */
  inView?(el: Element): boolean
}

const CONTROL_SELECTOR =
  'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="checkbox"], [role="switch"], [role="radio"], [contenteditable=""], [contenteditable="true"], [data-agent]'

export function slug(s: string, max = 36): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return out.length > max ? out.slice(0, max).replace(/-+$/, '') : out
}

/** a label without leading emoji/punctuation, whitespace collapsed, shortened */
export function cleanLabel(s: string, max = 70): string {
  const t = s.replace(/\s+/g, ' ').trim().replace(/^[^\p{L}\p{N}"'(]+/u, '').trim()
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t
}

/** gives every base id a unique, order-stable form: second "save" becomes "save-2" */
export function uniqueIds(bases: string[]): string[] {
  const seen = new Map<string, number>()
  return bases.map((b) => {
    const n = (seen.get(b) ?? 0) + 1
    seen.set(b, n)
    return n === 1 ? b : `${b}-${n}`
  })
}

const attr = (el: Element, n: string) => el.getAttribute(n)

export function roleOf(el: Element): ControlRole {
  const forced = attr(el, 'data-agent-role')
  if (forced) return forced as ControlRole
  if (attr(el, 'data-agent-drop') !== null) return 'dropzone'
  const tag = el.tagName.toLowerCase()
  const aria = attr(el, 'role')
  if (tag === 'select') return 'select'
  if (tag === 'textarea') return 'textarea'
  if (tag === 'input') {
    const t = (attr(el, 'type') || 'text').toLowerCase()
    if (t === 'checkbox') return 'checkbox'
    if (t === 'radio') return 'radio'
    if (t === 'range') return 'range'
    if (t === 'number') return 'number'
    if (t === 'file') return 'file'
    if (t === 'password') return 'password'
    if (t === 'button' || t === 'submit' || t === 'reset') return 'button'
    return 'textbox'
  }
  if (attr(el, 'contenteditable') !== null && attr(el, 'contenteditable') !== 'false') return 'editable'
  if (aria === 'tab') return 'tab'
  if (aria === 'checkbox') return 'checkbox'
  if (aria === 'switch') return 'switch'
  if (aria === 'radio') return 'radio'
  if (tag === 'a') return 'link'
  return 'button'
}

function textOf(el: Element): string {
  return (el.textContent || '').replace(/\s+/g, ' ').trim()
}

/** what a person would call this control */
export function labelOf(el: Element): string {
  const explicit = attr(el, 'data-agent-label') || attr(el, 'aria-label')
  if (explicit) return cleanLabel(explicit)
  const doc = el.ownerDocument
  const lb = attr(el, 'aria-labelledby')
  if (lb) {
    const t = lb.split(/\s+/).map((i) => doc.getElementById(i)?.textContent || '').join(' ')
    if (t.trim()) return cleanLabel(t)
  }
  const id = el.id
  if (id) {
    const l = doc.querySelector(`label[for="${id.replace(/"/g, '')}"]`)
    if (l && textOf(l)) return cleanLabel(textOf(l))
  }
  const tag = el.tagName.toLowerCase()
  const isField = tag === 'input' || tag === 'select' || tag === 'textarea'
  if (isField) {
    const wrap = el.closest('label')
    if (wrap) {
      const own = Array.from(wrap.childNodes)
        .filter((n) => n !== el && n.nodeType === 3)
        .map((n) => n.textContent || '')
        .join(' ')
      const t = own.trim() || textOf(wrap)
      if (t) return cleanLabel(t)
    }
    const ph = attr(el, 'placeholder')
    if (ph) return cleanLabel(ph)
    // the caption written just above or beside the field
    let n: Element | null = el
    for (let up = 0; n && up < 3; up++, n = n.parentElement) {
      let sib = n.previousElementSibling
      while (sib) {
        const t = textOf(sib)
        if (t && t.length <= 80 && !sib.querySelector('input,select,textarea,button')) return cleanLabel(t)
        if (sib.querySelector('input,select,textarea')) break
        sib = sib.previousElementSibling
      }
    }
    const title = attr(el, 'title')
    if (title) return cleanLabel(title)
    return attr(el, 'name') ? cleanLabel(attr(el, 'name')!) : ''
  }
  const own = textOf(el)
  if (own) return cleanLabel(own)
  const title = attr(el, 'title')
  if (title) return cleanLabel(title)
  const img = el.querySelector('img[alt]')
  if (img && attr(img, 'alt')) return cleanLabel(attr(img, 'alt')!)
  return ''
}

export function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || attr(el, 'disabled') !== null || attr(el, 'aria-disabled') === 'true'
}

/** the reason a person could read on screen for why a control is off */
export function disabledReason(el: Element): string | undefined {
  const why = attr(el, 'data-agent-why') || attr(el, 'title')
  if (why) return why.replace(/\s+/g, ' ').trim()
  const d = attr(el, 'aria-describedby')
  if (d) {
    const t = el.ownerDocument.getElementById(d)?.textContent?.trim()
    if (t) return t
  }
  return undefined
}

export function humanOnly(el: Element): boolean {
  return !!el.closest('[data-agent-human]')
}

export function readValue(el: Element, role: ControlRole): { value?: string; checked?: boolean } {
  if (role === 'password') return { value: (el as HTMLInputElement).value ? '••••' : '' }
  if (role === 'checkbox' || role === 'radio' || role === 'switch') {
    const c = (el as HTMLInputElement).type ? !!(el as HTMLInputElement).checked : attr(el, 'aria-checked') === 'true'
    return { checked: c }
  }
  if (role === 'select') {
    const s = el as HTMLSelectElement
    const opt = Array.from(s.options || []).find((o) => o.selected) ?? s.options?.[s.selectedIndex]
    return { value: opt ? (opt.textContent || '').trim() || opt.value : s.value }
  }
  if (role === 'editable') return { value: (el.textContent || '').slice(0, 400) }
  if (role === 'textbox' || role === 'textarea' || role === 'number' || role === 'range') {
    const v = (el as HTMLInputElement).value ?? ''
    return { value: v.length > 400 ? v.slice(0, 400) + '…' : v }
  }
  if (role === 'tab') return attr(el, 'aria-selected') === 'true' ? { checked: true } : {}
  return {}
}

export function selectOptions(el: Element): string[] {
  const s = el as HTMLSelectElement
  return Array.from(s.options || []).map((o) => (o.textContent || '').trim() || o.value).slice(0, 40)
}

/** every visible control with a stable, readable id */
export function collectControls(root: ParentNode, tab: string, env: ScreenEnv): Array<ControlInfo & { el: Element }> {
  const found: Array<{ el: Element; role: ControlRole }> = []
  for (const el of Array.from(root.querySelectorAll(CONTROL_SELECTOR))) {
    const tag = el.tagName.toLowerCase()
    if (tag === 'input' && (attr(el, 'type') || '').toLowerCase() === 'hidden') continue
    if (tag === 'option') continue
    if (!env.isVisible(el)) {
      // a styled checkbox/radio is often an invisible input inside a visible <label>
      const t = (attr(el, 'type') || '').toLowerCase()
      if (!(tag === 'input' && (t === 'checkbox' || t === 'radio') && el.closest('label') && env.isVisible(el.closest('label')!))) continue
    }
    if (attr(el, 'data-agent') === null && !attr(el, 'role') && tag === 'a' && !attr(el, 'href')) continue
    found.push({ el, role: roleOf(el) })
  }
  const bases = found.map(({ el, role }) => {
    const given = attr(el, 'data-agent')
    if (given) return given
    const zone = el.closest('nav, aside') ? 'nav' : tab
    return `${zone}.${slug(labelOf(el)) || role}`
  })
  const ids = uniqueIds(bases)
  return found.map(({ el, role }, i) => {
    const human = humanOnly(el)
    const off = isDisabled(el)
    const c: ControlInfo & { el: Element } = {
      id: ids[i],
      role,
      label: labelOf(el),
      enabled: !off && !human,
      el
    }
    const v = readValue(el, role)
    if (v.value !== undefined) c.value = v.value
    if (v.checked !== undefined) c.checked = v.checked
    if (human) c.why = 'the person does this themselves (sign-in, passwords, payments, window controls)'
    else if (off) c.why = disabledReason(el)
    if (role === 'select') c.options = selectOptions(el)
    if (env.inView && !env.inView(el)) c.offscreen = true
    return c
  })
}

const MESSAGE_RE = /\b(error|failed|couldn.t|can.t|cannot|invalid|unable|not enough|missing|denied|wrong|problem)\b/i

/** headings, messages (alerts/errors) and the other visible text, none of it inside a control */
export function collectText(root: ParentNode, env: ScreenEnv): { headings: string[]; messages: string[]; text: string[] } {
  const headings: string[] = []
  const messages: string[] = []
  const text: string[] = []
  const seen = new Set<string>()
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase()
    if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'option' || tag === 'noscript') continue
    if (el.closest('button, a[href], select, textarea, [role="button"], [role="tab"], label, [data-agent-human]')) continue
    const own = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent || '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (own.length < 2) continue
    if (!env.isVisible(el)) continue
    const t = own.length > 220 ? own.slice(0, 219) + '…' : own
    if (seen.has(t)) continue
    seen.add(t)
    const role = attr(el, 'role')
    const cls = attr(el, 'class') || ''
    if (/^h[1-4]$/.test(tag)) headings.push(t)
    else if (role === 'alert' || role === 'status' || /error|danger|warn/i.test(cls) || MESSAGE_RE.test(t)) messages.push(t)
    else text.push(t)
  }
  return { headings: headings.slice(0, 20), messages: messages.slice(0, 15), text: text.slice(0, 60) }
}

export function buildScreen(root: ParentNode, tab: string, tabName: string, env: ScreenEnv): { screen: Screen; elements: Map<string, Element> } {
  const controls = collectControls(root, tab, env)
  const elements = new Map<string, Element>()
  for (const c of controls) elements.set(c.id, c.el)
  const t = collectText(root, env)
  return {
    screen: { tab, tabName, ...t, controls: controls.map(({ el: _el, ...c }) => c) },
    elements
  }
}

/** drop the defaults so an agent reads less */
export function compactScreen(s: Screen): unknown {
  return {
    tab: s.tab,
    tabName: s.tabName,
    headings: s.headings,
    messages: s.messages,
    text: s.text,
    controls: s.controls.map((c) => {
      const o: Record<string, unknown> = { id: c.id, role: c.role, label: c.label }
      if (c.value !== undefined && c.value !== '') o.value = c.value
      if (c.checked !== undefined) o.checked = c.checked
      if (!c.enabled) o.enabled = false
      if (c.why) o.why = c.why
      if (c.options) o.options = c.options
      if (c.offscreen) o.offscreen = true
      return o
    })
  }
}

/** a short list of what differs between two looks at the screen */
export function diffScreens(a: Screen, b: Screen): string[] {
  const out: string[] = []
  if (a.tab !== b.tab) out.push(`tab changed: ${a.tabName} → ${b.tabName}`)
  const am = new Map(a.controls.map((c) => [c.id, c]))
  const bm = new Map(b.controls.map((c) => [c.id, c]))
  const added = b.controls.filter((c) => !am.has(c.id))
  const removed = a.controls.filter((c) => !bm.has(c.id))
  for (const c of b.controls) {
    const o = am.get(c.id)
    if (!o) continue
    if (o.value !== c.value) out.push(`${c.id} value: ${JSON.stringify(o.value ?? '')} → ${JSON.stringify(c.value ?? '')}`)
    if (o.checked !== c.checked) out.push(`${c.id} checked: ${o.checked} → ${c.checked}`)
    if (o.enabled !== c.enabled) out.push(`${c.id} is now ${c.enabled ? 'enabled' : 'disabled' + (c.why ? ` (${c.why})` : '')}`)
  }
  if (added.length) out.push(`appeared (${added.length}): ${added.slice(0, 12).map((c) => c.id).join(', ')}${added.length > 12 ? ', …' : ''}`)
  if (removed.length) out.push(`gone (${removed.length}): ${removed.slice(0, 12).map((c) => c.id).join(', ')}${removed.length > 12 ? ', …' : ''}`)
  const at = new Set([...a.messages, ...a.headings, ...a.text])
  const bt = new Set([...b.messages, ...b.headings, ...b.text])
  const newText = [...b.messages, ...b.headings, ...b.text].filter((t) => !at.has(t))
  const goneText = [...a.messages, ...a.headings, ...a.text].filter((t) => !bt.has(t))
  for (const t of newText.slice(0, 8)) out.push(`new text: ${t}`)
  if (newText.length > 8) out.push(`… and ${newText.length - 8} more new lines`)
  if (goneText.length) out.push(`${goneText.length} line(s) of text went away`)
  return out.slice(0, 40)
}

// ---------- setting values ----------

export interface SetResult {
  ok: boolean
  error?: string
  before?: string | boolean
  after?: string | boolean
  note?: string
  /** the click was sent but the screen had not updated yet; the caller should look again */
  pending?: boolean
}

/** writes through the element's native prototype setter so React's value tracker notices, then fires input + change */
export function setNativeValue(el: Element, value: string): void {
  const proto = Object.getPrototypeOf(el)
  const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value')
  const win = (el.ownerDocument.defaultView ?? globalThis) as unknown as { Event: typeof Event }
  if (desc?.set) desc.set.call(el, value)
  else if (el.tagName.toLowerCase() === 'select') for (const o of Array.from((el as HTMLSelectElement).options)) o.selected = o.value === value
  else (el as HTMLInputElement).value = value
  el.dispatchEvent(new win.Event('input', { bubbles: true }))
  el.dispatchEvent(new win.Event('change', { bubbles: true }))
}

function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function setField(el: Element, rawValue: string | number | boolean): SetResult {
  const role = roleOf(el)
  if (humanOnly(el) || role === 'password') {
    return { ok: false, error: 'this field is for the person to fill in themselves (passwords, sign-in and payment details are never typed by an agent)' }
  }
  if (isDisabled(el)) {
    const why = disabledReason(el)
    return { ok: false, error: `field is disabled${why ? `: ${why}` : ''}` }
  }
  const cur = readValue(el, role)
  const before = cur.checked ?? cur.value ?? ''
  if (role === 'checkbox' || role === 'switch' || role === 'radio') {
    const want = typeof rawValue === 'string' ? !/^(false|0|no|off|)$/i.test(rawValue.trim()) : !!rawValue
    if (role === 'radio' && !want) return { ok: false, error: 'a radio button cannot be switched off; pick another option in the group instead' }
    if (!!cur.checked !== want) (el as HTMLElement).click()
    const after = readValue(el, role).checked
    return after === want ? { ok: true, before, after } : { ok: false, pending: true, before, after, error: 'the click did not change it (the screen may have refused)' }
  }
  if (role === 'select') {
    const s = el as HTMLSelectElement
    const want = norm(String(rawValue))
    const opts = Array.from(s.options)
    const hit =
      opts.find((o) => norm(o.value) === want) ||
      opts.find((o) => norm(o.textContent || '') === want) ||
      opts.find((o) => norm(o.textContent || '').includes(want) && want.length > 1)
    if (!hit) return { ok: false, error: `no option "${rawValue}". Options: ${selectOptions(el).join(' | ')}`, before }
    if (hit.disabled) return { ok: false, error: `option "${(hit.textContent || '').trim()}" is disabled`, before }
    setNativeValue(el, hit.value)
    const after = readValue(el, role).value ?? ''
    return { ok: true, before, after }
  }
  if (role === 'file') return { ok: false, error: 'file inputs cannot be typed into; use drop_files on a drop zone, or the tool for that feature that takes a path' }
  if (role === 'editable') {
    const html = el as HTMLElement
    html.focus?.()
    const doc = el.ownerDocument
    const sel = doc.defaultView?.getSelection?.()
    if (sel && doc.createRange) {
      const r = doc.createRange()
      r.selectNodeContents(el)
      sel.removeAllRanges()
      sel.addRange(r)
    }
    const typed = typeof doc.execCommand === 'function' ? doc.execCommand('insertText', false, String(rawValue)) : false
    if (!typed) {
      el.textContent = String(rawValue)
      el.dispatchEvent(new ((doc.defaultView ?? globalThis) as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
    }
    return { ok: true, before, after: readValue(el, role).value ?? '' }
  }
  if (role === 'textbox' || role === 'textarea' || role === 'number' || role === 'range') {
    const v = String(rawValue)
    if ((role === 'number' || role === 'range') && v !== '' && Number.isNaN(Number(v))) return { ok: false, error: `"${v}" is not a number`, before }
    ;(el as HTMLElement).focus?.()
    setNativeValue(el, v)
    const after = readValue(el, role).value ?? ''
    const note = after !== v ? `the field kept "${after}" instead (limits or formatting on the screen)` : undefined
    return { ok: true, before, after, note }
  }
  return { ok: false, error: `a ${role} is not a field; use click` }
}
