import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { MockProvider } from '../src/main/providers/mock'
import { Planner } from '../src/main/pipeline/planner'
import { narrate } from '../src/main/audio/voice'
import { ProjectStore } from '../src/main/store/projectStore'
import { FootageStore } from '../src/main/footage/store'
import { MarketingStore } from '../src/main/marketing/store'
import { moveTargetOf, withWorkspace } from '../src/main/workspace/move'
import { WorkspaceStore } from '../src/main/workspace/store'
import { PERSONAL_WORKSPACE_ID, inWorkspace, workspaceOf } from '../src/shared/workspace'
import { hasProjectVoice, projectVoiceOf, toneWithProject, writerNote } from '../src/shared/projectVoice'
import { pronunciationNote } from '../src/shared/flows'
import type { BusinessProfile } from '../src/shared/marketing'
import type { SpeechProvider } from '../src/main/providers/types'

/**
 * Phase 2.3: Create, Edit footage, Market my business and My videos work inside the current project.
 * Filtering at read, stamping of every new record, the explicit Move, and the project's voice.
 */

const dirs: string[] = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'vg-link-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const A = 'ws-aaaaaa111111'
const B = 'ws-bbbbbb222222'

describe('lists follow the current project', () => {
  const rows = [{ n: 1 }, { n: 2, workspaceId: A }, { n: 3, workspaceId: B }, { n: 4, workspaceId: 'ws-gone00000000' }]
  it('shows a project only its own work; no id or a vanished project counts as Personal', () => {
    const known = [PERSONAL_WORKSPACE_ID, A, B]
    expect(inWorkspace(rows, A, known).map((r) => r.n)).toEqual([2])
    expect(inWorkspace(rows, B, known).map((r) => r.n)).toEqual([3])
    expect(inWorkspace(rows, PERSONAL_WORKSPACE_ID, known).map((r) => r.n)).toEqual([1, 4])
  })
  it('never rewrites the records it reads', () => {
    const copy = JSON.stringify(rows)
    inWorkspace(rows, A, [A])
    expect(JSON.stringify(rows)).toBe(copy)
  })
})

describe('new work joins the current project', () => {
  it('Create: a video joins the project current at the click, and a re-render, resume or change stays in its own', () => {
    let current = A
    const store = new ProjectStore(temp(), () => current)
    const made = store.create('a prompt', 'one') // no explicit project: the store's current one
    expect(store.readMeta(made.id)?.workspaceId).toBe(A)
    // the person switches project while it renders; the job keeps what was current when they pressed Generate
    current = B
    const queued = store.create('queued', 'two', A)
    expect(store.readMeta(queued.id)?.workspaceId).toBe(A)
    // every later save of the record (render finished, re-render, "change this video", title change) keeps its project
    store.setStatus(made.id, 'rendering')
    store.addRender(made.id, 'x.mp4', 'youtube')
    const meta = store.readMeta(made.id)!
    meta.title = 'A new title'
    store.writeMeta(made.id, meta)
    store.setStatus(made.id, 'done')
    expect(store.readMeta(made.id)?.workspaceId).toBe(A)
  })

  it('Create: a headless or queued job with no project argument still joins the current one', () => {
    const store = new ProjectStore(temp(), () => B)
    expect(store.readMeta(store.create('p', 't').id)?.workspaceId).toBe(B)
  })

  it('Footage: a new footage project joins the current project; saving it again never moves it', () => {
    let current = A
    const store = new FootageStore(temp(), () => current)
    const p = store.create('Trip', [])
    expect(store.read(p.id)?.workspaceId).toBe(A)
    current = B
    store.update(p.id, (x) => {
      x.name = 'Trip 2'
    })
    expect(store.read(p.id)?.workspaceId).toBe(A)
    expect(store.list().find((s) => s.id === p.id)?.workspaceId).toBe(A)
  })

  const profile = (id: string, domain: string): BusinessProfile => ({
    id, domain, name: domain, tagline: '', about: '', services: [], brand: { colors: [] }, cards: [], siteMd: 'site.md', notes: [],
    createdAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T10:00:00Z'
  })

  it('Market: a new profile joins the current project (a site read from a link is saved the same way); saving again never moves it', () => {
    let current = A
    const store = new MarketingStore(temp(), () => current)
    store.save(profile('biz-aaaaaaaaaaaa', 'one.test'))
    expect(store.get('biz-aaaaaaaaaaaa')?.workspaceId).toBe(A)
    current = B
    store.save({ ...store.get('biz-aaaaaaaaaaaa')!, name: 'One' })
    expect(store.get('biz-aaaaaaaaaaaa')?.workspaceId).toBe(A)
  })

  it('Market: the same website in another project is a separate business there', () => {
    let current = A
    const store = new MarketingStore(temp(), () => current)
    store.save(profile('biz-aaaaaaaaaaaa', 'shared.test'))
    current = B
    expect(store.findByDomain('shared.test')).toBeNull()
    store.save(profile('biz-bbbbbbbbbbbb', 'shared.test'))
    expect(store.list()).toHaveLength(2)
    expect(store.findByDomain('shared.test')?.id).toBe('biz-bbbbbbbbbbbb')
    current = A
    expect(store.findByDomain('shared.test')?.id).toBe('biz-aaaaaaaaaaaa')
    // saving the same domain in the same project still refreshes the one profile
    store.save(profile('biz-cccccccccccc', 'shared.test'))
    expect(store.list()).toHaveLength(2)
  })
})

