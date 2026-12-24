import { describe, it, expect, vi } from 'vitest'
import { validateSceneSvg, chooseCustomScenes, authorCustomScene } from '../src/main/director/customScene'
import { authorCanvasCode, hasVisibleMotion, syntaxProblem } from '../src/main/director/canvasCode'
import { MockProvider } from '../src/main/providers/mock'
import { Planner } from '../src/main/pipeline/planner'
import { compose } from '../src/main/composer'
import { resolve } from 'node:path'
import type { LLMProvider } from '../src/main/providers/types'
import { Orchestrator, extractAudioLayer, isBlankReviewFrame, isIsometricOnlyBrief, isometricReviewProblem, canReuseNarrationTiming, strongestMotion } from '../src/main/pipeline/orchestrator'
import { ProjectStore } from '../src/main/store/projectStore'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#123456"/><g id="motion1"><circle cx="50" cy="50" r="20" fill="#fff"/></g></svg>'

describe('custom scene authoring', () => {
  it('finds motion in the middle when an animation returns to its starting frame', async () => {
    const frame = (color: string) => sharp({ create: { width: 90, height: 90, channels: 3, background: color } }).png().toBuffer()
    const still = await frame('#222222')
    const middle = await frame('#eeeeee')
    const motion = await strongestMotion([still, middle, still])
    expect(motion?.result.changedPercent).toBeGreaterThan(90)
    expect(motion?.pair).toEqual([4, 5])
    expect(motion?.result.crops).toHaveLength(2)
    const unchanged = await strongestMotion([still, still, still])
    expect(unchanged?.result.changedPercent).toBe(0)
    expect(unchanged?.result.crops).toHaveLength(0)
  })
  it('resumes existing isometric scene files without requiring a reviewer or making model calls', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-existing-review-')))
    const project = store.create('isometric factory', 'test')
    const assetDir = join(store.dir(project.id), 'assets', 'custom')
    mkdirSync(assetDir, { recursive: true })
    spec.customVideos = spec.scenes.map((s, i) => {
      const filename = `scene-${i}.mp4`
      writeFileSync(join(assetDir, filename), 'saved')
      return { sceneId: s.id, file: `assets/custom/${filename}`, source: 'saved' }
    })
    const generateText = vi.fn()
    const coder = { id: 'deepseek', generateText } as unknown as LLMProvider
    const vision = { id: 'deepseek', supportsVision: () => false } as unknown as LLMProvider
    const orch = new Orchestrator(store, () => coder, () => null, null, () => coder, () => vision)
    expect(await (orch as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, undefined, true)).toBe(spec)
    expect(generateText).not.toHaveBeenCalled()
    await expect((orch as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, new Map([[spec.scenes[0].id, 'change it']]), true)).rejects.toThrow('cannot inspect images')
  })
  it('preflights a paid coder with no image reviewer while allowing free and capable configurations', () => {
    const mock = new MockProvider()
    const coder = { id: 'deepseek' } as LLMProvider
    const unable = { id: 'deepseek', supportsVision: () => false } as LLMProvider
    const capable = { id: 'selected-vision', supportsVision: () => true } as LLMProvider
    expect(isometricReviewProblem(coder, mock)).toContain('visual reviewer is required')
    expect(isometricReviewProblem(coder, unable)).toContain('cannot inspect images')
    expect(isometricReviewProblem(coder, capable)).toBeUndefined()
    expect(isometricReviewProblem(mock, mock)).toBeUndefined()
  })
  it('does not accept unreviewed code for a full isometric film', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-no-review-')))
    const project = store.create('isometric factory', 'test')
    const generateText = vi.fn()
    const coder = { id: 'code-model', generateText } as unknown as LLMProvider
    const orch = new Orchestrator(store, () => new MockProvider(), () => null, null, () => coder, () => new MockProvider())
    await expect((orch as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, undefined, true)).rejects.toThrow('visual reviewer is required')
    expect(generateText).not.toHaveBeenCalled()
  })
  it('fails before authoring if the selected isometric reviewer cannot see', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-no-vision-')))
    const project = store.create('isometric factory', 'test')
    const generateText = vi.fn()
    const provider = { id: 'deepseek', supportsVision: () => false, generateText } as unknown as LLMProvider
    const orch = new Orchestrator(store, () => provider, () => null, null, () => provider, () => provider)
    await expect((orch as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, undefined, true)).rejects.toThrow('selected image-review model cannot inspect images')
    expect(generateText).not.toHaveBeenCalled()
  })
  it('preserves the mixed soundtrack when a scene revision reads the composition', () => {
    const html = '<audio id="audio-clip-1" class="clip" src="assets/audio/mix.m4a" data-start="0" data-duration="40.00" data-track-index="0" data-volume="1"></audio>'
    expect(extractAudioLayer(html).clips).toEqual([{ file: 'assets/audio/mix.m4a', startSec: 0, durationSec: 40, trackIndex: 0, volume: 1 }])
  })
  it('routes whole-film isometric briefs without capturing mixed-media briefs', () => {
    expect(isIsometricOnlyBrief('Make a full 2D isometric video, no AI images or video')).toBe(true)
    expect(isIsometricOnlyBrief('An isometric animated factory explainer')).toBe(true)
    expect(isIsometricOnlyBrief('Use one scene in isometric style and show real coffee')).toBe(false)
    expect(isIsometricOnlyBrief('Mix isometric animation with live-action footage')).toBe(false)
    expect(isIsometricOnlyBrief('Alternate real footage and isometric animation')).toBe(false)
    expect(isIsometricOnlyBrief('Show a coffee process with footage')).toBe(false)
    expect(isIsometricOnlyBrief('No isometric scenes, use real footage')).toBe(false)
  })

  it('routes an isometric film around media acquisition and the mixed-media critic', async () => {
    const provider = new MockProvider()
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-route-')))
    const orchestrator = new Orchestrator(store, () => provider)
    const internal = orchestrator as any
    internal.runDirect = vi.fn(() => { throw new Error('media stage must not run') })
    internal.runCritic = vi.fn(() => { throw new Error('mixed-media critic must not run') })
    internal.runCompose = vi.fn(async () => ({ clips: [], captions: [], hasNarration: false }))
    internal.runQaLoop = vi.fn(async () => ({ ok: true, errors: [], warnings: [] }))
    internal.runCustomScenes = vi.fn(async (_id: string, spec: unknown, _prompt: string, _audio: unknown, _emit: unknown, _target: unknown, required: boolean) => {
      expect(required).toBe(true)
      return spec
    })
    internal.captureThumbs = vi.fn(async () => {})
    internal.runRender = vi.fn(async () => ({ output: 'test.mp4' }))
    await orchestrator.generate({ prompt: 'A full isometric coffee video with no AI images or video', platform: 'tiktok', craft: 'classic', quality: 'draft' })
    expect(internal.runDirect).not.toHaveBeenCalled()
    expect(internal.runCritic).not.toHaveBeenCalled()
    expect(internal.runCustomScenes).toHaveBeenCalledOnce()
  })
  it('rebuilds missing custom animation after an isometric project is edited', async () => {
    const provider = new MockProvider()
    const spec = await new Planner(provider).plan({ userPrompt: 'full isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-edit-')))
    const project = store.create('full isometric factory', 'test')
    store.saveSpec(project.id, spec)
    const internal = new Orchestrator(store, () => provider) as any
    internal.runPlates = vi.fn(() => { throw new Error('media stage must not run') })
    internal.runCompose = vi.fn(async () => ({ clips: [], captions: [], hasNarration: false }))
    internal.runQaLoop = vi.fn(async () => ({ ok: true, errors: [], warnings: [] }))
    internal.runCustomScenes = vi.fn(async (_id: string, edited: unknown, _prompt: string, _audio: unknown, _emit: unknown, _target: unknown, required: boolean) => { expect(required).toBe(true); return edited })
    internal.captureThumbs = vi.fn(async () => {})
    internal.runRender = vi.fn(async () => ({ output: 'test.mp4' }))
    await internal.applyEdit(project.id, spec, { quality: 'draft' })
    expect(internal.runCustomScenes).toHaveBeenCalledOnce()
    expect(internal.runPlates).not.toHaveBeenCalled()
  })
  it('preserves saved animation when resuming an isometric project with obsolete artwork', async () => {
    const provider = new MockProvider()
    const spec = await new Planner(provider).plan({ userPrompt: 'full isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-resume-')))
    const project = store.create('full isometric factory', 'test')
    const saved = { sceneId: spec.scenes[0].id, file: 'assets/custom/scene.mp4', source: 'saved code' }
    spec.customVideos = [saved]
    spec.crafts = [{} as (typeof spec.crafts)[number]]
    store.saveSpec(project.id, spec)
    const orchestrator = new Orchestrator(store, () => provider)
    const internal = orchestrator as any
    internal.runCompose = vi.fn(async () => ({ clips: [], captions: [], hasNarration: false }))
    internal.runQaLoop = vi.fn(async () => ({ ok: true, errors: [], warnings: [] }))
    internal.runCustomScenes = vi.fn(async (_id: string, resumed: typeof spec) => {
      expect(resumed.customVideos).toEqual([saved])
      expect(resumed.crafts).toEqual([])
      return resumed
    })
    internal.captureThumbs = vi.fn(async () => {})
    internal.runRender = vi.fn(async () => ({ output: 'test.mp4' }))
    await orchestrator.resume(project.id, { quality: 'draft' })
    expect(store.readSpec(project.id)?.customVideos).toEqual([saved])
  })
  it('fails explicitly when a code-only isometric film has no writing model', async () => {
    const provider = new MockProvider()
    const spec = await new Planner(provider).plan({ userPrompt: 'isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-fail-')))
    const project = store.create('isometric factory', 'test')
    const orchestrator = new Orchestrator(store, () => provider)
    await expect((orchestrator as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, undefined, true)).rejects.toThrow('configured writing model')
  })
  it('never silently falls back to placeholder scenes when isometric code cannot render', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric factory', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'isometric-required-')))
    const project = store.create('isometric factory', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const frame = join(project.dir, 'frame.png')
    writeFileSync(frame, await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer())
    const provider = { id: 'openai', generateJSON: async () => ({ beginning: 'a', middle: 'b', end: 'c', photoUse: 'none' }), generateText: async () => 'ctx.fillRect(0,0,w,h)' } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    ;(orchestrator as any).renders = { snapshot: async (_dir: string, times: number[]) => times.map(() => frame), check: async () => ({ ok: true, errors: [], warnings: [] }) }
    await expect((orchestrator as any).runCustomScenes(project.id, spec, 'isometric factory', { clips: [], captions: [] }, () => {}, undefined, true)).rejects.toThrow('Could not produce a reviewed isometric animation')
    expect(store.readSpec(project.id)?.customVideos).toBeUndefined()
  })
  it('reuses timing only when all saved narration files are present', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric shop', platform: 'tiktok' })
    const dir = mkdtempSync(join(tmpdir(), 'narration-resume-'))
    spec.narration = [{ sceneId: spec.scenes[0].id, text: 'A cup of coffee' }]
    spec.voiceover = [{ sceneId: spec.scenes[0].id, key: 'k', file: 'assets/audio/voice.mp3', durationSec: 2, speechStartSec: 0, leadSec: 0, words: [] }]
    expect(canReuseNarrationTiming(spec, dir)).toBe(false)
    mkdirSync(join(dir, 'assets', 'audio'), { recursive: true })
    writeFileSync(join(dir, 'assets', 'audio', 'voice.mp3'), 'saved')
    expect(canReuseNarrationTiming(spec, dir)).toBe(true)
    spec.voiceover[0].file = '../../outside.mp3'
    expect(canReuseNarrationTiming(spec, dir)).toBe(false)
  })
  it('detects localized visible motion without accepting a static frame', () => {
    const still = Buffer.alloc(96 * 96 * 3, 100)
    const moving = Buffer.from(still)
    for (let pixel = 0; pixel < 24; pixel++) moving.fill(200, pixel * 3, pixel * 3 + 3)
    expect(hasVisibleMotion([still, still, still])).toBe(false)
    expect(hasVisibleMotion([still, moving, still])).toBe(true)
    const noise = Buffer.from(still)
    for (let pixel = 0; pixel < 10; pixel++) noise.fill(101, pixel * 3, pixel * 3 + 3)
    expect(hasVisibleMotion([still, noise])).toBe(false)
    const slow = Array.from({ length: 8 }, (_, i) => { const frame = Buffer.from(still); for (let pixel = 0; pixel < 80; pixel++) frame.fill(100 + i * 4, pixel * 3, pixel * 3 + 3); return frame })
    expect(hasVisibleMotion(slow)).toBe(true)
  })
  it('gives the author the previous approved scene code for exact design continuity', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric shop', platform: 'tiktok' })
    let authorPrompt = ''
    const provider = { id: 'openai', generateJSON: async () => ({ beginning: 'a', middle: 'b', end: 'c', photoUse: 'none' }), generateText: async (req: { prompt: string }) => { authorPrompt = req.prompt; return 'ctx.fillRect(0,0,w,h)' } } as unknown as LLMProvider
    await authorCanvasCode(provider, spec, 'isometric shop', spec.scenes[0].id, undefined, undefined, undefined, undefined, false, undefined, 'approved grinder geometry')
    expect(JSON.parse(authorPrompt).approvedPreviousSceneCode).toBe('approved grinder geometry')
  })
  it('asks the code author to repair a syntax slip once, before any render is spent on it', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric shop', platform: 'tiktok' })
    const replies = ['const a = 1;\nconst a = 2;\nctx.fillRect(0,0,w,h)', 'const a = 1;\nctx.fillRect(0,0,w,h)']
    const prompts: string[] = []
    const provider = { id: 'openai', generateJSON: async () => ({ beginning: 'a', middle: 'b', end: 'c', photoUse: 'none' }), generateText: async (req: { prompt: string }) => { prompts.push(req.prompt); return replies.shift() ?? '' } } as unknown as LLMProvider
    const code = await authorCanvasCode(provider, spec, 'isometric shop', spec.scenes[0].id)
    expect(code).toBe('const a = 1;\nctx.fillRect(0,0,w,h)')
    expect(prompts).toHaveLength(2)
    expect(JSON.parse(prompts[1]).error).toContain('already been declared')
    expect(syntaxProblem('ctx.fillRect(0,0,w,h)')).toBeNull()
    expect(syntaxProblem('if (')).toBeTruthy()
  })
  it('keeps the original code when the repair is no better', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'isometric shop', platform: 'tiktok' })
    const provider = { id: 'openai', generateJSON: async () => ({ beginning: 'a', middle: 'b', end: 'c', photoUse: 'none' }), generateText: async () => 'if (' } as unknown as LLMProvider
    expect(await authorCanvasCode(provider, spec, 'isometric shop', spec.scenes[0].id)).toBe('if (')
  })
  it('detects a failed near-black capture before comparing scenes', async () => {
    const blank = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#101216' } }).png().toBuffer()
    const visible = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#d9a45b' } }).png().toBuffer()
    expect(await isBlankReviewFrame(blank)).toBe(true)
    expect(await isBlankReviewFrame(visible)).toBe(false)
  })
  it('accepts vector code and rejects executable and external content', () => {
    expect(validateSceneSvg(svg)).toContain('<circle')
    expect(validateSceneSvg(`<?xml version="1.0" encoding="utf-8"?><!-- layout -->${svg}`)).toContain('<circle')
    expect(validateSceneSvg('<svg viewBox="0 0 10 10"><text x="0" y="0"><tspan dx="1" dy="2">A</tspan></text></svg>')).toContain('dy="2"')
    for (const bad of [
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///secret">]><svg viewBox="0 0 1 1">&xxe;</svg>',
      '<?xml-stylesheet href="https://example.com/x.css"?><svg viewBox="0 0 1 1"></svg>',
      '<!-- invalid -- comment --><svg viewBox="0 0 1 1"></svg>',
      '<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>',
      '<svg viewBox="0 0 1 1"><rect onload="alert(1)"/></svg>',
      '<svg viewBox="0 0 1 1"><image href="https://example.com/a"/></svg>',
      '<svg viewBox="0 0 1 1"><rect fill="url(https://example.com/a)"/></svg>'
    ]) expect(() => validateSceneSvg(bad)).toThrow()
  })
  it('restricts selected scenes to actual IDs and embeds authored source in a seekable scene', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'show a custom atomic diagram', platform: 'tiktok' })
    const provider = { id: 'openai', generateJSON: async () => ({ sceneIds: [spec.scenes[0].id, 'invented', spec.scenes[0].id], reason: 'diagram' }), generateText: async () => svg } as unknown as LLMProvider
    expect(await chooseCustomScenes(provider, spec, 'custom diagram')).toEqual([spec.scenes[0].id])
    const code = await authorCustomScene(provider, spec, 'custom diagram', spec.scenes[0].id)
    spec.customScenes = [{ sceneId: spec.scenes[0].id, svg: code }]
    const html = compose(spec, resolve('vendor'), resolve('vendor/fonts')).html
    expect(html).toContain('data-kind="custom-vector"')
    expect(html).toContain('id="custom1-motion1"')
    expect(html).toContain('scene-1-custom')
  })
  it('composes only project-local rendered custom code videos', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'animated orbit', platform: 'tiktok' })
    spec.customVideos = [{ sceneId: spec.scenes[0].id, file: 'assets/custom/orbit.mp4', source: 'ctx.fillRect(0,0,w,h)' }]
    const html = compose(spec, resolve('vendor'), resolve('vendor/fonts')).html
    expect(html).toContain('data-kind="custom-code"')
    expect(html).toContain('src="assets/custom/orbit.mp4"')
    spec.customVideos[0].file = '../../outside.mp4'
    expect(compose(spec, resolve('vendor'), resolve('vendor/fonts')).html).not.toContain('../../outside.mp4')
  })
  it('shows the selected model the photo and prior candidate during a code revision', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'annotate a grinder', platform: 'tiktok' })
    const seen: Array<{ images?: unknown[]; prompt: string }> = []
    const provider = { id: 'openai', generateJSON: async (req: { images?: unknown[]; prompt: string }) => { seen.push(req); return { beginning: 'a', middle: 'b', end: 'c', photoUse: 'retain' } }, generateText: async (req: { images?: unknown[]; prompt: string }) => { seen.push(req); return 'ctx.fillRect(0,0,w,h)' } } as unknown as LLMProvider
    const code = await authorCanvasCode(provider, spec, 'annotate a grinder', spec.scenes[0].id, 'move the arrow', 'old code', Buffer.from('photo'), Buffer.from('frame'))
    expect(code).toContain('fillRect')
    expect(seen).toHaveLength(2)
    for (const req of seen) {
      expect(req.images).toHaveLength(2)
      expect(req.prompt).toContain('selected background photograph')
      expect(req.prompt).toContain('previous candidate frame to revise')
    }
  })
  it('supplies the prior approved scene as a visual reference to code and vector authors', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'a logo reveal', platform: 'tiktok' })
    const requests: Array<{ images?: unknown[]; prompt: string; system: string }> = []
    const provider = { id: 'openai', generateJSON: async (req: { images?: unknown[]; prompt: string; system: string }) => { requests.push(req); return { beginning: 'a', middle: 'b', end: 'c', photoUse: 'retain' } }, generateText: async (req: { images?: unknown[]; prompt: string; system: string }) => { requests.push(req); return req.system.includes('SVG') ? svg : 'ctx.fillRect(0,0,w,h)' } } as unknown as LLMProvider
    const prior = Buffer.from('previous approved frame')
    await authorCanvasCode(provider, spec, 'a logo reveal', spec.scenes[0].id, undefined, undefined, undefined, undefined, false, prior)
    await authorCustomScene(provider, spec, 'a logo reveal', spec.scenes[0].id, undefined, undefined, prior)
    expect(requests).toHaveLength(3)
    for (const req of requests) expect(req.images).toHaveLength(1)
    expect(requests[1].prompt).toContain('approved previous scene for visual continuity')
    expect(requests[2].system).toContain('preceding approved scene')
  })

  it('tells the selected model that a video background must remain moving', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'annotate brewing footage', platform: 'tiktok' })
    let request: { prompt: string; system: string } | undefined
    const provider = { id: 'openai', generateJSON: async () => ({ beginning: 'a', middle: 'b', end: 'c', photoUse: 'retain' }), generateText: async (req: { prompt: string; system: string }) => { request = req; return 'ctx.drawImage(assets.background,0,0,w,h)' } } as unknown as LLMProvider
    await authorCanvasCode(provider, spec, 'annotate brewing footage', spec.scenes[0].id, undefined, undefined, Buffer.from('frame'), undefined, true)
    expect(request?.prompt).toContain('moving footage frame')
    expect(request?.prompt).toContain('\"backgroundIsVideo\":true')
    expect(request?.system).toContain('preserving its movement')
  })
  it('revises a rejected candidate and keeps the approved one', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'custom diagram', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'custom-scene-')))
    const project = store.create('custom diagram', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const image = join(project.dir, 'frame.png')
    writeFileSync(image, await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer())
    let reviews = 0
    const reviewImageCounts: number[] = []
    const feedbacks: string[] = []
    const provider = {
      id: 'openai',
      generateJSON: async (req: { schemaName: string; images?: unknown[] }) => req.schemaName === 'CustomSceneSelection'
        ? { sceneIds: [spec.scenes[0].id], reason: 'custom' }
        : req.schemaName === 'CodeSceneDecision' ? { useCode: false, reason: 'vector' }
        : (reviewImageCounts.push(req.images?.length ?? 0), { useCandidate: true, score: ++reviews === 2 ? 8 : 9, blockingIssue: reviews !== 2, reason: 'show the flow more clearly' }),
      generateText: async (req: { prompt: string }) => { feedbacks.push(req.prompt); return svg }
    } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    const captures: number[][] = []
    ;(orchestrator as any).renders = { snapshot: async (_dir: string, times: number[]) => { captures.push(times); return times.map(() => image) }, check: async () => ({ ok: true, errors: [], warnings: [] }) }
    const result = await (orchestrator as any).runCustomScenes(project.id, spec, 'custom diagram', { clips: [], captions: [] })
    expect(captures[1]).toEqual(captures[0])
    expect(captures[0][2]).toBeLessThanOrEqual(spec.scenes[0].durationSec - 0.54)
    expect(reviews).toBe(2)
    expect(reviewImageCounts).toEqual([6, 6])
    expect(feedbacks[1]).toContain('show the flow more clearly')
    expect(result.customScenes[0].sceneId).toBe(spec.scenes[0].id)
    expect(readFileSync(join(project.dir, 'index.html'), 'utf8')).toContain('data-kind="custom-vector"')
  })
  it('sends looping motion evidence and matching closeups to the visual reviewer', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'custom diagram', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'custom-loop-review-')))
    const project = store.create('custom diagram', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const first = join(project.dir, 'loop-first.png'), middle = join(project.dir, 'loop-middle.png')
    await sharp({ create: { width: 80, height: 80, channels: 3, background: '#aabbcc' } }).png().toFile(first)
    await sharp({ create: { width: 80, height: 80, channels: 3, background: '#554422' } }).png().toFile(middle)
    let review: { prompt: string; images?: Array<{ base64: string }> } | undefined
    const provider = { id: 'openai', generateJSON: async (req: { schemaName: string; prompt: string; images?: Array<{ base64: string }> }) => req.schemaName === 'CustomSceneSelection' ? { sceneIds: [spec.scenes[0].id], reason: 'diagram' } : req.schemaName === 'CodeSceneDecision' ? { useCode: false, reason: 'vector' } : (review = req, { useCandidate: true, score: 9, originalScore: 4, blockingIssue: false, reason: 'clear' }), generateText: async () => svg } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    let snapshots = 0
    ;(orchestrator as any).renders = { snapshot: async () => ++snapshots === 1 ? [first, first, first] : [first, middle, first], check: async () => ({ ok: true, errors: [], warnings: [] }) }
    await (orchestrator as any).runCustomScenes(project.id, spec, 'custom diagram', { clips: [], captions: [] })
    expect(review).toBeDefined()
    expect(JSON.parse(review!.prompt).motionEvidence).toContain('between images 4 and 5')
    expect(JSON.parse(review!.prompt).motionEvidence).toContain('Images 7 and 8')
    expect(review!.images).toHaveLength(8)
    const left = await sharp(Buffer.from(review!.images![6].base64, 'base64')).stats()
    const right = await sharp(Buffer.from(review!.images![7].base64, 'base64')).stats()
    expect(left.channels[0].mean).toBeGreaterThan(right.channels[0].mean + 40)
  })
  it('passes the accepted first scene to the next scene author for continuity', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'coherent logo reveal', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'custom-continuity-'))), project = store.create('logo', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const image = join(project.dir, 'frame.png')
    writeFileSync(image, await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer())
    const counts: number[] = [], reviewCounts: number[] = []
    const provider = { id: 'openai', generateJSON: async (req: { schemaName: string; images?: unknown[] }) => req.schemaName === 'CustomSceneSelection' ? { sceneIds: [spec.scenes[0].id, spec.scenes[1].id], reason: 'logo' } : req.schemaName === 'CodeSceneDecision' ? { useCode: false, reason: 'vector' } : (reviewCounts.push(req.images?.length ?? 0), { useCandidate: true, score: 9, originalScore: 4, blockingIssue: false, reason: 'clearer' }), generateText: async (req: { images?: unknown[] }) => { counts.push(req.images?.length ?? 0); return svg } } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    ;(orchestrator as any).renders = { snapshot: async (_dir: string, times: number[]) => times.map(() => image), check: async () => ({ ok: true, errors: [], warnings: [] }) }
    const result = await (orchestrator as any).runCustomScenes(project.id, spec, 'coherent logo reveal', { clips: [], captions: [] })
    expect(result.customScenes).toHaveLength(2)
    expect(counts).toEqual([0, 1])
    expect(reviewCounts).toEqual([6, 7])
  })

  it('keeps the best safe improvement when no candidate reaches the ideal score', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'custom diagram', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'custom-best-'))), project = store.create('custom diagram', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const image = join(project.dir, 'frame.png')
    writeFileSync(image, await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer())
    let reviews = 0, writes = 0
    const provider = { id: 'openai', generateJSON: async (req: { schemaName: string }) => req.schemaName === 'CustomSceneSelection' ? { sceneIds: [spec.scenes[0].id], reason: 'diagram' } : req.schemaName === 'CodeSceneDecision' ? { useCode: false, reason: 'vector' } : { useCandidate: false, score: [6, 7, 6][reviews++], originalScore: 4, blockingIssue: false, reason: 'still needs polish' }, generateText: async () => svg.replace('#123456', ['#111111', '#abcdef', '#333333'][writes++]) } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    ;(orchestrator as any).renders = { snapshot: async (_dir: string, times: number[]) => times.map(() => image), check: async () => ({ ok: true, errors: [], warnings: [] }) }
    const result = await (orchestrator as any).runCustomScenes(project.id, spec, 'custom diagram', { clips: [], captions: [] })
    expect(reviews).toBe(3)
    expect(result.customScenes[0].svg).toContain('#abcdef')
    expect(readFileSync(join(project.dir, 'index.html'), 'utf8')).toContain('#abcdef')
  })

  it('restores the exact existing composition if every candidate is rejected', async () => {
    const spec = await new Planner(new MockProvider()).plan({ userPrompt: 'custom diagram', platform: 'tiktok' })
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'custom-rollback-')))
    const project = store.create('custom diagram', 'test')
    store.saveComposition(project.id, compose(spec, resolve('vendor'), resolve('vendor/fonts')))
    const path = join(project.dir, 'index.html')
    const original = readFileSync(path, 'utf8') + '\n<!-- previous repair -->'
    writeFileSync(path, original)
    const image = join(project.dir, 'frame.png')
    writeFileSync(image, await sharp({ create: { width: 16, height: 16, channels: 3, background: '#ffffff' } }).png().toBuffer())
    const provider = { id: 'openai', generateJSON: async (req: { schemaName: string }) => req.schemaName === 'CustomSceneSelection' ? { sceneIds: [spec.scenes[0].id], reason: 'diagram' } : { useCandidate: false, score: 4, reason: 'missing information' }, generateText: async () => svg } as unknown as LLMProvider
    const orchestrator = new Orchestrator(store, () => provider)
    ;(orchestrator as any).renders = { snapshot: async (_dir: string, times: number[]) => times.map(() => image), check: async () => ({ ok: true, errors: [], warnings: [] }) }
    const result = await (orchestrator as any).runCustomScenes(project.id, spec, 'custom diagram', { clips: [], captions: [] })
    expect(result.customScenes).toBeUndefined()
    expect(readFileSync(path, 'utf8')).toBe(original)
  })
})
