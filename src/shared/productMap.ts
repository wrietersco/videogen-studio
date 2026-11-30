/**
 * A product map: one strict JSON file that describes an app as areas → pages → controls →
 * jobs, where each job is a ready-made video. A coding agent writes it with the skill in
 * resources/skills/product-map; VideoGen reads it here. The types mirror
 * product-map.schema.json and the rules are the checker's own (scripts/rules.mjs).
 */
import schema from '../../resources/skills/product-map/product-map.schema.json'
import { readMapText, validateProductMap } from '../../resources/skills/product-map/scripts/rules.mjs'

export const PRODUCT_MAP_VERSION = 1

export const CONTROL_KINDS = ['field', 'button', 'link', 'tab', 'menu', 'toggle', 'select', 'upload', 'table', 'chart', 'panel', 'dialog'] as const
export type ProductControlKind = (typeof CONTROL_KINDS)[number]

export const CONTROL_RISKS = ['none', 'changes-data', 'destructive', 'payment', 'sends-message'] as const
export type ProductControlRisk = (typeof CONTROL_RISKS)[number]

export const STEP_ACTIONS = ['open', 'click', 'type', 'select', 'press', 'wait', 'scroll', 'upload'] as const
export type ProductStepAction = (typeof STEP_ACTIONS)[number]

export interface ProductLogin {
  id: string
  role: string
  description: string
}

export interface ProductInfo {
  name: string
  url: string
  summary: string
  audience: string
  languages?: string[]
  logins: ProductLogin[]
}

export interface ProductArea {
  id: string
  name: string
  summary: string
}

export interface ProductControl {
  id: string
  kind: ProductControlKind
  /** the exact visible text, in the app's own language */
  label: string
  /** only a stable one; the backup when the label is not found */
  selector?: string
  does: string
  risk: ProductControlRisk
  leadsTo?: string
  sampleInput?: string
  options?: string[]
}

export interface ProductPage {
  id: string
  area: string
  name: string
  /** the router's pattern, e.g. /runs/:id */
  route: string
  exampleRoute?: string
  seenBy: string[]
  purpose: string
  dataNeeded?: string
  emptyState?: string
  controls: ProductControl[]
}

export interface ProductStep {
  action: ProductStepAction
  page?: string
  control?: string
  text?: string
  option?: string
  key?: string
  for?: string
  note?: string
}

export interface ProductJob {
  id: string
  title: string
  area: string
  for: string
  login: string
  priority: 1 | 2 | 3
  summary: string
  showsOff: string
  needsData?: string
  manualRef?: string
  narrationHints?: string[]
  steps: ProductStep[]
  expectedResult: string
}

export interface ProductNotes {
  manualMismatches: string[]
  unsure: string[]
  notDocumented?: string[]
}

export interface ProductMap {
  schemaVersion: typeof PRODUCT_MAP_VERSION
  product: ProductInfo
  areas: ProductArea[]
  pages: ProductPage[]
  jobs: ProductJob[]
  notes: ProductNotes
}

export interface ProductMapIssue {
  /** where in the file, e.g. jobs[3].steps[2].control */
  path: string
  message: string
}

export interface ProductMapCounts {
  logins: number
  areas: number
  pages: number
  controls: number
  jobs: number
  priority1: number
  priority2: number
  priority3: number
  manualMismatches: number
  unsure: number
  notDocumented: number
}

export interface ProductMapParse {
  /** only there when there are no errors */
  map?: ProductMap
  errors: ProductMapIssue[]
  warnings: ProductMapIssue[]
}

/** reads a map from the file's text, or from an already-parsed value */
export function parseProductMap(json: unknown): ProductMapParse {
  let data = json
  if (typeof json === 'string') {
    const read = readMapText(json)
    if (read.error) return { errors: [read.error], warnings: [] }
    data = read.data
  }
  const { errors, warnings } = validateProductMap(data, schema)
  return errors.length ? { errors, warnings } : { map: data as ProductMap, errors, warnings }
}
