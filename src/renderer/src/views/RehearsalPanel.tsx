import { useEffect, useState } from 'react'
import { STATUS_MARK, STATUS_WORDS, type RehearsalAnswer, type RehearsalBoard, type RehearsalPause, type RehearsalStep, type StepStatus } from '@shared/rehearsal'
import { api, type RunRecord } from '../api'

/**
 * A rehearsal, as the person sees it: every step with how it went, their own words next to what was done, and, when one
 * does not work, the choices to fix it. The live page itself is the browser window the rehearsal opened.
 */

const TONE: Record<StepStatus, string> = {
  pending: 'text-ink/35',
  running: 'text-grape',
  done: 'text-emerald-600',
  unsure: 'text-amber-600',
  failed: 'text-coral',
  skipped: 'text-coral'
}

function Mark({ status }: { status: StepStatus }) {
  return (
    <span role="img" aria-label={STATUS_WORDS[status]} title={STATUS_WORDS[status]} className={`w-5 shrink-0 text-center text-base font-black ${TONE[status]} ${status === 'running' ? 'animate-pulse' : ''}`}>
      {STATUS_MARK[status]}
    </span>
  )
}

export interface RehearsalLive {
  logs: string[]
  handoff: string | null
  result: RunRecord | null
  rehearsal: { board: RehearsalBoard | null; pause: RehearsalPause | null }
}

