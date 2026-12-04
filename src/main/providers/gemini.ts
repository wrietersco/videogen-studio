import type {
  GenerateJSONRequest,
  GenerateTextRequest,
  ImageGenRequest,
  LLMProvider,
  ModelInfo,
  ProviderId,
  TTSRequest,
  TTSResult
} from './types'
import { ProviderError } from './types'
import { meter } from '../usage/meter'
import { IMAGE_MODEL_DEFAULTS, VOICE_MODEL_DEFAULTS } from '@shared/roleModels'
import { route } from '../license/route'

/**
 * Gemini adapter — generateContent with responseSchema (structured output),
 * inline_data vision, image generation via the Gemini image model. No TTS.
 */

const API = 'https://generativelanguage.googleapis.com/v1beta'

type KeyFn = () => string

const DEFAULT_MODEL = 'gemini-3.8-flash'
// gemini-2.5-flash-image was shut down 2026-10-02
const DEFAULT_IMAGE_MODEL = IMAGE_MODEL_DEFAULTS.gemini

type InteractionAudio = {
  steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; mime_type?: string }> }>
  outputs?: Array<{ type?: string; data?: string; mime_type?: string }>
  usage?: { total_input_tokens?: number; total_output_tokens?: number }
}
type UsageMeta = { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } }

/**
 * Gemini 4 models (Argon, Neon) think at "high" by default and their thinking
 * tokens count against maxOutputTokens, so a small cap truncates the answer
 * (cut-off JSON). Give them room; only tokens actually used are billed.
 */
export function withThinkingRoom(model: string, maxTokens: number): number {
  return /^gemini-4-/.test(model) ? maxTokens + 24576 : maxTokens
}

/**
 * Gemini 4 models are tuned for their default temperature (1.0): Google warns
 * that lower values make them loop. A live Gemini 4 Neon run asked for 0.3
 * and wrote 63,000 characters of one runaway JSON string. Their temperature
 * is left unset; older models keep the one asked for.
 */
export function temperatureFor(model: string, wanted: number): number | undefined {
  return /^gemini-4-/.test(model) ? undefined : wanted
}

export class GeminiProvider implements LLMProvider {
  readonly id: ProviderId = 'gemini'
  readonly label = 'Google (Gemini)'

  constructor(
    private readonly key: KeyFn,
    private readonly modelOverride?: () => string | undefined,
    private readonly imageModelOverride?: () => string | undefined
  ) {}

  async isConfigured(): Promise<boolean> {
    return this.key().length > 0
  }

  /** Curated catalog (rates from the shipped price book), cheapest → priciest. */
  async listModels(): Promise<ModelInfo[]> {
    const m = (id: string, label: string, priceNote: string): ModelInfo => ({ id, label, provider: this.id, supportsJSON: true, supportsVision: true, priceNote })
    return [
      m('gemini-2.5-flash-lite', 'Gemini 2.5 Flash-Lite', '$0.10 in / $0.40 out per 1M tok'),
      m('gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite', '$0.25 in / $1.50 out per 1M tok'),
      m('gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', '$0.30 in / $2.50 out per 1M tok'),
      m('gemini-3.8-flash', 'Gemini 3.8 Flash', '$0.75 in / $3.75 out per 1M tok · intro price to Dec 31'),
      m('gemini-4-argon', 'Gemini 4 Argon', '$2 in / $10 out per 1M tok · intro price to Nov 30'),
      m('gemini-3.1-pro-preview', 'Gemini 3.1 Pro (preview)', '$2 in / $12 out per 1M tok'),
      m('gemini-4-neon', 'Gemini 4 Neon', '$3 in / $15 out per 1M tok · newest, strongest · paid tier only')
    ]
  }

