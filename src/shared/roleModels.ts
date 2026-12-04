import type { ProviderId } from '../main/providers/types'
import type { ProviderRole } from './providerRoles'

/**
 * The ONE place that says which model runs a job for a provider. The
 * Settings → Who does what table and the runtime (media router, registry
 * calls) both read it, so the table can never drift from what really runs.
 */

export const IMAGE_MODEL_DEFAULTS: Record<string, string> = { openai: 'gpt-image-2.5-sunburst', gemini: 'gemini-3.1-flash-image' }
export const VOICE_MODEL_DEFAULTS: Record<string, string> = { openai: 'gpt-4o-mini-tts', gemini: 'gemini-2.5-flash-preview-tts' }
export const VIDEO_MODEL_DEFAULT = 'gemini-omni-1.1-flash'
export const TRANSCRIBE_MODEL = 'whisper-1'
export const CHAT_MODEL_DEFAULTS: Record<string, string> = { openai: 'gpt-6-luna', anthropic: 'claude-sonnet-5-5', gemini: 'gemini-3.8-flash', deepseek: 'deepseek-flash' }
/** DeepSeek chat models that cannot look at pictures */
export const DEEPSEEK_TEXT_ONLY = ['deepseek-v4-pro']

export interface RoleModelSettings {
  models: Record<string, string>
  media?: { image?: string; voice?: string; music?: string; video?: string }
}

function mediaModel(choice: string | undefined, pid: string): string | undefined {
  const [p, ...rest] = (choice ?? '').split(':')
  const m = rest.join(':')
  return p === pid && m ? m : undefined
}

/** the model the video-clip engine runs (media.video's model when it is a Gemini pick, else the default) */
export function clipModelFor(media: RoleModelSettings['media']): string {
  return mediaModel(media?.video, 'gemini') ?? VIDEO_MODEL_DEFAULT
}

/** the model the voice engine runs for provider `pid` */
export function voiceModelFor(pid: string, media: RoleModelSettings['media']): string {
  return mediaModel(media?.voice, pid) ?? VOICE_MODEL_DEFAULTS[pid] ?? ''
}

/** the model the painter runs for provider `pid`: the explicit Pictures pick, else the Settings model, else the default */
export function imageModelFor(pid: string, s: RoleModelSettings): string {
  return mediaModel(s.media?.image, pid) ?? (s.models[`${pid}-image`] || IMAGE_MODEL_DEFAULTS[pid] || '')
}

export interface RoleModel {
  model: string
  /** a vision job on a model that cannot look at pictures: the runtime refuses it */
  blind?: boolean
  /** the engine pick below (Pictures / Narrator voice / Video clips) names another provider, so that one runs this job, not this cell */
  overriddenBy?: string
}

/** the provider an explicit engine pick sends a generation job to (null → 'auto', 'none', stock, or a non-table provider) */
function explicitEngine(role: ProviderRole, media: RoleModelSettings['media']): string | null {
  const choice = role === 'image-gen' ? media?.image : role === 'audio-gen' ? media?.voice : role === 'video-gen' ? media?.video : undefined
  const p = (choice ?? '').split(':')[0]
  return ['openai', 'anthropic', 'gemini', 'deepseek'].includes(p) ? p : null
}

/** the model that runs `role` when it is given to provider `pid` */
export function roleModel(pid: ProviderId, role: ProviderRole, s: RoleModelSettings): RoleModel {
  const engine = explicitEngine(role, s.media)
  if (engine && engine !== pid) return { model: roleModelRaw(pid, role, s).model, overriddenBy: engine }
  return roleModelRaw(pid, role, s)
}

function roleModelRaw(pid: ProviderId, role: ProviderRole, s: RoleModelSettings): RoleModel {
  if (role === 'image-gen') return { model: imageModelFor(pid, s) }
  if (role === 'video-gen') return { model: pid === 'gemini' ? clipModelFor(s.media) : '' }
  if (role === 'audio-gen') return { model: voiceModelFor(pid, s.media) }
  if (role === 'audio-process') return { model: pid === 'openai' ? TRANSCRIBE_MODEL : '' }
  const chat = s.models[pid] || CHAT_MODEL_DEFAULTS[pid] || ''
  if ((role === 'image-process' || role === 'video-process') && pid === 'deepseek' && DEEPSEEK_TEXT_ONLY.includes(chat)) return { model: chat, blind: true }
  return { model: chat }
}
