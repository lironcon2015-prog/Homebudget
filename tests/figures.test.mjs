// The figures the dashboard, the analysis and the reports share: one savings
// rate, one comparison with an earlier period, one split into months.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, makeDbStub, deepEq } from './helpers.mjs'

const ACCOUNTS = [
  { id: 'chk', name: 'עו"ש', type: 'checking', openingBalance: 0 },
  { id: 'visa', name: 'ויזה 4417', type: 'credit_card', billingDay: 10, identifiers: ['4417'], paymentVendorPatterns: ['ויזה 4417'] },
]
const CATEGORIES = [
  { id: 'cat_food', name: 'מזון', type: 'expense', color: '#111' },
  { id: 'cat_save', name: 'חסכונות', type: 'expense', isSavings: true },
  { id: 'cat_salary', name: 'משכורת', type: 'income' },
  { id: 'cat_div', name: 'דיבידנד', type: 'income', isSavingsReduction: true },
]
const dmy = s => s.split('-').reverse().join('/')

function load(transactions = [], today = '2026-12-18') {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(`${today}T10:00:00`) } }
  return loadApp(['core.js'], {
    Date: Clock,
    DB: makeDbStub({ finTransactions: transactions }),
    getAccounts: () => ACCOUNTS, getCategories: () => CATEGORIES, getTransactions: () => transactions,
    getCategoryById: id => CATEGORIES.find(c => c.id === id) || null,
    genId: () => 'x', CC_KEYWORDS: ['ויזה'], formatDate: dmy, formatMonth: s => dmy(s.slice(0, 7)),
  })
}
let n = 0
const row = (date, amount, type = 'expense', categoryId = 'cat_food', accountId = 'chk') => ({ id: 't' + n++, date, amount, type, categoryId, accountId, vendor: 'ספק', description: '' })
const custom = (start, end) => ({ key: 'custom', start, end })

test('periodFigures: capital income leaves both sides of the savings rate, savings expenses count as kept', () => {
  const f = load().periodFigures([
    row('2026-08-01', 17000, 'income', 'cat_salary'), row('2026-08-02', 3000, 'income', 'cat_div'),
    row('2026-08-10', -10000), row('2026-08-11', -4000, 'expense', 'cat_save'), row('2026-08-20', 500, 'refund'),
  ])
  deepEq([f.income, f.expenses, f.refunds, f.net, f.hiddenSavings, f.capitalIncome], [20000, 14000, 500, 6500, 4000, 3000])
  assert.equal(Math.round(f.savingsRate * 1000), 441)   // (6500 + 4000 − 3000) / 17000
})

test('periodFigures: no rate without earned income', () => {
  const c = load()
  assert.equal(c.periodFigures([row('2026-08-10', -500)]).savingsRate, 0)
  assert.equal(c.periodFigures([row('2026-08-02', 4000, 'income', 'cat_div')]).savingsRate, 0)
})

test('a running month is compared with the same days of the month before', () => {
  const txs = [row('2026-11-05', -100), row('2026-11-25', -900), row('2026-12-05', -150), row('2026-12-18', -50)]
  const c = load(txs)
  const cmp = c.comparePeriods(txs, custom('2026-12-01', '2026-12-31'), 1)
  assert.equal(cmp.partial, true)
  assert.equal(c.sumExpenses(cmp.cur), 200)
  assert.equal(c.sumExpenses(cmp.prev), 100, 'the 25th is not here yet this month either')
  assert.equal(c.comparisonLabel(cmp, 1), 'מול אותם ימים בחודש הקודם (עד 18/11/2026)')
})

