// Suspicious-transaction detection.
//
// These tests measure PRECISION, not just behaviour. The rules regressed to a
// 6%-precision state (16 alerts on a realistic year, one of them real) because
// nothing here failed when a threshold let noise through. So the headline test
// builds a full synthetic household year with exactly one planted duplicate and
// asserts on the false-positive count; the rest pin the individual traps that
// produced that noise, each named for the real-world thing it stands for.
//
// The clock is frozen: every rule keys off "now", so a corpus written against a
// moving today would drift out of its own windows within weeks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, makeDbStub, deepEq } from './helpers.mjs'

const NOW = new Date(2026, 7, 15)          // 2026-08-15
const d = (y, m, dd) => `${y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`

const ACCOUNTS = [
  { id: 'chk', name: 'עו"ש', type: 'checking' },
  { id: 'cc', name: 'ויזה', type: 'credit_card', billingDay: 10 },
  { id: 'sav', name: 'חיסכון', type: 'savings' },
]
const CATEGORIES = [
  { id: 'food', name: 'מזון' }, { id: 'car', name: 'רכב' }, { id: 'home', name: 'בית' },
  { id: 'fun', name: 'פנאי' }, { id: 'sub', name: 'מנויים' },
  { id: 'sv', name: 'חסכונות והשקעות', isSavings: true },
]

// A deterministic clock. `Date.now()` and `new Date()` must both answer 2026-08-15
// while `new Date('2026-01-02')` keeps parsing normally.
function frozenDate() {
  const R = Date
  const F = function (...a) { return a.length ? new R(...a) : new R(NOW) }
  F.prototype = R.prototype
  F.now = () => NOW.getTime()
  F.parse = R.parse
  F.UTC = R.UTC
  return F
}

function detect(transactions, { accounts = ACCOUNTS, categories = CATEGORIES, db = {}, dom = null, unapproved = [] } = {}) {
  const store = makeDbStub(db)
  const ctx = loadApp(['core.js', 'autocat.js', 'recurring.js', 'anomalies.js'], {
    undoable: (keys, change) => { change(); return () => {} }, refreshScreen: () => {}, toast: () => {}, UK_haptic: () => {}, escHtml: s => s, moneyHTML: s => s, escAttr: s => s, countOf: (n, one, many) => n === 1 ? one : `${n} ${many}`,
    Date: frozenDate(),
    document: dom || { addEventListener: () => {}, getElementById: () => null, querySelectorAll: () => [] },
    _insEsc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    DB: {
      get: (k, def) => (k === 'finTransactions' ? transactions : store.get(k, def)),
      set: store.set,
      getObj: store.getObj,
    },
    getAccounts: () => accounts,
    getCategories: () => categories,
    getTransactions: () => transactions,
    getCategoryById: id => categories.find(c => c.id === id),
    genId: () => 'gen' + Math.random().toString(36).slice(2),
    CC_KEYWORDS: ['ויזה', 'visa', 'מקס', 'max'],
    formatDate: s => s,
    formatCurrency: v => `₪${Math.round(v)}`,
    formatCurrencyPlain: v => `₪${Math.round(v)}`,
    signedPct: v => `${Math.round(v)}%`,
    uiIcon: () => '',
  })
  // As a user who approved every suggestion: the rules speak only for those.
  ctx.approveRecurring(ctx.suggestedRecurring().filter(r => !unapproved.includes(r.vendor)).map(r => r.key))
  // The 25-alert display cap would mask a rule that fires 300 times.
  return { ctx, alerts: ctx._eval('(() => { ANOM_CONFIG.maxShow = 1e5; return ANOM_detect() })()') }
}

const rules = alerts => alerts.map(a => a.rule)
const countOf = (alerts, rule) => alerts.filter(a => a.rule === rule).length

