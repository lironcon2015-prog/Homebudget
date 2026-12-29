// The month's outlook, and a budget that goes on until it is changed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const ACCOUNTS = [{ id: 'chk', name: 'עו"ש', type: 'checking', openingBalance: 10000 }, { id: 'visa', name: 'כאל', type: 'credit_card', billingDay: 20 }]
const CATS = [{ id: 'food', name: 'מזון', type: 'expense' }, { id: 'rent', name: 'דיור', type: 'expense' }, { id: 'pay', name: 'משכורת', type: 'income' }]
let n = 0
const tx = (vendor, date, amount, o = {}) => ({ id: 't' + n++, vendor, date, amount, accountId: 'chk', description: '', categoryId: '', type: amount > 0 ? 'income' : 'expense', ...o })
const monthly = (vendor, day, amount, to = 11, o) => Array.from({ length: to - 7 }, (_, i) => tx(vendor, `2026-${String(8 + i).padStart(2, '0')}-${day}`, amount, o))
function app(transactions, { approve = [], today = '2026-12-15', budgets = [] } = {}) {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(`${today}T10:00:00`) } }
  const c = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'outlook.js', 'ui.js'], {
    Date: Clock, window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, writeLocalSnapshot: () => {}, UK_rerenderActiveScreen: () => {},
  })
  const db = c._eval('DB')
  db.set('finAccounts', ACCOUNTS); db.set('finCategories', CATS); db.set('finTransactions', transactions); db.set('finBudgets', budgets)
  c.approveRecurring(approve)
  return c
}

test('the balance at the end of the month: approved charges, a salary and a known bill still to come', () => {
  const rows = [
    ...monthly('שכירות', '25', -4000), ...monthly('ועד', '05', -200, 12), ...monthly('משכורת', '28', 9000), ...monthly('חוג', '27', -300),
    tx('מכולת', '2026-12-14', -100),
    tx('ריהוט', '2026-12-02', -1500, { accountId: 'visa', billingMonth: '2026-12' }),
  ]
  const o = app(rows, { approve: ['שכירות', 'ועד', 'משכורת'] }).monthOutlook()
  deepEq([o.known, o.billsTotal, o.incomeTotal, o.cardsTotal, o.unknownCards.length], ['2026-12-14', 4000, 9000, 1500, 0])
  assert.equal(o.expected, o.balance - 4000 + 9000 - 1500, 'the class was not approved, so it is not foretold')
  assert.equal(Math.round(o.rest), Math.round(100 / 14 * 17))
})

test('a bill that left the bank is not taken twice, and one without a statement is said to be missing', () => {
  const card = [tx('ריהוט', '2026-11-28', -1500, { accountId: 'visa', billingMonth: '2026-12' })]
  const paid = app([...card, tx('כאל', '2026-12-20', -1500)], { today: '2026-12-22' }).monthOutlook()
  deepEq([paid.cardsTotal, paid.unknownCards.length, paid.expected], [0, 0, 8500])
  const none = app([tx('ריהוט', '2026-11-02', -1500, { accountId: 'visa', billingMonth: '2026-11' }), tx('מכולת', '2026-12-10', -50)]).monthOutlook()
  deepEq([none.cardsTotal, none.unknownCards.map(a => a.id)], [0, ['visa']])
})

test('old bank data foretells nothing, and an overdue charge is missing rather than on its way', () => {
  assert.equal(app([tx('א', '2026-10-01', -5)]).monthOutlook(), null)
  const c = app([...monthly('ועד', '02', -200), tx('מכולת', '2026-12-14', -100)], { approve: ['ועד'] })
  assert.equal(c.monthOutlook().billsTotal, 0)
})

test('a charge takes all of its amount from the bank, also when only a part of it is mine', () => {
  const c = app([...monthly('שכירות', '25', -4000), tx('מכולת', '2026-12-14', -100)], { approve: ['שכירות'] })
  c._eval('DB').set('finShareRules', [{ id: 'r', key: 'שכירות', side: 'out', vendor: 'שכירות', from: '2026-01', mode: 'none' }])
  assert.equal(c.monthOutlook().billsTotal, 4000)
})

test('the rate against the budget: fixed charges once, the rest goes on', () => {
  const rows = [...monthly('שכירות', '01', -4000, 12, { categoryId: 'rent' }), tx('סופר', '2026-12-05', -800, { categoryId: 'food' }), tx('סופר', '2026-12-10', -200, { categoryId: 'food' })]
  const budgets = [{ id: 'b1', categoryId: 'rent', monthKey: '2026-12', amount: 4000, type: 'expense' }, { id: 'b2', categoryId: 'food', monthKey: '2026-12', amount: 2000, type: 'expense' }]
  const o = app(rows, { approve: ['שכירות'], budgets }).budgetOutlook()
  assert.equal(o.actual, 5000)
  assert.equal(Math.round(o.expected), Math.round(5000 + 1000 / 9 * 21))
  assert.ok(o.over > 0)
  assert.equal(app(rows).budgetOutlook(), null)
})

test('a budget goes on by itself, and a change can hold for one month', () => {
  const food = (monthKey, amount) => ({ id: monthKey, categoryId: 'food', monthKey, amount, type: 'expense' })
  const c = app([], { budgets: [food('2026-10', 1000), { ...food('2026-10', 700), id: 'x', categoryId: c0('INCOME') }] })
  const at = m => c.getBudgetsForMonth(m).filter(b => b.categoryId === 'food').map(b => b.amount)
  deepEq([at('2026-09'), at('2026-10'), at('2026-12')], [[], [1000], [1000]])
  assert.equal(c.getBudgetsForMonth('2026-12').length, 1, 'the balance carried in stays in its month')
  c.setBudget('food', '2026-12', 1500, 'expense')
  c.setBudget('rent', '2026-12', 4000, 'expense')
  deepEq([at('2026-11'), at('2026-12'), at('2027-01')], [[1000], [1500], [1500]])
  c.keepBudgetRegular('food', '2026-12', 1000, 'expense')
  deepEq([at('2026-12'), at('2027-01'), c.getBudgetsForMonth('2027-02').length], [[1500], [1000], 2])
  c.deleteBudget('food', '2027-01'); c.deleteBudget('rent', '2027-01')
  deepEq([c.getBudgetsForMonth('2027-01').length, c.getBudgetsForMonth('2027-03').length, at('2026-12')], [0, 0, [1500]])
  c.keepBudgetRegular('food', '2027-01', 1000, 'expense')
  deepEq([at('2027-01'), at('2027-02')], [[], [1000]])
})
function c0(kind) { return `__carryover_${kind.toLowerCase()}__` }
