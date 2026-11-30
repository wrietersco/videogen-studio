import type { Dialog, Page } from 'puppeteer-core'
import type { ProductControl, ProductMap, ProductPage } from '@shared/productMap'
import { isInterstitial, passInterstitial } from '../explore'
import { afterWait, answerStep, findLabel, pageAddress, summarize, totalsOf, wentElsewhere, type Candidate, type LiveControl, type LivePage, type LiveReport } from './liveMatch'

export * from './liveMatch'

/**
 * Checks a product map against the running app without any AI: opens every page it can
 * and looks for each control by its exact visible label, with the selector as the backup.
 * It only reads: it opens addresses and scrolls, and never clicks, types or submits.
 * The caller hands in a puppeteer page that is already signed in (or deliberately is not).
 */

export interface LiveCheckOptions {
  /** the map's id of whoever the page is signed in as; pages that login does not see are left unopened */
  login?: string
  /** how long one address may take to load */
  timeoutMs?: number
  /** how long to wait for the network to go quiet after loading */
  settleMs?: number
  /** the second look, for a page that draws late, waits this long first */
  retryMs?: number
  /** how long a "checking your browser" page may take to let the browser through */
  challengeMs?: number
  onPage?: (page: LivePage, index: number, total: number) => void
  signal?: AbortSignal
}

/** every named thing in the page, open shadow roots included. A string, so no build step rewrites it. */
const COLLECT = String.raw`(() => {
  const FIELD = 'select,textarea,input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]),[contenteditable=""],[contenteditable=true],[role=textbox],[role=combobox],[role=searchbox],[role=listbox],[role=slider],[role=spinbutton],[role=switch],[role=checkbox],[role=radio]';
  const ACTION = 'a,button,summary,label,input[type=submit],input[type=button],input[type=reset],input[type=image],input[type=checkbox],input[type=radio],input[type=file],[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=checkbox],[role=radio],[role=combobox],[onclick],[tabindex]';
  const all = [];
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document.documentElement);
  const shown = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true })); };
  // the words of an element without what is not part of its name: icons, screen-reader-hidden bits, the boxes inside a label
  const words = (el) => {
    let out = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1 && !n.matches('svg,script,style,select,textarea,input,[aria-hidden=true]')) out += ' ' + words(n) + ' ';
    }
    return out;
  };
  const tidy = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const textsOf = (el) => [el.textContent, el.innerText, words(el)];
  // the headline of a control made of several parts (a title with a hint or description under it, a number badge beside it):
  // its first piece of text, and the text written straight inside it
  const headline = (el) => {
    if (!el.children.length) return [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (!tidy(n.nodeValue) || n.parentElement.closest('svg,select,textarea,[aria-hidden=true]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    const first = walker.nextNode();
    return [first && first.nodeValue, [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' ')];
  };
  const byIds = (el, ids) => ids.split(/\s+/).map((id) => { const root = el.getRootNode(); const t = root.getElementById ? root.getElementById(id) : null; return t ? t.textContent : ''; }).join(' ');
  const attrs = (el) => {
    const names = ['aria-label', 'title', 'placeholder', 'aria-placeholder', 'data-placeholder', 'alt'].map((a) => el.getAttribute(a));
    const by = el.getAttribute('aria-labelledby');
    if (by) names.push(byIds(el, by));
    return names;
  };
  const out = [];
  const push = (names, group, isShown) => { const kept = [...new Set(names.map(tidy).filter((n) => n && n.length <= 200))]; if (kept.length) out.push({ names: kept, group, shown: isShown }); };
  for (const el of all) {
    if (el.matches('script,style,noscript,template,meta,head,title,link')) continue;
    const isShown = shown(el);
    const field = el.matches(FIELD);
    const action = el.matches(ACTION) || (isShown && getComputedStyle(el).cursor === 'pointer');
    const named = attrs(el);
    if (field || action) {
      const names = [...named];
      for (const l of el.labels || []) names.push(...textsOf(l), ...headline(l));
      // what a person typed into a box is not its name
      if (el.matches('input[type=submit],input[type=button],input[type=reset]')) names.push(el.value);
      if (field) push(names, 'field', isShown || [...(el.labels || [])].some(shown));
      if (action) {
        if (!el.matches('select,textarea,input')) names.push(...textsOf(el), ...headline(el));
        for (const img of el.querySelectorAll('img[alt],svg[aria-label]')) names.push(img.getAttribute('alt') || img.getAttribute('aria-label'));
        const t = el.querySelector(':scope > svg > title');
        if (t) names.push(t.textContent);
        // a file box or checkbox that is styled away is used through its visible label
        push(names, 'action', isShown || [...(el.labels || [])].some(shown));
      }
    }
    // headings, captions, legends and any other piece of text
    if ((el.textContent || '').length <= 400) push([...named, ...textsOf(el)], 'text', isShown);
    else if (named.some(Boolean)) push(named, 'text', isShown);
  }
  return out;
})()`

const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function bySelector(page: Page, selector: string): Promise<boolean> {
  try {
    const el = await page.$(selector)
    await el?.dispose()
    return !!el
  } catch {
    // not a selector the browser understands
    return false
  }
}

