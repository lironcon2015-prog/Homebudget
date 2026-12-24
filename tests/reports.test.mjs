import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, makeDbStub } from './helpers.mjs'

// reports.js touches no DOM and no XLSX at load time, so it can be loaded next to
// core.js with plain data stubs. The figures themselves are tested in
// figures.test.mjs.
function reports({ accounts = [], categories = [], transactions = [] } = {}) {
  return loadApp(['core.js', 'reports.js'], {
    DB: makeDbStub({ finTransactions: transactions }),
    getAccounts: () => accounts,
    getCategories: () => categories,
    getCategoryById: id => categories.find(c => c.id === id) || null,
    getTransactions: () => transactions,
    formatCurrency: v => String(v),
    escHtml: s => String(s),
    toast: () => {},
  })
}

const ACCOUNTS = [{ id: 'chk', name: 'עו"ש', type: 'checking', openingBalance: 0 }]
const CATEGORIES = [
  { id: 'cat_food', name: 'מזון', type: 'expense' },
  { id: 'cat_invest_out', name: 'חסכונות', type: 'expense', isSavings: true },
  { id: 'cat_salary', name: 'משכורת', type: 'income' },
  { id: 'cat_div', name: 'דיבידנד', type: 'income', isSavingsReduction: true },
]

test('_reportData splits the three flows and carries the shared savings rate', () => {
  const transactions = [
    { id: 'i1', accountId: 'chk', date: '2026-08-01', amount: 20000, type: 'income', categoryId: 'cat_salary' },
    { id: 'i2', accountId: 'chk', date: '2026-08-02', amount: 3000, type: 'income', categoryId: 'cat_div' },
    { id: 'e1', accountId: 'chk', date: '2026-08-10', amount: -10000, type: 'expense', categoryId: 'cat_food' },
    { id: 'e2', accountId: 'chk', date: '2026-08-11', amount: -4000, type: 'expense', categoryId: 'cat_invest_out' },
    { id: 'r1', accountId: 'chk', date: '2026-08-20', amount: 500, type: 'refund', categoryId: 'cat_food' },
  ]
  const c = reports({ accounts: ACCOUNTS, categories: CATEGORIES, transactions })
  c._eval('setActivePeriod({ key: "custom", label: "test", start: "2026-08-01", end: "2026-08-31" })')
  const d = c._eval('_reportData')()
  assert.equal(d.income, 23000)
  assert.equal(d.expenses, 14000)          // gross: the refund does not shrink it
  assert.equal(d.refunds, 500)
  assert.equal(d.net, 9500)                // 23000 - 14000 + 500
  assert.equal(d.hiddenSavings, 4000)
  assert.equal(d.capitalIncome, 3000)
  assert.equal(d.refundBreakdownTotal, 500)
  assert.equal(Math.round(d.savingsRate * 100), 53)  // (9500 + 4000 - 3000) / 20000
})

test('the last column of the transactions sheet adds up to the net of the summary', () => {
  const accounts = [...ACCOUNTS, { id: 'visa', name: 'ויזה', type: 'credit_card', billingDay: 10 }]
  const transactions = [
    { id: 1, accountId: 'chk', date: '2026-12-01', amount: 9000, type: 'income' },
    { id: 2, accountId: 'visa', date: '2026-12-02', amount: -300, type: 'expense' },
    { id: 3, accountId: 'visa', date: '2026-12-03', amount: -600, type: 'expense' },
    { id: 4, accountId: 'chk', date: '2026-12-10', amount: -900, type: 'expense', ccPaymentForAccountId: 'visa' },
    { id: 5, accountId: 'chk', date: '2026-12-11', amount: -50, type: 'transfer' },
    { id: 6, accountId: 'chk', date: '2026-12-12', amount: 40, type: 'refund' },
  ]
  const c = reports({ accounts, categories: CATEGORIES, transactions })
  let aoa
  c.XLSX = { utils: { aoa_to_sheet: rows => { aoa = rows; return {} }, encode_cell: () => 'A1', encode_range: () => '', decode_range: () => ({}) } }
  c._eval('setActivePeriod({ key: "custom", label: "test", start: "2026-12-01", end: "2026-12-31" })')
  const d = c._eval('_reportData')()
  c._xlTransactionsSheet(d)
  const col = aoa[0].indexOf('נספר בסיכום')
  assert.ok(col > 0)
  const counted = aoa.slice(1).map(r => r[col])
  assert.equal(counted.filter(v => v !== '').reduce((s, v) => s + v, 0), d.net)
  assert.equal(counted.filter(v => v === '').length, 3)       // two card purchases and the transfer
})
