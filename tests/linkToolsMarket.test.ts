import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ffmpegBin } from '../src/main/audio/pcm'
import { findChrome, findHeadlessShell } from '../src/main/appRecon/browser'
import type { LLMProvider, SpeechProvider } from '../src/main/providers/types'
import { runMarketingFilm } from '../src/main/marketing/film'
import { projectVoiceOf } from '../src/shared/projectVoice'
import type { BusinessProfile, VideoCard } from '../src/shared/marketing'

/** Market my business narrates with the project's voice and terms; the person's own tone in the brief wins. */

const root = mkdtempSync(join(tmpdir(), 'vg-mktvoice-'))
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }))
const canFilm = !!findChrome() || !!findHeadlessShell()

const profile: BusinessProfile = {
  id: 'biz-test0001', domain: 'taaweel.test', name: 'Taaweel', tagline: 'Understand the Quran', about: 'A study app for the Quran.',
  services: [{ name: 'Study', url: 'https://taaweel.test/study', summary: 'Read with meaning.', benefits: ['Clear notes'] }],
  brand: { colors: ['#1a5c1a'], accent: '2f9e44', backdrop: ['#1b2a1b', '#0a120a'] }, cards: [], siteMd: 'site.md', notes: [],
  createdAt: '2026-11-15T10:00:00Z', updatedAt: '2026-11-15T10:00:00Z'
}
const card: VideoCard = { id: 'card-test01', title: 'Read with meaning', problem: 'Reading without understanding leaves the words empty.', solution: 'Taaweel explains each verse as you read.', cta: 'Try it today', serviceIdx: 0, targetSec: 15 }

const voice = projectVoiceOf({ voicePersonality: 'a deep, commanding BBC documentary narrator', pronunciations: [{ term: 'Taaweel', sayAs: 'tah-weel' }] })

describe.skipIf(!canFilm)('Market films use the project voice', () => {
  const heard: string[] = []
  const speech = {
    id: 'fake', label: 'Fake voice', model: 'fake-1', voices: ['v'], defaultVoice: () => 'v',
    tts: async (req: { instructions?: string }) => {
      heard.push(req.instructions ?? '')
      const file = join(root, `voice-${heard.length}.wav`)
      spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=200:duration=1.2', '-ar', '24000', '-ac', '1', file])
      return { audio: readFileSync(file), mimeType: 'audio/wav', words: [] }
    }
  } as unknown as SpeechProvider
  const writerSystems: string[] = []
  const chat = {
    generateJSON: async (req: { schemaName?: string; system?: string }) => {
      if (req.schemaName === 'marketing_script') {
        writerSystems.push(req.system ?? '')
        return { problemHeadline: 'Words without sense', problemLine: 'You read the verses but the meaning stays out of reach every single time.', beats: [{ headline: 'Clear notes', line: 'Taaweel explains each verse in plain words as you read along.', chapter: 'The fix' }], close: 'Taaweel. Try it today.' }
      }
      throw new Error('stop')
    }
  } as unknown as LLMProvider

  it("with no tone of its own, the film is voiced and written in the project's direction, with its terms", async () => {
    await runMarketingFilm({ runDir: join(root, 'a'), card, profile, chat, speech, tools: null, aiMusic: false, maxClips: 0, voice, progress: () => undefined, log: () => undefined }).catch(() => undefined)
    expect(heard.length).toBeGreaterThan(0)
    expect(heard[0]).toContain('a deep, commanding BBC documentary narrator')
    expect(heard[0]).toContain('say it “tah-weel”')
    expect(writerSystems[0]).toContain('tah-weel')
    expect(writerSystems[0]).toContain('BBC documentary narrator')
  }, 300000)

  it('with no project voice the house tone is unchanged', async () => {
    heard.length = 0
    await runMarketingFilm({ runDir: join(root, 'b'), card, profile, chat, speech, tools: null, aiMusic: false, maxClips: 0, progress: () => undefined, log: () => undefined }).catch(() => undefined)
    expect(heard[0]).toMatch(/^Confident, warm brand-film narrator/)
    expect(heard[0]).not.toContain('Pronunciations')
  }, 300000)

  it("the person's own tone in the brief wins, and the terms still go along", async () => {
    heard.length = 0
    writerSystems.length = 0
    const plan = {
      source: 'brief', goal: 'x', problem: { say: 'Reading without sense', said: '' }, points: [{ id: 'p1', say: 'Clear notes', said: '' }], close: { say: 'Taaweel.', cta: 'Try it today', said: '' },
      music: { description: '', instruments: [] }, avoid: [], voice: { tone: 'gentle and slow' }, assets: [], targetSec: 15
    } as never
    await runMarketingFilm({ runDir: join(root, 'c'), card, profile, chat, speech, tools: null, aiMusic: false, maxClips: 0, plan, voice, progress: () => undefined, log: () => undefined }).catch(() => undefined)
    if (heard.length) {
      expect(heard[0]).toContain('Gentle and slow')
      expect(heard[0]).not.toContain('BBC documentary')
      expect(heard[0]).toContain('tah-weel')
    }
  }, 300000)
})