// A year and a half of plausible household activity, so any rule that assumes
// "quiet baseline" meets the mess it will actually run against. Deterministic
// LCG — a flaky corpus is a useless corpus.
function household() {
  let seed = 42
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const jit = (base, pct) => Math.round(base * (1 + (rnd() * 2 - 1) * pct))
  let n = 0
  const tx = []
  const push = o => tx.push({ id: 't' + (++n), type: 'expense', accountId: 'cc', ...o })

  for (let k = 17; k >= 0; k--) {
    const base = new Date(2026, 7 - k, 1)
    const y = base.getFullYear(), m = base.getMonth() + 1
    const upto = k === 0 ? 15 : new Date(y, m, 0).getDate()   // current month is partial

    push({ date: d(y, m, 1), vendor: 'משכורת', amount: 21000, type: 'income', accountId: 'chk' })
    push({ date: d(y, m, 2), vendor: 'משכנתא בנק לאומי', amount: -6200, categoryId: 'home', accountId: 'chk' })
    push({ date: d(y, m, 5), vendor: 'ארנונה עיריית חיפה', amount: -jit(720, 0.02), categoryId: 'home', accountId: 'chk' })
    push({ date: d(y, m, 10), vendor: 'הפקדה לחיסכון', amount: -3000, categoryId: 'sv', accountId: 'chk', transferAccountId: 'sav' })
    // deliberately lumpy utilities — the classic "spike every cycle" trap
    if (m % 2 === 0) push({ date: d(y, m, 12), vendor: 'חברת חשמל', amount: -jit(690, 0.35), categoryId: 'home', accountId: 'chk' })
    else push({ date: d(y, m, 14), vendor: 'מי כרמל', amount: -jit(310, 0.25), categoryId: 'home', accountId: 'chk' })

    push({ date: d(y, m, 3), vendor: 'NETFLIX', amount: -54.9, categoryId: 'sub' })
    push({ date: d(y, m, 7), vendor: 'SPOTIFY', amount: -21.9, categoryId: 'sub' })
    push({ date: d(y, m, 15), vendor: 'סלקום', amount: -jit(189, 0.06), categoryId: 'sub' })
    push({ date: d(y, m, 20), vendor: 'חוג שחייה', amount: -320, categoryId: 'fun' })

    for (let i = 0; i < 5 + Math.floor(rnd() * 4); i++)          // groceries, wildly variable
      push({ date: d(y, m, 1 + Math.floor(rnd() * (upto - 1))), vendor: rnd() < 0.6 ? 'שופרסל דיל' : 'רמי לוי', amount: -jit(240, 0.6), categoryId: 'food' })
    for (let i = 0; i < 3 + Math.floor(rnd() * 2); i++)          // fuel, near-identical fills
      push({ date: d(y, m, 1 + Math.floor(rnd() * (upto - 1))), vendor: 'פז יעלים', amount: -jit(300, 0.08), categoryId: 'car' })
    for (let i = 0; i < 6 + Math.floor(rnd() * 5); i++)          // the ₪18 coffee, many times a month
      push({ date: d(y, m, 1 + Math.floor(rnd() * (upto - 1))), vendor: 'קפה ג׳ו', amount: -18, categoryId: 'food' })

    const fresh = ['מסעדת בני הדייג', 'סטימצקי', 'ACE חומרי בניין', 'זארה', 'איקאה', 'סופר פארם', 'מכון כושר']
    for (let i = 0; i < 2 + Math.floor(rnd() * 3); i++)          // ordinary new merchants
      push({ date: d(y, m, 1 + Math.floor(rnd() * (upto - 1))), vendor: fresh[Math.floor(rnd() * fresh.length)], amount: -jit(180, 0.8), categoryId: 'fun' })
  }
  // annual insurance: a legitimate 12-month gap
  push({ date: d(2025, 8, 20), vendor: 'ביטוח חובה רכב', amount: -2400, categoryId: 'car', accountId: 'chk' })
  push({ date: d(2026, 8, 12), vendor: 'ביטוח חובה רכב', amount: -2450, categoryId: 'car', accountId: 'chk' })
  // the one thing that IS wrong
  push({ date: d(2026, 8, 6), vendor: 'שופרסל דיל', amount: -412, categoryId: 'food', id: 'REAL-DUP-A' })
  push({ date: d(2026, 8, 7), vendor: 'שופרסל דיל', amount: -412, categoryId: 'food', id: 'REAL-DUP-B' })
  return tx
}

test('realistic household year: finds the planted duplicate and little else', () => {
  const { alerts } = detect(household())
  assert.ok(alerts.some(a => a.txId === 'REAL-DUP-B' && a.rule === 'dup'),
    'the planted ₪412 double charge must still be caught')
  // The bar the old implementation failed: 16 alerts, 1 of them real.
  assert.ok(alerts.length <= 3,
    `expected at most 3 alerts on a clean year, got ${alerts.length}: ${JSON.stringify(rules(alerts))}`)
})