export function RehearsalPanel({ live, onClose, onHandoffDone, replay }: { live: RehearsalLive; onClose: () => void; onHandoffDone: () => void; replay?: boolean }) {
  const done = live.result
  const { board, pause } = live.rehearsal
  const waiting = !done ? pause : null
  const count = (s: StepStatus[]) => board?.steps.filter((x) => s.includes(x.status)).length ?? 0
  const title = done
    ? done.status === 'done' ? '🎭 Rehearsal finished' : done.status === 'cancelled' ? '⏹️ Rehearsal stopped' : '⚠️ The rehearsal did not finish'
    : replay ? '🎬 Recording what you rehearsed' : '🎭 Rehearsing your steps'
  return (
    <section className="card slide-up mt-6 p-5" aria-label="Rehearsal">
      <div className="flex items-center gap-3">
        <div className="text-base font-black">{title}</div>
        <div className="flex-1" />
        {!done && !replay && <button onClick={() => api.appRec.cancel()} className="btn-ghost !px-3 !py-1 !text-xs">⏹ Stop</button>}
        {done && <button onClick={onClose} className="btn-ghost !px-3 !py-1 !text-xs">Close</button>}
      </div>
      {!done && !replay && <div className="mt-1 text-xs text-ink/55">Your steps are being done for real in the browser window that opened. A pink ring shows what is about to be used. No video is made.</div>}
      {!done && replay && <div className="mt-1 text-xs text-ink/55">The steps that worked in your rehearsal are being filmed. If one is not where it was, filming pauses and asks you here.</div>}
      {done?.status === 'done' && board && (
        <div className="mt-1 text-sm">
          {count(['done'])} of {board.steps.length} steps worked{count(['unsure']) ? `, ${count(['unsure'])} not sure` : ''}{count(['failed', 'skipped']) ? `, ${count(['failed', 'skipped'])} skipped` : ''}. No video was made.
        </div>
      )}
      {done?.status === 'failed' && <div className="mt-3 rounded-xl bg-coral-soft px-3 py-2 text-sm font-semibold text-coral">{done.error}</div>}

      {live.handoff && !done && !replay && (
        <div className="mt-4 rounded-xl bg-sunny-soft px-4 py-3">
          <div className="text-sm font-bold">👋 We need you</div>
          <div className="mt-1 text-sm">{live.handoff}</div>
          <button onClick={() => { void api.appRec.handoffDone(); onHandoffDone() }} className="btn-primary mt-3 !px-5 !py-2 !text-sm">✅ Done</button>
        </div>
      )}

      {waiting && <PauseBox key={waiting.id} replay={replay} pause={waiting} step={board?.steps.find((s) => s.id === waiting.stepId)} />}

      {!board && !done && <div className="mt-3 text-sm text-ink/55">{replay ? 'Getting ready to film…' : 'Opening the app…'}</div>}
      {board && (
        <ol className="mt-3 space-y-1.5" aria-label="Steps">
          {board.steps.map((s) => <StepRow key={s.id} step={s} active={waiting?.stepId === s.id} />)}
        </ol>
      )}

      {done?.status === 'done' && done.notes.length > 0 && (
        <div className="mt-3 rounded-xl bg-sunny-soft px-3 py-2 text-xs text-ink">
          <div className="font-bold">What to know</div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">{done.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}
      {live.logs.length > 0 && (
        <details className="mt-3 text-xs text-ink/55">
          <summary className="cursor-pointer font-bold">What it is doing</summary>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap">{live.logs.join('\n')}</pre>
        </details>
      )}
    </section>
  )
}

function StepRow({ step, active }: { step: RehearsalStep; active: boolean }) {
  const many = step.parts.length > 1
  // the sub-steps stay folded until the person opens them, or one of them is waiting
  const [open, setOpen] = useState(false)
  const did = many ? '' : (step.parts[0]?.did ?? step.did)
  return (
    <li className={`rounded-xl border-2 px-3 py-2 ${active ? 'border-coral bg-coral-soft/40' : 'border-ink/5 bg-white'}`} data-step={step.n} data-status={step.status}>
      <div className="flex items-start gap-2">
        <Mark status={step.status} />
        <div className="min-w-0 flex-1 text-sm">
          <div><span className="font-black">{step.n}.</span> <span className="text-xs font-bold text-ink/45">You asked:</span> {step.asked}</div>
          {did && <div className="text-xs text-ink/60"><span className="font-bold">What happened:</span> {did}</div>}
          {many && (
            <button onClick={() => setOpen((v) => !v)} aria-expanded={open || active} className="mt-0.5 text-xs font-bold text-grape">
              {open || active ? '▾ Hide' : '▸ Show'} the {step.parts.length} smaller steps
            </button>
          )}
          {many && (open || active) && (
            <ol className="mt-1 space-y-1 border-l-2 border-ink/10 pl-3">
              {step.parts.map((p) => (
                <li key={p.id} className="flex items-start gap-2 text-xs" data-status={p.status}>
                  <Mark status={p.status} />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{p.asked}</div>
                    {p.did && <div className="text-ink/60">{p.did}</div>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </li>
  )
}

/** seconds left before the step is skipped */
function useSecondsLeft(deadline: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [])
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}

function PauseBox({ pause, step, replay }: { pause: RehearsalPause; step?: RehearsalStep; replay?: boolean }) {
  const left = useSecondsLeft(pause.deadline)
  const part = step?.parts.find((p) => p.id === pause.partId)
  const answer = (a: RehearsalAnswer) => void api.appRec.rehearsalAnswer(pause.id, a)
  const confirm = pause.kind === 'confirm'
  return (
    <div className="mt-4 rounded-xl border-2 border-coral bg-sunny-soft px-4 py-3" role="alertdialog" aria-label={confirm ? 'Confirm an action' : 'A step needs you'}>
      <div className="text-sm font-black">
        {confirm ? '🛑 Please confirm' : pause.status === 'unsure' ? '⚠ Please check this step' : '✗ This step needs you'}
        {step ? ` — step ${step.n}` : ''}
      </div>
      {part && <div className="mt-1 text-xs text-ink/60">{part.asked}</div>}
      <div className="mt-1 text-sm">{pause.message}</div>
      {pause.shot && (
        // a recording is filmed where nobody can see it: the page is shown here, and pointing is a click on the picture
        <img
          src={pause.shot}
          alt="The page the recording is paused on"
          onClick={(e) => {
            if (pause.mode !== 'pointing') return
            const r = e.currentTarget.getBoundingClientRect()
            void api.appRec.rehearsalPoint(pause.id, Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)))
          }}
          className={`mt-3 w-full rounded-lg border-2 ${pause.mode === 'pointing' ? 'cursor-crosshair border-grape' : 'border-ink/10'}`}
        />
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {confirm ? (
          <>
            <button onClick={() => answer('approve')} className="btn-primary !px-5 !py-2 !text-sm">✅ Yes, do it</button>
            <button onClick={() => answer('skip')} className="btn-ghost !py-2 !text-sm">No, skip it</button>
          </>
        ) : (
          <>
            {pause.mode === 'doing' && <button onClick={() => answer('continue')} className="btn-primary !px-5 !py-2 !text-sm">▶ Continue</button>}
            {pause.mode !== 'pointing' && (pause.mode !== 'doing' || !replay) && <button onClick={() => answer('point')} title={replay ? 'Click the right thing on the picture of the page; the app then does the step on it' : 'Click the right thing in the browser window; the app then does the step on it'} className={pause.mode === 'asking' ? 'btn-primary !px-5 !py-2 !text-sm' : 'btn-ghost !py-2 !text-sm'}>{replay ? '👉 Point on the picture' : '👉 Point'}</button>}
            {pause.mode !== 'doing' && <button onClick={() => answer('doit')} title="Do the step yourself in the browser window, then press Continue" className="btn-ghost !py-2 !text-sm">✋ I’ll do it</button>}
            <button onClick={() => answer('skip')} className="btn-ghost !py-2 !text-sm">{pause.status === 'unsure' ? 'Looks fine, carry on' : '⏭ Skip'}</button>
          </>
        )}
      </div>
      <div className="mt-2 text-[11px] text-ink/55" aria-live="off">
        {pause.status === 'unsure' ? `If nobody answers, it carries on in ${left} s.` : `If nobody answers, this is skipped in ${left} s and ${replay ? 'filming' : 'the rehearsal'} carries on.`}
      </div>
    </div>
  )
}
