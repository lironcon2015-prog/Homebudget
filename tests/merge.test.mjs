// Merging two devices (merge.js), without a cloud.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const app = loadApp(['app.js', 'core.js', 'merge.js'], { uiIcon: () => '' })
const merge = (base, local, remote, choices) => app.mergeBackups(base, local, remote, choices)
const copy = x => JSON.parse(JSON.stringify(x))

test('one statement imported on both devices is there once, with one category for both', () => {
  const read = (n, extra = {}) => ({
    categories: [{ id: 'cat' + n, name: 'גן', type: 'expense' }],
    sourceDocs: [{ id: 'doc' + n, contentHash: 'h' }],
    transactions: ['r1', 'r2', 'r2'].map((srcRowHash, i) => ({ id: `${n}-${i}`, srcRowHash, srcDoc: 'doc' + n, accountId: 'a', date: '2026-12-01', amount: -5, categoryId: 'cat' + n, importedAt: n, ...extra })),
  })
  const { data, asks } = merge({}, read(1), read(2))
  deepEq([asks.length, data.transactions.map(t => t.id), data.categories.length, data.sourceDocs.length], [0, ['2-0', '2-1', '2-2'], 1, 1])
})

test('two purchases typed by hand stay two', () => {
  const typed = id => ({ transactions: [{ id, accountId: 'a', date: '2026-12-01', amount: -5, vendor: 'קפה' }] })
  assert.equal(merge({}, { transactions: [{ ...typed('x').transactions[0], notes: 'א' }] }, typed('y')).data.transactions.length, 2)
})

test('deleted here and changed there is a question; deleted here and untouched there is not', () => {
  const base = { transactions: [{ id: '1', amount: -1 }, { id: '2', amount: -2 }] }
  const remote = copy(base); remote.transactions[0].amount = -9
  const open = merge(base, { transactions: [] }, remote)
  deepEq(open.asks.map(a => a.id), ['transactions:1'])
  deepEq(merge(base, { transactions: [] }, remote, { 'transactions:1': 'remote' }).data.transactions, [{ id: '1', amount: -9 }])
  deepEq(merge(base, { transactions: [] }, remote, { 'transactions:1': 'local' }).data.transactions, [])
})

test('maps, plain lists and single values merge too, and a category still in use stays', () => {
  const base = { recurringApproved: { a: 1 }, recurringHidden: ['x', 'y'], property: { price: 1, name: 'n' }, geminiPrompt: 'p', categories: [{ id: 'c', name: 'c' }], transactions: [] }
  const local = { ...copy(base), recurringApproved: { a: 1, b: 2 }, recurringHidden: ['y'], property: { price: 2, name: 'n' }, categories: [] }
  const remote = { ...copy(base), recurringApproved: { c: 3 }, recurringHidden: ['x', 'y', 'z'], property: { price: 1, name: 'm' }, geminiPrompt: 'q', transactions: [{ id: 't', categoryId: 'c' }] }
  const { data, asks } = merge(base, local, remote)
  deepEq([asks.length, data.recurringApproved, data.recurringHidden, data.property, data.geminiPrompt, data.categories.length], [0, { b: 2, c: 3 }, ['y', 'z'], { price: 2, name: 'm' }, 'q', 1])
})

test('a cloud copy from before a field existed does not empty it, and equal edits are not a question', () => {
  const base = { transactions: [{ id: '1', amount: -1 }], shareRules: [{ id: 's' }] }
  const both = { transactions: [{ id: '1', amount: -1, categoryId: 'c', updatedAt: 1 }] }
  const { data, asks } = merge(base, { ...both, shareRules: [{ id: 's' }] }, { transactions: [{ id: '1', categoryId: 'c', amount: -1, updatedAt: 2 }] })
  deepEq([asks.length, data.shareRules], [0, [{ id: 's' }]])
})

test('rows that share an id are all kept', () => {
  const base = { transactions: [{ id: '1', amount: -1 }, { id: '1', amount: -2 }] }
  const { data } = merge(base, { transactions: [...base.transactions, { id: '2' }] }, { transactions: [...base.transactions, { id: '3' }] })
  assert.equal(data.transactions.length, 4)
})
