// The dashboard: which month it opens on, its balance, and what it is compared with.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const CATS = [{ id: 'food', name: 'מזון', type: 'expense' }, { id: 'fun', name: 'בילוי', type: 'expense' }, { id: 'save', name: 'חיסכון', type: 'expense', isSavings: true },
  { id: 'pay', name: 'משכורת', type: 'income' }, { id: 'draw', name: 'משיכה', type: 'income', isSavingsReduction: true }]
const ACCOUNTS = [{ id: 'chk', name: 'עוש', type: 'checking' }, { id: 'cash', name: 'מזומן', type: 'cash' }, { id: 'visa', name: 'ויזה', type: 'credit_card', billingDay: 10 }]
let n = 0
const at = day => new Date(`${day}T09:00:00`).getTime()
const tx = (date, amount, categoryId = 'food', o = {}) => ({ id: 't' + n++, date, amount, categoryId, accountId: 'chk', vendor: 'ספק', description: '', type: amount > 0 ? 'income' : 'expense', importedAt: at('2026-12-15'), ...o })
function app(rows, { today = '2026-12-18', accounts = ACCOUNTS } = {}) {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(`${today}T10:00:00`) } }
  const c = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'outlook.js', 'ui.js', 'insights.js', 'anomalies.js', 'agent.js', 'dashboard.js'], {
    Date: Clock, window: { addEventListener: () => {} }, uiIcon: () => '', setTimeout: () => 0, writeLocalSnapshot: () => {},
  })
  c.refreshScreen = () => {}
  const db = c._eval('DB')
  db.set('finAccounts', accounts); db.set('finCategories', CATS); db.set('finTransactions', rows)
  return c
}
const month = (m, spent, day = '28') => [tx(`${m}-01`, 10000, 'pay'), tx(`${m}-${day}`, -spent)]
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/[\u2066-\u2069]/g, '').replace(/\s+/g, ' ')

test('opens on the last month whose bank statement is all here', () => {
  const nov = month('2026-11', 4000)
  assert.equal(app([...month('2026-10', 3000), ...nov, tx('2026-12-12', -50)])._dashState([...nov]).month, '2026-11')
  const state = (rows, o) => { const c = app(rows, o); return c._dashState(c.getTransactions()) }
  assert.equal(state([...month('2026-10', 3000), ...nov]).month, '2026-11', 'imported in December, to the 28th')
  assert.equal(state([...month('2026-10', 3000), ...month('2026-11', 4000, '14').map(t => ({ ...t, importedAt: at('2026-11-15') }))]).month, '2026-10', 'half of November')
  assert.equal(state([...month('2026-10', 3000), ...month('2026-11', 4000, '14').map(t => ({ ...t, importedAt: at('2026-11-15') })), tx('2026-12-10', -20, 'food', { accountId: 'cash' })]).month, '2026-10', 'a cash purchase is not a statement')
  assert.equal(state([tx('2026-12-03', -20)]).month, '2026-12', 'nothing is full: the only month there is')
})

test('the balance, and what is left once savings are counted back', () => {
  const c = app([...month('2026-10', 3000), ...month('2026-11', 4000), tx('2026-11-05', -1500, 'save'), tx('2026-12-02', -5)])
  const html = text(c.dashHTML())
  assert.match(html, /המאזן של נובמבר \+₪4,500 /)
  assert.match(html, /₪1,500 עברו לחיסכון\. מאזן בנטרול תנועות חיסכון והשקעות: ₪6,000 , שהם 60% מההכנסות/)
  assert.match(html, /מול אוקטובר: ▼ ₪2,500/)
  const drawn = app([...month('2026-11', 4000), tx('2026-11-05', 1000, 'draw'), tx('2026-12-02', -5)])
  assert.match(text(drawn.dashHTML()), /\+₪7,000 .*₪1,000 הגיעו מחיסכון או מהשקעות\. מאזן בנטרול תנועות חיסכון והשקעות: ₪6,000 \./)
})

test('what departed from the usual is measured against the months before, by purchases', () => {
  const rows = ['2026-08', '2026-09', '2026-10'].flatMap(m => month(m, 1000))
  const c = app([...rows, ...month('2026-11', 1600), tx('2026-11-20', -400, 'fun'), tx('2026-12-02', -5)])
  const html = text(c._dashUnusualHTML(c._dashState(c.getTransactions())))
  assert.match(html, /מול ממוצע 3 חודשים מזון ₪1,600 ▲ ₪600 בילוי ₪400 ▲ ₪400/)
})

test('a month that is not over: said so, the same days are compared, and nothing is called unusual', () => {
  const c = app([...month('2026-10', 1000), ...month('2026-11', 1000), tx('2026-12-01', 10000, 'pay'), tx('2026-12-12', -300)])
  c.dashGo('2026-12')
  const html = text(c.dashHTML())
  assert.match(html, /המאזן של דצמבר \+₪9,700/)
  assert.match(html, /הנתונים מהבנק הם עד 12\/12\/2026, והחודש עוד לא מלא/)
  assert.match(html, /מול אותם ימים בחודש הקודם \(עד 12\/11\/2026\) : ▼ ₪300|מול אותם ימים בחודש הקודם \(עד 12\/11\/2026\): ▼ ₪300/)
  assert.match(html, /אין עדיין מה להשוות לרגיל/)
})

