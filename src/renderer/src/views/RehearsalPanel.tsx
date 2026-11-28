import { useEffect, useRef, useState } from 'react'
import { MAX_SAID, STATUS_MARK, STATUS_WORDS, type RehearsalAnswer, type RehearsalBoard, type RehearsalPause, type RehearsalStep, type StepStatus } from '@shared/rehearsal'
import { api } from '../api'

/**
 * The steps, as the person sees them while "Make video" checks and films them: every step with how it went, their own words
 * next to what was done, and, when one does not work, the choices to fix it. While checking, the live page is the browser
 * window; while filming it is a picture of the page.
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

export interface RehearsalView {
  board: RehearsalBoard | null
  pause: RehearsalPause | null
  /** checking the steps before filming, or filming them */
  phase: 'check' | 'record'
}

export function RehearsalPanel({ rehearsal }: { rehearsal: RehearsalView }) {
  const { board, pause } = rehearsal
  const recording = rehearsal.phase === 'record'
  const box = useRef<HTMLElement>(null)
  // brought into view when it opens, and again for each step that needs the person
  useEffect(() => {
    box.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [pause?.id])
  return (
    <section ref={box} className="card slide-up mt-6 p-5" aria-label="Rehearsal">
      <div className="text-base font-black">{recording ? '🎬 Recording your steps' : '🎭 Checking your steps'}</div>
      <div className="mt-1 text-xs text-ink/55">
        {recording
          ? 'The steps that worked are being filmed. If one is not where it was, filming pauses and asks you here.'
          : 'Your steps are tried out in a browser window before anything is filmed. A pink ring shows what is about to be used. To change a step that has already run, press Edit.'}
      </div>

      {pause?.kind === 'edit' && <EditBox key={pause.id} pause={pause} step={board?.steps.find((s) => s.id === pause.stepId)} />}
      {pause && pause.kind !== 'edit' && <PauseBox key={pause.id} recording={recording} pause={pause} step={board?.steps.find((s) => s.id === pause.stepId)} />}

      {!board && <div className="mt-3 text-sm text-ink/55">{recording ? 'Getting ready to film…' : 'Opening your app…'}</div>}
      {board && (
        <ol className="mt-3 space-y-1.5" aria-label="Steps">
          {board.steps.map((s) => <StepRow key={s.id} step={s} active={pause?.stepId === s.id} canEdit={!recording && !!s.editable} editing={pause?.kind === 'edit'} />)}
        </ol>
      )}
    </section>
  )
}

function StepRow({ step, active, canEdit, editing }: { step: RehearsalStep; active: boolean; canEdit: boolean; editing: boolean }) {
  // Edit was pressed: the run stops at its next safe spot, then asks for the new words
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    if (editing) setAsked(false)
  }, [editing])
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
        {canEdit && !editing && (
          <button
            disabled={asked}
            onClick={() => { setAsked(true); void api.appRec.rehearsalEdit(step.id) }}
            title="Change this step: the steps before it are repeated, then this one and the ones after it are done again"
            aria-label={`Edit step ${step.n}`}
            className="btn-ghost shrink-0 !px-2 !py-0.5 !text-xs"
          >
            {asked ? 'Stopping to edit…' : '✏️ Edit'}
          </button>
        )}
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

/** while the person types, the pause waits for them (told to the app at most every two seconds) */
function useTyping(pauseId: string): () => void {
  const last = useRef(0)
  return () => {
    if (Date.now() - last.current < 2000) return
    last.current = Date.now()
    void api.appRec.rehearsalTouch(pauseId)
  }
}