describe('Move to project', () => {
  it('only Personal or a project that exists and is not archived is a target', () => {
    const ws = new WorkspaceStore(join(temp(), 'workspaces'))
    const a = ws.create('Taaweel')
    const gone = ws.create('Old')
    ws.archive(gone.id)
    expect(moveTargetOf(ws, PERSONAL_WORKSPACE_ID)).toBe(PERSONAL_WORKSPACE_ID)
    expect(moveTargetOf(ws, a.id)).toBe(a.id)
    expect(moveTargetOf(ws, gone.id)).toBeNull()
    expect(moveTargetOf(ws, 'ws-doesnotexist1')).toBeNull()
    expect(moveTargetOf(ws, '../x')).toBeNull()
    expect(moveTargetOf(ws, 7)).toBeNull()
  })

  it('moving to Personal clears the project id, as before projects existed; moving elsewhere sets it', () => {
    expect(withWorkspace({ workspaceId: A }, PERSONAL_WORKSPACE_ID)).not.toHaveProperty('workspaceId')
    expect(withWorkspace({}, B).workspaceId).toBe(B)
    expect(workspaceOf(withWorkspace({ workspaceId: A }, PERSONAL_WORKSPACE_ID))).toBe(PERSONAL_WORKSPACE_ID)
  })

  it('a Create video moves, and its files stay put', () => {
    const store = new ProjectStore(temp(), () => A)
    const { id, dir } = store.create('p', 't')
    writeFileSync(join(dir, 'renders', 'keep.mp4'), 'x')
    store.addRender(id, join(dir, 'renders', 'keep.mp4'), 'youtube')
    expect(store.move(id, B)).toBe(true)
    expect(store.readMeta(id)?.workspaceId).toBe(B)
    expect(store.readMeta(id)?.renders).toHaveLength(1)
    expect(store.move(id, PERSONAL_WORKSPACE_ID)).toBe(true)
    expect(store.readMeta(id)?.workspaceId).toBeUndefined()
    expect(store.move('nothing-here', B)).toBe(false)
  })

  it('moving is not an edit: the last-changed time of a video, footage project or business stays', async () => {
    const store = new ProjectStore(temp(), () => A)
    const v = store.create('p', 't')
    const foot = new FootageStore(temp(), () => A)
    const f = foot.create('Trip', [])
    const biz = new MarketingStore(temp(), () => A)
    biz.save({ id: 'biz-aaaaaaaaaaaa', domain: 'x.test', name: 'X', tagline: '', about: '', services: [], brand: { colors: [] }, cards: [], siteMd: 'site.md', notes: [], createdAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T10:00:00Z' })
    const before = [store.readMeta(v.id)!.updatedAt, foot.read(f.id)!.updatedAt, biz.get('biz-aaaaaaaaaaaa')!.updatedAt]
    await new Promise((r) => setTimeout(r, 20))
    store.move(v.id, B)
    foot.move(f.id, B)
    biz.move('biz-aaaaaaaaaaaa', B)
    expect([store.readMeta(v.id)!.updatedAt, foot.read(f.id)!.updatedAt, biz.get('biz-aaaaaaaaaaaa')!.updatedAt]).toEqual(before)
  })

  it('a footage project moves', () => {
    const store = new FootageStore(temp(), () => A)
    const p = store.create('Trip', [])
    expect(store.move(p.id, B)).toBe(true)
    expect(store.read(p.id)?.workspaceId).toBe(B)
    expect(store.list().find((s) => s.id === p.id)?.workspaceId).toBe(B)
    expect(store.move('missing', B)).toBe(false)
  })

  it('a business moves with its cards, and the others stay', () => {
    const store = new MarketingStore(temp(), () => A)
    const base = { name: 'X', tagline: '', about: '', services: [], brand: { colors: [] }, cards: [{ id: 'card-aaaaaa', title: 't', problem: 'p', solution: 's', cta: 'c', targetSec: 20 }], siteMd: 'site.md', notes: [], createdAt: '2026-11-30T10:00:00Z', updatedAt: '2026-11-30T10:00:00Z' }
    store.save({ id: 'biz-aaaaaaaaaaaa', domain: 'x.test', ...base } as BusinessProfile)
    store.save({ id: 'biz-bbbbbbbbbbbb', domain: 'y.test', ...base } as BusinessProfile)
    expect(store.move('biz-aaaaaaaaaaaa', B)).toBe(true)
    expect(store.get('biz-aaaaaaaaaaaa')?.workspaceId).toBe(B)
    expect(store.get('biz-aaaaaaaaaaaa')?.cards).toHaveLength(1)
    expect(store.get('biz-bbbbbbbbbbbb')?.workspaceId).toBe(A)
    expect(store.move('biz-ffffffffffff', B)).toBe(false)
  })
})

describe("the project's voice in the other tools' narration", () => {
  const taaweel = {
    voicePersonality: 'a deep, commanding BBC documentary narrator',
    pronunciations: [{ term: 'Taaweel', sayAs: 'tah-weel', meaning: 'the app' }, { term: ' ', sayAs: 'ignored' }]
  }

  it("uses the project's personality only when the person gave no direction of their own; pronunciations always go along", () => {
    const none = projectVoiceOf(taaweel)
    expect(none.direction).toBe('a deep, commanding BBC documentary narrator')
    expect(none.pronunciations).toHaveLength(1)
    const own = projectVoiceOf(taaweel, 'a soft whisper')
    expect(own.direction).toBeUndefined()
    expect(own.pronunciations).toHaveLength(1)
    expect(projectVoiceOf(taaweel, '   ').direction).toBeDefined()
    expect(hasProjectVoice(projectVoiceOf(null))).toBe(false)
    expect(hasProjectVoice(own)).toBe(true)
  })

  it('says terms the same way in every tool (the shared pronunciation note)', () => {
    const note = pronunciationNote(taaweel.pronunciations)
    expect(toneWithProject('House tone.', projectVoiceOf(taaweel))).toContain(note)
    expect(toneWithProject('House tone.', projectVoiceOf(taaweel, 'own'))).toContain(note)
    expect(writerNote(projectVoiceOf(taaweel))).toContain(note)
  })

  it('the direction replaces the house tone; without one the house tone stays; a project with nothing changes nothing', () => {
    expect(toneWithProject('House tone.', projectVoiceOf(taaweel))).toMatch(/^a deep, commanding BBC documentary narrator\. Speak every line/)
    expect(toneWithProject('House tone.', projectVoiceOf({ voicePersonality: '', pronunciations: taaweel.pronunciations }))).toMatch(/^House tone\. Pronunciations/)
    expect(toneWithProject('House tone.', projectVoiceOf(null))).toBe('House tone.')
    expect(toneWithProject('House tone.', undefined)).toBe('House tone.')
    expect(writerNote(projectVoiceOf(null))).toBe('')
  })

  it('Create: the narrator is told the direction and the terms, and a project with nothing keeps the house tone', async () => {
    const heard: string[] = []
    const speech = {
      id: 'fake', label: 'Fake', model: 'f', voices: ['v'], defaultVoice: () => 'v',
      tts: async (req: { instructions?: string }) => {
        heard.push(req.instructions ?? '')
        throw new Error('stop here')
      }
    } as unknown as SpeechProvider
    const make = async () => new Planner(new MockProvider()).plan({ userPrompt: 'coffee', platform: 'tiktok' })
    const dir = temp()
    await narrate(await make(), speech, dir, undefined, undefined, projectVoiceOf(taaweel)).catch(() => undefined)
    expect(heard[0]).toContain('a deep, commanding BBC documentary narrator')
    expect(heard[0]).toContain('Taaweel: say it “tah-weel”')
    heard.length = 0
    await narrate(await make(), speech, dir, undefined, undefined, projectVoiceOf(null)).catch(() => undefined)
    expect(heard[0]).not.toContain('Pronunciations')
    expect(heard[0]).toMatch(/Documentary narrator|Confident short-form explainer/)
  })

  it('Create: the writer gets the direction and the terms', async () => {
    let prompt = ''
    const provider = {
      id: 'mock' as const, label: 't', isConfigured: async () => true, listModels: async () => [], generateText: async () => '',
      generateJSON: async (req: { prompt: string }) => {
        prompt = req.prompt
        throw new Error('captured')
      }
    }
    await new Planner(provider as never).plan({ userPrompt: 'a video', platform: 'tiktok', voice: projectVoiceOf(taaweel) }).catch(() => undefined)
    const note = JSON.parse(prompt).narratorNote as string
    expect(note).toContain('deep, commanding BBC documentary narrator')
    expect(note).toContain('tah-weel')
    prompt = ''
    await new Planner(provider as never).plan({ userPrompt: 'a video', platform: 'tiktok' }).catch(() => undefined)
    expect(JSON.parse(prompt).narratorNote).toBeUndefined()
  })

  it("a stored project reads back as the voice, and a record of a vanished project gets Personal's", () => {
    const ws = new WorkspaceStore(join(temp(), 'workspaces'))
    const p = ws.create('Taaweel', { voicePersonality: 'calm', pronunciations: [{ term: 'Taaweel', sayAs: 'tah-weel' }] })
    expect(projectVoiceOf(ws.get(p.id)).direction).toBe('calm')
    expect(projectVoiceOf(ws.get(workspaceOf({ workspaceId: 'ws-gone00000000' }))).direction).toBeUndefined()
  })
})
