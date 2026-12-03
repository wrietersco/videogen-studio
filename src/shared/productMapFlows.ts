/**
 * A product map's jobs become flows: one draft flow per job, with the job's steps written as the
 * numbered plain steps the Record-an-app engine already reads and performs in order.
 * Pure: the main process stores the result, the import screen shows the summary.
 */

import type { AppInput, FlowSource } from './appRecording'
import { cleanTags } from './appRecording'
import type { ProductControl, ProductJob, ProductLogin, ProductMap, ProductPage, ProductStep } from './productMap'

/** a login that is "nobody signed in" needs no sign-in step */
export function isPublicLogin(login: Pick<ProductLogin, 'role' | 'description'> | undefined): boolean {
  if (!login) return false
  return /\b(visitor|guest|public|anonymous|signed[- ]?out|logged[- ]?out)\b/i.test(login.role) || /\bnot\s+(?:signed|logged)\s+in\b/i.test(login.description)
}

export interface MapSummary {
  name: string
  url: string
  summary: string
  logins: Array<{ id: string; role: string; description: string; public: boolean; jobs: number }>
  areas: Array<{ id: string; name: string; jobs: number }>
  counts: { areas: number; pages: number; controls: number; jobs: number; priority1: number; priority2: number; priority3: number }
  jobs: Array<{ id: string; title: string; area: string; priority: 1 | 2 | 3; login: string; steps: number }>
}

const areaName = (map: ProductMap, id: string): string => map.areas.find((a) => a.id === id)?.name ?? id

export function summarizeMap(map: ProductMap): MapSummary {
  const jobsBy = <K extends 'area' | 'login'>(k: K, id: string) => map.jobs.filter((j) => j[k] === id).length
  return {
    name: map.product.name,
    url: map.product.url,
    summary: map.product.summary,
    logins: map.product.logins.map((l) => ({ id: l.id, role: l.role, description: l.description, public: isPublicLogin(l), jobs: jobsBy('login', l.id) })),
    areas: map.areas.map((a) => ({ id: a.id, name: a.name, jobs: jobsBy('area', a.id) })),
    counts: {
      areas: map.areas.length,
      pages: map.pages.length,
      controls: map.pages.reduce((n, p) => n + p.controls.length, 0),
      jobs: map.jobs.length,
      priority1: map.jobs.filter((j) => j.priority === 1).length,
      priority2: map.jobs.filter((j) => j.priority === 2).length,
      priority3: map.jobs.filter((j) => j.priority === 3).length
    },
    jobs: map.jobs.map((j) => ({ id: j.id, title: j.title, area: areaName(map, j.area), priority: j.priority, login: j.login, steps: j.steps.length }))
  }
}

/** the address of a page: its example when the route has a parameter, the route itself otherwise (null when neither can be opened) */
export function pageUrl(base: string, page: ProductPage): string | null {
  const route = /[:*]/.test(page.route) ? page.exampleRoute : page.route
  if (!route || /[:*]/.test(route)) return null
  try {
    return new URL(route, base).toString()
  } catch {
    return null
  }
}

const NOUN: Partial<Record<ProductControl['kind'], string>> = { tab: 'tab', button: 'button', link: 'link', menu: 'menu', toggle: 'toggle', field: 'field', select: 'dropdown' }

/** the steps the engine reads, as words: `click the "Ontology" tab`, `type "psychology" in the "Search" field`; '' for a step that needs no line (a wait), null for one that cannot be written */
export function stepLine(step: ProductStep, map: ProductMap, controls: Map<string, ProductControl>, pages: Map<string, ProductPage>): string | null {
  const q = (s: string) => `"${s.replace(/"/g, "'")}"`
  const control = step.control ? controls.get(step.control) : undefined
  const named = control ? (NOUN[control.kind] ? `the ${q(control.label)} ${NOUN[control.kind]}` : q(control.label)) : ''
  switch (step.action) {
    case 'open': {
      const page = step.page ? pages.get(step.page) : undefined
      if (!page) return null
      const url = pageUrl(map.product.url, page)
      return url ? `go to ${url}` : `open the ${q(page.name)} page`
    }
    case 'click':
      return control ? `click ${named}` : null
    case 'type': {
      const text = step.text ?? control?.sampleInput
      if (!control) return null
      return text ? `type ${q(text)} in the ${q(control.label)} field` : `click ${named}`
    }
    case 'select':
      return control && step.option ? `select ${q(step.option)} from the ${q(control.label)} dropdown` : control ? `click ${named}` : null
    case 'press':
      return step.key ? `press ${step.key}` : null
    case 'wait':
      // the engine already waits for the page to settle after every action, and a "wait for <words>" it cannot check would only be skipped and reported
      return ''
    case 'scroll':
      return 'scroll down'
    case 'upload':
      return control ? `upload a file with the ${q(control.label)} field` : null
    default:
      return null
  }
}

