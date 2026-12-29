import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadCore, deepEq } from './helpers.mjs'

const ACCOUNTS = [
  { id: 'chk', name: 'עו"ש', type: 'checking', openingBalance: 1000 },
  { id: 'cash', name: 'מזומן', type: 'cash', openingBalance: 0 },
  { id: 'cc', name: 'ויזה', type: 'credit_card', billingDay: 10, paymentVendorPatterns: ['ויזה 1234'] },
  { id: 'sav', name: 'חיסכון', type: 'savings', paymentVendorPatterns: ['הפקדה לחיסכון'] },
]
const CATEGORIES = [
  { id: 'cat_food', name: 'מזון', type: 'expense' },
  { id: 'cat_invest_out', name: 'חסכונות', type: 'expense', isSavings: true },
  { id: 'cat_salary', name: 'משכורת', type: 'income' },
  { id: 'cat_div', name: 'דיבידנד', type: 'income', isSavingsReduction: true },
]

function core(transactions = [], aliases = []) {
  return loadCore({ accounts: ACCOUNTS, categories: CATEGORIES, transactions, aliases })
}

// ===== P&L counting =====
const net = (c, txs) => c.sumIncome(txs) - c.sumExpenses(txs) + c.sumRefunds(txs)

test('isCountedIncome/Expense respect account scope and type', () => {
  const c = core()
  assert.equal(c.isCountedIncome({ accountId: 'chk', amount: 100, type: 'income' }), true)
  assert.equal(c.isCountedIncome({ accountId: 'cc', amount: 100, type: 'income' }), false)   // CC not in P&L
  assert.equal(c.isCountedIncome({ accountId: 'chk', amount: 100, type: 'transfer' }), false)
  assert.equal(c.isCountedIncome({ accountId: 'chk', amount: 100, type: 'refund' }), false)
  assert.equal(c.isCountedExpense({ accountId: 'chk', amount: -50, type: 'expense' }), true)
  assert.equal(c.isCountedExpense({ accountId: 'chk', amount: -50, type: 'transfer' }), false)
  assert.equal(c.isCountedExpense({ accountId: 'chk', amount: 80, type: 'refund' }), false)  // own flow, not an expense
  assert.equal(c.isCountedRefund({ accountId: 'chk', amount: 80, type: 'refund' }), true)
  assert.equal(c.isCountedRefund({ accountId: 'cc', amount: 80, type: 'refund' }), false)    // CC not in P&L
  assert.equal(c.isCountedRefund({ accountId: 'chk', amount: 80, type: 'income' }), false)
})

test('countedExpenseAmount is GROSS; refunds report through countedRefundAmount', () => {
  const c = core()
  assert.equal(c.countedExpenseAmount({ accountId: 'chk', amount: -50, type: 'expense' }), 50)
  assert.equal(c.countedExpenseAmount({ accountId: 'chk', amount: 80, type: 'refund' }), 0)
  assert.equal(c.countedExpenseAmount({ accountId: 'cc', amount: -50, type: 'expense' }), 0)
  assert.equal(c.countedRefundAmount({ accountId: 'chk', amount: 80, type: 'refund' }), 80)
  assert.equal(c.countedRefundAmount({ accountId: 'chk', amount: -50, type: 'expense' }), 0)
  // A refund carrying a NEGATIVE amount is a mislabelled outflow: it stays on
  // the expense side rather than becoming a negative credit.
  assert.equal(c.countedExpenseAmount({ accountId: 'chk', amount: -40, type: 'refund' }), 40)
  assert.equal(c.countedRefundAmount({ accountId: 'chk', amount: -40, type: 'refund' }), 0)
})

test('sumIncome/sumExpenses/sumRefunds: three separate flows', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: 1000, type: 'income' },
    { accountId: 'chk', amount: -300, type: 'expense' },
    { accountId: 'chk', amount: 50, type: 'refund' },
    { accountId: 'cc', amount: -999, type: 'expense' },       // out of P&L
    { accountId: 'chk', amount: -100, type: 'transfer' },     // transfer never counts
  ]
  assert.equal(c.sumIncome(txs), 1000)
  assert.equal(c.sumExpenses(txs), 300)   // gross: the refund no longer shrinks it
  assert.equal(c.sumRefunds(txs), 50)
  // Net is unchanged from the old netting behaviour — only the sides split.
})

test('sumHiddenSavings counts only isSavings categories; sumCapitalIncome only isSavingsReduction', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: -500, type: 'expense', categoryId: 'cat_invest_out' },
    { accountId: 'chk', amount: -200, type: 'expense', categoryId: 'cat_food' },
    { accountId: 'chk', amount: 900, type: 'income', categoryId: 'cat_div' },
    { accountId: 'chk', amount: 5000, type: 'income', categoryId: 'cat_salary' },
  ]
  assert.equal(c.sumHiddenSavings(txs), 500)
  assert.equal(c.sumCapitalIncome(txs), 900)
})

