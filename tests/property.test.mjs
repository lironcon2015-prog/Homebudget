// The property screen: what is late, what is still owed, and a payment table
// that arrives from a spreadsheet.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { loadApp, deepEq } from './helpers.mjs'

const XLSX = (() => {
  const box = { console, Date, Math, JSON, Uint8Array, ArrayBuffer, DataView, Buffer, setTimeout, clearTimeout, process: undefined }
  box.window = box.self = box.globalThis = box
  vm.createContext(box)
  vm.runInContext(readFileSync(new URL('../vendor/xlsx-0.20.3.min.js', import.meta.url), 'utf8'), box)
  return box.XLSX
})()

// `now` freezes the app's clock.
function app({ now = '2026-12-24T10:00:00', payments = [], property = {}, transactions = [], manual = [] } = {}) {
  const t0 = new Date(now).getTime()
  class Clock extends Date {
    constructor(...a) { if (a.length) super(...a); else super(t0) }
    static now() { return t0 }
    static [Symbol.hasInstance](v) { return Object.prototype.toString.call(v) === '[object Date]' }
  }
  const toasts = [], els = new Map()
  const ctx = loadApp(['app.js', 'core.js', 'templates.js', 'property.js'], {
    Date: Clock, setTimeout: () => 0, window: { addEventListener: () => {} }, uiIcon: () => '', catIconHTML: () => '', catIconText: () => '',
    toast: m => toasts.push(m), confirmDialog: async () => true, loadXlsx: async () => XLSX, TextDecoder, Uint8Array,
    propDocCountForPayment: () => 0, UK_rerenderActiveScreen: () => {}, activeRecurring: () => [], emptyStateHTML: o => o.title,
    document: {
      addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null,
      createElement: () => ({ classList: { add() {}, remove() {} }, querySelectorAll: () => [] }), body: { appendChild() {} },
      getElementById: id => {
        if (id === 'propertyBody' || id === 'propDrawer') return null
        if (!els.has(id)) els.set(id, { value: '', classList: { add() {}, remove() {} } })
        return els.get(id)
      },
    },
    FileReader: class { readAsArrayBuffer(f) { f.arrayBuffer().then(b => this.onload({ target: { result: b } })) } },
  })
  const db = ctx._eval('DB')
  db.set('finPropertyPayments', payments)
  db.set('finProperty', { name: 'דירה', basePrice: 1000000, mortgageCategoryId: 'm', ...property })
  db.set('finTransactions', transactions); db.set('finPropertyManualMortgage', manual)
  return Object.assign(ctx, { toasts })
}
const pay = (id, dueDate, extra = {}) => ({ id, dueDate, paidDate: '', type: 'payment', amount: 50000, paidAmount: 0, equity: 0, mortgage: 0, ...extra })
const xlsx = rows => {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), 'לוח')
  const bytes = Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
  return { name: 'לוח.xlsx', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }
}
const stored = ctx => ctx._eval('DB').get('finPropertyPayments', [])

test('a late payment is shown before the next one, the oldest first', () => {
  const t = app({ payments: [pay('future', '2027-03-01'), pay('late2', '2026-12-01'), pay('late1', '2026-11-01')] })._propertyTotals()
  deepEq(t.overdue.map(x => x.id), ['late1', 'late2'])
  assert.equal(t.nextPayment.id, 'future')
})

test('the card on top says that the payment is late', () => {
  const ctx = app({ payments: [pay('late', '2026-11-01'), pay('next', '2027-03-01')] })
  const html = ctx._propSummaryCards(ctx._propertyTotals())
  assert.match(html, /תשלום באיחור/)
  assert.match(html, /01\/11\/2026/)
  assert.match(html, /הבא אחריו: 01\/03\/2027/)
})

test('a payment with an amount but no payment date is paid everywhere', () => {
  const row = pay('p', '2026-11-01', { paidAmount: 50000 })
  const ctx = app({ payments: [row] })
  assert.equal(ctx._propertyStatus(row).key, 'paid')
  assert.equal(ctx._propertyTotals().overdue.length, 0)
})

const monthly = (from, n, amount = 5000) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Date.UTC(2026, from - 1 + i, 10))
  return { id: 'x' + i, date: d.toISOString().slice(0, 10), amount: -amount, categoryId: 'm', accountId: 'a', type: 'expense' }
})

test('the average of three months covers exactly three months', () => {
  assert.equal(app({ transactions: monthly(1, 12) })._mortgagePaid('m').monthly, 5000)          // January to December
  assert.equal(app({ transactions: monthly(1, 11) })._mortgagePaid('m').monthly, 5000)          // this month not charged yet
})

test('a mortgage that began lately is averaged over the months it has', () => {
  const two = app({ transactions: monthly(10, 2) })._mortgagePaid('m')
  assert.equal(two.monthly, 5000)
  assert.equal(two.monthlyNote, 'ממוצע 2 חודשים')
  const first = app({ transactions: monthly(12, 1) })._mortgagePaid('m')
  assert.equal(first.monthly, 5000)
  assert.equal(first.monthlyNote, 'לפי חודש אחד')
  assert.equal(app()._mortgagePaid('m').monthly, 0)
})

