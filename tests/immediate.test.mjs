// A purchase the bank is charged for at once appears twice: on the card and in the bank.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp } from './helpers.mjs'

const row = (id, date, amount, accountId, vendor, o = {}) => ({ id, date, amount, type: 'expense', vendor, description: '', categoryId: 'c', accountId, ...o })
const LINE = 'מקס הבינלאומי - 7519'
const buy = (id, date, amount, o) => row(id, date, amount, 'v', id, { billingMonth: date.slice(0, 7), immediateCharge: true, ...o })
const line = (id, date, amount, o) => row(id, date, amount, 'chk', LINE, o)

function app(rows, { marked = false, card = 'מקס 7519', more = [] } = {}) {
  const c = loadApp(['app.js', 'core.js'])
  const DB = c._eval('DB')
  DB.set('finAccounts', [{ id: 'chk', name: 'הבינלאומי', type: 'checking' }, { id: 'v', name: card, type: 'credit_card', billingDay: 10 }, ...more])
  if (marked) DB.set('finNoStatementCards', [{ id: 'n', key: c.ccPaymentTextKey({ vendor: LINE }), vendor: LINE, shared: false }])
  DB.set('finTransactions', rows)
  c.invalidateAllCaches()
  const list = () => c.getTransactions()
  return { c, spent: () => Math.round(list().reduce((s, t) => s + c.spentAmount(t), 0) * 100) / 100, hidden: () => list().filter(t => c.shouldDropCcLump(t)).map(t => t.id).join() }
}
const two = [buy('ali', '2026-12-26', -80.65), buy('ai', '2026-12-24', -66.84), line('b1', '2026-12-29', -80.65), line('b2', '2026-12-27', -66.84)]

test('counted once, also when the card was marked as one without statements', () => {
  for (const o of [{}, { marked: true }, { card: 'כרטיס', marked: true }, { card: 'כרטיס' }]) {
    const a = app(two, o)
    assert.equal(a.spent(), 147.49, JSON.stringify(o))
    assert.equal(a.hidden(), 'b1,b2')
  }
})

test('rows without the mark, and a charge that crosses the month', () => {
  assert.equal(app([buy('x', '2026-12-26', -80.65, { immediateCharge: undefined }), line('b', '2026-12-29', -80.65)], { marked: true }).spent(), 80.65)
  assert.equal(app([buy('x', '2026-12-30', -80.65), line('b', '2027-01-02', -80.65)]).spent(), 80.65)
})

test('two bank charges and one purchase: the second is still an expense', () => {
  const a = app([buy('x', '2026-12-24', -66.84), line('b1', '2026-12-27', -66.84), line('b2', '2026-12-27', -66.84)], { marked: true })
  assert.equal(a.spent(), 133.68)
})

test('another amount, too late, before the purchase, or an ordinary purchase: not a pair', () => {
  for (const rows of [
    [buy('x', '2026-12-24', -66.84), line('b', '2026-12-27', -66.85)],
    [buy('x', '2026-12-12', -66.84), line('b', '2026-12-27', -66.84)],
    [buy('x', '2026-12-24', -66.84), line('b', '2026-12-20', -66.84)],
    [buy('x', '2026-12-24', -66.84, { immediateCharge: undefined, billingMonth: '2027-01' }), line('b', '2026-12-27', -66.84)],
  ]) assert.equal(app(rows, { marked: true }).hidden(), '')
})

test('what the user decided on the row itself stays', () => {
  assert.equal(app([buy('x', '2026-12-24', -66.84), line('b', '2026-12-27', -66.84, { ccNoStatement: true })]).hidden(), '')
})

test('the monthly bill is not touched, and a shared purchase stays shared', () => {
  const month = [row('m', '2026-11-20', -1000, 'v', 'סופר', { billingMonth: '2026-12' }), line('lump', '2026-12-10', -1000)]
  const a = app([...month, ...two])
  assert.deepEqual([a.spent(), a.hidden()], [1147.49, 'lump,b1,b2'])
  const b = app([buy('x', '2026-12-24', -100, { share: { mode: 'percent', value: 50 } }), line('b', '2026-12-27', -100)], { marked: true })
  assert.deepEqual([b.spent(), b.c.mineAmount(b.c.getTransactions()[1])], [50, -50])
})