test('sumHiddenSavings still nets refunds — money handed back was never kept', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: -1000, type: 'expense', categoryId: 'cat_invest_out' },
    { accountId: 'chk', amount: 200, type: 'refund', categoryId: 'cat_invest_out' },
  ]
  assert.equal(c.sumHiddenSavings(txs), 800)
})

// ===== effective month =====
test('getTxEffectiveMonth: calendar month for non-CC, rollover for CC, chargeDate wins', () => {
  const c = core()
  assert.equal(c.getTxEffectiveMonth({ accountId: 'chk', date: '2026-06-25' }), '2026-06')
  // CC billingDay=10: before the 10th → same month; on/after → next month
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc', date: '2026-06-05' }), '2026-06')
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc', date: '2026-06-10' }), '2026-07')
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc', date: '2026-12-15' }), '2027-01')
  // explicit chargeDate wins outright
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc', date: '2026-06-25', chargeDate: '2026-09-10' }), '2026-09')
  // stray chargeDate on a checking account is ignored
  assert.equal(c.getTxEffectiveMonth({ accountId: 'chk', date: '2026-06-25', chargeDate: '2026-09-10' }), '2026-06')
})

test('monthsInPeriod spans year boundary', () => {
  const c = core()
  deepEq(c.monthsInPeriod({ start: '2025-11-05', end: '2026-02-20' }),
    ['2025-11', '2025-12', '2026-01', '2026-02'])
})

// ===== balances =====
test('getAccountBalance includes opening balance, own rows and mirror rows', () => {
  const txs = [
    { accountId: 'chk', amount: -400, type: 'expense', ccPaymentForAccountId: 'cc', date: '2026-06-01' },
    { accountId: 'chk', amount: -500, type: 'expense', transferAccountId: 'sav', date: '2026-06-02' },
    { accountId: 'cc', amount: -400, type: 'expense', date: '2026-05-20' },
    { accountId: 'chk', amount: 2000, type: 'income', date: '2026-06-03' },
  ]
  const c = core(txs)
  assert.equal(c.getAccountBalance('chk'), 1000 - 400 - 500 + 2000)
  assert.equal(c.getAccountBalance('cc'), -400 + 400)      // debt cleared by mirror of the payment
  assert.equal(c.getAccountBalance('sav'), 500)            // mirror side of the deposit
  // uptoDate cutoff
  assert.equal(c.getAccountBalance('chk', '2026-06-01'), 600)
})

test('getAccountFlow flips mirror-side sign', () => {
  const txs = [
    { accountId: 'chk', amount: -500, type: 'expense', transferAccountId: 'sav', date: '2026-06-02' },
    { accountId: 'sav', amount: -200, type: 'expense', date: '2026-06-05' },
  ]
  const c = core(txs)
  const flow = c.getAccountFlow('sav', { start: '2026-06-01', end: '2026-06-30' })
  assert.equal(flow.deposited, 500)
  assert.equal(flow.withdrawn, 200)
  assert.equal(flow.net, 300)
})

// ===== refund -> expense suggestion =====
const REF_POOL = [
  { id: 'e_exact', accountId: 'chk', amount: -250, type: 'expense', vendor: 'שופרסל', date: '2026-08-01', categoryId: 'cat_food' },
  { id: 'e_other', accountId: 'chk', amount: -250, type: 'expense', vendor: 'חנות אחרת', date: '2026-05-02' },
  { id: 'e_big',   accountId: 'chk', amount: -900, type: 'expense', vendor: 'שופרסל', date: '2026-08-03', categoryId: 'cat_food' },
  { id: 'e_after', accountId: 'chk', amount: -250, type: 'expense', vendor: 'שופרסל', date: '2026-09-20', categoryId: 'cat_food' },
  { id: 'e_small', accountId: 'chk', amount: -30, type: 'expense', vendor: 'שופרסל', date: '2026-08-02' },
]
const REFUND = { id: 'r1', accountId: 'chk', amount: 250, type: 'refund', vendor: 'שופרסל', date: '2026-08-14', categoryId: 'cat_food' }

test('the refund suggestion leads with same amount + same vendor + right direction in time', () => {
  const c = core()
  const hits = c.suggestRefundExpenses(REFUND, REF_POOL)
  assert.equal(hits[0].tx.id, 'e_exact')
  assert.ok(hits[0].reasons.includes('סכום זהה'))
  assert.ok(hits[0].reasons.includes('אותו ספק'))
  // An expense dated AFTER the refund cannot be what it refunds.
  assert.equal(hits.some(h => h.tx.id === 'e_after'), false)
  // Refunded more than was ever paid is not a refund of that row.
  assert.equal(hits.some(h => h.tx.id === 'e_small'), false)
})

test('a partial refund still proposes the larger expense of the same vendor', () => {
  const c = core()
  const partial = { ...REFUND, id: 'r2', amount: 100 }
  const hits = c.suggestRefundExpenses(partial, REF_POOL)
  assert.equal(hits[0].tx.id, 'e_big')
  assert.ok(hits[0].reasons.includes('החזר חלקי'))
})

