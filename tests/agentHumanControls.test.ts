import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { collectControls, humanOnly, setField } from '../src/renderer/src/agentCore'

describe('AI-agent settings cannot be driven by screen tools', () => {
  it('the AI agents panel is marked data-agent-human', () => {
    const src = readFileSync('src/renderer/src/components/AgentAccess.tsx', 'utf8')
    expect(src).toMatch(/return \(\s*<div data-agent-human>/)
  })

  it('click targets and fields inside data-agent-human are disabled and set_field refuses them', () => {
    const { document } = parseHTML('<html><body><div data-agent-human><input type="checkbox" id="sw"><input id="port" value="47821"><button id="b">New token…</button></div><button id="ok">Fine</button></body></html>')
    expect(humanOnly(document.getElementById('sw')!)).toBe(true)
    expect(humanOnly(document.getElementById('b')!)).toBe(true)
    expect(humanOnly(document.getElementById('ok')!)).toBe(false)
    expect(setField(document.getElementById('sw')!, true).ok).toBe(false)
    expect(setField(document.getElementById('port')!, '1234').ok).toBe(false)
    const controls = collectControls(document, 'settings', { isVisible: () => true })
    const human = controls.filter((c) => c.el.closest('[data-agent-human]'))
    expect(human.length).toBeGreaterThan(0)
    for (const c of human) expect(c.enabled).toBe(false)
  })
})
