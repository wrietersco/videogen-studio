import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MediaRouter } from '../src/main/media/router'
import { AssetLibrary } from '../src/main/assets/library'
import { DEFAULT_SETTINGS, type Settings } from '../src/main/settings'
import { MockProvider } from '../src/main/providers/mock'
import { ALL_ROLES, PROVIDER_CAPABILITIES } from '../src/shared/providerRoles'
import { DEEPSEEK_TEXT_ONLY, roleModel } from '../src/shared/roleModels'
import { DeepseekProvider } from '../src/main/providers/deepseek'

// the shape of a real install: engine picks that differ from every role default
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  provider: 'deepseek',
  models: { openai: 'gpt-6.1-terra', 'openai-image': 'gpt-image-2.5-flare', deepseek: 'deepseek-v4-pro', gemini: 'gemini-4-neon' },
  roles: { deepseek: ['image-process', 'code', 'text'], openai: ['video-process'], gemini: ['image-gen', 'video-gen', 'audio-gen'] },
  roleMode: 'exclusive',
  media: { image: 'gemini:gemini-nano-banana-2.1', voice: 'gemini:gemini-3.8-flash-tts', music: 'none', video: 'gemini:gemini-omni-1.2-flash' }
}

function router(s: Settings) {
  const lib = new AssetLibrary(join(mkdtempSync(join(tmpdir(), 'vg-rolemodels-')), 'library'), null)
  const gem = new MockProvider() as unknown as { id: string; label: string; tts: () => Promise<never>; generateImage: () => Promise<Buffer> }
  gem.id = 'gemini'
  gem.tts = async () => { throw new Error('unused') }
  gem.generateImage = async () => Buffer.alloc(0)
  return new MediaRouter({ library: lib, settings: () => s, key: () => 'k', provider: () => gem as never, autoImageProvider: () => null })
}

describe('Who-does-what table equals what runs', () => {
  it('names the engine-picked models, not the defaults', () => {
    const r = router(settings) as unknown as { speech(): { model: string }; clipModel(): string; painter(): { model?: string } | null }
    expect(roleModel('gemini', 'audio-gen', settings).model).toBe(r.speech().model)
    expect(roleModel('gemini', 'video-gen', settings).model).toBe(r.clipModel())
    expect(roleModel('gemini', 'image-gen', settings).model).toBe(r.painter()?.model)
    expect(r.speech().model).toBe('gemini-3.8-flash-tts')
    expect(r.clipModel()).toBe('gemini-omni-1.2-flash')
    expect(r.painter()?.model).toBe('gemini-nano-banana-2.1')
  })

  it('falls back to the provider default when the engine pick is another provider or auto', () => {
    const s: Settings = { ...settings, media: { ...settings.media, image: 'openai:gpt-image-2', voice: 'auto', video: 'stock' } }
    expect(roleModel('gemini', 'image-gen', s).model).toBe('gemini-3.1-flash-image')
    expect(roleModel('openai', 'image-gen', s).model).toBe('gpt-image-2')
    expect(roleModel('gemini', 'audio-gen', s).model).toBe('gemini-2.5-flash-preview-tts')
    expect(roleModel('gemini', 'video-gen', s).model).toBe('gemini-omni-1.1-flash')
    expect((router(s) as unknown as { clipModel(): string }).clipModel()).toBe('gemini-omni-1.1-flash')
    const sp = (router({ ...s, media: { ...s.media, voice: 'gemini' } }) as unknown as { speech(): { model: string } }).speech()
    expect(sp.model).toBe(roleModel('gemini', 'audio-gen', s).model)
  })

  it('says when the engine pick below sends a job to another provider', () => {
    const s: Settings = { ...settings, media: { ...settings.media, image: 'openai:gpt-image-2' } }
    expect(roleModel('gemini', 'image-gen', s).overriddenBy).toBe('openai')
    expect(roleModel('openai', 'image-gen', s).overriddenBy).toBeUndefined()
  })

  it('every job has a model for every provider that can do it', () => {
    for (const pid of ['openai', 'anthropic', 'gemini', 'deepseek'] as const)
      for (const role of ALL_ROLES) if (PROVIDER_CAPABILITIES[pid].includes(role) && role !== 'audio-process') expect(roleModel(pid, role, settings).model).not.toBe('')
  })

  it('marks DeepSeek vision jobs on a text-only model, matching the provider', () => {
    expect(roleModel('deepseek', 'image-process', settings)).toEqual({ model: 'deepseek-v4-pro', blind: true })
    expect(roleModel('deepseek', 'text', settings).blind).toBeUndefined()
    for (const id of DEEPSEEK_TEXT_ONLY) expect(new DeepseekProvider(() => 'k', () => id).supportsVision()).toBe(false)
    expect(roleModel('deepseek', 'image-process', { ...settings, models: { ...settings.models, deepseek: 'deepseek-flash' } }).blind).toBeUndefined()
  })
})