// 1.58.0 showed a rise of 9,141 that was 688: the earlier month, cut at today's day,
// was read as a range of days, and the purchases of its bill from the month before fell out.
test('a running month is next to all of the earlier bill, whichever way the month was chosen', () => {
  const bill = m => ({ billingMonth: m }), lump = date => row(date, -600, 'expense', '', 'chk')
  const txs = [
    { ...row('2026-10-20', -400, 'expense', 'cat_food', 'visa'), ...bill('2026-11') }, { ...row('2026-11-03', -200, 'expense', 'cat_food', 'visa'), ...bill('2026-11') },
    { ...lump('2026-11-10'), vendor: 'ויזה 4417', ccPaymentForAccountId: 'visa' },
    { ...row('2026-11-20', -350, 'expense', 'cat_food', 'visa'), ...bill('2026-12') }, { ...row('2026-12-03', -250, 'expense', 'cat_food', 'visa'), ...bill('2026-12') },
    { ...lump('2026-12-10'), vendor: 'ויזה 4417', ccPaymentForAccountId: 'visa' },
  ]
  const c = load(txs)
  for (const key of ['custom', 'this_month']) {
    const cmp = c.comparePeriods(txs, { key, start: '2026-12-01', end: '2026-12-31' }, 1)
    deepEq([cmp.partial, c.expensesByCategory(cmp.cur).total, c.expensesByCategory(cmp.prev).total], [true, 600, 600], key)
    assert.equal(c.sumExpenses(cmp.prev), c.expensesByCategory(cmp.prev).total, 'the bank and the purchases tell one story')
  }
})

test('a closed month is compared whole, and the end of a short month stays its end', () => {
  const txs = [row('2026-01-31', -70), row('2026-02-28', -30), row('2026-12-17', -1)]
  const c = load(txs)
  const cmp = c.comparePeriods(txs, custom('2026-02-01', '2026-02-28'), 1)
  assert.equal(cmp.partial, false)
  assert.equal(c.sumExpenses(cmp.prev), 70)
  assert.equal(c.comparisonLabel(cmp, 1), 'מול 01/2026')
})

test('nothing to compare before the period has data', () => {
  const txs = [row('2026-11-05', -100)]
  assert.equal(load(txs).comparePeriods(txs, custom('2026-12-01', '2026-12-31'), 1), null)
})

test('pctChange says nothing when a percentage would mislead', () => {
  const c = load()
  assert.equal(c.pctChange(150, 100), 50)
  assert.equal(c.pctChange(-50, -100), 50, 'a smaller minus is an improvement')
  assert.equal(c.pctChange(100, 0), null)
  assert.equal(c.pctChange(100, -100), null)
})

test('a range that cuts a month is about days, whole months are not', () => {
  const c = load()
  deepEq(c.parseCustomPeriod('10/12/2026', '20/12/2026').period, { key: 'custom', start: '2026-12-10', end: '2026-12-20', label: '10/12/2026 עד 20/12/2026' })
  deepEq(c.parseCustomPeriod('01/11/2026', '31/12/2026').period.label, '11/2026 עד 12/2026')
  deepEq(c.parseCustomPeriod('01/12/2026', '31/12/2026').period.label, '12/2026')
  assert.ok(c.parseCustomPeriod('20/12/2026', '10/12/2026').error)
  assert.ok(c.parseCustomPeriod('2026', '10/12/2026').error)
  // A purchase of the 15th on a card billed on the 10th belongs to January, but
  // it did happen between the 10th and the 20th.
  const txs = [row('2026-12-15', -40, 'expense', 'cat_food', 'visa')]
  assert.equal(load(txs).filterByEffectivePeriod(txs, custom('2026-12-10', '2026-12-20')).length, 1)
  assert.equal(load(txs).filterByEffectivePeriod(txs, custom('2026-12-01', '2026-12-31')).length, 0)
})

test('a short period draws the last months, without empty ones before the data', () => {
  const txs = [row('2026-10-05', -1), row('2026-12-05', -1)]
  const months = load(txs).chartMonths(txs, custom('2026-12-01', '2026-12-31'), { n: 6 }).map(m => [m.month, m.txs.length])
  deepEq(months, [['2026-10', 1], ['2026-11', 0], ['2026-12', 1]])
})

test('a card payment whose purchases are here does not need a category', () => {
  const buy = i => row('2026-11-1' + i, -100, 'expense', '', 'visa')
  const pay = { ...row('2026-12-10', -300, 'expense', ''), vendor: 'ויזה 4417', ccPaymentForAccountId: 'visa' }
  const txs = [buy(1), buy(2), buy(3), pay]
  const c = load(txs)
  assert.equal(c.needsCategory(pay), false)
  assert.equal(c.needsCategory(txs[0]), true)
  assert.equal(c.needsCategory({ ...txs[0], type: 'transfer' }), false)
  assert.equal(load([pay]).needsCategory(pay), true, 'with no purchases the payment is all there is')
})