test('no plausible match yields no recommendation rather than a guess', () => {
  const c = core()
  const stray = { id: 'r3', accountId: 'chk', amount: 4321, type: 'refund', vendor: 'ספק לא מוכר', date: '2026-08-14' }
  deepEq(c.suggestRefundExpenses(stray, REF_POOL), [])
})

test('refundCandidateExpenses excludes transfers, other refunds and the row itself', () => {
  const c = core()
  const pool = c.refundCandidateExpenses([
    ...REF_POOL,
    { id: 'r1', amount: 250, type: 'refund' },
    { id: 'tr', amount: -700, type: 'transfer' },
    { id: 'inc', amount: 5000, type: 'income' },
  ], 'r1')
  deepEq(pool.map(t => t.id).sort(), ['e_after', 'e_big', 'e_exact', 'e_other', 'e_small'])
})

// ===== CC lump detection / analysis scope =====
// Bills are keyed 'card|month'; the amount is what the card's own rows add up to.
const bills = o => new Map(Object.entries(o))

test('shouldDropCcLump drops a card payment only when that bill has its detail', () => {
  const lump = { accountId: 'chk', date: '2026-08-10', amount: -1500, type: 'expense', vendor: 'ויזה 1234', description: '' }
  const c = core()
  assert.equal(c.shouldDropCcLump(lump, bills({})), false)
  assert.equal(c.shouldDropCcLump(lump, bills({ 'cc|2026-08': 1500 })), true)
  // Another month's statement says nothing about this bill.
  assert.equal(c.shouldDropCcLump(lump, bills({ 'cc|2026-07': 1500 })), false)
  // No card is named, but one bill adds up to exactly this payment.
  const generic = { accountId: 'chk', date: '2026-08-10', amount: -900, type: 'expense', vendor: 'ישראכרט', description: '' }
  assert.equal(c.shouldDropCcLump(generic, bills({ 'cc|2026-08': 900 })), true)
  // A visa's bill of another sum says nothing about a payment to isracard.
  assert.equal(c.ccLumpCounted(generic, bills({ 'cc|2026-08': 700 })), 900)
})

// Three months at once used to come out thousands short of the three months one
// by one: a card with a statement for June only hid July's and August's payment.
test('a period of several months adds up to its months', () => {
  const txs = [
    { id: 'l6', accountId: 'chk', date: '2026-06-10', amount: -1500, type: 'expense', vendor: 'ויזה 1234' },
    { id: 'd1', accountId: 'cc', date: '2026-06-02', amount: -1000, type: 'expense', vendor: 'חנות' },
    { id: 'd2', accountId: 'cc', date: '2026-06-03', amount: -500, type: 'expense', vendor: 'מסעדה' },
    { id: 'l7', accountId: 'chk', date: '2026-07-10', amount: -1700, type: 'expense', vendor: 'ויזה 1234' },
    { id: 'l8', accountId: 'chk', date: '2026-08-10', amount: -1900, type: 'expense', vendor: 'ויזה 1234' },
  ]
  const c = core(txs)
  const savIds = c.analysisExpenseSavingsInvestIds()
  const total = (start, end) => c.filterByEffectivePeriod(txs, { start, end })
    .reduce((s, t) => s + c.analysisExpenseAmount(t, savIds, c.ccDetailByBill()), 0)
  const months = [['2026-06-01', '2026-06-30'], ['2026-07-01', '2026-07-31'], ['2026-08-01', '2026-08-31']].map(m => total(...m))
  deepEq(months, [1500, 1700, 1900])
  assert.equal(total('2026-06-01', '2026-08-31'), 5100)
})

test('a payment counts only what the purchases on its bill do not explain', () => {
  const c = core()
  const lump = { accountId: 'chk', date: '2026-08-10', amount: -4000, type: 'expense', vendor: 'ויזה 1234' }
  assert.equal(c.ccLumpCounted(lump, bills({ 'cc|2026-08': 350 })), 3650)
  assert.equal(c.ccLumpCounted(lump, bills({ 'cc|2026-08': 3900 })), 100)
  assert.equal(c.ccLumpCounted(lump, bills({ 'cc|2026-08': 3988 })), 0)    // a card fee
  assert.equal(c.ccLumpCounted(lump, bills({ 'cc|2026-08': 4300 })), 0)
})

test('a payment pushed over the month end by a weekend still finds its bill', () => {
  const card = day => [ACCOUNTS[0], { ...ACCOUNTS[2], billingDay: day }]
  const late = loadCore({ accounts: card(28), categories: CATEGORIES })
  const lump = { accountId: 'chk', amount: -1500, type: 'expense', vendor: 'ויזה 1234' }
  assert.equal(late.shouldDropCcLump({ ...lump, date: '2026-09-01' }, bills({ 'cc|2026-08': 1500 })), true)
  const early = loadCore({ accounts: card(2), categories: CATEGORIES })
  assert.equal(early.shouldDropCcLump({ ...lump, date: '2026-08-31' }, bills({ 'cc|2026-09': 1500 })), true)
  // The user's own month assignment is final.
  assert.equal(late.shouldDropCcLump({ ...lump, date: '2026-09-01', monthOverride: '2026-09' }, bills({ 'cc|2026-08': 1500 })), false)
})