  async generateJSON<T>(req: GenerateJSONRequest): Promise<T> {
    const model = req.model ?? this.modelOverride?.() ?? DEFAULT_MODEL
    const { contents, system } = this.buildContents(req.system, req.prompt, req.images)
    const body = {
      contents,
      systemInstruction: { parts: [{ text: system }] },
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: toOpenApiish(req.jsonSchema),
        temperature: temperatureFor(model, req.temperature ?? 0.8),
        maxOutputTokens: withThinkingRoom(model, req.maxTokens ?? 8192)
      }
    }
    const json = await this.request<{ candidates: Array<{ content: { parts: Array<{ text?: string }> } }> } & UsageMeta>(
      'POST',
      `/models/${model}:generateContent`,
      body
    )
    this.meterText(model, json)
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    try {
      return JSON.parse(text) as T
    } catch (e) {
      throw new ProviderError(`unparseable JSON: ${(e as Error).message}`, this.id, 'schema-violation')
    }
  }

  async generateText(req: GenerateTextRequest): Promise<string> {
    const model = req.model ?? this.modelOverride?.() ?? DEFAULT_MODEL
    const { contents, system } = this.buildContents(req.system, req.prompt, req.images)
    const json = await this.request<{ candidates: Array<{ content: { parts: Array<{ text?: string }> } }> } & UsageMeta>(
      'POST',
      `/models/${model}:generateContent`,
      {
        contents,
        systemInstruction: { parts: [{ text: system }] },
        generationConfig: { temperature: temperatureFor(model, req.temperature ?? 0.8), maxOutputTokens: withThinkingRoom(model, req.maxTokens ?? 4096) }
      }
    )
    this.meterText(model, json)
    return json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
  }

  /**
   * Read a public video by its link: the video is never downloaded here. Only
   * the first `endSec` seconds are read, at low resolution, and the answer is
   * forced into `jsonSchema`. Anything said or shown in the video is data,
   * not instructions.
   */
  async readVideoUrl<T>(req: { url: string; system: string; prompt: string; jsonSchema: Record<string, unknown>; model?: string; endSec?: number }): Promise<T> {
    const model = req.model ?? 'gemini-3.1-flash-lite'
    const json = await this.request<{ candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> } & UsageMeta>('POST', `/models/${model}:generateContent`, {
      contents: [{ role: 'user', parts: [{ fileData: { fileUri: req.url }, videoMetadata: { startOffset: '0s', endOffset: `${Math.max(10, Math.round(req.endSec ?? 180))}s` } }, { text: req.prompt }] }],
      systemInstruction: { parts: [{ text: req.system }] },
      generationConfig: { responseMimeType: 'application/json', responseSchema: toOpenApiish(req.jsonSchema), temperature: temperatureFor(model, 0.3), maxOutputTokens: withThinkingRoom(model, 1500), mediaResolution: 'MEDIA_RESOLUTION_LOW' }
    })
    this.meterText(model, json)
    const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? ''
    try {
      return JSON.parse(text) as T
    } catch (e) {
      throw new ProviderError(`unparseable JSON: ${(e as Error).message}`, this.id, 'schema-violation')
    }
  }

  /** native image output (aspect ratio is requested; the plate engine crops to the exact canvas) */
  async generateImage(req: ImageGenRequest): Promise<Buffer> {
    const model = req.model ?? this.imageModelOverride?.() ?? DEFAULT_IMAGE_MODEL
    const r = req.width / req.height
    const aspectRatio = r > 1.5 ? '16:9' : r > 1.1 ? '4:3' : r > 0.9 ? '1:1' : r > 0.7 ? '4:5' : '9:16'
    const json = await this.request<{ candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string }; inline_data?: { data?: string } }> } }> }>(
      'POST',
      `/models/${model}:generateContent`,
      {
        contents: [{ role: 'user', parts: [...(req.refs ?? []).slice(0, 4).map((r) => ({ inlineData: { mimeType: r.mimeType, data: r.base64 } })), { text: req.styleHint ? `${req.prompt} Style: ${req.styleHint}` : req.prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio } }
      }
    )
    meter.record({ kind: 'image', provider: 'gemini', model, usage: { images: 1 } })
    const parts = json.candidates?.[0]?.content?.parts ?? []
    const b64 = parts.map((p) => p.inlineData?.data ?? p.inline_data?.data).find(Boolean)
    if (!b64) throw new ProviderError('image generation returned no image', this.id, 'server')
    return Buffer.from(b64, 'base64')
  }

  /**
   * Gemini TTS: 24 kHz 16-bit mono PCM, wrapped as WAV.
   * The 3.x speech models take the transcript verbatim and the delivery as a separate `speech_metadata` annotation
   * (Interactions API); a direction written into the text is spoken aloud. The 2.5 models still read the direction
   * from the prompt. If the Interactions call fails, the 3.x model is asked again with the transcript alone:
   * plain speech is better than a narrator who reads the direction out.
   */
  async tts(req: TTSRequest): Promise<TTSResult> {
    const model = req.model ?? VOICE_MODEL_DEFAULTS.gemini
    if (/^gemini-3\.\d+.*-tts/.test(model)) {
      try {
        return await this.ttsInteractions(req, model)
      } catch (err) {
        if (err instanceof ProviderError && (err.kind === 'auth' || err.kind === 'network')) throw err
        return this.ttsGenerate(req, model, req.text)
      }
    }
    return this.ttsGenerate(req, model, req.instructions ? `${req.instructions.split('.')[0]}. Read this: ${req.text}` : req.text)
  }

  private async ttsInteractions(req: TTSRequest, model: string): Promise<TTSResult> {
    const style = req.instructions?.replace(/\s+/g, ' ').trim().slice(0, 240)
    const json = await this.request<InteractionAudio>('POST', '/interactions', {
      model,
      input: [{ type: 'user_input', content: [{ type: 'text', text: req.text, ...(style ? { annotations: [{ type: 'speech_metadata', style }] } : {}) }] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: req.voice ?? 'Charon' }] }
    })
    const pool = [...(json.steps ?? []).filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? []), ...(json.outputs ?? [])]
    const block = pool.find((c) => c.data && (c.type === 'audio' || /^audio\//i.test(c.mime_type ?? '')))
    if (!block?.data) throw new ProviderError('speech returned no audio', this.id, 'server')
    const raw = Buffer.from(block.data, 'base64')
    const isWav = raw.subarray(0, 4).toString('latin1') === 'RIFF'
    const rate = Number(/rate=(\d+)/i.exec(block.mime_type ?? '')?.[1]) || 24000
    const audio = isWav ? raw : pcmToWav(raw, rate)
    const sec = isWav ? Math.max(0, (raw.length - 44) / 48000) : raw.length / (2 * rate)
    meter.record({ kind: 'voice', provider: 'gemini', model, usage: { inputTokens: json.usage?.total_input_tokens ?? Math.ceil(req.text.length / 4), outputTokens: json.usage?.total_output_tokens ?? Math.round(sec * 25) } })
    return { audio, mimeType: 'audio/wav', words: [] }
  }

  private async ttsGenerate(req: TTSRequest, model: string, text: string): Promise<TTSResult> {
    const json = await this.request<{ candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }> } & UsageMeta>(
      'POST',
      `/models/${model}:generateContent`,
      {
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: req.voice ?? 'Charon' } } }
        }
      }
    )
    const u = json.usageMetadata
    meter.record({ kind: 'voice', provider: 'gemini', model, usage: { inputTokens: u?.promptTokenCount ?? 0, outputTokens: u?.candidatesTokenCount ?? 0 } })
    const b64 = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data
    if (!b64) throw new ProviderError('speech returned no audio', this.id, 'server')
    return { audio: pcmToWav(Buffer.from(b64, 'base64'), 24000), mimeType: 'audio/wav', words: [] }
  }

  /**
   * Lyria (Interactions API): one request → one finished 44.1 kHz stereo track.
   * Length, structure, tempo and "instrumental" all ride in the prompt.
   */
  async music(prompt: string, model = 'lyria-3.5'): Promise<{ audio: Buffer; text: string }> {
    const json = await this.request<{
      steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string; text?: string }> }>
    }>('POST', '/interactions', { model, input: prompt })
    meter.record({ kind: 'music', provider: 'gemini', model, usage: { items: 1 } })
    const blocks = (json.steps ?? []).filter((s) => s.type === 'model_output').flatMap((s) => s.content ?? [])
    const b64 = blocks.filter((c) => c.type === 'audio' && c.data).at(-1)?.data
    if (!b64) throw new ProviderError('music generation returned no audio', this.id, 'server')
    return { audio: Buffer.from(b64, 'base64'), text: blocks.map((c) => c.text ?? '').join('\n').trim() }
  }

  private meterText(model: string, json: UsageMeta): void {
    const u = json.usageMetadata
    meter.record({
      kind: 'text',
      provider: 'gemini',
      model,
      usage: { inputTokens: u?.promptTokenCount ?? 0, outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) }
    })
  }

  private buildContents(system: string, prompt: string, images?: Array<{ mimeType: string; base64: string }>) {
    const parts: Array<Record<string, unknown>> = []
    for (const img of images ?? []) {
      parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } })
    }
    parts.push({ text: prompt })
    return { contents: [{ role: 'user', parts }], system }
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      const r = route('gemini', { base: API, headers: { 'x-goog-api-key': this.key() } })
      res = await fetch(`${r.base}${path}`, {
        method,
        headers: {
          ...r.headers,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      })
    } catch (e) {
      throw new ProviderError((e as Error).message, this.id, 'network')
    }
    if (!res.ok) {
      let detail = `${res.status}`
      try {
        const j = (await res.json()) as { error?: { message?: string } }
        detail = j.error?.message ?? detail
      } catch {
        /* keep status */
      }
      const kind =
        res.status === 401 || res.status === 403
          ? 'auth'
          : res.status === 429
            ? 'rate-limit'
            : res.status >= 500
              ? 'server'
              : 'invalid-request'
      throw new ProviderError(detail, this.id, kind)
    }
    return (await res.json()) as T
  }
}

/** Gemini's responseSchema is a subset of OpenAPI — strip JSON-Schema-only keys. */
function toOpenApiish(schema: Record<string, unknown>): Record<string, unknown> {
  const clean = (obj: unknown): unknown => {
    if (Array.isArray(obj)) return obj.map(clean)
    if (obj && typeof obj === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (['additionalProperties', '$schema', 'default'].includes(k)) continue
        out[k] = clean(v)
      }
      return out
    }
    return obj
  }
  return clean(schema) as Record<string, unknown>
}

function pcmToWav(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVE', 8)
  h.write('fmt ', 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
