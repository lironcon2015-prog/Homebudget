// Every shekel once: card payments against purchases, credits, and who teaches
// the categories.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const CATS = [{ id: 'food', name: 'מזון', type: 'expense' }, { id: 'car', name: 'רכב', type: 'expense' }, { id: 'pay', name: 'משכורת', type: 'income' }]
const chk = { id: 'chk', name: 'עו"ש', type: 'checking' }
const card = (id, name, extra = {}) => ({ id, name, type: 'credit_card', billingDay: 10, ...extra })

function app(accounts, transactions, seed = {}) {
  const ctx = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'budgetGen.js', 'ui.js'], {
    window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, toast: () => {}, writeLocalSnapshot: () => {},
  })
  const db = ctx._eval('DB')
  db.set('finAccounts', accounts); db.set('finCategories', CATS)
  db.set('finTransactions', transactions.map((t, i) => ({ id: 't' + i, vendor: '', description: '', type: t.amount > 0 ? 'income' : 'expense', categoryId: '', ...t })))
  for (const [k, v] of Object.entries(seed)) db.set(k, v)
  return ctx
}
const buy = (accountId, amount, extra = {}) => ({ accountId, date: '2026-10-20', billingMonth: '2026-11', vendor: 'חנות', amount: -amount, ...extra })
const pay = (vendor, amount, extra = {}) => ({ accountId: 'chk', date: '2026-11-10', vendor, amount: -amount, ...extra })
const bought = c => c.expensesByCategory(c.getTransactions()).total
const open = c => c.getTransactions().filter(t => c.ccLumpNeedsLink(t)).length

const TWO = [chk, card('a', 'מקס לירון', { identifiers: ['1111'] }), card('b', 'מקס זוגי', { identifiers: ['2222'] })]
for (const [name, accounts, rows, total = 3000, unknown = 0] of [
  ['two cards of one brand, two payments', TWO, [buy('a', 1000), buy('b', 2000), pay('מקס איט פיננסים', 1000), pay('מקס איט פיננסים', 2000)]],
  ['one payment for two cards', TWO, [buy('a', 1000), buy('b', 2000), pay('מקס איט פיננסים', 3000)]],
  ['one payment for two cards that names only one', TWO, [buy('a', 1000), buy('b', 2000), pay('מקס 1111', 3000)]],
  ['a card whose name tells no brand', [chk, card('a', 'הכרטיס שלי')], [buy('a', 3000), pay('ישראכרט', 3000)]],
  ['a bank that writes the full name of the company', [chk, card('a', 'כאל')], [buy('a', 3000), pay('כרטיסי אשראי לישראל', 3000)]],
  ['another spelling of the brand', [chk, card('a', 'מסטרקארד')], [buy('a', 3000), pay('מסטרקרד', 3000)]],
  ['two equal bills', TWO, [buy('a', 1500), buy('b', 1500), pay('מקס', 1500), pay('מקס', 1500)], 3000, 2],
  ['a part of the statement is missing', [chk, card('a', 'כאל')], [buy('a', 2000), pay('כאל', 3400)], 3400],
  ['no statement at all', [chk, card('a', 'כאל')], [pay('כאל', 3000)]],
  ['a card that is not in the app, next to one that is', [chk, card('a', 'כאל')], [buy('a', 1000), pay('כאל', 1000), pay('ישראכרט', 2000)], 3000, 1],
  ['two brands on the line', [chk, card('a', 'ויזה כאל'), card('b', 'ישראכרט')], [buy('b', 3000), pay('כאל ישראכרט', 3000)]],
]) {
  test(`spending counted once: ${name}`, () => {
    const c = app(accounts, rows)
    assert.equal(bought(c), total)
    assert.equal(c.computeBudgetTotals('2026-11').expActual, total)
    assert.equal(open(c), unknown)
    c.autoLinkTransfersByPattern()
    assert.equal(bought(c), total)
  })
}

test('a purchase explains one payment only', () => {
  const c = app([chk, card('a', 'כאל')], [buy('a', 1000), pay('כאל', 1000), pay('כאל', 1000, { date: '2026-11-11' })])
  assert.equal(bought(c), 2000)
})

test('the bank is charged less the credits, and the credit is shown', () => {
  const c = app([chk, card('a', 'כאל')], [buy('a', 3000), buy('a', -200, { type: 'refund' }), pay('כאל', 2800)])
  assert.equal(bought(c), 3000)
  assert.equal(c.refundBreakdownByCategory(c.getTransactions()).total, 200)
})