// The bug this suite exists for: a card that IS an account kept showing its
// aggregate bank charge in the tx list, because the only route to a SPECIFIC
// card was `paymentVendorPatterns` — a field nothing ever fills in by itself.
test('a card is resolved by its learned identifiers, with no patterns set', () => {
  const accs = [
    { id: 'chk', name: 'עו"ש', type: 'checking' },
    { id: 'cc', name: 'כרטיס', type: 'credit_card', identifiers: ['7519'] },
  ]
  const c = loadCore({ accounts: accs, categories: CATEGORIES })
  const lump = { accountId: 'chk', amount: -2400, type: 'expense', vendor: 'מקס איט פיננסים 7519', description: '' }
  assert.equal(c.ccLumpTargetForTx(lump), 'cc')
  // A full PAN in the line still finds a card that only knows its last four.
  const pan = { accountId: 'chk', amount: -2400, type: 'expense', vendor: 'חיוב כרטיס 4580123412347519', description: '' }
  assert.equal(c.ccLumpTargetForTx(pan), 'cc')
})

test("a card is resolved by its own name when the line names the same brand", () => {
  const accs = [
    { id: 'chk', name: 'עו"ש', type: 'checking' },
    { id: 'cc', name: 'ויזה כאל', type: 'credit_card' },
  ]
  const c = loadCore({ accounts: accs, categories: CATEGORIES })
  for (const vendor of ['כאל', 'תשלום לכאל', 'ויזה-כאל']) {
    assert.equal(c.ccLumpTargetForTx({ accountId: 'chk', amount: -3100, type: 'expense', vendor }), 'cc', vendor)
  }
})

// A transfer to מיכאל used to be read as a payment to כאל — and, once the card
// had a statement, to disappear from the list and from every total.
test('a brand inside another word is not a card payment', () => {
  const accs = [
    { id: 'chk', name: 'עו"ש', type: 'checking' },
    { id: 'cal', name: 'ויזה כאל', type: 'credit_card' },
    { id: 'max', name: 'מקס', type: 'credit_card' },
  ]
  const c = loadCore({ accounts: accs, categories: CATEGORIES })
  for (const vendor of ['העברה למיכאל כהן', 'מיכאל', 'מקסימום טעם', 'מקס סטוק', 'MAX STOCK', 'מקס ברנר', 'California Pizza', 'רמקסון']) {
    assert.equal(c.ccLumpTargetForTx({ accountId: 'chk', amount: -300, type: 'expense', vendor }), null, vendor)
  }
  assert.equal(c.ccLumpTargetForTx({ accountId: 'chk', amount: -300, type: 'expense', vendor: 'מקס איט פיננסים' }), 'max')
})

test('two candidate cards are never guessed between — the lump is marked, not counted', () => {
  const accs = [
    { id: 'chk', name: 'עו"ש', type: 'checking' },
    { id: 'cc1', name: 'ויזה כחולה', type: 'credit_card' },
    { id: 'cc2', name: 'ויזה זהב', type: 'credit_card' },
  ]
  const c = loadCore({ accounts: accs, categories: CATEGORIES })
  const lump = { accountId: 'chk', amount: -3100, type: 'expense', vendor: 'ויזה', description: '' }
  assert.equal(c.ccLumpTargetForTx(lump), c._eval('_CC_LUMP_ANY'))
  const full = bills({ 'cc1|2026-08': 3100, 'cc2|2026-08': 3100 })
  assert.equal(c.ccLumpCounted({ ...lump, date: '2026-08-10' }, full), 0)
  // ...and the UI is told to say so instead of listing it with no explanation.
  assert.equal(c.ccLumpNeedsLink({ ...lump, date: '2026-08-10' }, full), true)
})

test('ccLumpNeedsLink is silent once the row carries a link', () => {
  const c = core()
  const linked = { accountId: 'chk', amount: -3100, type: 'expense', vendor: 'ישראכרט', ccPaymentForAccountId: 'cc' }
  assert.equal(c.ccLumpNeedsLink(linked, bills({ 'cc|2026-08': 3100 })), false)
  // No card has itemized detail → nothing to double-count, nothing to flag.
  const loose = { accountId: 'chk', amount: -3100, type: 'expense', vendor: 'ישראכרט' }
  assert.equal(c.ccLumpNeedsLink(loose, bills({})), false)
})

