import { SavedTo } from '../components/OutputFolder'
import type { OutputCopy } from '@shared/output'
import { ProjectLabel } from '../components/workspace'
import { useEffect, useRef, useState } from 'react'
import { api, type EnhancedPrompt, type JobEvent, type JobInfo, type PipelineEvent, type PlatformId, type PromptTemplate, type StyleFamily } from '../api'
import { ActivityFeed } from '../components/ActivityFeed'
import { EnhanceReview, ShapePicker, TemplateBar } from '../components/PromptTools'
import { PLATFORM_PRESETS } from '@shared/presets'
import { templateSkeleton } from '@shared/promptTemplates'
import { CostReceipt } from '../components/CostReceipt'
import { VideoFeedback } from '../components/VideoFeedback'
import { ErrorCard } from '../components/friendly'
import { estimateVideoCost, fmtUsd } from '@shared/pricing'
import type { AccountState, SettingsView } from '../api'
import { aiVideosLeft } from '../aiAllowance'
import { useAccount } from '../components/Account'
import { BrandPicker } from '../components/BrandKit'
import { parseDirectives, type BrandOverride, type Directive } from '@shared/directives'
import { ReferencePicker, type RefChip } from '../components/References'
import { VideoReference, type VideoChip } from '../components/VideoReference'

/** the apps people know; each one implies a shape (see @shared/shapes) */
const PLATFORMS: Array<{ id: PlatformId; label: string; emoji: string }> = [
  { id: 'tiktok', label: 'TikTok', emoji: '🎵' },
  { id: 'instagram-reels', label: 'Reels / Stories', emoji: '📸' },
  { id: 'youtube-shorts', label: 'YT Shorts', emoji: '▶️' },
  { id: 'youtube', label: 'YouTube', emoji: '📺' },
  { id: 'instagram-feed', label: 'Insta post', emoji: '🖼️' },
  { id: 'facebook-feed', label: 'Facebook', emoji: '👍' },
  { id: 'square', label: 'X · LinkedIn · WhatsApp', emoji: '💬' }
]

type StyleChoice = 'auto' | StyleFamily

const STYLES: Array<{ id: StyleChoice; label: string; emoji: string; hint: string; tint: string }> = [
  { id: 'auto', label: 'Surprise me', emoji: '🪄', hint: 'AI picks the best look', tint: 'bg-grape-soft' },
  { id: 'social', label: 'Bold & hype', emoji: '💥', hint: 'Big words, fast cuts', tint: 'bg-berry-soft' },
  { id: 'explainer', label: 'Clear explainer', emoji: '🧑‍🏫', hint: 'Calm, easy to follow', tint: 'bg-sky-soft' },
  { id: 'motion3d', label: 'Cinematic 3D', emoji: '🧊', hint: 'Shiny 3D, slow camera', tint: 'bg-mint-soft' }
]

const LENGTHS: Array<{ sec: number; label: string }> = [
  { sec: 15, label: '⚡ 15s' },
  { sec: 30, label: '⏱️ 30s' },
  { sec: 60, label: '🎬 60s' }
]

const EXAMPLES: Array<{ emoji: string; prompt: string; platform: PlatformId; style?: StyleFamily }> = [
  { emoji: '☕', prompt: 'Explain how coffee is made, calm and cinematic', platform: 'youtube', style: 'explainer' },
  { emoji: '🕹️', prompt: 'Hype edit about why retro gaming is back', platform: 'tiktok', style: 'social' },
  { emoji: '🚀', prompt: 'Cinematic 3D logo reveal with particles for a sci-fi game', platform: 'instagram-reels', style: 'motion3d' },
  { emoji: '✅', prompt: 'Product intro for a habit tracker app — 30 seconds', platform: 'instagram-reels', style: 'explainer' }
]

/** the friendly progress steps people see while the crew works */
const STEPS: Array<{ emoji: string; label: string; stages: Array<PipelineEvent['stage']> }> = [
  { emoji: '🧠', label: 'Writing the story', stages: ['plan', 'references'] },
  { emoji: '🎨', label: 'Designing scenes', stages: ['direct', 'plates', 'critic', 'revise'] },
  { emoji: '🧩', label: 'Putting it together', stages: ['compose', 'qa', 'custom', 'thumbs'] },
  { emoji: '🎞️', label: 'Rendering video', stages: ['render'] },
  { emoji: '🎉', label: 'Ready!', stages: ['done'] }
]

function stepFor(events: PipelineEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const idx = STEPS.findIndex((s) => s.stages.includes(events[i].stage))
    if (idx >= 0) return idx
  }
  return 0
}

type SceneCard = { kind: string; label: string; durationSec: number; thumb?: string; plate?: string; score?: number }

/** what one job looks like on this screen; several can run at once */
interface JobUi {
  title: string
  events: PipelineEvent[]
  progress: number
  done: { projectId: string; output: string; copy?: OutputCopy } | null
  error: string | null
  notice: string | null
  board: { title: string | null; scenes: SceneCard[]; captured: number } | null
  creative: Extract<PipelineEvent, { stage: 'plan'; status: 'creative' }> | null
}