test('a recurring small charge is a habit, not a duplicate', () => {
  // ₪18 coffee twice in the same days every month for eight months.
  const tx = []
  for (let m = 1; m <= 8; m++) {
    tx.push({ id: `a${m}`, type: 'expense', accountId: 'cc', date: d(2026, m, 4), vendor: 'קפה', amount: -18 })
    tx.push({ id: `b${m}`, type: 'expense', accountId: 'cc', date: d(2026, m, 5), vendor: 'קפה', amount: -18 })
  }
  assert.equal(countOf(detect(tx).alerts, 'dup'), 0)
})

test('an instalment plan is not six duplicate charges', () => {
  // Six rows of one purchase: same date, same amount, different billing cycles.
  const tx = []
  for (let m = 1; m <= 8; m++) tx.push({ id: 'base' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 1), vendor: 'בסיס', amount: -500 })
  for (let i = 1; i <= 6; i++) {
    const bm = new Date(2026, 7 + i - 1, 1)
    tx.push({
      id: 'inst' + i, type: 'expense', accountId: 'cc', date: d(2026, 8, 4),
      vendor: 'א.ל.מ מוצרי חשמל', amount: -1200,
      billingMonth: `${bm.getFullYear()}-${String(bm.getMonth() + 1).padStart(2, '0')}`,
      installmentCurrent: i, installmentTotal: 6,
    })
  }
  assert.equal(countOf(detect(tx).alerts, 'dup'), 0)
})

test('an unfamiliar merchant charging the same large amount twice IS a duplicate', () => {
  // The counterweight to the two tests above: precision must not cost recall.
  const tx = []
  for (let m = 1; m <= 40; m++)
    tx.push({ id: 'n' + m, type: 'expense', accountId: 'cc', date: d(2025, 1 + ((m - 1) % 12), 1 + (m % 25)), vendor: 'ספק ' + (m % 7), amount: -(80 + m * 3) })
  tx.push({ id: 'z1', type: 'expense', accountId: 'cc', date: d(2026, 8, 6), vendor: 'חנות אלקטרוניקה', amount: -4300 })
  tx.push({ id: 'z2', type: 'expense', accountId: 'cc', date: d(2026, 8, 7), vendor: 'חנות אלקטרוניקה', amount: -4300 })
  const { alerts } = detect(tx)
  const dup = alerts.find(a => a.rule === 'dup')
  assert.ok(dup, `expected a duplicate alert, got ${JSON.stringify(rules(alerts))}`)
  assert.equal(dup.txId, 'z2')
  assert.equal(dup.severity, 'high')
})

test('a savings deposit is not a suspicious charge', () => {
  const tx = []
  for (let m = 1; m <= 8; m++) tx.push({ id: 'g' + m, type: 'expense', accountId: 'chk', date: d(2026, m, 1), vendor: 'קניות', amount: -300, categoryId: 'food' })
  tx.push({ id: 'dep', type: 'expense', accountId: 'chk', date: d(2026, 8, 10), vendor: 'הפקדה לחיסכון', amount: -25000, transferAccountId: 'sav', categoryId: 'sv' })
  assert.equal(detect(tx).alerts.filter(a => a.txId === 'dep').length, 0)
})

test('a price rise reads the entry members, not the raw vendor group', () => {
  // detectRecurring built the ₪60 subscription from rows within ±20% of median.
  // A one-off ₪940 charge at the same vendor is not "the subscription jumped".
  const tx = []
  for (let m = 1; m <= 8; m++) tx.push({ id: 's' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 3), vendor: 'GOOGLE', amount: -60 })
  tx.push({ id: 'oneoff', type: 'expense', accountId: 'cc', date: d(2026, 8, 9), vendor: 'GOOGLE', amount: -940 })
  assert.equal(countOf(detect(tx).alerts, 'price-rise'), 0)
})

test('a row the user excluded from the vendor bucket cannot drive its spike', () => {
  const tx = []
  for (let m = 1; m <= 8; m++) tx.push({ id: 's' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 3), vendor: 'GOOGLE', amount: -60 })
  tx.push({ id: 'x', type: 'expense', accountId: 'cc', date: d(2026, 8, 9), vendor: 'GOOGLE', amount: -940, recurringExcludeFromAuto: true })
  assert.equal(detect(tx).alerts.filter(a => a.txId === 'x' && a.rule === 'price-rise').length, 0)
})

test('a real subscription price rise still reports', () => {
  const tx = []
  for (let m = 1; m <= 7; m++) tx.push({ id: 's' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 3), vendor: 'NETFLIX', amount: -54.9 })
  tx.push({ id: 'risen', type: 'expense', accountId: 'cc', date: d(2026, 8, 3), vendor: 'NETFLIX', amount: -99.9 })
  const { alerts } = detect(tx)
  assert.ok(alerts.some(a => a.txId === 'risen' && a.rule === 'price-rise'),
    `expected a price rise, got ${JSON.stringify(rules(alerts))}`)
})

