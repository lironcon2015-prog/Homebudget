// How money is written, and the sign a hand-entered transaction gets (app.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

// The edit form, reduced to its fields.
function app(fields = {}) {
  const el = Object.fromEntries(Object.entries(fields).map(([id, value]) => [id, { value }]))
  return loadApp(['app.js', 'core.js', 'templates.js'], {
    setTimeout: () => 0, window: { addEventListener: () => {} }, uiIcon: () => '', toast: () => {},
    document: { addEventListener: () => {}, getElementById: id => el[id] || null, querySelectorAll: () => [] },
  })
}
const plain = s => s.replace(/[\u2066\u2069]/g, '')

test('one way to write money: sign, ₪, number', () => {
  const a = app()
  const f = (n, o) => plain(a.formatCurrencyPlain(n, o))
  deepEq([f(1234.5), f(-398.43), f(0), f(12, { sign: true }), f(-12, { sign: true })],
    ['₪1,234.50', '−₪398.43', '₪0.00', '+₪12.00', '−₪12.00'])
  // What rounds to zero is zero, not minus zero.
  deepEq([f(-0.001), f(0.001, { sign: true }), f(undefined)], ['₪0.00', '₪0.00', '₪0.00'])
  // The marks that keep the sign on the left, and the amount beside a date in its place.
  assert.equal(a.formatCurrencyPlain(-1), '\u2066−₪1.00\u2069')
  deepEq([0, 800, 25000, -1500].map(v => plain(a.formatAxisMoney(v))), ['₪0', '₪800', '₪25,000', '−₪1,500'])
})

test('amounts inside a sentence are marked, the rest is escaped', () => {
  const a = app()
  assert.equal(plain(a.moneyHTML(`<b> כ-${a.formatCurrencyPlain(1155.8)}, ${a.formatCurrencyPlain(-88)}, 10/12/2026`)),
    '&lt;b&gt; כ-<span class="cur">₪1,155.80</span>, <span class="cur">−₪88.00</span>, 10/12/2026')
})

test('the type gives a typed amount its sign', () => {
  const typed = (type, amount, dir) => app({ editAmount: amount, editTransferDir: dir })._editFormAmount(type)
  assert.equal(typed('expense', '50'), -50)
  assert.equal(typed('income', '50'), 50)
  assert.equal(typed('refund', '50'), 50)
  assert.equal(typed('transfer', '50', 'out'), -50)
  assert.equal(typed('transfer', '50', 'in'), 50)
  assert.equal(typed('expense', '-1,250.50'), -1250.5)   // a minus typed out of habit
  assert.equal(typed('expense', ''), null)
  assert.equal(typed('expense', 'abc'), null)
})

test('a stored row opens as what it was counted as', () => {
  const a = app()
  const t = (type, amount) => a._signedType({ type, amount })
  deepEq([t('expense', -5), t('income', 5), t('refund', 5), t('transfer', 5), t('transfer', -5)], ['expense', 'income', 'refund', 'transfer', 'transfer'])
  deepEq([t('expense', 5), t('income', -5), t('refund', -5), t('expense', 0)], ['income', 'expense', 'expense', 'expense'])
})
