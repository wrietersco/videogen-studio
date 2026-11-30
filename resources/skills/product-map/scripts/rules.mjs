// The product-map rules, shared by the checker (check-map.mjs) and by VideoGen itself
// (src/shared/productMap.ts), so the two can never disagree. No imports: it must run in
// plain Node >= 18 with nothing installed, and inside the app.

export const SCHEMA_VERSION = 1
export const RISKY = ['destructive', 'payment', 'sends-message']
const NEEDS_CONTROL = ['click', 'type', 'select', 'upload']
/** how many jobs and steps a good map has; outside these is a warning, not an error */
export const GOOD_JOBS = [15, 40]
export const GOOD_STEPS = [3, 12]

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v) => (Array.isArray(v) ? v : [])
const quote = (v) => JSON.stringify(v)

const join = (path, key) => {
  if (typeof key === 'number') return `${path}[${key}]`
  if (!/^[A-Za-z_$][\w$-]*$/.test(key)) return `${path}[${quote(key)}]`
  return path ? `${path}.${key}` : key
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

/**
 * The part of JSON Schema 2020-12 that product-map.schema.json uses: $ref into $defs, type,
 * const, enum, pattern, minLength, minItems, maxItems, items, required, properties and
 * additionalProperties:false. The schema file stays the single description of the shape.
 */
function checkShape(value, schema, root, path, errors) {
  if (schema.$ref) return checkShape(value, root.$defs[schema.$ref.replace('#/$defs/', '')], root, path, errors)
  const at = path || '(top level)'
  const fail = (message) => errors.push({ path: at, message })
  if ('const' in schema && value !== schema.const) return fail(`must be ${quote(schema.const)}`)
  if (schema.enum && !schema.enum.includes(value)) return fail(`${quote(value)} is not one of ${schema.enum.join(', ')}`)
  if (schema.type && typeOf(value) !== schema.type) return fail(`must be ${/^[aeio]/.test(schema.type) ? 'an' : 'a'} ${schema.type}, not ${typeOf(value)}`)
  if (typeof value === 'string') {
    if (schema.minLength && value.trim().length < schema.minLength) return fail('must not be empty')
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return fail(`${quote(value)} does not match ${schema.pattern}`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`needs at least ${schema.minItems} item(s), has ${value.length}`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`allows at most ${schema.maxItems} items, has ${value.length}`)
    if (schema.items) value.forEach((item, i) => checkShape(item, schema.items, root, join(path, i), errors))
  }
  if (isObject(value)) {
    for (const key of schema.required ?? []) if (value[key] === undefined) errors.push({ path: join(path, key), message: 'is required' })
    for (const [key, item] of Object.entries(value)) {
      // an object built in code may carry a key with nothing in it; that is the same as no key
      if (item === undefined) continue
      const known = schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, key)
      if (known) checkShape(item, schema.properties[key], root, join(path, key), errors)
      else if (schema.additionalProperties === false) errors.push({ path: join(path, key), message: 'is not a property of this format' })
    }
  }
}

/** class names a build tool makes up; they change on the next build, so a selector must not use them */
const GENERATED_CLASS = /\.(css-[a-z0-9]{4,}|sc-[A-Za-z]{5,}|jsx-\d{4,}|svelte-[a-z0-9]{5,}|[A-Za-z]+_[A-Za-z]+__[A-Za-z0-9_-]{5}(?![A-Za-z0-9_-]))|_ngcontent|data-v-[0-9a-f]{8}/