test('a first import stays silent until there is enough history', () => {
  // Everything imported at once, all of it inside the recent window: without a
  // warm-up gate every vendor is new and every category is a spike.
  const tx = []
  for (let i = 0; i < 40; i++)
    tx.push({ id: 'i' + i, type: 'expense', accountId: 'cc', date: d(2026, 8, 1 + (i % 14)), vendor: 'ספק ' + i, amount: -(100 + i * 40) })
  assert.equal(detect(tx).alerts.length, 0)
})

test('missing bills wait for the data, not for the calendar', () => {
  // Bills run cleanly through July; August has not been imported yet. The old
  // rule compared nextExpected against today and fired once per subscription.
  const tx = []
  ;['NETFLIX', 'SPOTIFY', 'סלקום', 'חוג שחייה', 'ביטוח בריאות', 'חדר כושר'].forEach((v, i) => {
    for (let m = 1; m <= 7; m++) tx.push({ id: `${i}-${m}`, type: 'expense', accountId: 'cc', date: d(2026, m, 3 + i), vendor: v, amount: -(50 + i * 40) })
  })
  assert.equal(countOf(detect(tx).alerts, 'missing-recurring'), 0)
})

test('a bill genuinely absent from an imported month does report', () => {
  const tx = []
  for (let m = 1; m <= 8; m++) {
    tx.push({ id: 'n' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 3), vendor: 'NETFLIX', amount: -54.9 })
    if (m < 8) tx.push({ id: 'gym' + m, type: 'expense', accountId: 'cc', date: d(2026, m, 4), vendor: 'חדר כושר', amount: -250 })
    // ordinary activity, so the account's data demonstrably covers the due date
    for (let i = 0; i < 3; i++) tx.push({ id: `q${m}-${i}`, type: 'expense', accountId: 'cc', date: d(2026, m, 6 + i * 3), vendor: 'שופרסל', amount: -(180 + i * 20), categoryId: 'food' })
  }
  // August data runs to the 12th; the gym charge simply never arrived.
  const { alerts } = detect(tx)
  assert.ok(alerts.some(a => a.rule === 'missing-recurring' && a.vendor.includes('כושר')),
    `expected the missing gym charge, got ${JSON.stringify(alerts.map(a => [a.rule, a.vendor]))}`)
})

test('one transaction yields one alert, chosen by confidence', () => {
  const { alerts } = detect(household())
  const ids = alerts.filter(a => a.txId).map(a => a.txId)
  assert.equal(ids.length, new Set(ids).size, 'a transaction was reported by two rules at once')
  for (let i = 1; i < alerts.length; i++) assert.ok(alerts[i - 1].confidence >= alerts[i].confidence, 'alerts are not ordered by confidence')
})

test('the card and review sheet render, and bulk dismiss clears the list', () => {
  // ANOM_reviewKeys carries {key, muteKey} pairs now; a plain-string leftover
  // would only surface as a silent no-op when the user taps "all fine".
  const el = { innerHTML: '' }
  const { ctx } = detect(household(), { dom: { addEventListener: () => {}, getElementById: () => el, querySelectorAll: () => [] } })
  const card = ctx.ANOM_cardHTML()
  assert.match(card, /עסקאות לבדיקה/)
  assert.match(card, /ANOM_dismissIdx/)

  ctx.ANOM_renderReviewBody()
  assert.match(el.innerHTML, /התראות/)
  const before = ctx._eval('ANOM_detect()').length
  assert.ok(before > 0)
  ctx.ANOM_dismissAllReview()
  assert.equal(ctx._eval('ANOM_detect()').length, 0, 'bulk dismiss left alerts behind')
})

