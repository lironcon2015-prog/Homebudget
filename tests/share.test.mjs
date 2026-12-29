// "How much of it is mine": one choice, and every total agrees on it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const ACCOUNTS = [{ id: 'chk', name: 'עו"ש', type: 'checking', openingBalance: 0 }, { id: 'visa', name: 'כאל', type: 'credit_card', billingDay: 10 }]
const CATS = [{ id: 'food', name: 'מזון', type: 'expense' }, { id: 'pay', name: 'משכורת', type: 'income' }]
function app(transactions, rules = [], extra = {}) {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super('2026-12-24T10:00:00') } }
  const ctx = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'anomalies.js', 'ui.js', 'transactions.js', 'settings.js'], {
    Date: Clock, window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, toast: () => {}, writeLocalSnapshot: () => {}, UK_rerenderActiveScreen: () => {},
  })
  const db = ctx._eval('DB')
  db.set('finAccounts', ACCOUNTS); db.set('finCategories', CATS)
  db.set('finTransactions', transactions.map((t, i) => ({ id: 't' + i, accountId: 'chk', description: '', type: t.amount > 0 ? 'income' : 'expense', categoryId: '', ...t })))
  db.set('finShareRules', rules.map((r, i) => ({ id: 'r' + i, vendor: r.key, ...r })))
  for (const [k, v] of Object.entries(extra)) db.set(k, v)
  return ctx
}
const tx = (vendor, date, amount, o = {}) => ({ vendor, date, amount, ...o })
const rule = (key, side, from, mode, value) => ({ key, side, from, mode, value })
const month = (c, m) => c.getTransactions().filter(t => c.getTxEffectiveMonth(t) === m)
const figures = (c, m) => { const f = c.periodFigures(month(c, m)); return [f.income, f.expenses, f.refunds] }
const DEC = { start: '2026-12-01', end: '2026-12-31' }

test('a shared pot: what comes in is not income, and only my part of what goes out is spent', () => {
  const c = app([tx('אחים', '2026-12-02', 1500), tx('חיסכון אבא', '2026-12-05', -2000), tx('סופר', '2026-12-06', -300)],
    [rule('אחים', 'in', '2026-01', 'none'), rule('חיסכון אבא', 'out', '2026-01', 'amount', 500)])
  deepEq(figures(c, '2026-12'), [0, 800, 0])
  assert.equal(c.expensesByCategory(month(c, '2026-12')).total, 800)
  const b = c.computeBudgetTotals('2026-12')
  deepEq([b.expActual, b.incActual], [800, 0])
  assert.equal(c.getAccountBalance('chk'), -800, 'the balance is the bank\'s, whoever the money belongs to')
  const f = c.cashFlow(c.getTransactions(), DEC)
  assert.equal(f.opening + f.net + f.transfers + f.adjustments + f.others + f.shifted, f.closing)
  assert.equal(f.shifted, 0)
})

test('a rule has a beginning, a change and an end; the past stays as it was', () => {
  const c = app([9, 10, 11, 12].map(m => tx('גן', `2026-${String(m).padStart(2, '0')}-05`, -1000)))
  const [sep, , nov, dec] = c.getTransactions()
  c.setShareRule(sep, { mode: 'percent', value: 50 }, '2026-10')
  c.setShareRule(nov, { mode: 'percent', value: 30 }, '2026-11')
  c.setShareRule(dec, { mode: 'all' }, '2026-12')
  deepEq(['2026-09', '2026-10', '2026-11', '2026-12'].map(m => figures(c, m)[1]), [1000, 500, 300, 1000])
  // From October on, "all mine": nothing is left to say.
  c.setShareRule(sep, { mode: 'all' }, '2026-10')
  assert.equal(c.getShareRules().length, 0)
})

test('one transaction can differ from its vendor\'s rule', () => {
  const c = app([tx('גן', '2026-12-01', -1000), tx('גן', '2026-12-02', -1000, { share: { mode: 'all' } }), tx('גן', '2026-12-03', -1000, { share: { mode: 'none' } })],
    [rule('גן', 'out', '2026-12', 'percent', 50)])
  assert.equal(figures(c, '2026-12')[1], 1500)
})