async function lookFor(page: Page, controls: ProductControl[]): Promise<{ controls: LiveControl[]; passwordShowing: boolean }> {
  const candidates = (await page.evaluate(COLLECT)) as Candidate[]
  const passwordShowing = (await page.evaluate(
    `[...document.querySelectorAll('input[type=password]')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; })`
  )) as boolean
  const results: LiveControl[] = []
  for (const c of controls) {
    const base = { id: c.id, label: c.label, kind: c.kind }
    const label = findLabel(c, candidates)
    if (label && !label.hidden) results.push({ ...base, status: 'found' })
    else if (label) results.push({ ...base, status: 'found', hidden: true })
    else if (c.selector && (await bySelector(page, c.selector))) results.push({ ...base, status: 'found-by-selector' })
    else results.push({ ...base, status: 'missing' })
  }
  return { controls: results, passwordShowing }
}

async function checkPage(page: Page, mapped: ProductPage, baseUrl: string, o: Required<Pick<LiveCheckOptions, 'timeoutMs' | 'settleMs' | 'retryMs' | 'challengeMs'>> & Pick<LiveCheckOptions, 'login'>): Promise<LivePage> {
  const head = { id: mapped.id, name: mapped.name, route: mapped.route }
  const notOpened = (reason: NonNullable<LivePage['reason']>, detail?: string, url?: string): LivePage => ({
    ...head,
    url,
    status: 'page-not-opened',
    reason,
    detail,
    controls: mapped.controls.map((c) => ({ id: c.id, label: c.label, kind: c.kind, status: 'page-not-opened' }))
  })
  if (o.login && !mapped.seenBy.includes(o.login)) return notOpened('not-for-this-login')
  const address = pageAddress(baseUrl, mapped)
  if ('reason' in address) return notOpened(address.reason)
  const { url } = address
  const settle = () => page.waitForNetworkIdle({ idleTime: 500, timeout: o.settleMs }).catch(() => undefined)
  try {
    // from a blank page, so an address that differs only after the # is still loaded afresh
    await page.goto('about:blank')
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: o.timeoutMs })
    const status = response?.status()
    const step = answerStep(status, await isInterstitial(page))
    if (step === 'error') return notOpened('http-error', `HTTP ${status}`, url)
    if (step === 'wait') {
      // a "checking your browser" page: give it time to let the browser through, then look at the page it was guarding
      const cleared = await passInterstitial(page, o.challengeMs)
      if (afterWait(cleared) !== 'ok') return notOpened('browser-check', status ? `HTTP ${status}` : undefined, url)
      const now = page.url()
      if (now === 'about:blank') return notOpened('navigation-failed', undefined, url)
    }
    await settle()
    const elsewhere = () => wentElsewhere(url, page.url())
    let away = elsewhere()
    if (away) return notOpened('redirected', `went to ${away}`, url)
    let seen = await lookFor(page, mapped.controls)
    if (seen.controls.some((c) => c.status === 'missing')) {
      // some pages draw a part only once it is scrolled to, or a little after loading
      await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
      await nap(o.retryMs)
      await settle()
      away = elsewhere()
      if (away) return notOpened('redirected', `went to ${away}`, url)
      const again = await lookFor(page, mapped.controls)
      const better = (a: LiveControl, b: LiveControl) => (rank(b) > rank(a) ? b : a)
      seen = { controls: seen.controls.map((c, i) => better(c, again.controls[i])), passwordShowing: again.passwordShowing }
    }
    // a sign-in form served at the page's own address: a password box, and not one mapped control is there
    if (seen.passwordShowing && seen.controls.length && seen.controls.every((c) => c.status === 'missing')) {
      return notOpened('sign-in-required', 'shows a sign-in form', url)
    }
    return { ...head, url, status: 'opened', controls: seen.controls }
  } catch (e) {
    return notOpened('navigation-failed', e instanceof Error ? e.message.split('\n')[0] : String(e), url)
  }
}

const rank = (c: LiveControl) => (c.status === 'missing' ? 0 : c.status === 'found-by-selector' ? 1 : c.hidden ? 2 : 3)

export async function liveCheck(map: ProductMap, baseUrl: string, page: Page, options: LiveCheckOptions = {}): Promise<LiveReport> {
  // throws at once on an address that is not one
  new URL(baseUrl)
  if (options.login && !map.product.logins.some((l) => l.id === options.login)) throw new Error(`the map has no login "${options.login}"`)
  const o = { login: options.login, timeoutMs: options.timeoutMs ?? 30000, settleMs: options.settleMs ?? 5000, retryMs: options.retryMs ?? 1500, challengeMs: options.challengeMs ?? 25000 }
  // a pop-up question would freeze the page; leaving it is allowed, everything else is answered "no"
  const answer = (d: Dialog) => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined)
  page.on('dialog', answer)
  const pages: LivePage[] = []
  try {
    for (const mapped of map.pages) {
      options.signal?.throwIfAborted()
      const result = await checkPage(page, mapped, baseUrl, o)
      pages.push(result)
      options.onPage?.(result, pages.length, map.pages.length)
    }
  } finally {
    page.off('dialog', answer)
  }
  return { baseUrl, pages, totals: totalsOf(pages), summary: summarize(pages) }
}
