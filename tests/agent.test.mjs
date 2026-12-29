// Proposals: what is offered, what approving writes, and what turning down keeps.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const ACCOUNTS = [{ id: 'chk', name: 'עו"ש', type: 'checking' }, { id: 'a', name: 'מקס שלי', type: 'credit_card', billingDay: 10 }, { id: 'b', name: 'מקס זוגי', type: 'credit_card', billingDay: 10 }]
const CATS = [{ id: 'food', name: 'מזון', type: 'expense' }]
let n = 0
const tx = (vendor, date, amount, o = {}) => ({ id: 't' + n++, vendor, date, amount, accountId: 'chk', description: '', categoryId: 'food', categorySource: 'manual', type: amount > 0 ? 'income' : 'expense', ...o })
const buy = (accountId, amount) => tx('קנייה ' + n, '2026-11-20', -amount, { accountId, billingMonth: '2026-12' })
function app(transactions) {
  const c = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'ui.js', 'agent.js'], {
    window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, writeLocalSnapshot: () => {}, toast: () => {}, refreshScreen: () => {}, UK_rerenderActiveScreen: () => {},
  })
  c.toast = c.refreshScreen = () => {}
  const db = c._eval('DB')
  db.set('finAccounts', ACCOUNTS); db.set('finCategories', CATS); db.set('finTransactions', transactions)
  return c
}
const kinds = c => c.agentProposals().map(p => p.key.split(':')[0])

test('one debit of two cards: offered by amount, and approving counts every purchase once', () => {
  const pay = tx('מקס איט פיננסים', '2026-12-10', -1570), c = app([buy('a', 1000), buy('b', 500), pay])
  const p = c.agentProposals()
  assert.equal(p.length, 1)
  assert.match(p[0].title, /מקס שלי.*מקס זוגי/)
  p[0].yes.run()
  const saved = c.getTransactions().find(t => t.id === pay.id)
  deepEq([saved.ccPaymentForAccountId, saved.ccPaymentCards], ['a', ['a', 'b']])
  assert.equal(c.spentAmount(saved), 70)
  assert.equal(c.agentProposals().length, 0)
})

test('nothing close to the amount: no guess, only the choice', () => {
  const c = app([buy('a', 1000), buy('b', 500), tx('מקס איט פיננסים', '2026-12-10', -4000)])
  const p = c.agentProposals()[0]
  assert.equal(p.yes.label, 'בחירת כרטיס')
  assert.equal(p.more, undefined)
})

test('taken out of the budget three times is offered as "not mine", once and not when a rule covers it', () => {
  const out = m => tx('גן של אחיין', `2026-${m}-05`, -900, { excludeFromBudget: true })
  assert.deepEqual([...kinds(app([out('10'), out('11')]))], [])
  const c = app([out('10'), out('11'), out('12')])
  deepEq(kinds(c), ['notmine'])
  c.agentProposals()[0].yes.run()
  assert.equal(c.getShareRules()[0].mode, 'none')
  deepEq(kinds(c), [])
})

test('a proposal turned down stays down, and new rows are a new proposal', () => {
  const known = tx('סופר', '2026-10-01', -50), bare = d => tx('סופר', d, -60, { categoryId: '', categorySource: undefined })
  const c = app([known, bare('2026-12-01')])
  deepEq(kinds(c), ['known'])
  c.agentRowsHTML(); c.agentDismiss(0)
  deepEq(kinds(c), [])
  c._eval('DB').set('finTransactions', [...c.getTransactions(), bare('2026-12-02')])
  deepEq(kinds(c), ['known'])
})

test('categories from AI wait for approval', () => {
  const row = tx('חנות חדשה', '2026-12-01', -60, { categoryId: '', categorySource: undefined }), c = app([row])
  c._eval('DB').set('finAiCategories', { 'חנות חדשה': 'food', 'אחר': 'gone' })
  deepEq(kinds(c), ['ai'])
  deepEq(c.aiCategoryRows()[0].ids, [row.id])
  assert.equal(c.getTransactions()[0].categoryId, '')
})