export interface DraftFlow {
  input: AppInput
  source: FlowSource
  /** steps that could not be written out (a control the map does not define) */
  dropped: string[]
}

export interface DraftOptions {
  mapName: string
  importedAt: string
}

/** one job as a draft flow; null when the job is not in the map */
export function jobToFlow(map: ProductMap, job: ProductJob, o: DraftOptions): DraftFlow {
  const controls = new Map<string, ProductControl>()
  const pages = new Map<string, ProductPage>()
  for (const p of map.pages) {
    pages.set(p.id, p)
    for (const c of p.controls) controls.set(c.id, c)
  }
  // each job is recorded as the login it names: a visitor job needs no sign-in, any other one does
  const login = map.product.logins.find((l) => l.id === job.login)
  const dropped: string[] = []
  // the first "open" is where the video starts; the rest are steps
  let url = map.product.url
  const steps = [...job.steps]
  if (steps[0]?.action === 'open') {
    const first = steps[0].page ? pages.get(steps[0].page) : undefined
    const u = first ? pageUrl(map.product.url, first) : null
    if (u) {
      url = u
      steps.shift()
    }
  }
  const lines: string[] = []
  if (login && !isPublicLogin(login)) lines.push('log into the app')
  for (const s of steps) {
    const line = stepLine(s, map, controls, pages)
    if (line === '') continue
    if (line) lines.push(line)
    else dropped.push(`${s.action}${s.control ? ` ${s.control}` : ''}${s.page ? ` ${s.page}` : ''}`)
  }
  // What the video should make clear goes in as one last "explain" step: the engine reads that as something to SAY, so it adds no click.
  // Free sentences anywhere else in the brief would be read as steps it could not place, and each would stop the rehearsal.
  const clip = (t: string) => t.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '')
  const say = [job.showsOff, ...(job.narrationHints ?? [])].map(clip).filter(Boolean).join('; ').slice(0, 600)
  // the page actions are the typed step list (one per item); what to make clear is narration, so it can never be read as a step
  const context = `Create a video on "${job.title.replace(/"/g, "'")}".`
  const input: AppInput = {
    name: job.title.slice(0, 80),
    url,
    context,
    ...(lines.length ? { steps: lines.map((l) => l.slice(0, 600)).slice(0, 60) } : {}),
    ...(say ? { narration: `Make clear that ${say.charAt(0).toLowerCase()}${say.slice(1)}` } : {}),
    document: null,
    signIn: !login || isPublicLogin(login) ? 'none' : 'self',
    guardrailText: '',
    checks: { stayOnSites: true, readOnly: false, noDelete: false, noSpend: false, noSettings: false, privacyMode: false },
    depth: 'quick',
    revealUsername: false,
    mode: 'walkthrough',
    targetSec: 44,
    useAi: true,
    reviewFirst: false,
    styleImages: [],
    area: areaName(map, job.area).slice(0, 80),
    tags: cleanTags([`priority ${job.priority}`, job.for])
  }
  return { input, source: { kind: 'product-map', jobId: job.id, mapName: o.mapName, importedAt: o.importedAt }, dropped }
}

/** the chosen jobs (all of them when none are named), in the map's order */
export function mapToFlows(map: ProductMap, o: DraftOptions & { jobIds?: string[] }): DraftFlow[] {
  const want = o.jobIds ? new Set(o.jobIds) : null
  return map.jobs.filter((j) => !want || want.has(j.id)).map((j) => jobToFlow(map, j, o))
}