test('dismissing the same rule for the same vendor twice mutes it', () => {
  const tx = []
  for (let m = 1; m <= 40; m++)
    tx.push({ id: 'n' + m, type: 'expense', accountId: 'cc', date: d(2025, 1 + ((m - 1) % 12), 1 + (m % 25)), vendor: 'ספק ' + (m % 7), amount: -(80 + m * 3) })
  tx.push({ id: 'z1', type: 'expense', accountId: 'cc', date: d(2026, 8, 6), vendor: 'חנות אלקטרוניקה', amount: -4300 })
  tx.push({ id: 'z2', type: 'expense', accountId: 'cc', date: d(2026, 8, 7), vendor: 'חנות אלקטרוניקה', amount: -4300 })

  const { ctx, alerts } = detect(tx)
  const a = alerts.find(x => x.rule === 'dup')
  assert.ok(a)
  const muteKey = ctx._eval('_anomMuteKey')(a)
  assert.ok(muteKey, 'an alert must carry a vendor-level mute key')

  ctx.ANOM_dismiss(a.key, muteKey)                       // first dismissal: this row only
  assert.equal(ctx._eval('(() => { ANOM_CONFIG.maxShow = 1e5; return ANOM_detect() })()')
    .filter(x => x.rule === 'dup' && x.vendorKey === a.vendorKey).length, 0, 'the dismissed row came back')

  ctx.ANOM_dismiss('dup:someOtherRow', muteKey)          // second: the rule is wrong here
  const mutes = ctx.getAnomVendorMutes()
  assert.equal(mutes[muteKey], 2)
  assert.ok(ctx.ANOM_muteCount() >= 1)
})

const base = Array.from({ length: 8 }, (_, i) => ({ id: 'base' + i, type: 'expense', accountId: 'chk', date: d(2026, i + 1, 1), vendor: 'בסיס', amount: -500 }))
const pair = (a, b = {}) => [{ id: 'p1', type: 'expense', accountId: 'cc', date: d(2026, 8, 6), amount: -120, ...a }, { id: 'p2', type: 'expense', accountId: 'cc', date: d(2026, 8, 6), amount: -120, ...a, ...b }]

test('twice and right: cash, bit, two cards, a class for two children, money that is not mine', () => {
  const quiet = {
    cash: pair({ vendor: 'משיכת מזומן מכספומט', accountId: 'chk' }), bit: pair({ vendor: 'ביט דנה כהן' }), app: pair({ vendor: 'דנה כהן', detectedProvider: 'ביט' }),
    cards: pair({ vendor: 'NETFLIX' }, { accountId: 'chk' }), kids: pair({ vendor: 'חוג ג׳ודו' }), later: pair({ vendor: 'מוסך' }, { date: d(2026, 8, 9) }),
    notMine: pair({ vendor: 'סופר אבא', share: { mode: 'none' } }), card: pair({ vendor: 'חיוב ויזה', accountId: 'chk' }),
  }
  for (const [name, rows] of Object.entries(quiet)) assert.equal(detect([...base, ...rows]).alerts.length, 0, name)
  deepEq(rules(detect([...base, ...pair({ vendor: 'מוסך' })]).alerts), ['dup'])
})

test('only an approved charge can rise or be missing, and an accepted price is the price', () => {
  const sub = (last = 8) => Array.from({ length: last }, (_, i) => ({ id: 's' + i, type: 'expense', accountId: 'cc', date: d(2026, i + 1, 3), vendor: 'חדר כושר', amount: i === 7 ? -220 : -200 }))
  const after = { id: 'z', type: 'expense', accountId: 'cc', date: d(2026, 8, 14), vendor: 'מתנה', amount: -90 }
  // Approved while it was still 200.
  const db = { finRecurringApproved: { 'חדר כושר': { cadence: 'monthly', sign: -1, min: 200, max: 200 } } }
  deepEq(rules(detect([...sub(), after], { db }).alerts), ['price-rise'])
  deepEq(rules(detect([...sub(7), after]).alerts), ['missing-recurring'])
  assert.equal(detect([...sub(), after], { unapproved: ['חדר כושר'] }).alerts.length, 0)
  assert.equal(detect([...sub(7), after], { unapproved: ['חדר כושר'] }).alerts.length, 0)
  const { ctx, alerts } = detect([...sub(), after], { db })
  ctx.ANOM_dismiss(alerts[0].key, ctx._anomMuteKey(alerts[0]))
  assert.equal(ctx.getApprovedRecurring()['חדר כושר'].max, 220)
  assert.equal(ctx.ANOM_detect().length, 0)
})

test('a bill that changes every time rises only when it passes its highest', () => {
  const power = amounts => amounts.map((x, i) => ({ id: 'e' + i, type: 'expense', accountId: 'chk', date: d(2026, i + 1, 12), vendor: 'חשמל', amount: -x }))
  assert.equal(detect(power([300, 340, 310, 350, 320, 330, 345, 370])).alerts.length, 0)
  deepEq(rules(detect(power([300, 340, 310, 350, 320, 330, 345, 480])).alerts), ['price-rise'])
})