test('autoLinkTransfersByPattern stores the link, and never overrides a manual one', () => {
  const accs = [
    { id: 'chk', name: 'עו"ש', type: 'checking' },
    { id: 'cc', name: 'כרטיס', type: 'credit_card', identifiers: ['7519'] },
  ]
  const txs = [
    { id: 't1', accountId: 'chk', amount: -2400, type: 'expense', vendor: 'מקס 7519', date: '2026-08-11' },
    { id: 't2', accountId: 'chk', amount: -900, type: 'expense', vendor: 'מקס 7519', date: '2026-09-11', ccLinkManual: true },
  ]
  const c = loadCore({ accounts: accs, categories: CATEGORIES, transactions: txs })
  assert.equal(c.autoLinkTransfersByPattern(), 1)
  const [a, b] = c.getTransactions()
  assert.equal(a.ccPaymentForAccountId, 'cc')
  assert.equal(b.ccPaymentForAccountId, undefined)   // user said no
})

test('analysisExpenseAmount: transfers/savings rows excluded, refunds split off, CC detail included', () => {
  const c = core()
  const savIds = c.analysisExpenseSavingsInvestIds()
  assert.equal(c.analysisExpenseAmount({ accountId: 'chk', amount: -100, type: 'expense' }, savIds, bills({})), 100)
  assert.equal(c.analysisExpenseAmount({ accountId: 'cc', amount: -70, type: 'expense' }, savIds, bills({})), 70)
  assert.equal(c.analysisExpenseAmount({ accountId: 'sav', amount: -70, type: 'expense' }, savIds, bills({})), 0)
  assert.equal(c.analysisExpenseAmount({ accountId: 'chk', amount: -70, type: 'transfer' }, savIds, bills({})), 0)
  // A refund is never a negative slice of the category it carries.
  assert.equal(c.analysisExpenseAmount({ accountId: 'chk', amount: 30, type: 'refund' }, savIds, bills({})), 0)
})

test('analysisRefundAmount shares the breakdown scope', () => {
  const c = core()
  const savIds = c.analysisExpenseSavingsInvestIds()
  assert.equal(c.analysisRefundAmount({ accountId: 'chk', amount: 30, type: 'refund' }, savIds, bills({})), 30)
  // CC-side credits belong to the breakdown even though they are outside P&L,
  // exactly like CC expense detail rows.
  assert.equal(c.analysisRefundAmount({ accountId: 'cc', amount: 30, type: 'refund' }, savIds, bills({})), 30)
  assert.equal(c.analysisRefundAmount({ accountId: 'sav', amount: 30, type: 'refund' }, savIds, bills({})), 0)
  assert.equal(c.analysisRefundAmount({ accountId: 'chk', amount: -30, type: 'refund' }, savIds, bills({})), 0)
  assert.equal(c.analysisRefundAmount({ accountId: 'chk', amount: 30, type: 'income' }, savIds, bills({})), 0)
})

test('refundBreakdownByCategory keeps each refund under the category it carries', () => {
  const c = core()
  const NONE = c._eval('ANALYSIS_EXCL_UNCATEGORIZED')
  const txs = [
    { accountId: 'chk', amount: 120, type: 'refund', categoryId: 'cat_food' },
    { accountId: 'chk', amount: 80,  type: 'refund', categoryId: 'cat_food' },
    { accountId: 'chk', amount: 300, type: 'refund' },                          // uncategorized
    { accountId: 'chk', amount: -50, type: 'expense', categoryId: 'cat_food' },  // not a refund
    { accountId: 'sav', amount: 999, type: 'refund', categoryId: 'cat_food' },   // out of scope
  ]
  const b = c.refundBreakdownByCategory(txs)
  assert.equal(b.total, 500)
  assert.equal(b.count, 3)
  // Sorted by amount, largest first — same ordering as the expense breakdown.
  deepEq(b.rows.map(r => [r.catId, r.total, r.count]), [
    [NONE, 300, 1],
    ['cat_food', 200, 2],
  ])
})

// ===== vendor aliases =====
test('resolveVendor: substring match, amount/day filters, specificity ordering', () => {
  const aliases = [
    { id: 'a1', patterns: ['העברה'], displayName: 'כללי' },
    { id: 'a2', patterns: ['העברה'], displayName: 'משכנתא', amountMin: 4000, amountMax: 6000 },
    { id: 'a3', patterns: ['מחיר ראשון'], displayName: 'קניות חודש', dayMin: 1, dayMax: 10 },
  ]
  const c = core([], aliases)
  // filtered alias outranks unfiltered for same needle
  assert.equal(c.resolveVendor('העברה בנקאית', 5000), 'משכנתא')
  assert.equal(c.resolveVendor('העברה בנקאית', 200), 'כללי')
  // alias with amount filter is skipped when amount not passed
  assert.equal(c.resolveVendor('העברה בנקאית'), 'כללי')
  // day filter
  assert.equal(c.resolveVendor('מחיר ראשון בעמ', -300, 5), 'קניות חודש')
  assert.equal(c.resolveVendor('מחיר ראשון בעמ', -300, 25), 'מחיר ראשון בעמ')
})