/** changing a step that has run: new words, or pointing at a different thing */
function EditBox({ pause, step }: { pause: RehearsalPause; step?: RehearsalStep }) {
  const left = useSecondsLeft(pause.deadline)
  const typing = useTyping(pause.id)
  const [text, setText] = useState(pause.text ?? '')
  const run = () => void (text.trim() && api.appRec.rehearsalSay(pause.id, text))
  return (
    <div className="mt-4 rounded-xl border-2 border-grape bg-grape-soft/40 px-4 py-3" role="dialog" aria-label="Change a step">
      <div className="text-sm font-black">✏️ Change step {step?.n}</div>
      <div className="mt-1 text-sm">{pause.message}</div>
      <textarea
        autoFocus
        aria-label="The step"
        value={text}
        onChange={(e) => { setText(e.target.value); typing() }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); run() } }}
        rows={2}
        maxLength={MAX_SAID}
        className="field mt-2 w-full px-3 py-2 text-sm"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button onClick={run} disabled={!text.trim()} className="btn-primary !px-5 !py-2 !text-sm">▶ Run again from this step</button>
        <button onClick={() => void api.appRec.rehearsalAnswer(pause.id, 'point')} title="Repeat the steps before, then click the right thing in the browser window" className="btn-ghost !py-2 !text-sm">👉 Point at a different thing</button>
        <button onClick={() => void api.appRec.rehearsalAnswer(pause.id, 'skip')} className="btn-ghost !py-2 !text-sm">Cancel</button>
      </div>
      <div className="mt-2 text-[11px] text-ink/55" aria-live="off">If nothing is typed, the step stays as it is in {left} s and your video carries on.</div>
    </div>
  )
}

function PauseBox({ pause, step, recording }: { pause: RehearsalPause; step?: RehearsalStep; recording: boolean }) {
  const left = useSecondsLeft(pause.deadline)
  const part = step?.parts.find((p) => p.id === pause.partId)
  const answer = (a: RehearsalAnswer) => void api.appRec.rehearsalAnswer(pause.id, a)
  const confirm = pause.kind === 'confirm'
  const typing = useTyping(pause.id)
  /** "Say": the hint being typed (null: the box is not open) */
  const [hint, setHint] = useState<string | null>(null)
  const say = () => void (hint?.trim() && api.appRec.rehearsalSay(pause.id, hint))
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
            {pause.mode !== 'pointing' && (pause.mode !== 'doing' || !recording) && <button onClick={() => answer('point')} title={recording ? 'Click the right thing on the picture of the page; the app then does the step on it' : 'Click the right thing in the browser window; the app then does the step on it'} className={pause.mode === 'asking' ? 'btn-primary !px-5 !py-2 !text-sm' : 'btn-ghost !py-2 !text-sm'}>{recording ? '👉 Point on the picture' : '👉 Point'}</button>}
            {pause.mode === 'asking' && <button onClick={() => { setHint(hint ?? ''); typing() }} title="Describe the thing this step means; the app tries again with your words" className="btn-ghost !py-2 !text-sm">💬 Say</button>}
            {pause.mode !== 'doing' && <button onClick={() => answer('doit')} title="Do the step yourself in the browser window, then press Continue" className="btn-ghost !py-2 !text-sm">✋ I’ll do it</button>}
            <button onClick={() => answer('skip')} className="btn-ghost !py-2 !text-sm">{pause.status === 'unsure' ? 'Looks fine, carry on' : '⏭ Skip'}</button>
          </>
        )}
      </div>
      {hint !== null && pause.mode === 'asking' && (
        <div className="mt-2 flex gap-2">
          <input
            autoFocus
            aria-label="Your hint"
            value={hint}
            onChange={(e) => { setHint(e.target.value); typing() }}
            onKeyDown={(e) => e.key === 'Enter' && say()}
            maxLength={MAX_SAID}
            placeholder="e.g. it’s the blue button at the bottom"
            className="field min-w-0 flex-1 px-3 py-2 text-sm"
          />
          <button onClick={say} disabled={!hint.trim()} className="btn-primary !px-4 !py-2 !text-sm">Try again</button>
        </div>
      )}
      <div className="mt-2 text-[11px] text-ink/55" aria-live="off">
        {pause.status === 'unsure' ? `If nobody answers, it carries on in ${left} s.` : `If nobody answers, this step is skipped in ${left} s and your video carries on.`}
      </div>
    </div>
  )
}