const hasParams = (route) => /(^|\/):[^/]+|\*|\{[^}]*\}|\[[^\]/="']*\]/.test(String(route).split(/[?#]/)[0])

/** the rules a schema cannot say: unique ids, references that exist, and job steps that can be done */
function checkReferences(map, errors, warnings) {
  const error = (path, message) => errors.push({ path, message })
  const warn = (path, message) => warnings.push({ path, message })

  const seenIds = new Map()
  const collect = (items, base) => {
    const byId = new Map()
    list(items).forEach((item, i) => {
      if (!isObject(item) || typeof item.id !== 'string') return
      const path = `${base}[${i}].id`
      if (seenIds.has(item.id)) error(path, `${quote(item.id)} is already used at ${seenIds.get(item.id)}`)
      else seenIds.set(item.id, path)
      if (!byId.has(item.id)) byId.set(item.id, item)
    })
    return byId
  }
  const logins = collect(map.product?.logins, 'product.logins')
  const areas = collect(map.areas, 'areas')
  const pages = collect(map.pages, 'pages')
  const controls = new Map()
  list(map.pages).forEach((page, p) => {
    for (const [id, control] of collect(page?.controls, `pages[${p}].controls`)) {
      if (!controls.has(id)) controls.set(id, { control, page })
    }
  })
  collect(map.jobs, 'jobs')

  const must = (found, id, path) => {
    if (typeof id !== 'string') return false
    if (found.has(id)) return true
    error(path, `${quote(id)} not found`)
    return false
  }

  list(map.pages).forEach((page, p) => {
    if (!isObject(page)) return
    must(areas, page.area, `pages[${p}].area`)
    list(page.seenBy).forEach((id, i) => must(logins, id, `pages[${p}].seenBy[${i}]`))
    list(page.controls).forEach((control, c) => {
      if (!isObject(control)) return
      if (control.leadsTo !== undefined) must(pages, control.leadsTo, `pages[${p}].controls[${c}].leadsTo`)
      if (typeof control.selector === 'string' && GENERATED_CLASS.test(control.selector)) {
        warn(`pages[${p}].controls[${c}].selector`, `${quote(control.selector)} looks generated; use an id, data-testid or name, or leave it out`)
      }
    })
  })

  const jobs = list(map.jobs)
  if (jobs.length && (jobs.length < GOOD_JOBS[0] || jobs.length > GOOD_JOBS[1])) {
    warn('jobs', `${jobs.length} jobs; a full map has ${GOOD_JOBS[0]} to ${GOOD_JOBS[1]}`)
  }

  jobs.forEach((job, j) => {
    if (!isObject(job)) return
    const base = `jobs[${j}]`
    must(areas, job.area, `${base}.area`)
    const login = must(logins, job.login, `${base}.login`) ? job.login : null
    const steps = list(job.steps)
    if (steps.length >= 2 && steps.length <= 15 && (steps.length < GOOD_STEPS[0] || steps.length > GOOD_STEPS[1])) {
      warn(`${base}.steps`, `${steps.length} steps; a good job has ${GOOD_STEPS[0]} to ${GOOD_STEPS[1]}`)
    }
    if (isObject(steps[0]) && steps[0].action !== 'open') error(`${base}.steps[0].action`, 'the first step must be "open"')

    // where the job has been, and where it is now
    const reached = new Set()
    let current = null
    let lastControl = null
    const seenBy = (pageId) => !login || list(pages.get(pageId)?.seenBy).includes(login)
    const moveTo = (pageId) => {
      reached.add(pageId)
      current = pageId
    }

    steps.forEach((step, s) => {
      if (!isObject(step)) return
      const at = `${base}.steps[${s}]`
      const action = step.action
      if (action === 'open' && step.page === undefined) error(`${at}.page`, 'an "open" step needs a page')
      if (NEEDS_CONTROL.includes(action) && step.control === undefined) error(`${at}.control`, `a "${action}" step needs a control`)
      if (action === 'type' && step.text === undefined) error(`${at}.text`, 'a "type" step needs text')
      if (action === 'select' && step.option === undefined) error(`${at}.option`, 'a "select" step needs an option')
      if (action === 'press' && step.key === undefined) error(`${at}.key`, 'a "press" step needs a key')

      if (step.page !== undefined && must(pages, step.page, `${at}.page`)) {
        const page = pages.get(step.page)
        if (action === 'open') {
          if (!seenBy(step.page)) error(`${at}.page`, `${quote(login)} is not in seenBy of ${quote(step.page)}`)
          if (page.exampleRoute === undefined && hasParams(page.route)) {
            warn(`${at}.page`, `${quote(step.page)} cannot be opened directly: its route ${quote(page.route)} has parameters and no exampleRoute`)
          }
          moveTo(step.page)
        } else if (!reached.has(step.page)) {
          warn(`${at}.page`, `${quote(step.page)} was not opened or led to before this step`)
        }
      }

      if (step.control !== undefined && must(controls, step.control, `${at}.control`)) {
        const { control, page } = controls.get(step.control)
        if (RISKY.includes(control.risk)) error(`${at}.control`, `${quote(step.control)} has risk "${control.risk}" and must not be used in a job`)
        if (!reached.has(page.id)) {
          error(`${at}.control`, `${quote(step.control)} is on ${quote(page.id)}, which the job has not opened`)
        } else if (page.id !== current && pages.get(current)?.route !== page.route) {
          // pages sharing a route are one screen (its tabs); anywhere else the control may be gone by now
          warn(`${at}.control`, `${quote(step.control)} is on ${quote(page.id)}, but the job is on ${quote(current)} by now`)
          current = page.id
        }
        if (action === 'select' && Array.isArray(control.options) && control.options.length && typeof step.option === 'string' && !control.options.includes(step.option)) {
          warn(`${at}.option`, `${quote(step.option)} is not in the options of ${quote(step.control)}`)
        }
        lastControl = control
      }

      // a click (or a choice, or Enter in the box just filled) moves to where the control leads
      const used = step.control !== undefined ? controls.get(step.control)?.control : action === 'press' && step.key === 'Enter' ? lastControl : null
      if (['click', 'select', 'press'].includes(action) && typeof used?.leadsTo === 'string' && pages.has(used.leadsTo)) {
        if (!seenBy(used.leadsTo)) warn(`${at}.control`, `it leads to ${quote(used.leadsTo)}, which ${quote(login)} is not in seenBy of`)
        moveTo(used.leadsTo)
      }
    })
  })
}

export function countMap(map) {
  const jobs = list(map?.jobs)
  return {
    logins: list(map?.product?.logins).length,
    areas: list(map?.areas).length,
    pages: list(map?.pages).length,
    controls: list(map?.pages).reduce((n, p) => n + list(p?.controls).length, 0),
    jobs: jobs.length,
    priority1: jobs.filter((j) => j?.priority === 1).length,
    priority2: jobs.filter((j) => j?.priority === 2).length,
    priority3: jobs.filter((j) => j?.priority === 3).length,
    manualMismatches: list(map?.notes?.manualMismatches).length,
    unsure: list(map?.notes?.unsure).length,
    notDocumented: list(map?.notes?.notDocumented).length
  }
}

/** every rule, on an already-parsed JSON value; `schema` is product-map.schema.json */
export function validateProductMap(data, schema) {
  const errors = []
  const warnings = []
  if (!isObject(data)) {
    errors.push({ path: '(top level)', message: `a product map is a JSON object, not ${typeOf(data)}` })
    return { errors, warnings, counts: countMap(null) }
  }
  const version = data.schemaVersion
  if (typeof version === 'number' && version !== SCHEMA_VERSION) {
    const age = version > SCHEMA_VERSION ? 'a newer' : 'an older'
    errors.push({
      path: 'schemaVersion',
      message: `this map was made with ${age} skill (schemaVersion ${version}; this one reads ${SCHEMA_VERSION}). ${version > SCHEMA_VERSION ? 'Update VideoGen, or make the map again with the skill it came with.' : 'Make the map again with the current skill.'}`
    })
    return { errors, warnings, counts: countMap(data) }
  }
  checkShape(data, schema, schema, '', errors)
  checkReferences(data, errors, warnings)
  return { errors, warnings, counts: countMap(data) }
}

/** the text of a map file: a byte-order mark is allowed, broken JSON is one clear error */
export function readMapText(text) {
  try {
    return { data: JSON.parse(String(text).replace(/^﻿/, '')) }
  } catch (e) {
    return { error: { path: '(file)', message: `not valid JSON: ${e.message}` } }
  }
}

export const formatIssue = (issue) => `${issue.path}: ${issue.message}`
