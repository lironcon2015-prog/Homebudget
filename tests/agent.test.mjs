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
  deepEq([p.yes.label, p.more.label], ['אין דוחות לכרטיס הזה', 'בחירת כרטיס'])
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

const lump = (vendor, m, amount) => tx(vendor, `2026-${m}-10`, -amount, { categoryId: '' })
const cardsAsked = c => c.unlinkedCardPayments().length
const total = (c, m) => c.expensesByCategory(c.filterByEffectivePeriod(c.getTransactions(), c.monthPeriod(m))).total

test('a card without statements: one press covers what was and what comes, and nothing is swallowed', async () => {
  const c = app([buy('a', 900), lump('מקס ביזנס 88112233', '11', 350), lump('מקס ביזנס 99445566', '12', 400)])
  assert.equal(cardsAsked(c), 2)
  assert.equal(total(c, '2026-12'), 900, 'before: 400 is taken for a part of the other card')
  const p = c.agentProposals()[0]
  assert.equal(p.yes.label, 'אין דוחות לכרטיס הזה')
  await p.yes.run()
  assert.equal(cardsAsked(c), 0)
  assert.equal(total(c, '2026-12'), 1300)
  c._eval('DB').set('finTransactions', [...c.getTransactions(), { ...lump('מקס ביזנס 77', '12', 60), date: '2026-12-11' }])
  assert.equal(cardsAsked(c), 0, 'the next one is covered too')
  assert.equal(c.getTransactions().filter(t => c.needsCategory(t)).length, 3)
})

test('the same bank text for a card with statements: asked first, and that card keeps its payments', async () => {
  for (const [answer, open, sum] of [['shared', 0, 1400], ['one', 1, 1400], [null, 2, 1000]]) {
    const c = app([buy('a', 1000), lump('מקס איט פיננסים', '12', 1000), lump('מקס איט פיננסים', '12', 400), lump('מקס איט פיננסים', '11', 300)])
    let asked = 0
    c.choiceDialog = async () => { asked++; return answer }
    await c.markNoStatements(c.getTransactions().find(t => t.amount === -400).id)
    deepEq([asked, cardsAsked(c), total(c, '2026-12')], [1, open, answer ? sum : total(c, '2026-12')], String(answer))
    deepEq([c.getTransactions().filter(t => t.ccNoStatement).length, c.getNoStatementCards().length], [answer === 'one' ? 1 : 0, answer === 'shared' ? 1 : 0])
    assert.equal(c.spentAmount(c.getTransactions().find(t => t.vendor[0] === 'מ' && t.amount === -1000)), 0, 'its purchases explain it')
  }
})

test('a shared text: a payment close to a bill is still asked about', async () => {
  const c = app([buy('a', 1000), lump('מקס איט פיננסים', '12', 1060)])
  c._eval('DB').set('finNoStatementCards', [{ id: 'r', key: 'מקס איט פיננסים', vendor: 'מקס איט פיננסים', shared: true }])
  assert.equal(cardsAsked(c), 1)
})

test('four digits tell two cards apart, and a link by hand wins over the rule', async () => {
  const c = app([buy('a', 900), lump('ויזה 1234', '12', 400), lump('ויזה 5678', '12', 500)])
  await c.markNoStatements(c.getTransactions().find(t => t.vendor === 'ויזה 1234').id)
  deepEq(c.unlinkedCardPayments().map(t => t.vendor), ['ויזה 5678'])
  const t = c.getTransactions().find(x => x.vendor === 'ויזה 1234')
  assert.equal(c.ccLumpTargetForTx({ ...t, ccPaymentForAccountId: 'a' }), 'a')
})

test('a proposal is text: the amount is not markup', () => {
  const c = app([buy('a', 900), lump('מקס ביזנס', '12', 400)])
  assert.doesNotMatch(c.agentRowsHTML(), /&lt;/)
})
