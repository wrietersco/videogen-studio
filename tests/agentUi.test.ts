import { describe, it, expect } from 'vitest'
// linkedom is already installed (a dependency of HyperFrames); it gives a DOM without a browser
import { parseHTML } from 'linkedom'
import { buildScreen, cleanLabel, collectControls, compactScreen, diffScreens, setField, slug, uniqueIds, type ScreenEnv } from '../src/renderer/src/agentCore'
import { AGENT_TABS, resolveAgentTab } from '../src/shared/agentTabs'
import { mimeFor, isImageResult, uiTools } from '../src/main/agent/uiTools'

const env: ScreenEnv = { isVisible: (el) => !(el as HTMLElement).hasAttribute('hidden') && !el.closest('[hidden]') }

const PAGE = (extra = '') => `
  <body>
    <nav><button data-agent="nav.studio">✨ Create</button><button>🎬 Edit footage</button></nav>
    <main>
      <h1>Make a video</h1>
      <textarea placeholder="e.g. A fun 30-second video"></textarea>
      <label>Quality <select><option value="draft">Draft</option><option value="best">Best quality</option></select></label>
      <label><input type="checkbox" checked> Add music</label>
      <label for="vol">Volume</label><input id="vol" type="range" min="0" max="10" value="5">
      <input type="password" value="hunter2" placeholder="Password">
      <button disabled title="Type your idea first">🎬 Make my video</button>
      <button>Save</button><button>Save</button>
      <div data-agent-human><button>Sign out</button></div>
      <p role="alert">Something failed: no key</p>
      ${extra}
    </main>
  </body>`

function load(html: string) {
  const { document } = parseHTML(html)
  return document
}

describe('ids', () => {
  it('slugs and de-duplicates', () => {
    expect(slug('✨ Make my video!')).toBe('make-my-video')
    expect(cleanLabel('  ✨  Create ')).toBe('Create')
    expect(uniqueIds(['a', 'b', 'a', 'a'])).toEqual(['a', 'b', 'a-2', 'a-3'])
  })

  it('are readable and come from labels, placeholders and data-agent', () => {
    const ids = collectControls(load(PAGE()), 'studio', env).map((c) => c.id)
    expect(ids).toContain('nav.studio')
    expect(ids).toContain('nav.edit-footage')
    expect(ids).toContain('studio.e-g-a-fun-30-second-video')
    expect(ids).toContain('studio.quality')
    expect(ids).toContain('studio.add-music')
    expect(ids).toContain('studio.volume')
    expect(ids).toContain('studio.save')
    expect(ids).toContain('studio.save-2')
  })

  it('stay the same when the page is rebuilt or other things appear after them', () => {
    const a = collectControls(load(PAGE()), 'studio', env).map((c) => c.id)
    const b = collectControls(load(PAGE('<button>Extra</button><input placeholder="more">')), 'studio', env).map((c) => c.id)
    for (const id of a) expect(b).toContain(id)
  })

  it('skips hidden elements', () => {
    const ids = collectControls(load(PAGE('<button hidden>Ghost</button>')), 'studio', env).map((c) => c.id)
    expect(ids).not.toContain('studio.ghost')
  })

  it('reads state, reasons and options; masks passwords; marks human-only', () => {
    const doc = load(PAGE())
    ;(doc.querySelector('input[type=checkbox]') as HTMLInputElement).checked = true // linkedom does not read the attribute
    const cs = collectControls(doc, 'studio', env)
    const by = (id: string) => cs.find((c) => c.id === id)!
    expect(by('studio.make-my-video')).toMatchObject({ enabled: false, why: 'Type your idea first' })
    expect(by('studio.add-music').checked).toBe(true)
    expect(by('studio.quality').options).toEqual(['Draft', 'Best quality'])
    expect(by('studio.password').value).toBe('••••')
    expect(by('studio.sign-out')).toMatchObject({ enabled: false })
    const { screen } = buildScreen(load(PAGE()), 'studio', 'Create', env)
    expect(screen.headings).toEqual(['Make a video'])
    expect(screen.messages).toContain('Something failed: no key')
    expect(JSON.stringify(compactScreen(screen))).not.toContain('hunter2')
  })
})