const emptyJob = (title = ''): JobUi => ({ title, events: [], progress: 0, done: null, error: null, notice: null, board: null, creative: null })

/** one pipeline event lands in that job's card */
function reduceJob(j: JobUi, e: JobEvent): JobUi {
  const next: JobUi = { ...j, events: [...j.events.slice(-120), e] }
  if (e.stage === 'plan' && e.status === 'creative') next.creative = e
  if (e.stage === 'plan' && e.status === 'done') next.board = { title: e.title, scenes: e.sceneCards.map((c) => ({ ...c })), captured: 0 }
  // the director renames each card as it designs the scene; plates preview before frames exist
  if (e.stage === 'direct' && e.status === 'scene' && next.board) {
    next.board = {
      ...next.board,
      scenes: next.board.scenes.map((s, i) =>
        i === e.sceneIndex ? { ...s, label: e.headline, kind: e.widgets.length ? e.widgets.join(' + ') : e.background === 'plate' ? 'plate' : 'hero' } : s
      )
    }
  }
  if (e.stage === 'plates' && e.status === 'scene' && next.board) {
    next.board = { ...next.board, scenes: next.board.scenes.map((s, i) => (i === e.sceneIndex ? { ...s, plate: e.dataUrl } : s)) }
  }
  if (e.stage === 'critic' && e.status === 'scene' && next.board) {
    next.board = { ...next.board, scenes: next.board.scenes.map((s, i) => (i === e.sceneIndex ? { ...s, score: e.score } : s)) }
  }
  if (e.stage === 'thumbs' && e.status === 'progress' && next.board) {
    next.board = {
      ...next.board,
      captured: next.board.captured + 1,
      scenes: next.board.scenes.map((s, i) => (i === e.index ? { ...s, thumb: e.dataUrl } : s))
    }
  }
  if (e.stage === 'render') {
    if (e.status === 'progress') next.progress = e.pct
    if (e.status === 'done') next.progress = 100
    if (e.status === 'failed') next.error = e.error
  }
  if (e.stage === 'pipeline' && e.status === 'failed') next.error = e.error
  if (e.stage === 'pipeline' && e.status === 'cancelled') next.notice = 'Stopped. Nothing is lost — you can finish it later from 🎞️ My videos.'
  if (e.stage === 'done') next.done = { projectId: e.projectId, output: e.output, copy: e.copy }
  return next
}

