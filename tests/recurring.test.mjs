// Recurring charges: what counts, what has stopped, and when the next one is due.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, makeDbStub, deepEq } from './helpers.mjs'

const ACCOUNTS = [
  { id: 'chk', name: 'עו"ש', type: 'checking' },
  { id: 'visa', name: 'ויזה', type: 'credit_card', billingDay: 10 },
]
let n = 0
const row = (vendor, date, amount, o = {}) => ({ id: 't' + n++, vendor, date, amount, type: amount > 0 ? 'income' : 'expense', accountId: 'chk', categoryId: 'c', ...o })
const monthly = (vendor, from, to, amount, day = '08', o = {}) => {
  const out = []
  for (let m = from; m <= to; m++) out.push(row(vendor, `2026-${String(m).padStart(2, '0')}-${day}`, amount, o))
  return out
}
function load(transactions, { today = '2026-12-24', seed = {} } = {}) {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(`${today}T10:00:00`) } }
  const DB = makeDbStub({ finTransactions: transactions, ...seed })
  return loadApp(['core.js', 'autocat.js', 'recurring.js'], {
    Date: Clock, DB, getAccounts: () => ACCOUNTS, getCategories: () => [], getCategoryById: () => null,
    getTransactions: () => DB.get('finTransactions', []), genId: () => 'g' + n++, CC_KEYWORDS: [], formatDate: s => s, formatMonth: s => s.slice(0, 7),
  })
}
const entry = (c, vendor) => c.getAllRecurring().find(r => r.vendor === vendor)

test('a subscription with no charge for two cycles has stopped, and leaves the monthly sum', () => {
  const c = load([...monthly('שכירות', 1, 12, -5000), ...monthly('מנוי', 3, 6, -50), ...monthly('חדר כושר', 3, 11, -200)])
  assert.equal(entry(c, 'מנוי').stopped, true)
  assert.equal(entry(c, 'חדר כושר').stopped, false, 'one missed month is late, not stopped')
  assert.equal(c.recurringMonthlyTotals().expense, 0, 'nothing is counted before it is approved')
  c.approveRecurring(c.getAllRecurring().map(r => r.key))
  assert.equal(c.recurringMonthlyTotals().expense, 5200)
  deepEq(c.activeRecurring().map(r => r.vendor), ['שכירות', 'חדר כושר'])
})

test('a statement that was not imported yet stops nothing', () => {
  // The card is known until October only; the bank until December.
  const card = [...monthly('מנוי בכרטיס', 3, 8, -50, '08', { accountId: 'visa' }), row('סופר', '2026-10-02', -90, { accountId: 'visa' })]
  assert.equal(entry(load([...monthly('שכירות', 1, 12, -5000), ...card]), 'מנוי בכרטיס').stopped, false)
  // Nothing on it for more than three months: the card was closed.
  assert.equal(entry(load([...monthly('שכירות', 1, 12, -5000), ...card.slice(0, 6)]), 'מנוי בכרטיס').stopped, true)
})

test('a price rise is not a stop, and becomes the price after two charges', () => {
  const old = monthly('מנוי', 1, 9, -40)
  const once = load([...old, row('מנוי', '2026-10-08', -40), row('מנוי', '2026-11-08', -40), row('מנוי', '2026-12-08', -55)])
  deepEq([entry(once, 'מנוי').stopped, entry(once, 'מנוי').avgAmount], [false, -40])
  const twice = load([...old, ...monthly('מנוי', 10, 12, -55)])
  deepEq([entry(twice, 'מנוי').stopped, entry(twice, 'מנוי').avgAmount, entry(twice, 'מנוי').lastSeen], [false, -55, '2026-12-08'])
  // A bill that changes every time keeps its average.
  const power = load([300, 320, 350, 310, 330, 480, 490].map((x, i) => row('חשמל', `2026-0${i + 3}-05`, -x)), { today: '2026-09-20' })
  assert.equal(entry(power, 'חשמל').avgAmount, -322)
})