describe('set_field', () => {
  /** an input that behaves like one React controls: a tracker on the instance that only the prototype setter bypasses */
  function reactLike(el: Element) {
    const log = { tracked: 0, input: 0, change: 0 }
    const proto = Object.getPrototypeOf(el)
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')!
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: () => desc.get!.call(el),
      set: (x: string) => {
        log.tracked++
        desc.set!.call(el, x)
      }
    })
    el.addEventListener('input', () => {
      log.input++
    })
    el.addEventListener('change', () => {
      log.change++
    })
    return log
  }

  it('writes through the native setter (not the tracker) and fires input + change', () => {
    const doc = load(PAGE())
    const ta = doc.querySelector('textarea')!
    const log = reactLike(ta)
    const r = setField(ta, 'a video about cats')
    expect(r.ok).toBe(true)
    expect((ta as HTMLTextAreaElement).value).toBe('a video about cats')
    expect(log).toEqual({ tracked: 0, input: 1, change: 1 })
    expect(r.after).toBe('a video about cats')
  })

  it('handles numbers on ranges and refuses non-numbers', () => {
    const doc = load(PAGE())
    const range = doc.querySelector('#vol')!
    expect(setField(range, 8)).toMatchObject({ ok: true, after: '8' })
    expect(setField(range, 'loud')).toMatchObject({ ok: false })
  })

  it('picks select options by label or value and lists options on a miss', () => {
    const doc = load(PAGE())
    const sel = doc.querySelector('select')!
    expect(setField(sel, 'best quality')).toMatchObject({ ok: true, after: 'Best quality' })
    const bad = setField(sel, 'ultra')
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('Draft | Best quality')
  })

  it('clicks a checkbox only when it must change', () => {
    const doc = load(PAGE())
    const box = doc.querySelector('input[type=checkbox]') as HTMLInputElement
    box.checked = true
    let clicks = 0
    box.click = () => {
      clicks++
      box.checked = !box.checked
    }
    expect(setField(box, true)).toMatchObject({ ok: true, after: true })
    expect(clicks).toBe(0)
    expect(setField(box, false)).toMatchObject({ ok: true, after: false })
    expect(clicks).toBe(1)
  })

  it('refuses passwords, human-only fields and disabled ones', () => {
    const doc = load(PAGE('<div data-agent-human><input placeholder="key"></div><input disabled title="why not" placeholder="off">'))
    expect(setField(doc.querySelector('input[type=password]')!, 'x').ok).toBe(false)
    expect(setField(doc.querySelector('[data-agent-human] input')!, 'x').ok).toBe(false)
    expect(setField(doc.querySelector('input[disabled]')!, 'x').error).toContain('why not')
  })
})

describe('diff and tabs', () => {
  it('reports appearance and message changes', () => {
    const a = buildScreen(load(PAGE()), 'studio', 'Create', env).screen
    const b = buildScreen(load(PAGE('<button>Stop</button><p>Working on it</p>')), 'studio', 'Create', env).screen
    const d = diffScreens(a, b)
    expect(d.some((l) => l.startsWith('appeared') && l.includes('studio.stop'))).toBe(true)
    expect(d).toContain('new text: Working on it')
    expect(diffScreens(a, a)).toEqual([])
  })

  it('resolves tab names an agent might use', () => {
    expect(resolveAgentTab('Create')).toBe('studio')
    expect(resolveAgentTab('edit footage')).toBe('footage')
    expect(resolveAgentTab('My videos')).toBe('library')
    expect(resolveAgentTab('Library')).toBe('assets')
    expect(resolveAgentTab('record-an-app')).toBe('apps')
    expect(resolveAgentTab('nope')).toBeNull()
    expect(AGENT_TABS).toHaveLength(8)
  })
})

describe('main-side tools', () => {
  it('exports the seven tools with unique names', () => {
    const names = uiTools().map((t) => t.name)
    expect(names).toEqual(['get_screen', 'click', 'set_field', 'open_tab', 'scroll', 'screenshot', 'drop_files'])
    expect(new Set(names).size).toBe(names.length)
  })
  it('knows mime types and image results', () => {
    expect(mimeFor('C:\\a\\Logo.PNG')).toBe('image/png')
    expect(mimeFor('x.unknown')).toBe('application/octet-stream')
    expect(isImageResult({ type: 'image', mimeType: 'image/png', data: 'abc' })).toBe(true)
    expect(isImageResult({ ok: true })).toBe(false)
  })
  it('drop_files rejects a missing file before touching the window', async () => {
    const t = uiTools().find((x) => x.name === 'drop_files')!
    await expect(t.run({ target_id: 'x', paths: ['Z:\\nope\\missing.png'] }, { window: () => null, confirm: async () => true })).rejects.toThrow('file not found')
  })
})