test('with an interest rate the balance is what is really owed', () => {
  // 1,000,000 at 6% for a year without paying: the interest is added.
  const draw = [pay('d', '2025-12-24', { paidDate: '2025-12-24', paidAmount: 1000000, mortgage: 1000000 })]
  const idle = app({ payments: draw, property: { mortgageRate: 6 } })
  assert.equal(Math.round(idle._mortgageBalance(idle._propertyTotals(), idle._mortgagePaid('m')).left), 1060000)
  // Twelve payments of 6,000: about 60,000 of them were interest.
  const paid = app({ payments: draw, property: { mortgageRate: 6 }, transactions: monthly(1, 12, 6000) })
  const b = paid._mortgageBalance(paid._propertyTotals(), paid._mortgagePaid('m'))
  assert.ok(b.left > 985000 && b.left < 992000, String(b.left))
  assert.ok(b.months > 340 && b.months < 360, String(b.months))
  // Without a rate only the payments can be deducted.
  const plain = app({ payments: draw, transactions: monthly(1, 12, 6000) })
  assert.equal(plain._mortgageBalance(plain._propertyTotals(), plain._mortgagePaid('m')).left, 928000)
})

test('a payment that does not cover the interest has no end date', () => {
  const ctx = app({ payments: [pay('d', '2025-12-24', { paidDate: '2025-12-24', mortgage: 1000000 })], property: { mortgageRate: 6 }, transactions: monthly(10, 3, 1000) })
  assert.equal(ctx._mortgageBalance(ctx._propertyTotals(), ctx._mortgagePaid('m')).months, null)
})

test('a spreadsheet keeps the day and the month of every date', async () => {
  const ctx = app()
  await ctx.importPropertyXlsx(xlsx([
    ['מועד', 'סוג פעולה', 'מס תשלום', 'סכום', 'תאריך תשלום', 'סכום ששולם', 'הון עצמי', 'משכנתא', 'מסלול', 'הערות'],
    [new Date(2027, 2, 5), 'תשלום', 1, 100000, '', '', '', '', '', ''],
    [new Date(2027, 2, 25), 'תשלום', 2, '1,250,000 ₪', new Date(2027, 2, 24), 1250000, 250000, 1000000, 'קבועה', 'אחרון'],
    ['05/04/2027', 'מס רכישה', '', 8000, '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', '', '', ''],
    ['סך הכל', '', '', 1358000, '', 1250000, '', '', '', ''],
  ]))
  deepEq(stored(ctx).map(r => [r.dueDate, r.amount, r.paidDate, r.paidAmount, r.equity, r.mortgage, r.type, r.paymentNumber]), [
    ['2027-03-05', 100000, '', 0, 0, 0, 'payment', 1],
    ['2027-03-25', 1250000, '2027-03-24', 1250000, 250000, 1000000, 'payment', 2],
    ['2027-04-05', 8000, '', 0, 0, 0, 'tax', null],
  ])
  assert.equal(stored(ctx)[1].track, 'fixed')
  assert.equal(stored(ctx)[1].notes, 'אחרון')
  deepEq(ctx.toasts, ['יובאו 3 תשלומים'])
})

test('importing the table again keeps the rows that documents are linked to', async () => {
  const ctx = app({ payments: [pay('keep', '2027-03-05', { paymentNumber: 1 }), pay('gone', '2028-01-01', { paymentNumber: 9 })] })
  await ctx.importPropertyXlsx(xlsx([['מועד', 'מס תשלום', 'סכום'], [new Date(2027, 2, 6), 1, 70000], [new Date(2027, 5, 6), 2, 80000]]))
  assert.equal(stored(ctx)[0].id, 'keep')
  assert.equal(stored(ctx)[0].amount, 70000)
  assert.notEqual(stored(ctx)[1].id, 'gone')
})

test('a file without a payment table changes nothing', async () => {
  const ctx = app({ payments: [pay('a', '2027-03-05')] })
  await ctx.importPropertyXlsx(xlsx([['שם', 'טלפון'], ['דני', '050']]))
  deepEq(stored(ctx).map(r => r.id), ['a'])
  assert.match(ctx.toasts[0], /לא נמצאו תשלומים/)
})

test('a new payment that was left blank does not stay in the table', () => {
  const ctx = app({ payments: [pay('a', '2027-03-05'), { ...pay('b', ''), amount: 0, paymentNumber: 2 }] })
  ctx._propDropBlank('b'); ctx._propDropBlank('a')
  deepEq(stored(ctx).map(r => r.id), ['a'])
})

test('the purchase tax lowers the debt once, wherever it is written', () => {
  const flat = { id: 'c', type: 'payment', amount: 2000000, paidAmount: 1000000 }, tax = { id: 'x', type: 'tax', amount: 80000, paidAmount: 80000 }
  const cost = { id: 'k', name: 'מס רכישה', amount: 80000 }
  const left = (payments, additionalCosts) => app({ payments, property: { basePrice: 2000000, additionalCosts } })._propertyTotals()
  assert.equal(left([flat, tax], []).remaining, 1000000)
  assert.equal(left([flat], [{ ...cost, paid: true }]).remaining, 1000000)
  assert.equal(left([flat, tax], [cost]).remaining, 1000000)
  assert.equal(left([flat, tax], [cost]).totalDue, 2080000)
  assert.equal(left([flat], [cost]).remaining, 1080000)      // not paid yet
})

test('a payment on something outside the price does not lower the debt', () => {
  const rows = [{ id: 'c', type: 'payment', amount: 500000, paidAmount: 500000 }, { id: 'o', type: 'other', amount: 30000, paidAmount: 30000 }]
  assert.equal(app({ payments: rows })._propertyTotals().remaining, 500000)
  assert.equal(app({ payments: rows, property: { additionalCosts: [{ name: 'תיווך', amount: 40000 }] } })._propertyTotals().remaining, 510000)
})
