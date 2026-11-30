import { ProjectLabel, useInProject } from '../components/workspace'
import { MoveToProjectDialog } from '../components/MoveToProject'
import { workspaceOf } from '@shared/workspace'
import { confirmDelete, SavedTo } from '../components/OutputFolder'
import { useEffect, useRef, useState } from 'react'
import { api, type BusinessProfile, type MarketEvent, type MarketJob, type MarketRunRecord, type MarketStage, type VideoCard } from '../api'
import { Section } from '../components/ui'
import { POST_APPS, shapeById, shapeOf } from '@shared/shapes'
import type { PlatformId } from '@shared/spec'
import type { CapabilityReport, DecisionRequest, SegmentCheck } from '@shared/agentBrief'
import type { MarketPlan, MarketReport } from '@shared/marketBrief'
import { DecisionPanel, ReportPanel, autopilotLines } from './PariPanels'
import { MarketPlanPanel, ReviseBox, RevisionSummary } from './MarketPanels'
import { VideoFeedback } from '../components/VideoFeedback'

/**
 * Market your business: type the website address, and the engine reads the
 * site, takes the brand and writes problem–solution video ideas. The ideas are
 * editable; one button turns any of them into a film with the same engine
 * that records apps (without the recording part).
 */

interface Live {
  businessId: string
  job: MarketJob
  runId?: string
  cardId?: string
  stage?: MarketStage
  message?: string
  logs: string[]
  error?: string
  run?: MarketRunRecord
  /** the job has ended (done, failed or stopped); its plan and report stay on screen until closed */
  finished?: boolean
  plan?: { plan: MarketPlan; capabilities: CapabilityReport }
  checks: Record<string, SegmentCheck>
  decide?: DecisionRequest[]
  report?: MarketReport
}

const ANALYZE_STAGES: Array<{ id: MarketStage; label: string }> = [
  { id: 'fetch', label: 'Opening the website' },
  { id: 'read', label: 'Reading the pages' },
  { id: 'brand', label: 'Taking the brand' },
  { id: 'ideas', label: 'Writing the video ideas' }
]
const FILM_STAGES: Array<{ id: MarketStage; label: string }> = [
  { id: 'plan', label: 'Reading your brief' },
  { id: 'script', label: 'Writing the story' },
  { id: 'voice', label: 'Recording the voice-over' },
  { id: 'media', label: 'Choosing the elements' },
  { id: 'assemble', label: 'Building the film' }
]

/** the edits of one card, kept locally until they are saved on the way out of the field */
type Draft = { title?: string; problem?: string; solution?: string; cta?: string; brief?: string }