// ===== date helpers =====
test('_myToIso reads a typed month and rejects one that does not exist', () => {
  const c = core()
  for (const [typed, iso] of [['01/2027', '2027-01'], ['1/27', '2027-01'], ['12.2026', '2026-12'], ['13/2026', ''], ['00/2026', ''], ['2026-12', ''], ['', ''], [undefined, '']]) assert.equal(c._myToIso(typed), iso, String(typed))
  const input = { value: '012027' }
  c._onMonthMaskInput(input)
  assert.equal(input.value, '01/2027')
})

test('_dmyToIso validates real calendar dates', () => {
  const c = core()
  assert.equal(c._dmyToIso('15/07/2026'), '2026-07-15')
  assert.equal(c._dmyToIso('15/07/26'), '2026-07-15')
  assert.equal(c._dmyToIso('29/02/2024'), '2024-02-29')
  assert.equal(c._dmyToIso('29/02/2025'), '')
  assert.equal(c._dmyToIso('31/04/2026'), '')
  assert.equal(c._dmyToIso('00/05/2026'), '')
  assert.equal(c._dmyToIso('junk'), '')
})

test('filterByEffectivePeriod matches by effective month', () => {
  const c = core()
  const txs = [
    { accountId: 'cc', date: '2026-06-25' },   // effective 2026-07 (after billingDay)
    { accountId: 'chk', date: '2026-06-25' },  // effective 2026-06
  ]
  const july = c.filterByEffectivePeriod(txs, { start: '2026-07-01', end: '2026-07-31' })
  assert.equal(july.length, 1)
  assert.equal(july[0].accountId, 'cc')
})

// ===== category rules =====
test('matchVendorToCategory: user rules outrank defaults; account-derived rules apply', () => {
  const c = core()
  assert.equal(c.matchVendorToCategory('שופרסל דיל', ''), 'cat_food')
  assert.equal(c.matchVendorToCategory('הפקדה לחיסכון חודשית', ''), 'cat_invest_out')  // from sav account patterns
  c.addCategoryRule('שופרסל', 'cat_invest_out')
  assert.equal(c.matchVendorToCategory('שופרסל דיל', ''), 'cat_invest_out')
  // The user's own patterns keep matching inside words — they wrote them so.
  c.addCategoryRule('סופר', 'cat_food')
  assert.equal(c.matchVendorToCategory('הסופרמרקט של דני', ''), 'cat_food')
})

test('built-in rules match whole words, not pieces of other names', () => {
  const c = core()
  const wrong = {
    'קטן וטעים': 'cat_fuel', 'מגדל העמק חניון': 'cat_insurance', 'מלון הוטל דן': 'cat_bills',
    'ISTANBUL AIRPORT': 'cat_leisure', 'מגה ספורט': 'cat_food', 'BIT הראל כהן': 'cat_insurance',
    'הזמנה 0195': 'cat_bills', 'ביט פז לוי': 'cat_fuel', 'חנות לבטן ולגב': 'cat_fuel',
  }
  for (const [vendor, cat] of Object.entries(wrong)) assert.notEqual(c.matchVendorToCategory(vendor, ''), cat, vendor)
})

test('built-in rules still find the merchants they are for', () => {
  const c = core()
  const right = {
    'פז YELLOW צומת': 'cat_fuel', 'טן דלק': 'cat_fuel', 'פז גז': 'cat_bills', 'מגה בעיר': 'cat_food',
    'מגדל חברה לביטוח': 'cat_insurance', "הראל-ביטוח ופיננסים": 'cat_insurance', 'הראל': 'cat_insurance',
    "כלל חב' לביטוח": 'cat_insurance', "חב' החשמל לישראל": 'cat_bills', 'מקדונלדס רמת גן': 'cat_rest',
    'NETFLIX.COM': 'cat_leisure', 'הוט מובייל': 'cat_bills', '019 מובייל': 'cat_bills', 'תשלום לשופרסל': 'cat_food',
    'מכבי שרותי בריאות': 'cat_health', 'מרכז רופאים': 'cat_health', 'מס הכנסה': 'cat_bills',
    // The refund outranks the authority it comes from.
    'מס הכנסה החזר': 'cat_taxback', 'החזר מס הכנסה': 'cat_taxback', 'רשות המסים החזר מס': 'cat_taxback',
    'רשות המסים': 'cat_bills',
    // Interest the bank pays is income; the interest it charges is a bank fee.
    'זיכוי ריבית זכות': 'cat_invest', 'ריבית זכות': 'cat_invest', 'ריבית חובה': 'cat_bank',
  }
  for (const [vendor, cat] of Object.entries(right)) assert.equal(c.matchVendorToCategory(vendor, ''), cat, vendor)
})

