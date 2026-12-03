import type { LLMProvider, SpeechProvider } from '../providers/types'

/**
 * Before a Record an app run opens a browser: can the writer and the voice it will use answer at all? A key that is
 * missing, rejected, or out of credit is found here, with the provider named and what to change, not after minutes of
 * rehearsal and recording. Each probe is one tiny call (one word of text, one word of speech).
 */

export interface PreflightResult {
  ready: boolean
  /** the provider each role of this run will use ('text', 'voice', 'music') */
  needs: Record<string, string>
  reason?: string
  fix?: string
  /** probes that could not tell (offline, a busy server): the run goes on */
  warnings?: string[]
}

export interface PreflightEnv {
  /** the AI writer and voice are on for this run */
  useAi: boolean
  chat: LLMProvider | null
  speech: SpeechProvider | null
  /** 'exclusive': each role has one provider and nobody takes over when it fails */
  roleMode?: 'order' | 'exclusive'
  /** AI music was asked for, and the key it needs is there */
  music?: { providerId: string } | null
  timeoutMs?: number
}

const NO_CREDIT = /credit|billing|prepay|prepayment|quota|insufficient|payment required|balance|exhausted|depleted|\b402\b/i

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timed out')), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })

/** 'credit' and 'key' stop the run; anything else (offline, a busy server, a probe the provider does not like) does not */
function judge(err: unknown): { stop: boolean; kind: 'credit' | 'key' | 'other'; message: string } {
  const message = String((err as Error)?.message ?? err).replace(/\s+/g, ' ').slice(0, 300)
  const kind = (err as { kind?: string })?.kind
  if (NO_CREDIT.test(message)) return { stop: true, kind: 'credit', message }
  if (kind === 'auth' || /\b(401|403)\b|api key|invalid key|unauthori[sz]ed|permission denied/i.test(message)) return { stop: true, kind: 'key', message }
  return { stop: false, kind: 'other', message }
}

export async function runPreflight(env: PreflightEnv): Promise<PreflightResult> {
  const needs: Record<string, string> = {}
  const warnings: string[] = []
  if (!env.useAi) return { ready: true, needs }
  const ms = env.timeoutMs ?? 20_000
  const exclusive = env.roleMode === 'exclusive'
  const stop = (role: string, provider: string, j: ReturnType<typeof judge>): PreflightResult => ({
    ready: false,
    needs,
    reason: j.kind === 'credit' ? `The ${role} provider (${provider}) has no credit left: ${j.message}` : `The ${role} provider (${provider}) rejected its key: ${j.message}`,
    fix: j.kind === 'credit'
      ? `Add credit at ${provider}${exclusive ? ', or set Settings → Who does what → roleMode to "order" (it is "exclusive", so no other provider takes over)' : ', or give the role to another provider in Settings → Who does what'}.`
      : `Replace the ${provider} key in Settings → Keys${exclusive ? ', or set roleMode to "order" so another provider can take over' : ''}.`
  })
  if (env.chat) {
    needs.text = env.chat.id
    try {
      await withTimeout(env.chat.generateText({ system: 'Reply with one word.', prompt: 'ok', maxTokens: 8, temperature: 0 }), ms)
    } catch (err) {
      const j = judge(err)
      if (j.stop) return stop('text', env.chat.id, j)
      warnings.push(`The ${env.chat.id} writer could not be tested (${j.message}).`)
    }
  }
  if (env.speech) {
    needs.voice = env.speech.id
    try {
      await withTimeout(env.speech.tts({ text: 'ok', voice: env.speech.defaultVoice() }), ms)
    } catch (err) {
      const j = judge(err)
      if (j.stop) return stop('voice', env.speech.id, j)
      warnings.push(`The ${env.speech.id} voice could not be tested (${j.message}).`)
    }
  }
  if (env.music) needs.music = env.music.providerId
  return { ready: true, needs, ...(warnings.length ? { warnings } : {}) }
}