test('the next charge keeps the day of the month, and is never expected in the past month', () => {
  const c = load([])
  assert.equal(c.nextChargeDate('2026-01-31', 'monthly'), '2026-02-28')
  assert.equal(c.nextChargeDate('2026-01-31', 'monthly', 2), '2026-03-31')
  assert.equal(c.nextChargeDate('2026-11-15', 'bimonthly'), '2027-01-15')
  assert.equal(c.nextChargeDate('2026-12-28', 'weekly'), '2027-01-04')
  assert.equal(entry(load(monthly('א', 3, 12, -10)), 'א').nextExpected, '2027-01-08')
  assert.equal(entry(load([...monthly('א', 3, 10, -10), row('ב', '2026-12-01', -1)]), 'א').nextExpected, '2026-12-08')
})

test('different cadences add up by the month', () => {
  const flag = (vendor, date, amount, recurringFlag) => row(vendor, date, amount, { recurringFlag })
  const c = load([flag('ארנונה', '2026-11-10', -600, 'bimonthly'), flag('ביטוח', '2026-02-10', -1200, 'annual'), flag('שכר', '2026-12-01', 9000, 'monthly')])
  deepEq(c.recurringMonthlyTotals(), { income: 9000, expense: 400, net: 8600, count: 3 })
})

test('installments: every plan by its latest payment, until it ends', () => {
  const plan = (date, amount, total, from, count) => Array.from({ length: count }, (_, i) =>
    row('אייס', date, amount, { accountId: 'visa', installmentCurrent: i + 1, installmentTotal: total, billingMonth: `2026-${String(from + i).padStart(2, '0')}` }))
  const c = load([...plan('2026-04-20', -100, 12, 5, 8), ...plan('2026-10-25', -300, 3, 11, 2), ...plan('2026-05-02', -900, 2, 5, 2)])
  const r = c.getAllRecurring()[0]
  deepEq([c.getAllRecurring().length, r.avgAmount, r.plan.count, r.plan.end, r.lastSeen, r.stopped], [1, -400, 2, '2027-04', '2026-12-10', false])
  deepEq(load(plan('2026-05-02', -900, 2, 5, 2)).getAllRecurring(), [], 'a plan that ended is over')
})

test('a merged group takes the later charges of its vendors, and unmerging leaves nothing behind', () => {
  const rows = [row('ועד בית', '2026-10-05', -200), row('משה כהן', '2026-11-05', -200), row('משה כהן', '2026-12-05', -200)]
  const c = load(rows)
  assert.equal(c.createManualRecurringGroup({ label: 'ועד', cadence: 'monthly', txIds: [rows[0].id, rows[1].id] }), 3)
  const r = entry(c, 'ועד')
  deepEq([r.avgAmount, r.occurrences, c.recurringCharges(r.key).length], [-200, 3, 3])
  const DB = c._eval('DB')
  DB.set('finRecurringHidden', [r.key, 'x']); DB.set('finRecurringCadenceOverride', { [r.key]: 'annual' })
  c.unmergeManualRecurringGroup(r.groupId)
  deepEq([DB.get('finManualRecurringGroups'), DB.get('finRecurringHidden'), DB.get('finRecurringCadenceOverride')], [[], ['x'], {}])
  assert.ok(DB.get('finTransactions').every(t => !t.recurringGroupId))
})

test('what the user set comes before what was found', () => {
  const rows = monthly('משכנתא', 1, 12, -3000)
  const c = load(rows, { seed: { finRecurringAmountOverride: { משכנתא: { mode: 'manual', amount: -3500 } } } })
  deepEq([entry(c, 'משכנתא').avgAmount, entry(c, 'משכנתא').smoothedMonthly], [-3500, -3500])
  rows[11].recurringExcludeMode = 'period'; rows[10].amount = -3100
  assert.equal(Math.round(entry(load(rows), 'משכנתא').avgAmount), -3009)
  rows.slice(0, 11).forEach(t => { t.recurringExcludeFromAuto = true })
  assert.equal(entry(load(rows), 'משכנתא'), undefined)
})