test('the bank\'s payment of a card is mine as much as its purchases are', () => {
  const card = (vendor, amount, o) => tx(vendor, '2026-11-20', amount, { accountId: 'visa', billingMonth: '2026-12', ...o })
  const c = app([card('סופר', -1000), card('קנייה לחבר', -600), card('מלון', -400), tx('כאל', '2026-12-10', -2000)],
    [rule('קנייה לחבר', 'out', '2026-01', 'none'), rule('מלון', 'out', '2026-01', 'percent', 50)])
  assert.equal(figures(c, '2026-12')[1], 1200)
  assert.equal(c.expensesByCategory(month(c, '2026-12')).total, 1200)
  assert.equal(c.spendingGapNote(month(c, '2026-12'), 1200), '')
  assert.equal(c.getAccountBalance('chk'), -2000)
  // With 400 of the statement missing, those are nobody else's.
  const part = app([card('סופר', -1000), card('קנייה לחבר', -600), tx('כאל', '2026-12-10', -2000)], [rule('קנייה לחבר', 'out', '2026-01', 'none')])
  assert.equal(figures(part, '2026-12')[1], 1400)
  assert.equal(part.expensesByCategory(month(part, '2026-12')).total, 1400)
})

test('money back is shared like the purchase it is for', () => {
  const c = app([tx('מלון', '2026-12-02', -2000), tx('מלון', '2026-12-08', 1000, { type: 'refund', refundForTxId: 't0' })], [rule('מלון', 'out', '2026-01', 'amount', 500)])
  deepEq(figures(c, '2026-12'), [0, 500, 250])
})

test('the balance carried into the next budget leaves out the money of others', () => {
  const inNov = [tx('משכורת', '2026-11-01', 5000), tx('אחים', '2026-11-28', 1500)], rules = [rule('אחים', 'in', '2026-01', 'none'), rule('חיסכון אבא', 'out', '2026-01', 'none')]
  assert.equal(app(inNov, rules).budgetPhysicalBalance('2026-11'), 5000)
  // Paid out in December: the same figure, not another 1,500 less.
  assert.equal(app([...inNov, tx('חיסכון אבא', '2026-12-02', -1500)], rules).budgetPhysicalBalance('2026-12'), 5000)
  // Paid for someone and not paid back yet: only what the bank has can be spent.
  assert.equal(app([tx('משכורת', '2026-11-01', 5000), tx('חיסכון אבא', '2026-11-02', -1500)], rules).budgetPhysicalBalance('2026-11'), 3500)
  // Assigned by hand to the next month: taken out once.
  assert.equal(app([inNov[0], { ...inNov[1], monthOverride: '2026-12' }], rules).budgetPhysicalBalance('2026-11'), 5000)
})

test('a fixed charge counts at today\'s share, and a new rule is not a new price', () => {
  const rows = [7, 8, 9, 10, 11, 12].map(m => tx('שכירות', `2026-${String(m).padStart(2, '0')}-05`, -4000))
  const c = app(rows, [rule('שכירות', 'out', '2026-12', 'percent', 50)])
  c.approveRecurring(c.getAllRecurring().map(r => r.key))
  assert.equal(c.recurringMonthlyTotals().expense, 2000)
  assert.equal(c.getAllRecurring()[0].oldPrice, undefined)
  deepEq(c.ANOM_detect().map(a => a.rule), [])
  assert.equal(app(rows, [rule('שכירות', 'out', '2026-12', 'none')]).recurringMonthlyTotals().count, 0)
})

test('what is not mine asks for no category, and is no anomaly', () => {
  // Enough history for the rules to speak.
  const past = Array.from({ length: 40 }, (_, i) => tx('ספק ' + 'אבגדהוז'[i % 7], `2026-${String(1 + i % 11).padStart(2, '0')}-${String(1 + i % 25).padStart(2, '0')}`, -(80 + i * 3), { categoryId: 'food' }))
  const twice = [...past, tx('חשמל', '2026-12-20', -700), tx('חשמל', '2026-12-20', -700)]
  const about = c => c.ANOM_detect().filter(a => a.vendor === 'חשמל').length
  assert.ok(about(app(twice)) > 0)
  const c = app(twice, [rule('חשמל', 'out', '2026-01', 'none')])
  assert.equal(about(c), 0)
  assert.equal(c.getTransactions().filter(t => c.needsCategory(t)).length, 0)
})

test('the rules follow a renamed vendor and travel with the backup', () => {
  const c = app([tx('גן', '2026-12-01', -1000)], [rule('גן', 'out', '2026-01', 'none')])
  c.carryShownName('גן', 'גן ילדים')
  deepEq(c.getShareRules().map(r => r.key), ['גן', 'גן ילדים'])
  assert.equal(c.collectBackupData().shareRules.length, 2)
})