test('the type of an imported row follows the account', () => {
  const c = app([chk, card('a', 'כאל')], []), a = { id: 'a', type: 'credit_card' }
  const type = (account, t) => c.importedTxType({ vendor: '', type: t.amount > 0 ? 'income' : 'expense', ...t }, account)
  assert.equal(type(a, { amount: 200 }), 'refund')
  assert.equal(type(chk, { amount: -3000, vendor: 'כאל', type: 'transfer' }), 'expense')
  assert.equal(type(chk, { amount: -3000, vendor: 'העברה למיכאל', type: 'transfer' }), 'transfer')
  assert.equal(type(chk, { amount: 90, vendor: 'ביטול עסקה בזק' }), 'refund')
  // Banks write זיכוי about any money that comes in.
  assert.equal(type(chk, { amount: 9000, vendor: 'זיכוי משכורת' }), 'income')
})

test('rows saved before are typed again, but a choice of the user stays', () => {
  const c = app([chk, card('a', 'כאל')], [
    buy('a', -200, { type: 'income', categoryId: 'pay', categorySource: 'autocat' }),
    pay('כאל', 3000, { type: 'transfer', srcDoc: 'd1' }),
    pay('כאל', 3000, { type: 'transfer', sourceFile: 'bank.xlsx' }),
  ], { finSourceDocs: [{ id: 'd1', parser: 'ai' }] })
  c.migrateCardRowTypes_v1()
  deepEq(c.getTransactions().map(t => [t.type, t.categoryId]), [['refund', ''], ['expense', ''], ['transfer', '']])
})

test('guesses do not teach, and one correction beats them all', () => {
  const at = (i, categoryId, categorySource) => ({ accountId: 'chk', vendor: 'חנות א', date: `2026-0${i}-05`, amount: -100, categoryId, categorySource })
  const guesses = [1, 2, 3, 4, 5, 6, 7, 8].map(i => at(i, 'food', 'autocat')), next = { accountId: 'chk', vendor: 'חנות א', date: '2026-10-05', amount: -100 }
  const plan = rows => [...app([chk], rows).computeAutoCategorizePlan().sure.values()]
  deepEq(plan([...guesses, next]), [])
  deepEq(plan([...guesses, at(9, 'car', 'manual'), next]), ['car'])
  // One choice each way decides nothing: the history does.
  deepEq(plan([...[1, 2, 3, 4, 5, 6, 7, 8].map(i => at(i, 'food', 'import')), at(9, 'car', 'manual'), at(9, 'food', 'manual'), next]), ['food'])
  // Kept before sources were: teaches until the user decides.
  deepEq(plan([at(1, 'food'), at(2, 'food'), next]), ['food'])
  deepEq(plan([at(1, 'food'), at(2, 'food'), at(3, 'food'), at(9, 'car', 'manual'), next]), ['car'])
})

test('a payment without a payee gets no category from its text', () => {
  const c = app([chk], [
    { accountId: 'chk', vendor: 'העברה בביט', date: '2026-09-05', amount: -50, categoryId: 'food', categorySource: 'manual' },
    { accountId: 'chk', vendor: 'העברה בביט', date: '2026-10-05', amount: -3000 },
    { accountId: 'chk', vendor: 'ביט דנה', date: '2026-09-05', amount: -50, categoryId: 'food', categorySource: 'manual' },
    { accountId: 'chk', vendor: 'ביט דנה', date: '2026-10-05', amount: -60 },
  ])
  deepEq([...c.computeAutoCategorizePlan().sure.keys()], ['t3'])
  assert.equal(c.propagateCategoryToSimilar(c.getTransactions(), 'העברה בביט', 'food', 't0'), 0)
  for (const v of ['PAYBOX', 'פייבוקס', 'העברה', 'ביט 1234', 'העברה בנקאית']) assert.equal(c.isNamelessPayment(v), true, v)
  for (const v of ['ביטוח', 'תשלום', 'ביטון', 'העברה לדנה', 'פז']) assert.equal(c.isNamelessPayment(v), false, v)
})

test('income taken out of the budget is not proposed for the next one', () => {
  const now = new Date(), month = d => { const x = new Date(now.getFullYear(), now.getMonth() + d, 3); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-03` }
  const rows = out => [-4, -3, -2, -1, 0].map(d => ({ accountId: 'chk', vendor: 'אחים', date: month(d), amount: 1500, categoryId: 'pay', excludeFromBudget: out }))
  const income = out => app([chk], rows(out)).generateBudgetProposals(month(1).slice(0, 7)).filter(p => p.type === 'income').reduce((s, p) => s + p.suggested, 0)
  assert.equal(income(false), 1500)
  assert.equal(income(true), 0)
})