test('getAccountBalanceSeries equals per-cutoff getAccountBalance (incl. undated tx)', () => {
  const txs = [
    { accountId: 'chk', amount: -100, type: 'expense', date: '2026-05-15' },
    { accountId: 'chk', amount: -400, type: 'expense', ccPaymentForAccountId: 'cc', date: '2026-06-01' },
    { accountId: 'chk', amount: 2000, type: 'income', date: '2026-07-03' },
    { accountId: 'chk', amount: -7, type: 'expense' },                       // undated → counts everywhere
    { accountId: 'chk', amount: -500, type: 'expense', transferAccountId: 'sav', date: '2026-06-20' },
  ]
  const c = core(txs)
  const cutoffs = ['2026-05-31', '2026-06-30', '2026-07-31']
  for (const acc of ['chk', 'cc', 'sav']) {
    const series = c.getAccountBalanceSeries(acc, cutoffs)
    cutoffs.forEach((cut, i) => {
      assert.equal(series[i], c.getAccountBalance(acc, cut), `${acc} @ ${cut}`)
    })
  }
  deepEq(c.getAccountBalanceSeries('missing', cutoffs), [0, 0, 0])
})

// ===== CHARGE DATE -> BILL CYCLE =====
// A charge date names the day money moves; the cycle containing it names the
// bill. They differ for anything charged before the billing day.

test('billingMonthForChargeDate: the cycle is (billingDay, billingDay]', () => {
  const c = loadCore({ accounts: [] })
  const f = c.billingMonthForChargeDate
  // An instalment charged on the purchase's day-of-month, mid-cycle.
  assert.equal(f('2026-07-30', 10), '2026-08')
  assert.equal(f('2026-07-11', 10), '2026-08')
  // The bill's own charge date closes the cycle it belongs to.
  assert.equal(f('2026-08-10', 10), '2026-08')
  assert.equal(f('2026-08-02', 10), '2026-08')
  // One day past it opens the next.
  assert.equal(f('2026-08-11', 10), '2026-09')
  // Year boundary.
  assert.equal(f('2026-12-30', 10), '2027-01')
  // Other billing days, and junk.
  assert.equal(f('2026-07-02', 2), '2026-07')
  assert.equal(f('2026-07-03', 2), '2026-08')
  assert.equal(f('', 10), '')
  assert.equal(f('2026-07', 10), '')
})

test('getTxEffectiveMonth reads a charge date as its containing cycle', () => {
  const c = loadCore({ accounts: [{ id: 'cc1', type: 'credit_card', billingDay: 10 }] })
  // Instalment: purchase in November, charged 30/07 → the August bill.
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc1', date: '2025-11-30', chargeDate: '2026-07-30' }), '2026-08')
  // Ordinary row on the same bill.
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc1', date: '2026-07-15', chargeDate: '2026-08-10' }), '2026-08')
  // An explicit billingMonth still outranks the charge date.
  assert.equal(c.getTxEffectiveMonth({ accountId: 'cc1', date: '2025-11-30', chargeDate: '2026-07-30', billingMonth: '2026-09' }), '2026-09')
  // Non-credit accounts ignore charge dates entirely.
  const b = loadCore({ accounts: [{ id: 'b1', type: 'checking' }] })
  assert.equal(b.getTxEffectiveMonth({ accountId: 'b1', date: '2026-07-15', chargeDate: '2026-08-10' }), '2026-07')
})

// ===== ANALYSIS EXCLUSION LENS =====
test('applyAnalysisExclusions drops only the expense side of an excluded category', () => {
  const c = core()
  const txs = [
    { id: 'a', accountId: 'chk', amount: -500, type: 'expense',  categoryId: 'cat_invest_out' },
    { id: 'b', accountId: 'chk', amount:  120, type: 'refund',   categoryId: 'cat_invest_out' },
    { id: 'c', accountId: 'chk', amount:  900, type: 'income',   categoryId: 'cat_invest_out' },
    { id: 'd', accountId: 'chk', amount: -300, type: 'transfer', categoryId: 'cat_invest_out' },
    { id: 'e', accountId: 'chk', amount: -200, type: 'expense',  categoryId: 'cat_food' },
  ]
  const excl = new Set(['cat_invest_out'])
  const kept = c.applyAnalysisExclusions(txs, excl).map(t => t.id)
  // Expense and refund go (both are "spending side"); income and transfer stay.
  deepEq(kept, ['c', 'd', 'e'])
})

test('applyAnalysisExclusions with an empty set is a no-op', () => {
  const c = core()
  const txs = [{ accountId: 'chk', amount: -100, type: 'expense', categoryId: 'cat_food' }]
  assert.equal(c.applyAnalysisExclusions(txs, new Set()), txs)
})

test('excluding an uncategorized expense uses the __none__ key', () => {
  const c = core()
  const NONE = c._eval('ANALYSIS_EXCL_UNCATEGORIZED')
  const txs = [
    { id: 'a', accountId: 'chk', amount: -100, type: 'expense' },
    { id: 'b', accountId: 'chk', amount: -100, type: 'expense', categoryId: 'cat_food' },
  ]
  deepEq(c.applyAnalysisExclusions(txs, new Set([NONE])).map(t => t.id), ['b'])
})