export default function Studio({ onOpenEditor, onOpenSettings }: { onOpenEditor: () => void; onOpenSettings: () => void }) {
  const [prompt, setPrompt] = useState('')
  const [platform, setPlatform] = useState<PlatformId>('tiktok')
  /** autopilot only: false = the agent picks the shape */
  const [shapeLocked, setShapeLocked] = useState(false)
  const [templates, setTemplates] = useState<PromptTemplate[]>([])
  const [template, setTemplate] = useState<PromptTemplate | null>(null)
  const [enhancing, setEnhancing] = useState(false)
  const [enhanced, setEnhanced] = useState<{ n: number; result: EnhancedPrompt } | null>(null)
  const [enhanceError, setEnhanceError] = useState<string | null>(null)
  /** what the person typed before using an enhanced prompt, for one-click undo */
  const [beforeEnhance, setBeforeEnhance] = useState<{ original: string; used: string } | null>(null)
  const [style, setStyle] = useState<StyleChoice>('auto')
  const [duration, setDuration] = useState(30)
  const [showMore, setShowMore] = useState(false)
  const [showCrew, setShowCrew] = useState(false)
  /** every job this screen has watched, keyed by job id; `focus` is the one on screen */
  const [jobsUi, setJobsUi] = useState<Record<string, JobUi>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const [activeJobs, setActiveJobs] = useState<JobInfo[]>([])
  /** a Make request is on its way (double-click guard); errors that never became a job */
  const [starting, setStarting] = useState(false)
  /** brand kit for the next video ('' = none) */
  const [brandKitId, setBrandKitId] = useState('')
  /** pictures attached to the next video */
  const [refs, setRefs] = useState<RefChip[]>([])
  /** a reference video's rhythm for the next video */
  const [video, setVideo] = useState<VideoChip | null>(null)
  /** where the logo goes for this video, when the prompt said so and the person applied it */
  const [brandOverride, setBrandOverride] = useState<BrandOverride | undefined>()
  const [kitInfo, setKitInfo] = useState<{ hasLogo: boolean } | null>(null)
  /** directive chips the person dismissed */
  const [dismissed, setDismissed] = useState<string[]>([])
  const directives: Directive[] = parseDirectives(prompt, refs.map((r) => ({ path: r.path, name: r.name, role: r.role })), kitInfo).filter((d) => !dismissed.includes(d.id))
  const [startError, setStartError] = useState<string | null>(null)
  const unsubRef = useRef<(() => void) | null>(null)
  const [cfg, setCfg] = useState<(SettingsView & { mode: AccountState['mode'] }) | null>(null)
  const [account] = useAccount()
  useEffect(() => {
    // the settings as the plan allows them, so the estimate shows what will really run
    api.effectiveSettings().then(setCfg).catch(() => setStartError('Could not load your creative settings. Reopen Create to try again.'))
  }, [account?.mode, account?.view?.entitlements.plan])
  const ent = account?.view?.entitlements ?? null
  const aiOn = account?.mode === 'plan' || account?.mode === 'own-keys'
  const aiLeft = account?.mode === 'plan' ? aiVideosLeft(ent?.usage) : null
  /** AI video, or programmatic (free, unlimited, no AI) */
  const [kind, setKind] = useState<'ai' | 'programmatic'>('ai')
  const programmatic = !aiOn || kind === 'programmatic' || aiLeft === 0
  /** on own keys a programmatic video is still never counted, and the user's full engine works on it */
  const ownKeys = account?.mode === 'own-keys'
  const estimate = cfg ? estimateFor(programmatic ? { ...cfg, provider: 'mock' } : cfg, duration) : null
  useEffect(() => {
    api.templates.list().then(setTemplates).catch(() => setTemplates([]))
  }, [])
  const auto = !!cfg?.autopilot
  const platformLabel = PLATFORMS.find((p) => p.id === platform)?.label ?? PLATFORM_PRESETS[platform].label
  const formatLabel = auto
    ? shapeLocked ? `${platformLabel} ${PLATFORM_PRESETS[platform].aspectLabel}` : null
    : [`${platformLabel} ${PLATFORM_PRESETS[platform].aspectLabel}`, `${duration}s`, style === 'auto' ? null : STYLES.find((x) => x.id === style)?.label].filter(Boolean).join(' · ')

  const enhance = async () => {
    if (!prompt.trim() || enhancing) return
    setEnhancing(true)
    setEnhanceError(null)
    const res = await api
      .enhancePrompt({
        idea: prompt.trim(),
        platform: auto && !shapeLocked ? undefined : platform,
        styleHint: auto || style === 'auto' ? undefined : style,
        durationSec: auto ? undefined : duration,
        sections: template?.sections
      })
      .catch((err) => ({ ok: false as const, error: String(err?.message ?? err) }))
    setEnhancing(false)
    if (res.ok) setEnhanced((e) => ({ n: (e?.n ?? 0) + 1, result: res.result }))
    else setEnhanceError(res.error)
  }

  const pickTemplate = (t: PromptTemplate | null) => {
    setTemplate(t)
    if (!t) return
    if (t.platform) {
      setPlatform(t.platform)
      setShapeLocked(true)
    }
    if (t.style) setStyle(t.style)
    if (t.durationSec) setDuration(t.durationSec)
  }

  const saveTemplate = async (name: string, sections: Array<{ label: string; hint: string }>, withFormat: boolean): Promise<string | null> => {
    const res = await api.templates.save({
      name,
      sections,
      ...(withFormat ? { platform, ...(auto ? {} : { durationSec: duration, ...(style === 'auto' ? {} : { style }) }) } : {})
    })
    if (!res.ok) return res.error
    setTemplates(await api.templates.list())
    return null
  }

  useEffect(() => {
    unsubRef.current = api.onEvent((e) => {
      if (!e.jobId) return
      setJobsUi((all) => ({ ...all, [e.jobId!]: reduceJob(all[e.jobId!] ?? emptyJob(), e) }))
    })
    const seen = new Set<string>()
    const take = (list: JobInfo[]) => {
      setActiveJobs(list)
      setJobsUi((all) => {
        const next = { ...all }
        for (const j of list) next[j.id] = next[j.id] ? { ...next[j.id], title: next[j.id].title || j.title } : emptyJob(j.title)
        return next
      })
      // a job this screen has not met yet is the one that was just started: bring it on screen
      const fresh = list.filter((j) => !seen.has(j.id))
      for (const j of list) seen.add(j.id)
      if (fresh.length) setFocus(fresh[fresh.length - 1].id)
    }
    api.jobs().then(take).catch(() => {})
    const offJobs = api.onJobs(take)
    return () => {
      unsubRef.current?.()
      offJobs()
    }
  }, [])

  const generate = async () => {
    if (!prompt.trim() || starting || !cfg || !account || cfg.mode !== account.mode) return
    setStartError(null)
    setStarting(true)
    const res = await api.generate({
      prompt: prompt.trim(),
      platform,
      styleHint: style === 'auto' ? undefined : style,
      durationHintSec: duration,
      shapeLocked: !cfg.autopilot || shapeLocked,
      programmatic,
      brandKitId: brandKitId || undefined,
      video: video?.brief,
      brandOverride: brandKitId ? brandOverride : undefined,
      references: refs.length ? refs.map((r) => ({ path: r.path, role: r.role, note: r.role === 'style' ? undefined : r.note.trim() || undefined })) : undefined
    })
    setStarting(false)
    if (res.ok) {
      setRefs([])
      setVideo(null)
      setBrandOverride(undefined)
      setDismissed([])
    }
    if (!res.ok) {
      setStartError(res.error ?? 'failed to start')
      if (res.code === 'video_quota_exceeded' || res.code === 'monthly_cost_cap' || res.code === 'ai_blocked') setKind('programmatic')
    }
  }

  const stop = async () => {
    await api.cancel(focus ?? undefined)
  }

  /** the job on screen, derived from the per-job cards */
  const cur = focus ? jobsUi[focus] : undefined
  const events = cur?.events ?? []
  const progress = cur?.progress ?? 0
  const done = cur?.done ?? null
  const board = cur?.board ?? null
  const creative = cur?.creative ?? null
  const error = startError ?? cur?.error ?? null
  const notice = cur?.notice ?? null
  const running = Boolean(focus && activeJobs.some((j) => j.id === focus))
  const atCap = activeJobs.length >= 3
  /** every job met this session: the live ones, then the finished ones */
  const knownJobs: Array<{ id: string; title: string; projectId: string | null }> = [
    ...activeJobs.map((j) => ({ id: j.id, title: j.title, projectId: j.projectId })),
    ...Object.keys(jobsUi)
      .filter((id) => !activeJobs.some((a) => a.id === id))
      .map((id) => ({ id, title: jobsUi[id].title, projectId: jobsUi[id].done?.projectId ?? null }))
  ].slice(-6)

  const step = done ? STEPS.length - 1 : stepFor(events)
  const started = running || events.length > 0
  const shown = PLATFORM_PRESETS[creative?.platform ?? platform]
  const wide = shown.width > shown.height

  return (
    <div className="page-bg flex h-full">
      {/* main surface */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-8 pb-16 pt-8">
          <ProjectLabel className="mb-3" />
          <h1 className="text-3xl font-black tracking-tight">
            <span className="float inline-block">✨</span> What should we make today?
          </h1>
          <p className="mt-1 text-[15px] text-ink/60">Describe your video in your own words. We write it, design it, voice it and render it for you.</p>

          {/* 1 · idea */}
          <section className="card mt-6 p-5">
            <StepTitle n={1} color="bg-grape" title="Your idea" />
            <textarea
              data-agent="studio.prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) generate()
              }}
              placeholder="e.g. A fun 30-second video explaining why the sky is blue, for kids"
              className={`field mt-3 w-full resize-y p-4 text-[15px] leading-relaxed ${prompt.split('\n').length > 4 ? 'h-56' : 'h-28'}`}
            />
            {directives.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-2" aria-label="What we understood from your words">
                <span className="text-xs font-bold text-ink/50">We understood:</span>
                {directives.map((d) => (
                  <span key={d.id} className={`inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-xs font-bold ${d.kind === 'blocked' ? 'border-sunny/60 bg-sunny-soft text-ink/80' : 'border-grape/30 bg-grape-soft text-ink'}`} title={d.kind === 'blocked' ? d.why : undefined}>
                    {d.kind === 'blocked' ? `⚠️ ${d.label}: ${d.why}` : d.label}
                    {d.kind !== 'blocked' && (
                      <button
                        onClick={() => {
                          if (d.kind === 'logo') setBrandOverride((o) => ({ ...o, ...d.override }))
                          else setRefs((rs) => rs.map((r) => (r.path === d.path ? { ...r, role: d.role } : r)))
                          setDismissed((x) => [...x, d.id])
                        }}
                        className="rounded-full bg-grape px-2 py-0.5 text-[11px] text-paper hover:brightness-110"
                      >
                        Apply
                      </button>
                    )}
                    <button onClick={() => setDismissed((x) => [...x, d.id])} className="text-ink/40 hover:text-berry" aria-label="Ignore">
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}
            {programmatic && (
              <p className="mt-2 rounded-xl bg-sky-soft px-3 py-2 text-xs leading-relaxed text-ink/70">
                <b>Programmatic tip:</b> it designs from your own words, so the more you give it, the better it gets. Name the thing, say what it does and who it is for, and add real numbers. Or write your own script: one line per scene, starting with a dash or <i>Scene 1:</i>.
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                onClick={enhance}
                disabled={!prompt.trim() || enhancing}
                className="rounded-full border-2 border-grape/40 bg-grape-soft px-4 py-1.5 text-sm font-black text-grape transition-all hover:-translate-y-0.5 hover:border-grape active:scale-95 disabled:opacity-40 disabled:hover:translate-y-0"
                title={prompt.trim() ? 'Rewrite your idea into a brief our video crew understands best — you review it first' : 'Type your idea first'}
              >
                {enhancing ? '⏳ Improving…' : '✨ Improve my prompt'}
              </button>
              <span className="text-xs text-ink/50">{enhancing ? 'Writing a clear brief from your idea…' : 'Turns a rough idea into a clear brief. You review it before anything is made.'}</span>
              {beforeEnhance && prompt === beforeEnhance.used && (
                <button onClick={() => { setPrompt(beforeEnhance.original); setBeforeEnhance(null) }} className="ml-auto text-xs font-bold text-grape hover:underline">
                  ↩ Back to what I wrote
                </button>
              )}
            </div>
            {enhanceError && <div className="mt-2 rounded-xl bg-coral-soft px-3 py-2 text-xs font-semibold text-coral">⚠️ {enhanceError}</div>}
            {template && (
              <div className="slide-up mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-sky-soft px-3 py-2 text-xs text-ink/75">
                <span>
                  {template.emoji} Using <strong>{template.name}</strong> — write your idea, then ✨ Improve fills in: {template.sections.map((x) => x.label).join(' · ')}
                </span>
                <button
                  onClick={() => {
                    if (!prompt.trim() || window.confirm('Replace what you wrote with the empty template?')) setPrompt(templateSkeleton(template))
                  }}
                  className="font-bold text-grape hover:underline"
                >
                  Fill it in myself
                </button>
                <button onClick={() => setTemplate(null)} className="ml-auto font-bold text-ink/50 hover:underline">
                  Stop using it
                </button>
              </div>
            )}
            {enhanced && (
              <EnhanceReview
                key={enhanced.n}
                result={enhanced.result}
                formatLabel={formatLabel}
                busy={enhancing}
                onRetry={enhance}
                onDismiss={() => setEnhanced(null)}
                onUse={(text) => {
                  setBeforeEnhance({ original: prompt, used: text })
                  setPrompt(text)
                  setEnhanced(null)
                }}
                onSaveTemplate={saveTemplate}
              />
            )}
            <TemplateBar
              templates={templates}
              active={template}
              onPick={pickTemplate}
              onRemove={async (t) => {
                await api.templates.remove(t.id)
                if (template?.id === t.id) setTemplate(null)
                setTemplates(await api.templates.list())
              }}
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-ink/50">No idea? Try one:</span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.prompt}
                  onClick={() => {
                    setPrompt(ex.prompt)
                    setPlatform(ex.platform)
                    if (ex.style) setStyle(ex.style)
                  }}
                  className="rounded-full border-2 border-sunny/60 bg-sunny-soft px-3 py-1 text-xs font-semibold text-ink/80 transition-all hover:-translate-y-0.5 hover:border-sunny active:scale-95"
                  title={ex.prompt}
                >
                  {ex.emoji} {ex.prompt.length > 34 ? ex.prompt.slice(0, 32) + '…' : ex.prompt}
                </button>
              ))}
            </div>
          </section>

          <BrandPicker value={brandKitId} onChange={setBrandKitId} onManage={onOpenSettings} override={brandOverride} onOverride={setBrandOverride} onKitInfo={setKitInfo} />

          <ReferencePicker refs={refs} onChange={setRefs} programmatic={programmatic} onMention={(m) => setPrompt((p) => `${p}${p && !/\s$/.test(p) ? ' ' : ''}@${m} `)} />

          <VideoReference value={video} onChange={setVideo} durationSec={duration} />

          {!cfg ? (
            <section className="card mt-4 p-5 text-sm text-ink/60">Loading your creative settings…</section>
          ) : cfg.autopilot ? (
            <section className="card mt-4 p-5">
              <div className="text-base font-black">🪄 Your agent chooses the creative settings</div>
              <p className="mt-2 text-sm leading-relaxed text-ink/65">Describe the audience, platform, length or style if they matter to you. Otherwise, the agent chooses them from your idea and selects the visuals for each scene.</p>
              <p className="mt-2 text-xs text-ink/55">Your selected AI providers and models stay the same. Generation can incur provider charges; the activity and receipt show what was used.</p>
              <div className="mt-4 text-sm font-black">📐 What shape should the video be?</div>
              <div className="mb-2 text-xs text-ink/55">Pick a shape or the app you'll post on — or let the agent decide.</div>
              <ShapePicker
                platform={platform}
                apps={PLATFORMS}
                agentOption={{ on: !shapeLocked, onPick: () => setShapeLocked(false) }}
                onPlatform={(p) => {
                  setPlatform(p)
                  setShapeLocked(true)
                }}
              />
              {creative && <p className="mt-3 text-sm text-ink/75"><strong>Chosen for this video:</strong> {PLATFORMS.find((p) => p.id === creative.platform)?.label ?? creative.platform} · {creative.durationHintSec}s · {STYLES.find((s) => s.id === creative.styleHint)?.label ?? creative.styleHint}. {creative.reason}</p>}
              <button onClick={onOpenSettings} className="mt-3 text-xs font-bold text-grape hover:underline">Manage autonomous mode and AI settings</button>
            </section>
          ) : (
          <>
          {/* 2 · platform */}
          <section className="card mt-4 p-5">
            <StepTitle n={2} color="bg-berry" title="What shape is your video?" />
            <div className="mb-3 mt-1 text-xs text-ink/55">Pick a shape, or just pick the app you'll post on and we'll match it.</div>
            <ShapePicker platform={platform} apps={PLATFORMS} onPlatform={(p) => setPlatform(p)} />
          </section>

          {/* 3 · vibe + length */}
          <section className="card mt-4 p-5">
            <StepTitle n={3} color="bg-sky" title="Pick a vibe" />
            <div className="mt-3 grid grid-cols-4 gap-2">
              {STYLES.map((s) => (
                <button key={s.id} onClick={() => setStyle(s.id)} className={`tile p-3 text-left ${style === s.id ? 'tile-on' : ''}`}>
                  <div className={`flex h-9 w-9 items-center justify-center rounded-xl text-xl ${s.tint}`}>{s.emoji}</div>
                  <div className="mt-2 text-sm font-bold">{s.label}</div>
                  <div className="text-[11px] leading-snug text-ink/50">{s.hint}</div>
                </button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="mr-1 text-sm font-bold">How long?</span>
              {LENGTHS.map((l) => (
                <button
                  key={l.sec}
                  onClick={() => setDuration(l.sec)}
                  className={`rounded-full border-2 px-3.5 py-1 text-sm font-bold transition-all active:scale-95 ${
                    duration === l.sec ? 'border-grape bg-grape text-paper' : 'border-ink/10 bg-card text-ink/70 hover:border-grape/50'
                  }`}
                >
                  {l.label}
                </button>
              ))}
              <button onClick={() => setShowMore((v) => !v)} className="ml-auto text-xs font-bold text-grape hover:underline">
                {showMore ? '▴ Fewer options' : '▾ More options'}
              </button>
            </div>
            {showMore && (
              <div className="slide-up mt-3 rounded-xl bg-paper p-3">
                <div className="flex items-baseline justify-between text-sm">
                  <span className="font-bold">Exact length</span>
                  <span className="font-black text-grape">{duration} seconds</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={90}
                  step={5}
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value))}
                  className="mt-2 w-full accent-grape"
                />
                <div className="text-[11px] text-ink/50">Some platforms have a maximum length — we'll trim to fit automatically.</div>
              </div>
            )}
          </section>
          </>
          )}

          {/* the videos being made — several at once; click one to bring it on screen */}
          {knownJobs.length > 1 && (
            <div className="mt-6 flex flex-wrap items-center gap-2">
              {knownJobs.map((j) => {
                const ui = jobsUi[j.id] ?? emptyJob(j.title)
                const live = activeJobs.some((a) => a.id === j.id)
                const pct = ui.progress > 0 ? `${ui.progress}%` : live ? 'working…' : ui.done ? 'ready' : ui.error ? 'failed' : 'stopped'
                return (
                  <div
                    key={j.id}
                    className={`flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-xs font-bold transition-all ${j.id === focus ? 'border-grape bg-grape-soft text-grape' : 'border-ink/10 bg-card text-ink/65 hover:border-ink/25'}`}
                  >
                    <button onClick={() => setFocus(j.id)} className="max-w-[220px] truncate" title={ui.title || j.title}>
                      {live && <span className="pulse-dot mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-grape align-middle" />}
                      {ui.title || j.title || 'video'} · {pct}
                    </button>
                    {live && (
                      <button onClick={() => api.cancel(j.projectId ?? j.id)} title="Stop this video" className="text-ink/40 hover:text-coral">
                        ✕
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {/* progress */}
          {started && !error && (
            <section className="card slide-up mt-6 p-5">
              <div className="flex items-center gap-2">
                {STEPS.map((s, i) => {
                  const state = i < step || done ? 'done' : i === step ? 'now' : 'todo'
                  return (
                    <div key={s.label} className="flex flex-1 flex-col items-center text-center">
                      <div
                        className={`flex h-11 w-11 items-center justify-center rounded-2xl text-xl transition-all ${
                          state === 'done' ? 'bg-mint-soft' : state === 'now' ? 'wiggle bg-sunny-soft ring-4 ring-sunny/40' : 'bg-ink/5 opacity-40'
                        }`}
                      >
                        {state === 'done' && i !== STEPS.length - 1 ? '✅' : s.emoji}
                      </div>
                      <div className={`mt-1.5 text-[11px] font-bold ${state === 'todo' ? 'text-ink/35' : 'text-ink/80'}`}>{s.label}</div>
                    </div>
                  )
                })}
              </div>
              {running && (
                <>
                  <div className="mt-4 h-3 w-full overflow-hidden rounded-full bg-ink/5">
                    <div className="progress-stripes h-full rounded-full transition-all duration-500" style={{ width: `${Math.max(6, progress || ((step + 0.5) / STEPS.length) * 80)}%` }} />
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-3 text-xs text-ink/55">
                    <span>{progress > 0 ? `Rendering — ${progress}% done` : 'This usually takes a few minutes. You can keep using the app.'}</span>
                    <CostReceipt live compact />
                  </div>
                </>
              )}

              {/* live storyboard */}
              {board && board.scenes.length > 0 && (
                <div className="mt-5">
                  <div className="mb-2 flex items-baseline justify-between gap-3">
                    <div className="text-sm font-bold">🎞️ Your scenes {running && <span className="font-normal text-ink/50">— being made…</span>}</div>
                    {board.title && <div className="truncate text-sm font-black text-grape">“{board.title}”</div>}
                  </div>
                  <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${Math.min(board.scenes.length, wide ? 4 : 7)}, minmax(0, 1fr))` }}>
                    {board.scenes.map((s, i) => {
                      const active = running && progress > 0 && i === Math.min(board.scenes.length - 1, Math.floor((progress / 100) * board.scenes.length))
                      return (
                        <div
                          key={i}
                          className={`pop-in relative overflow-hidden rounded-xl border-2 bg-paper transition-colors ${active ? 'border-berry shadow-[0_0_0_4px_rgba(255,79,154,0.2)]' : 'border-ink/10'}`}
                          style={{ aspectRatio: `${shown.width}/${shown.height}`, animationDelay: `${i * 110}ms` }}
                        >
                          {s.thumb || s.plate ? (
                            <img src={s.thumb ?? s.plate} alt={`scene ${i + 1}`} className={`thumb-in h-full w-full object-cover ${s.thumb ? '' : 'opacity-70'}`} />
                          ) : (
                            <div className={`flex h-full flex-col items-center justify-center gap-1 p-2 ${running ? 'board-sweep' : ''}`}>
                              <div className="text-center text-[10px] font-semibold leading-tight text-ink/60 line-clamp-3">{s.label}</div>
                              {running ? <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-grape" /> : <span className="text-[9px] text-ink/40">{s.durationSec}s</span>}
                            </div>
                          )}
                          <span className="absolute left-1.5 top-1.5 rounded-full bg-card/90 px-1.5 text-[10px] font-black text-ink shadow">{i + 1}</span>
                          {typeof s.score === 'number' && (
                            <span
                              className={`absolute right-1.5 top-1.5 rounded-full px-1.5 text-[10px] font-black text-white shadow ${s.score >= 7 ? 'bg-mint' : 'bg-sunny !text-ink'}`}
                              title="How good our reviewer thinks this scene looks"
                            >
                              {s.score >= 7 ? '👍' : '🔧'} {s.score}/10
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <button onClick={() => setShowCrew((v) => !v)} className="mt-4 text-xs font-bold text-grape hover:underline">
                {showCrew ? '▴ Hide what the AI crew is doing' : '▾ See what the AI crew is doing'}
              </button>
            </section>
          )}

          {error && (
            <div className="mt-6">
              <ErrorCard error={error} onOpenSettings={onOpenSettings} onRetry={prompt.trim() && cfg && !/isometric (?:animation|film|scene)|reviewed isometric animation/i.test(error) ? generate : undefined} />
            </div>
          )}
          {notice && <div className="slide-up mt-4 rounded-2xl border-2 border-sky/30 bg-sky-soft p-4 text-sm font-semibold text-ink/80">✋ {notice}</div>}
          {done && (
            <section className="pop-in mt-4 rounded-3xl border-2 border-mint/40 bg-mint-soft p-5">
              <div className="flex items-center gap-3">
                <div className="text-4xl">🎉</div>
                <div className="min-w-0">
                  <div className="text-lg font-black">Your video is ready!</div>
                  <div className="truncate text-xs text-ink/55" title={done.output}>
                    Saved as {done.output.split(/[\\/]/).pop()}
                  </div>
                  <SavedTo copy={done.copy} />
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <button onClick={() => api.playProject(done.projectId, done.output)} className="btn-primary !px-5 !py-2.5 !text-sm">
                  ▶ Watch it
                </button>
                <button onClick={() => api.revealProject(done.projectId, done.output)} className="btn-ghost !py-2.5">
                  📁 Show the file
                </button>
                <button onClick={onOpenEditor} className="btn-ghost !py-2.5">
                  ✏️ Change a scene
                </button>
              </div>
              <div className="mt-4">
                <CostReceipt projectId={done.projectId} key={done.projectId} />
              </div>
              <VideoFeedback mode="create" videoId={done.projectId} key={done.projectId} />
            </section>
          )}
          {/* go! — sticks to the bottom so the main action is always in reach */}
          <div className="sticky bottom-0 z-10 -mx-2 mt-6 rounded-t-3xl bg-paper px-2 pb-4 pt-2">
            <div className="mb-2 grid grid-cols-2 gap-2 rounded-2xl bg-card p-1.5 shadow-sm">
              <button
                onClick={() => (aiOn ? setKind('ai') : window.dispatchEvent(new Event('videogen:sign-in')))}
                disabled={aiOn && aiLeft === 0}
                className={`rounded-xl px-3 py-2 text-left text-xs font-bold transition-all disabled:opacity-50 ${!programmatic ? 'bg-grape text-paper' : 'text-ink/70 hover:bg-ink/5'}`}
                title={aiOn ? 'Planned, painted and voiced by AI' : 'Sign in to make AI videos'}
              >
                ✨ AI video
                <span className="block text-[11px] font-semibold opacity-80">
                  {!account?.signedIn ? 'Sign in for free AI videos' : account.mode === 'own-keys' ? 'with your own keys' : !aiOn ? (ent?.aiBlockedReason || 'Not available') : aiLeft === null ? `${ent?.label} · unlimited` : `${ent?.label} · ${aiLeft} left this month`}
                </span>
              </button>
              <button
                onClick={() => setKind('programmatic')}
                className={`rounded-xl px-3 py-2 text-left text-xs font-bold transition-all ${programmatic ? 'bg-mint text-paper' : 'text-ink/70 hover:bg-ink/5'}`}
                title={ownKeys ? 'Never counted: your own writer, code model and media keys make it — world-class scenes, billed only by your providers' : 'Made on your PC from templates and free stock — no AI'}
              >
                {ownKeys ? '⚙️ Programmatic+' : '⚙️ Programmatic'}
                <span className="block text-[11px] font-semibold opacity-80">{ownKeys ? 'Not counted · your keys make the art' : 'Free · basic graphics · no AI'}</span>
              </button>
            </div>
          <div className="flex gap-2">
            {running && (
              <button
                onClick={stop}
                className="flex-1 rounded-2xl border-2 border-coral/40 bg-coral-soft py-4 text-lg font-black text-coral transition-all hover:bg-coral hover:text-white"
              >
                ✋ Stop this video
              </button>
            )}
            <button
              data-agent="studio.make-video"
              onClick={generate}
              disabled={!prompt.trim() || !cfg || !account || cfg.mode !== account.mode || starting || atCap}
              className="btn-primary flex-1 !rounded-2xl !py-4 !text-lg"
              title={atCap ? '3 videos are already being made — stop one or wait' : prompt.trim() ? 'Ctrl+Enter works too' : 'Type your idea first'}
            >
              {starting ? '⏳ Starting…' : activeJobs.length > 0 ? '🎬 Make another video' : '🎬 Make my video'}
            </button>
          </div>
            <div className="mx-auto mt-2 w-fit rounded-full bg-card/90 px-3 py-1 text-center text-xs text-ink/60 shadow-sm">
              {atCap
                ? '⏳ 3 videos are being made at once — stop one or wait for it to finish'
                : !prompt.trim()
                ? activeJobs.length > 0 ? '👆 Type another idea to make a second video at the same time' : '👆 Type your idea above to get started'
                : programmatic
                  ? ownKeys
                    ? '🎨 Not counted: your own AI writes it, your code model authors the scenes and your keys make the media. Provider charges appear as it works.'
                    : '🆓 Basic graphics made on your PC; visuals may not illustrate the subject.'
                : account?.mode === 'plan'
                  ? `🎟️ Uses 1 of your ${aiLeft ?? '∞'} AI videos this month · editing it later is included`
                : cfg?.autopilot
                  ? shapeLocked
                    ? `🧾 Your ${PLATFORM_PRESETS[platform].aspectLabel} shape is kept; the agent chooses the rest. Actual provider charges appear as it works.`
                    : '🧾 The agent chooses the format and media; actual provider charges appear as it works.'
                : estimate
                  ? estimate.usd === 0
                    ? '🆓 Free with your current settings'
                    : `🧾 About ${fmtUsd(estimate.usd)}, billed to your own key · reusing your library makes it cheaper`
                  : null}
            </div>
          </div>
        </div>
      </div>

      {/* behind the scenes — only when asked for */}
      {showCrew && started && (
        <aside className="slide-in-right m-3 ml-0 flex w-[340px] shrink-0 flex-col overflow-hidden rounded-3xl border-2 border-ink/10 bg-card">
          <ActivityFeed events={events} running={running} onClose={() => setShowCrew(false)} />
        </aside>
      )}
    </div>
  )
}

function StepTitle({ n, color, title }: { n: number; color: string; title: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className={`step-dot ${color}`}>{n}</span>
      <span className="text-base font-black">{title}</span>
    </div>
  )
}

const DEFAULT_CHAT: Record<string, string> = { openai: 'gpt-6-luna', anthropic: 'claude-sonnet-5-5', gemini: 'gemini-3.8-flash' }
const DEFAULT_IMAGE: Record<string, string> = { openai: 'gpt-image-2.5-sunburst', gemini: 'gemini-3.1-flash-image' }
const DEFAULT_VOICE: Record<string, string> = { openai: 'gpt-4o-mini-tts', gemini: 'gemini-2.5-flash-preview-tts', elevenlabs: 'eleven_flash_v2_5' }

/** rough cost for one video with the current picks ('auto' media resolves to the brain's provider) */
function estimateFor(s: SettingsView, durationSec: number): { usd: number; label: string } {
  if (s.provider === 'mock') return { usd: 0, label: 'the free engine' }
  const chatModel = s.models[s.provider] || DEFAULT_CHAT[s.provider]
  const pick = (v: string, defaults: Record<string, string>) => {
    if (!v || v === 'none' || v === 'stock' || v.startsWith('builtin') || v === 'library') return undefined
    if (v === 'auto') return defaults[s.provider]
    const [p, m] = v.split(':')
    return m || defaults[p]
  }
  const imageModel = pick(s.media?.image ?? 'auto', DEFAULT_IMAGE)
  const voiceModel = pick(s.media?.voice ?? 'auto', DEFAULT_VOICE)
  const videoModel = (s.media?.video ?? '').startsWith('gemini:') ? s.media.video.split(':')[1] : undefined
  const usd = estimateVideoCost({ chatModel, imageModel, voiceModel, videoModel, durationSec, directed: s.craft !== 'classic' })
  return { usd, label: [chatModel, imageModel, voiceModel, videoModel].filter(Boolean).join(' + ') }
}