test('a month chosen with the arrows stays, until a newer month is full', () => {
  const rows = [...month('2026-09', 1), ...month('2026-10', 1), ...month('2026-11', 1, '14').map(t => ({ ...t, importedAt: at('2026-11-29') }))]
  const c = app(rows.map(t => ({ ...t, importedAt: at('2026-11-29') }))), now = () => c._dashState(c.getTransactions()).month
  assert.equal(now(), '2026-10')
  c.dashGo('2026-09')
  assert.equal(now(), '2026-09')
  c._eval('DB').set('finTransactions', [...rows, tx('2026-12-05', -5)])
  assert.equal(now(), '2026-11')
})

test('a statement is missing only when its bill left the bank and its purchases are not here', () => {
  const buy = m => tx(`${m}-03`, -700, 'food', { accountId: 'visa', billingMonth: m }), bill = m => tx(`${m}-10`, -700, '', { ccPaymentForAccountId: 'visa' })
  const keys = rows => { const c = app([...rows, tx('2026-12-02', -5)]); return c.missingStatements('2026-11', true).map(p => p.key) }
  deepEq(keys([buy('2026-10'), bill('2026-10'), bill('2026-11')]), ['statement:visa|2026-11'])
  deepEq(keys([buy('2026-10'), bill('2026-10'), buy('2026-11'), bill('2026-11')]), [])
  deepEq(keys([buy('2026-10'), bill('2026-10')]), [], 'nothing was charged: there may be no bill')
  deepEq(keys([bill('2026-10'), bill('2026-11')]), [], 'never had statements')
})

test('no bank rows in the month, or no data at all: no made-up balance', () => {
  const c = app([tx('2026-11-03', -700, 'food', { accountId: 'visa', billingMonth: '2026-11' })])
  assert.match(text(c.dashHTML()), /אין תנועות בנק בחודש הזה, ולכן אין מאזן/)
  assert.match(text(app([]).dashHTML()), /כאן יופיעו המספרים שלך/)
})

test('purchases of a bill that has not left the bank are in no balance', () => {
  const card = { accountId: 'visa', billingMonth: '2027-01' }
  const rows = [...month('2026-10', 3000), ...month('2026-11', 4000), tx('2026-12-01', 10000, 'pay'), tx('2026-12-12', -100)]
  const c = app([...rows, tx('2026-12-12', -700, 'food', card)]), plain = app(rows)
  const net = (x, m) => x.periodFigures(x._dashState(x.getTransactions()).by.get(m)).net
  for (const m of ['2026-11', '2026-12']) assert.equal(net(c, m), net(plain, m))
  assert.equal(c.budgetNotYetCharged('2027-01'), 700)
  assert.equal(c.budgetNotYetCharged('2026-12'), 0)
  const paid = app([...rows, tx('2026-12-12', -700, 'food', card), tx('2027-01-10', -700, '', { vendor: 'ויזה', ccPaymentForAccountId: 'visa' })], { today: '2027-01-15' })
  assert.equal(paid.budgetNotYetCharged('2027-01'), 0, 'the bill came down')
})

test('pressing a bar marks it in the same chart, and there is a way back', () => {
  const c = app([...month('2026-08', 1000), ...month('2026-09', 2000), ...month('2026-10', 3000), ...month('2026-11', 4000), tx('2026-12-12', -50)])
  const keys = () => [...c.dashHTML().matchAll(/data-key="([^"]+)"/g)].map(m => m[1])
  const before = keys()
  assert.doesNotMatch(c.dashHTML(), /dashBack/)
  c.dashGo('2026-09')
  deepEq(keys(), before)
  assert.match(c.dashHTML(), /dashGo\('2026-11'\)">חזרה לנובמבר 2026/)
  assert.match(text(c.dashHTML()), /המאזן של ספטמבר.*מול אוגוסט: ▼ ₪1,000/)
  c.dashGo('2026-11')
  assert.doesNotMatch(c.dashHTML(), /dashBack/)
})

test('near its end a month is opened on, and is still not a whole one', () => {
  const rows = [...month('2026-09', 2000), ...month('2026-10', 3000), ...month('2026-11', 4000), tx('2026-12-01', 10000, 'pay')]
  const state = day => { const c = app([...rows, tx(day, -50)], { today: '2026-12-30' }); return [c._dashState(c.getTransactions()), c] }
  assert.equal(state('2026-12-20')[0].month, '2026-11')
  const [s, c] = state('2026-12-21')
  deepEq([s.month, s.isFull, s.whole.includes('2026-12')], ['2026-12', false, false])
  assert.match(text(c.dashHTML()), /המאזן של דצמבר.*והחודש עוד לא מלא/)
})
