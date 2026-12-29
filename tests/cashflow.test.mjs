// The cash flow statement: opening balance + every line = closing balance.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadCore } from './helpers.mjs'

const ACCOUNTS = [
  { id: 'chk', type: 'checking', openingBalance: 1000 }, { id: 'cash', type: 'cash', openingBalance: 0 },
  { id: 'sav', type: 'savings', openingBalance: 0 }, { id: 'visa', type: 'credit_card', billingDay: 10 },
]
const DEC = { start: '2026-12-01', end: '2026-12-31' }
let n = 0
const tx = (accountId, date, amount, type, extra = {}) => ({ id: 't' + n++, accountId, date, amount, type, ...extra })
const flow = (transactions, period = DEC) => {
  const f = loadCore({ accounts: ACCOUNTS, transactions }).cashFlow(transactions, period)
  assert.ok(Math.abs(f.opening + f.net + f.transfers + f.adjustments + f.others + f.shifted - f.closing) < 1e-6, JSON.stringify(f))
  return f
}

test('income, expenses and refunds alone', () => {
  const f = flow([tx('chk', '2026-11-20', 500, 'income'), tx('chk', '2026-12-02', 9000, 'income'), tx('chk', '2026-12-05', -4000, 'expense'), tx('chk', '2026-12-06', 100, 'refund')])
  assert.deepEqual([f.opening, f.income, f.expenses, f.refunds, f.net, f.closing], [1500, 9000, 4000, 100, 5100, 6600])
  assert.equal(f.transfers, 0)
})

test('a transfer out, and one that is written on the other account', () => {
  assert.equal(flow([tx('chk', '2026-12-05', -3000, 'transfer', { transferAccountId: 'sav' })]).transfers, -3000)
  assert.equal(flow([tx('sav', '2026-12-05', -700, 'transfer', { transferAccountId: 'chk' })]).transfers, 700)
})

test('a transfer between two of the accounts moves nothing', () => {
  const f = flow([tx('chk', '2026-12-05', -300, 'transfer', { transferAccountId: 'cash' })])
  assert.equal(f.transfers, 0)
  assert.equal(f.closing, 1000)
})

test('a deposit to savings is an expense, and not a transfer as well', () => {
  const f = flow([tx('chk', '2026-12-05', -1500, 'expense', { transferAccountId: 'sav' })])
  assert.deepEqual([f.expenses, f.transfers], [1500, 0])
})

test('an adjustment has its own line', () => {
  const f = flow([tx('chk', '2026-12-31', -42, 'transfer', { balanceAdjustment: true })])
  assert.deepEqual([f.adjustments, f.transfers, f.expenses], [-42, 0, 0])
})

test('a row assigned to another month is explained', () => {
  const salary = tx('chk', '2026-11-30', 9000, 'income', { monthOverride: '2026-12' })
  const dec = flow([salary])
  assert.deepEqual([dec.opening, dec.income, dec.shifted, dec.closing], [10000, 9000, -9000, 10000])
  const nov = flow([salary], { start: '2026-11-01', end: '2026-11-30' })
  assert.deepEqual([nov.opening, nov.income, nov.shifted, nov.closing], [1000, 0, 9000, 10000])
})

test('card purchases move no bank money, their payment does', () => {
  const f = flow([tx('visa', '2026-12-03', -250, 'expense'), tx('chk', '2026-12-10', -900, 'expense', { ccPaymentForAccountId: 'visa' })])
  assert.deepEqual([f.expenses, f.closing], [900, 100])
})