export default function MarketBusiness({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [allBusinesses, setBusinesses] = useState<BusinessProfile[]>([])
  /** only the current project's businesses; follows the project switcher */
  const { shown, state: wsState, current: wsCurrent } = useInProject(allBusinesses)
  const businesses = shown ?? []
  const [moving, setMoving] = useState(false)
  const [runs, setRuns] = useState<MarketRunRecord[]>([])
  const [ai, setAi] = useState<{ available: boolean; reason?: string }>({ available: true })
  const [sel, setSel] = useState<string>('')
  const [domain, setDomain] = useState('')
  const [live, setLive] = useState<Live | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [siteMd, setSiteMd] = useState<string | null>(null)
  const formRef = useRef({ sel, domain })
  formRef.current = { sel, domain }

  const refresh = () =>
    api.market
      .state()
      .then((s) => {
        setBusinesses(s.businesses)
        setRuns(s.runs)
        setAi(s.ai)
      })
      .catch(() => undefined)

  // the open business follows the project switcher: one of another project is closed, and the first of this one opens
  const shownKey = businesses.map((b) => b.id).join('|')
  useEffect(() => {
    if (!wsState || (live && !live.finished)) return
    const cur = formRef.current.sel
    if (cur && businesses.some((b) => b.id === cur)) return
    setSel(businesses[0]?.id ?? '')
    setDomain(businesses[0]?.domain ?? '')
    setLive(null)
    setSiteMd(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey, wsState?.activeId])

  useEffect(() => {
    void refresh()
    return api.market.onEvent((raw) => {
      const e = raw as MarketEvent
      if (e.kind === 'pari-plan') return setLive((l) => (l && l.runId === e.runId ? { ...l, plan: { plan: e.plan, capabilities: e.capabilities }, checks: {} } : l))
      if (e.kind === 'pari-check') return setLive((l) => (l && l.runId === e.runId ? { ...l, checks: { ...l.checks, [e.check.segment]: e.check } } : l))
      if (e.kind === 'pari-report') return setLive((l) => (l && l.runId === e.runId ? { ...l, report: e.report } : l))
      if (e.kind === 'pari-decide') {
        // autopilot already chose: the choices go to the log, no question
        if (e.auto) return setLive((l) => (l && l.runId === e.runId ? { ...l, logs: [...l.logs, ...autopilotLines(e.requests)].slice(-40) } : l))
        return setLive((l) => (l && l.runId === e.runId ? { ...l, decide: e.requests } : l))
      }
      if (e.kind === 'started') setLive({ businessId: e.businessId, job: e.job, runId: e.runId, cardId: e.cardId, logs: [], checks: {} })
      else if (e.kind === 'stage') setLive((l) => (l && l.businessId === e.businessId && l.job === e.job ? { ...l, stage: e.stage, message: e.message } : l))
      else if (e.kind === 'log') setLive((l) => (l && l.businessId === e.businessId && l.job === e.job ? { ...l, logs: [...l.logs, e.message].slice(-40) } : l))
      else if (e.kind === 'done') {
        if (e.job === 'analyze') setLive(null)
        else setLive((l) => (l ? { ...l, run: e.run, finished: true } : l))
        void refresh()
      } else {
        setLive((l) => (l ? { ...l, error: e.kind === 'failed' ? e.error : undefined, finished: true, decide: undefined } : l))
        void refresh()
      }
    })
  }, [])

  const profile = businesses.find((b) => b.id === sel) ?? null
  const running = !!live && !live.finished
  const busyHere = running && live.businessId === sel
  const filmRun = live?.job === 'film' ? runs.find((r) => r.id === live.runId) ?? (live.run ? [live.run] : [])[0] : null

  const save = async () => {
    setError(null)
    const r = await api.market.save(domain.trim())
    if (!r.ok) {
      setError(r.error)
      return null
    }
    setSel(r.businessId)
    setSiteMd(null)
    await refresh()
    return r.businessId
  }

  /** commit one card's edits, then (optionally) start its film */
  const commit = async (card: VideoCard, what: 'save' | 'make') => {
    const d = drafts[card.id] ?? {}
    const patch: Draft = {}
    for (const k of ['title', 'problem', 'solution', 'cta', 'brief'] as const) if (d[k] !== undefined && d[k] !== card[k]) patch[k] = d[k]
    if (Object.keys(patch).length) {
      const r = await api.market.updateCard(sel, card.id, patch)
      if (!r.ok) {
        setError(r.error)
        return false
      }
      setBusinesses((bs) => bs.map((b) => (b.id === sel ? r.profile : b)))
      setDrafts((ds) => {
        const next = { ...ds }
        delete next[card.id]
        return next
      })
    }
    if (what === 'make') {
      const r = await api.market.start(sel, card.id)
      if (!r.ok) setError(r.error)
    }
    return true
  }

  /** where a card's film will be posted (its shape); saved at once */
  const setPlatform = async (card: VideoCard, platform: PlatformId) => {
    const r = await api.market.updateCard(sel, card.id, { platform })
    if (!r.ok) return setError(r.error)
    setBusinesses((bs) => bs.map((b) => (b.id === sel ? r.profile : b)))
  }

  /** make a finished film again with the changes typed */
  const revise = async (runId: string, request: string): Promise<boolean> => {
    setError(null)
    const r = await api.market.revise(runId, request)
    if (!r.ok) setError(r.error)
    return r.ok
  }

  const field = (card: VideoCard, k: keyof Draft, value: string) => setDrafts((ds) => ({ ...ds, [card.id]: { ...ds[card.id], [k]: value } }))
  const valueOf = (card: VideoCard, k: keyof Draft): string => drafts[card.id]?.[k] ?? card[k] ?? ''

  return (
    <div className="page-bg h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-8 pb-20 pt-8">
        <ProjectLabel className="mb-3" />
        <h1 className="text-3xl font-black tracking-tight">
          <span className="float inline-block">📣</span> Market my business
        </h1>
        <p className="mt-1 max-w-3xl text-[15px] text-ink/60">
          Type your website address. We read your pages, take your brand, and write problem–solution video ideas you can edit. One button turns any idea into a short film — the engine picks the elements (animated scenes, AI pictures, AI clips, voice, music) itself.
        </p>

        {wsState && !businesses.length && sel === '' && (
          <div className="mt-4 rounded-2xl border-2 border-dashed border-ink/15 p-4 text-center text-sm text-ink/55" data-testid="empty-project">
            No businesses in {wsCurrent?.name ?? 'this project'} yet. Type a website address below to add one.
          </div>
        )}

        {/* saved businesses */}
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {businesses.map((b) => (
            <button
              key={b.id}
              disabled={running}
              onClick={() => { setSel(b.id); setDomain(b.domain); setLive(null); setError(null); setSiteMd(null) }}
              className={`rounded-full border-2 px-3 py-1 text-xs font-bold ${sel === b.id ? 'border-grape bg-grape text-white' : 'border-ink/10 bg-white text-ink/70 hover:border-grape/50'}`}
            >
              {b.name || b.domain}
            </button>
          ))}
          <button disabled={running} onClick={() => { setSel(''); setDomain(''); setLive(null); setError(null); setSiteMd(null) }} className="btn-ghost !px-3 !py-1 !text-xs">
            ➕ New business
          </button>
        </div>

        <div className="mt-5 space-y-5">
          <Section icon="🌐" title="Your business" hint="The website address of the business. Saving it reads the site once; you can re-read it any time.">
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Website address" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com" className="field flex-1 px-4 py-2.5 text-sm" />
              <button disabled={running || !domain.trim()} onClick={() => void save()} className="btn-primary !py-2.5">
                {profile?.about ? '🔁 Re-read the site' : '💾 Save and read the site'}
              </button>
            </div>
            {!ai.available && (
              <div className="mt-2 text-xs font-semibold text-ink/50">
                — {ai.reason} The free engine still reads the site and writes starting-point cards.{' '}
                <button className="underline" onClick={onOpenSettings}>
                  Open settings
                </button>
              </div>
            )}
          </Section>

          {error && <div className="rounded-xl bg-coral-soft px-4 py-3 text-sm font-semibold text-ink/80">{error}</div>}

          {busyHere && <JobPanel live={live!} stages={live!.job === 'analyze' ? ANALYZE_STAGES : FILM_STAGES} />}
          {live && live.businessId === sel && live.job === 'film' && (
            <div>
              {live.plan && <MarketPlanPanel plan={live.plan.plan} capabilities={live.plan.capabilities} checks={live.checks} />}
              {live.decide && !live.finished && <DecisionPanel key={live.decide.map((d) => d.id).join('|')} requests={live.decide} send={api.market.decide} onAnswered={() => setLive((l) => (l ? { ...l, decide: undefined } : l))} />}
              {live.report && <ReportPanel report={live.report} />}
              {live.report?.revision && <RevisionSummary revision={live.report.revision} />}
              {live.finished && (
                <div className="mt-3 flex justify-end">
                  <button onClick={() => setLive(null)} className="btn-ghost !px-3 !py-1 !text-xs">Close this</button>
                </div>
              )}
            </div>
          )}

          {profile && profile.about && (
            <>
              <Section icon="🏢" title={profile.name} hint={profile.domain}>
                <div className="space-y-3">
                  {profile.tagline && <div className="text-lg font-black">{profile.tagline}</div>}
                  <p className="text-sm text-ink/70">{profile.about}</p>
                  {profile.services.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {profile.services.map((s, i) => (
                        <span key={i} title={s.summary + (s.benefits.length ? `\n${s.benefits.join('\n')}` : '')} className="rounded-full border-2 border-ink/10 bg-white px-3 py-1 text-xs font-bold text-ink/70">
                          {s.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    {profile.brand.colors.slice(0, 6).map((c, i) => (
                      <span key={i} className="inline-block h-5 w-5 rounded-full border border-ink/10" style={{ background: c }} title={c} />
                    ))}
                    <span className="text-xs text-ink/45">colours taken from the site</span>
                  </div>
                  {profile.notes.length > 0 && <div className="text-xs text-ink/50">{profile.notes.join(' ')}</div>}
                  <details onToggle={(e) => e.currentTarget.open && api.market.siteMd(profile.id).then((r) => setSiteMd(r.ok ? r.md : (r.error ?? 'The site read could not be opened'))).catch(() => undefined)}>
                    <summary className="cursor-pointer text-xs font-bold text-ink/60">📄 What we read</summary>
                    <pre className="mt-2 max-h-64 overflow-auto rounded-xl bg-ink/5 p-3 text-[11px] leading-relaxed">{siteMd ?? 'reading…'}</pre>
                  </details>
                </div>
              </Section>

              <Section icon="🎬" title="Video ideas" hint="Editable starting points. Changes are kept as you leave a field; Create video makes the film.">
                <div className="mb-4 grid gap-2 sm:grid-cols-2" aria-label="How the agent decides">
                  {([['ask', 'Ask me before choosing models (recommended)', 'You see a few plain choices, with the best one picked for you.'], ['autopilot', 'Autopilot: decide for me and tell me after', 'It picks the best option itself and lists what it chose in the log.']] as const).map(([id, label, hint]) => {
                    const on = (profile.agentMode ?? 'ask') === id
                    return (
                      <button key={id} disabled={running} onClick={async () => { const r = await api.market.setMode(profile.id, id); if (!r.ok) setError(r.error); else setBusinesses((bs) => bs.map((b) => (b.id === profile.id ? r.profile : b))) }} aria-pressed={on} className={`rounded-xl border-2 px-3 py-2 text-left ${on ? 'border-grape bg-grape-soft' : 'border-ink/10 hover:border-grape/50'}`}>
                        <div className="text-sm font-bold">{on ? '●' : '○'} {label}</div>
                        <div className="ml-5 text-xs text-ink/60">{hint}</div>
                      </button>
                    )
                  })}
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  {profile.cards.map((card, i) => (
                    <div key={card.id} className={`card p-4 ${filmRun && live?.cardId === card.id ? 'ring-2 ring-grape' : ''}`}>
                      <div className="flex items-center gap-2">
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-grape-soft text-xs font-black text-ink/70">{i + 1}</span>
                        <input aria-label="Video title" value={valueOf(card, 'title')} onChange={(e) => field(card, 'title', e.target.value)} onBlur={() => void commit(card, 'save')} maxLength={80} className="field !border-transparent !px-1 !py-0.5 w-full text-sm font-bold hover:!border-ink/10 focus:!border-grape" />
                        <button
                          title="Remove this idea"
                          disabled={running}
                          onClick={async () => {
                            if (!window.confirm('Remove this video idea?')) return
                            const r = await api.market.removeCard(sel, card.id)
                            if (!r.ok) setError(r.error)
                            else setBusinesses((bs) => bs.map((b) => (b.id === sel ? r.profile : b)))
                          }}
                          className="rounded px-1.5 text-ink/40 hover:bg-coral-soft hover:text-coral"
                        >
                          ✕
                        </button>
                      </div>
                      <div className="mt-3 space-y-2">
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wide text-ink/40">The problem</div>
                          <textarea aria-label="The problem" value={valueOf(card, 'problem')} onChange={(e) => field(card, 'problem', e.target.value)} onBlur={() => void commit(card, 'save')} rows={3} className="field mt-1 w-full px-3 py-1.5 text-sm" />
                        </div>
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wide text-ink/40">The solution</div>
                          <textarea aria-label="The solution" value={valueOf(card, 'solution')} onChange={(e) => field(card, 'solution', e.target.value)} onBlur={() => void commit(card, 'save')} rows={3} className="field mt-1 w-full px-3 py-1.5 text-sm" />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wide text-ink/40">Call to action</span>
                          <input aria-label="Call to action" value={valueOf(card, 'cta')} onChange={(e) => field(card, 'cta', e.target.value)} onBlur={() => void commit(card, 'save')} maxLength={60} className="field flex-1 px-3 py-1 text-sm" />
                        </div>
                        <div>
                          <div className="text-[11px] font-bold uppercase tracking-wide text-ink/40">Your brief for this video (optional)</div>
                          <textarea
                            aria-label="Your brief for this video"
                            value={valueOf(card, 'brief')}
                            onChange={(e) => field(card, 'brief', e.target.value)}
                            onBlur={() => void commit(card, 'save')}
                            rows={3}
                            maxLength={2000}
                            placeholder={'Anything this film must say or show, in your own words. For example: Open with an AI video of a leaking pipe at night. Say we answer calls within the hour. Do not mention prices. Warm Arabic voice, calm music with oud, about 20 seconds for Reels.'}
                            className="field mt-1 w-full px-3 py-1.5 text-sm"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="whitespace-nowrap text-[11px] font-bold uppercase tracking-wide text-ink/40">Post to</span>
                          <select aria-label="Where it will be posted" value={card.platform ?? 'youtube'} onChange={(e) => void setPlatform(card, e.target.value as PlatformId)} className="field flex-1 px-3 py-1 text-sm">
                            {POST_APPS.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.emoji} {a.label} · {shapeById(shapeOf(a.id)).label} {shapeOf(a.id)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-2">
                        {card.video ? (
                          <div className="flex items-center gap-2">
                            <button onClick={() => void api.market.play(card.runId!)} className="btn-ghost !px-3 !py-1 !text-xs">▶ Play</button>
                            <button onClick={() => void api.market.reveal(card.runId!)} className="btn-ghost !px-3 !py-1 !text-xs">📂 Show</button>
                          </div>
                        ) : (
                          <span />
                        )}
                        <button disabled={running} onClick={() => void commit(card, 'make')} className="btn-primary !px-4 !py-1.5 !text-sm">
                          🎥 {card.video ? 'Make it again' : 'Create video'}
                        </button>
                      </div>
                      {card.video && card.runId && runs.some((r) => r.id === card.runId && r.status === 'done') && <ReviseBox disabled={running} onRevise={(text) => revise(card.runId!, text)} />}
                      {card.video && card.runId && runs.some((r) => r.id === card.runId && r.status === 'done') && <VideoFeedback mode="market" videoId={card.runId} />}
                      {live?.cardId === card.id && live.job === 'film' && live.error && <div className="mt-2 rounded-lg bg-coral-soft px-3 py-2 text-xs font-semibold text-ink/80">{live.error}</div>}
                      {live?.cardId === card.id && live.job === 'film' && live.run?.notes.length ? <div className="mt-2 text-xs text-ink/50">{live.run.notes.join(' · ')}</div> : null}
                    </div>
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    disabled={running}
                    onClick={async () => {
                      const r = await api.market.addCard(sel)
                      if (!r.ok) setError(r.error)
                      else setBusinesses((bs) => bs.map((b) => (b.id === sel ? r.profile : b)))
                    }}
                    className="btn-ghost !px-4 !py-1.5 !text-sm"
                  >
                    ➕ Add an idea
                  </button>
                  <button
                    disabled={running || !ai.available}
                    onClick={async () => {
                      const r = await api.market.moreIdeas(sel)
                      if (!r.ok) setError(r.error)
                      else setBusinesses((bs) => bs.map((b) => (b.id === sel ? r.profile : b)))
                    }}
                    className="btn-ghost !px-4 !py-1.5 !text-sm"
                    title={ai.available ? undefined : ai.reason}
                  >
                    ♻️ More ideas {ai.available ? '' : '(needs the AI writer)'}
                  </button>
                </div>
              </Section>
            </>
          )}

          {profile && runs.filter((r) => r.businessId === profile.id).length > 0 && (
            <Section icon="🎞️" title="Earlier films" hint="Every film made for this business.">
              {/* a grid of cards, each with a small picture from its film */}
              <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                {runs
                  .filter((r) => r.businessId === profile.id)
                  .map((r) => (
                    <div key={r.id} className="card overflow-hidden text-sm">
                      <FilmPreview run={r} />
                      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                        <span>{r.status === 'done' ? '✅' : r.status === 'running' ? '⏳' : '❌'}</span>
                        <span className="min-w-0 flex-1 truncate font-semibold" title={profile.cards.find((c) => c.id === r.cardId)?.title ?? 'A video idea'}>{profile.cards.find((c) => c.id === r.cardId)?.title ?? 'A video idea'}</span>
                        <span className="w-full text-xs text-ink/45">{new Date(r.startedAt).toLocaleString()}{r.durationSec ? ` · ${Math.round(r.durationSec)}s` : ''}</span>
                        {r.status === 'done' && (
                          <span className="flex items-center gap-1">
                            <button onClick={() => void api.market.play(r.id)} className="btn-ghost !px-3 !py-1 !text-xs">▶ Play</button>
                            <button onClick={() => void api.market.reveal(r.id)} className="btn-ghost !px-3 !py-1 !text-xs">📂 Show</button>
                            <button
                              onClick={async () => {
                                const ask = await confirmDelete('market', r.id, 'Delete this film and its working files?')
                                if (!ask.yes) return
                                const del = await api.market.removeRun(r.id, ask.removeCopy)
                                if (!del.ok) setError(del.error ?? 'It could not be deleted')
                                else if (del.copyError) setError(`The film is deleted, but ${del.copyError}`)
                                else void refresh()
                              }}
                              className="btn-ghost !px-3 !py-1 !text-xs !text-coral"
                            >
                              🗑️
                            </button>
                          </span>
                        )}
                        {r.status === 'done' && r.copy && <div className="w-full"><SavedTo copy={r.copy} /></div>}
                        {r.parentRunId && <span className="text-xs text-ink/45">✏️ changed from an earlier film</span>}
                        {r.error && <span className="w-full text-xs text-coral">{r.error}</span>}
                        {r.revision && (
                          <details className="w-full">
                            <summary className="cursor-pointer text-xs font-bold text-ink/60">✏️ What was changed</summary>
                            <RevisionSummary revision={r.revision} />
                          </details>
                        )}
                        {r.status === 'done' && (
                          <details className="w-full">
                            <summary className="cursor-pointer text-xs font-bold text-ink/60">✏️ Change this film</summary>
                            <ReviseBox disabled={running} onRevise={(text) => revise(r.id, text)} />
                          </details>
                        )}
                        {r.status === 'done' && (
                          <details className="w-full">
                            <summary className="cursor-pointer text-xs font-bold text-ink/60">👍 How did it turn out?</summary>
                            <VideoFeedback mode="market" videoId={r.id} />
                          </details>
                        )}
                        {r.shortfalls && r.shortfalls.length > 0 && (
                          <details className="w-full">
                            <summary className="cursor-pointer text-xs font-bold text-ink/60">⚠️ What is not in this film ({r.shortfalls.length})</summary>
                            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-ink/65">{r.shortfalls.map((s, i) => <li key={i}>{s}</li>)}</ul>
                          </details>
                        )}
                      </div>
                    </div>
                  ))}
              </div>
            </Section>
          )}

          {profile && (
            <div className="flex justify-end gap-2">
              <button disabled={running} onClick={() => setMoving(true)} title="Move this business to another project" className="btn-ghost !px-4 !py-1.5 !text-sm">
                ➜ Move to project…
              </button>
              <button
                disabled={running}
                onClick={async () => {
                  if (!window.confirm(`Forget ${profile.name || profile.domain}? Its profile, the site read and every film made for it are removed from this computer.`)) return
                  const r = await api.market.remove(profile.id)
                  if (!r.ok) setError(r.error)
                  else {
                    setSel('')
                    setDomain('')
                    void refresh()
                  }
                }}
                className="btn-ghost !text-coral !px-4 !py-1.5 !text-sm"
              >
                🗑️ Forget this business
              </button>
            </div>
          )}
        </div>
      </div>
      {moving && profile && wsState && (
        <MoveToProjectDialog
          what="business"
          name={profile.name || profile.domain}
          projects={wsState.workspaces}
          fromId={workspaceOf(profile, wsState.workspaces.map((w) => w.id))}
          onClose={() => setMoving(false)}
          onMove={async (to) => {
            const r = await api.market.move(profile.id, to)
            if (!r.ok) return r.error
            setMoving(false)
            await refresh()
            return null
          }}
        />
      )}
    </div>
  )
}

function JobPanel({ live, stages }: { live: Live; stages: Array<{ id: MarketStage; label: string }> }) {
  const idx = live.stage ? stages.findIndex((s) => s.id === live.stage) : -1
  return (
    <div className="card p-5">
      <div className="flex items-center justify-between">
        <div className="text-sm font-black">{live.job === 'analyze' ? 'Reading your website…' : 'Making your film…'}</div>
        <button onClick={() => void api.market.cancel()} className="btn-ghost !px-3 !py-1 !text-xs">⏹ Stop</button>
      </div>
      <ol className="mt-3 space-y-1 text-sm">
        {stages.map((s, i) => (
          <li key={s.id} className={i < idx ? 'text-ink/45' : i === idx ? 'font-bold' : 'text-ink/35'}>
            {i < idx ? '✔' : i === idx ? '⏳' : '○'} {s.label}
            {i === idx && live.message ? <span className="ml-1 font-normal text-ink/50">— {live.message}</span> : null}
          </li>
        ))}
      </ol>
      {live.logs.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs font-bold text-ink/50">What it is doing</summary>
          <pre className="mt-2 max-h-40 overflow-auto text-[11px] leading-relaxed text-ink/60">{live.logs.join('\n')}</pre>
        </details>
      )}
    </div>
  )
}

/** the small picture on a card of the grid of earlier films; plays the film when pressed */
function FilmPreview({ run }: { run: MarketRunRecord }) {
  const [src, setSrc] = useState<string | null>(null)
  const playable = run.status === 'done' && !!run.video
  useEffect(() => {
    let alive = true
    if (playable) void api.market.poster(run.id).then((p) => alive && setSrc(p)).catch(() => undefined)
    return () => { alive = false }
  }, [run.id, playable])
  return (
    <button
      type="button"
      disabled={!playable}
      onClick={() => void api.market.play(run.id)}
      title={playable ? 'Play this film' : undefined}
      className="group relative block aspect-video w-full overflow-hidden bg-ink/10 disabled:cursor-default"
    >
      {src ? <img src={src} alt="" className="h-full w-full object-contain" /> : <span className="flex h-full w-full items-center justify-center text-3xl opacity-40">{playable ? '🎬' : run.status === 'running' ? '⏳' : '⚠️'}</span>}
      {playable && <span className="absolute inset-0 flex items-center justify-center bg-ink/0 text-3xl text-white opacity-0 transition group-hover:bg-ink/30 group-hover:opacity-100">▶</span>}
    </button>
  )
}
