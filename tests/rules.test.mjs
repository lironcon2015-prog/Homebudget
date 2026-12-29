// The user's rules do more than a category, and the third fix by hand offers one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const ACCOUNTS = [{ id: 'chk', name: 'עו"ש', type: 'checking' }, { id: 'visa', name: 'כאל', type: 'credit_card', billingDay: 10 }]
function app(transactions, rules = []) {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super('2026-12-24T10:00:00') } }
  const ctx = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'ui.js', 'transactions.js', 'settings.js'], {
    Date: Clock, window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, writeLocalSnapshot: () => {}, UK_rerenderActiveScreen: () => {},
  })
  const db = ctx._eval('DB')
  db.set('finAccounts', ACCOUNTS); db.set('finCategories', [{ id: 'food', name: 'מזון', type: 'expense' }])
  db.set('finTransactions', transactions.map((t, i) => ({ id: 't' + i, accountId: 'chk', description: '', type: t.amount > 0 ? 'income' : 'expense', categoryId: '', ...t })))
  db.set('finCategoryRules', rules.map((r, i) => ({ id: 'r' + i, ...r })))
  return ctx
}
const tx = (vendor, date, amount, o = {}) => ({ vendor, date, amount, ...o })
const run = (c, o) => { const rows = c.getTransactions(); return [c.applyRuleActions(rows, o), rows] }

test('one rule marks a card payment, another takes out what is not mine', () => {
  const c = app([tx('חיוב מרוכז 77', '2026-12-10', -3000), tx('חיסכון אבא', '2026-12-05', -2000), tx('חיסכון אבא', '2026-12-06', 1500), tx('סופר', '2026-12-06', -300)],
    [{ pattern: 'חיוב מרוכז', cardId: 'visa' }, { pattern: 'חיסכון אבא', share: { mode: 'amount', value: 500, side: 'out' } }])
  const [n, rows] = run(c)
  assert.equal(n, 2)
  deepEq([rows[0].ccPaymentForAccountId, rows[1].share, rows[2].share, rows[3].share], ['visa', { mode: 'amount', value: 500 }, undefined, undefined])
  const d = app([tx('סופר', '2026-12-06', -300), tx('חיסכון אבא', '2026-12-05', -2000), tx('חיסכון אבא', '2026-12-06', 1500)])
  deepEq(run(d, { rules: [{ pattern: 'חיסכון', share: { mode: 'none', side: 'both' } }] })[1].map(t => t.share?.mode || ''), ['', 'none', 'none'])
})

test('a rule never overrides what was decided for the row, and leaves closed months alone', () => {
  const c = app([
    tx('חיוב מרוכז', '2026-12-10', -3000, { ccLinkManual: true }), tx('אבא', '2026-12-05', -2000, { share: { mode: 'all' } }),
    tx('אבא', '2026-11-05', -2000), tx('חיוב מרוכז', '2026-12-10', 50), tx('חיוב מרוכז', '2026-12-10', -50, { accountId: 'visa' }),
  ], [{ pattern: 'חיוב מרוכז', cardId: 'visa' }, { pattern: 'אבא', share: { mode: 'none', side: 'both' } }])
  assert.equal(run(c, { shareFrom: '2026-12' })[0], 0)
  assert.equal(run(c)[0], 1, 'an import of November is a new row')
})

test('a rule without a category gives none, and one that ties rows to a charge counts them there', () => {
  const months = [9, 10, 11].map(m => tx('ועד בית', `2026-${String(m).padStart(2, '0')}-05`, -200))
  const c = app([...months, tx('משה כהן', '2026-12-05', -200)], [{ pattern: 'משה כהן', recurring: 'ועד בית' }])
  assert.equal(c.matchVendorToCategory('משה כהן', ''), '')
  const [, rows] = run(c)
  c._eval('DB').set('finTransactions', rows)
  deepEq(c.getAllRecurring().map(r => [r.key, r.vendor, r.occurrences, r.lastSeen]), [['ועד בית', 'ועד בית', 4, '2026-12-05']])
})

test('the third fix by hand offers a rule, once there is none', () => {
  const same = o => [1, 2, 3].map(d => tx('ספק א 12', `2026-12-0${d}`, -100, o))
  const manual = same({ categoryId: 'food', categorySource: 'manual' })
  const offer = (rows, what, rules) => { const c = app(rows, rules); return c.repeatedFix(c.getTransactions()[0], what) }
  deepEq(offer(manual, 'category'), { pattern: 'ספק א', categoryId: 'food' })
  assert.equal(offer(manual.slice(1), 'category'), null)
  assert.equal(offer(manual, 'category', [{ pattern: 'ספק א', categoryId: 'food' }]), null)
  deepEq(offer(same({ ccPaymentForAccountId: 'visa', ccLinkManual: true }), 'card'), { pattern: 'ספק א', cardId: 'visa' })
  deepEq(offer(same({ share: { mode: 'none' } }), 'share'), { pattern: 'ספק א', share: { mode: 'none', side: 'out' } })
  assert.equal(offer([1, 2, 3].map(d => tx('העברה בביט', `2026-12-0${d}`, -100, { share: { mode: 'none' } })), 'share'), null)
})

test('deleting a category keeps what else its rule does', () => {
  const c = app([], [{ pattern: 'א', categoryId: 'food' }, { pattern: 'ב', categoryId: 'food', cardId: 'visa' }, { pattern: 'ג', cardId: 'visa' }])
  c._moveCategoryRefs(id => id === 'food')
  deepEq(c.getCategoryRules().map(r => [r.pattern, r.categoryId || '', r.cardId]), [['ב', '', 'visa'], ['ג', '', 'visa']])
})