test('settings of a recurring charge follow the name on screen', () => {
  const c = load([], { seed: { finRecurringHidden: ['mflag:ישן'], finManualRecurringGroups: [{ id: 'g', vendorKeys: ['ישן'] }], finRecurringCadenceOverride: { ישן: 'annual' } } })
  c.carryShownName('ישן', 'חדש!')
  const DB = c._eval('DB')
  deepEq([DB.get('finRecurringHidden'), DB.get('finManualRecurringGroups')[0].vendorKeys, DB.get('finRecurringCadenceOverride')],
    [['mflag:ישן', 'mflag:חדש'], ['ישן', 'חדש'], { ישן: 'annual', חדש: 'annual' }])
})

test('fuel, groceries and cafes are habits: never suggested, and only the user can count them', () => {
  const rows = [
    ...monthly('פז', 1, 12, -300, '03', { categoryId: 'cat_fuel' }), ...monthly('שופרסל', 1, 12, -900, '04', { categoryId: '' }),
    ...monthly('הוראת קבע ועד', 1, 12, -200, '05'), ...monthly('שכר', 1, 12, 9000, '01'),
    ...[180, 220, 205, 190, 230, 200].map((x, i) => row('ירקן', `2026-11-${String(1 + i * 7).padStart(2, '0')}`.replace(/-(3[1-9])$/, '-30'), -x)),
  ]
  const c = load(rows)
  deepEq(c.suggestedRecurring().map(r => r.vendor), ['שכר', 'הוראת קבע ועד'])
  deepEq(c.recurringMonthlyTotals(), { income: 0, expense: 0, net: 0, count: 0 })
  c.approveRecurring(['פז'])
  assert.equal(c.recurringMonthlyTotals().expense, 300)
})

test('two steady amounts at one vendor are two charges; a price that moved is one', () => {
  const apple = [...monthly('Apple', 1, 12, -12, '05'), ...monthly('Apple', 1, 12, -40, '19'), row('Apple', '2026-06-22', -250)]
  const c = load(apple), two = c.getAllRecurring()
  deepEq(two.map(r => [r.key, r.avgAmount, r.occurrences]), [['apple#40', -40, 12], ['apple', -12, 12]])
  deepEq([c.recurringCharges('apple#40').length, c.recurringCharges('apple').length], [12, 12])
  c.approveRecurring(['apple', 'apple#40'])
  assert.equal(c.recurringMonthlyTotals().expense, 52)
  c.carryShownName('Apple', 'אפל')
  assert.ok('אפל#40' in c._eval('DB').get('finRecurringApproved'))
  deepEq(load([...monthly('מנוי', 1, 6, -40), ...monthly('מנוי', 7, 12, -55)]).getAllRecurring().map(r => r.key), ['מנוי'])
})

test('an approved charge stays when its dates move, and what the user set is approval', () => {
  const rows = monthly('ועד', 6, 12, -200), c = load(rows)
  c.approveRecurring(['ועד'])
  const kept = c._eval('DB').get('finRecurringApproved')
  deepEq([kept['ועד'].min, kept['ועד'].max, kept['ועד'].cadence], [200, 200, 'monthly'])
  const late = load([row('ועד', '2026-10-01', -200), row('ועד', '2026-11-20', -210)], { seed: { finRecurringApproved: kept } })
  deepEq(late.activeRecurring().map(r => [r.key, r.cadence]), [['ועד', 'monthly']])
  assert.equal(load(rows, { seed: { finRecurringCadenceOverride: { ועד: 'bimonthly' } } }).recurringMonthlyTotals().expense, 100)
  c._eval('DB').set('finRecurringHidden', ['ועד'])
  assert.equal(c.recurringMonthlyTotals().count, 0)
})