test('analysisExcludableTotals reports the breakdown scope, not the P&L scope', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: -200, type: 'expense', categoryId: 'cat_food' },
    { accountId: 'cc',  amount: -300, type: 'expense', categoryId: 'cat_food' },  // CC detail: outside P&L, inside the breakdown
    { accountId: 'sav', amount: -400, type: 'expense', categoryId: 'cat_food' },  // savings-account side: never in the breakdown
    { accountId: 'chk', amount:   50, type: 'refund',  categoryId: 'cat_food' },
  ]
  const totals = c.analysisExcludableTotals(txs)
  // Gross: the picker quotes the same bars the breakdown draws, and the refund
  // is not one of them (it lives in the refunds bucket).
  assert.equal(totals.get('cat_food'), 500)  // 200 + 300
  assert.equal(c.sumAnalysisExcluded(txs, new Set(['cat_food'])), 500)
  assert.equal(c.sumAnalysisExcluded(txs, new Set()), 0)
})

test('neutralizing savings moves expenses by exactly the hidden-savings amount', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: 10000, type: 'income',  categoryId: 'cat_salary' },
    { accountId: 'chk', amount: -3000, type: 'expense', categoryId: 'cat_food' },
    { accountId: 'chk', amount: -2000, type: 'expense', categoryId: 'cat_invest_out' },
  ]
  const hidden = c.sumHiddenSavings(txs)
  const lensed = c.applyAnalysisExclusions(txs, new Set(['cat_invest_out']))
  assert.equal(c.sumExpenses(txs) - c.sumExpenses(lensed), hidden)
  // Income is untouched, so the "true savings rate" the analysis screen shows
  // (net + hiddenSavings) is the same number through the lens as without it.
  assert.equal(net(c, lensed), net(c, txs) + hidden)
  assert.equal(c.sumHiddenSavings(lensed), 0)
})

test('the savings-lens invariant survives a refund inside the savings category', () => {
  const c = core()
  const txs = [
    { accountId: 'chk', amount: 10000, type: 'income',  categoryId: 'cat_salary' },
    { accountId: 'chk', amount: -3000, type: 'expense', categoryId: 'cat_food' },
    { accountId: 'chk', amount: -2000, type: 'expense', categoryId: 'cat_invest_out' },
    { accountId: 'chk', amount:   500, type: 'refund',  categoryId: 'cat_invest_out' },
  ]
  const hidden = c.sumHiddenSavings(txs)
  assert.equal(hidden, 1500)
  const lensed = c.applyAnalysisExclusions(txs, new Set(['cat_invest_out']))
  // Splitting refunds out of the expense side must not move the true savings
  // rate: net + hiddenSavings has to come out identical with and without lens.
  assert.equal(net(c, lensed), net(c, txs) + hidden)
  assert.equal(c.sumHiddenSavings(lensed), 0)
  assert.equal(c.sumRefunds(lensed), 0)
})

test('analysis exclusions round-trip through storage', () => {
  const c = core()
  deepEq(c.getAnalysisExcludedCats(), [])
  c.saveAnalysisExcludedCats(['cat_food', 'cat_invest_out', 'cat_food'])
  deepEq(c.getAnalysisExcludedCats(), ['cat_food', 'cat_invest_out'])  // deduped
  assert.equal(c.analysisExcludedCatSet().has('cat_food'), true)
})

test('a dangling categoryId neutralizes with "ללא קטגוריה", as the breakdown groups it', () => {
  const c = core()
  const NONE = c._eval('ANALYSIS_EXCL_UNCATEGORIZED')
  const txs = [
    { id: 'a', accountId: 'chk', amount: -700, type: 'expense', categoryId: 'cat_deleted' },
    { id: 'b', accountId: 'chk', amount: -300, type: 'expense' },
    { id: 'c', accountId: 'chk', amount: -100, type: 'expense', categoryId: 'cat_food' },
  ]
  // The picker only ever offers real categories plus "ללא קטגוריה", so the
  // deleted-category money must land in that bucket or be unreachable.
  assert.equal(c.analysisExcludableTotals(txs).get(NONE), 1000)
  deepEq(c.applyAnalysisExclusions(txs, new Set([NONE])).map(t => t.id), ['c'])
})

test('a chosen period follows the calendar; only a custom range keeps its dates', () => {
  const c = core()
  const store = p => c.localStorage.setItem('finActivePeriod', JSON.stringify(p))
  store({ key: 'this_month', label: 'החודש', start: '2020-01-01', end: '2020-01-31' })
  const now = c.periodPresets().find(p => p.key === 'this_month')
  deepEq(c.getActivePeriod(), now)
  assert.notEqual(c.getActivePeriod().start, '2020-01-01')
  store({ key: 'custom', label: 'טווח', start: '2020-01-01', end: '2020-03-31' })
  assert.equal(c.getActivePeriod().start, '2020-01-01')
})
