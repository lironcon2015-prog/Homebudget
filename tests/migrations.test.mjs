// One-time repairs of data that earlier versions stored wrong (app.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

// The real app.js + core.js over an in-memory localStorage.
function app(data = {}) {
  const ctx = loadApp(['app.js', 'core.js', 'autocat.js', 'detect.js'], {
    setTimeout: () => 0, clearTimeout: () => {},
    window: { addEventListener: () => {} },
    document: { addEventListener: () => {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    uiIcon: () => '', toast: () => {},
  })
  Object.entries(data).forEach(([k, v]) => ctx.localStorage.setItem(k, JSON.stringify(v)))
  ctx.stored = k => JSON.parse(ctx.localStorage.getItem(k))
  return ctx
}

const bit = (id, recipient, description, extra = {}) => ({
  id, accountId: 'chk', date: '2026-05-01', amount: -100, type: 'expense',
  vendor: 'ביט ' + recipient, detectedProvider: 'ביט', detectedRecipient: recipient, description, ...extra,
})

test('damaged bit names are read again from the original text', () => {
  const a = app({ finTransactions: [
    bit('1', 'מיכ כהן', 'העברה בביט אל מיכאל כהן', { notes: 'נמען: מיכ כהן · מתנה' }),
    bit('2', 'משה ון', 'ביט משה ביטון', { vendor: 'משה מהעבודה' }),
    bit('3', 'דנה כהן', 'ביט דנה כהן'),
    bit('4', 'מיכ לוי', ''),
    // Not a remainder of what the text says now: someone else's data, leave it.
    bit('5', 'יוסי', 'העברה לחשבון אחר'),
  ] })
  a.migrateBitNames_v1()
  const [t1, t2, t3, t4, t5] = a.getTransactions()
  deepEq([t1.vendor, t1.detectedRecipient, t1.notes], ['ביט מיכאל כהן', 'מיכאל כהן', 'נמען: מיכאל כהן · מתנה'])
  deepEq([t2.vendor, t2.detectedRecipient], ['משה מהעבודה', 'משה ביטון'])   // the user's own name stays
  assert.equal(t3.vendor, 'ביט דנה כהן')
  assert.equal(t4.vendor, 'ביט מיכ לוי')
  assert.equal(t5.vendor, 'ביט יוסי')
})

test('a repaired name keeps everything the user attached to the damaged one', () => {
  const old = 'ביט מיכ כהן'
  const a = app({
    finTransactions: [bit('1', 'מיכ כהן', 'העברה בביט אל מיכאל כהן')],
    finCategoryRules: [{ id: 'r1', pattern: old, categoryId: 'cat_rent' }],
    finRecurringHidden: [old, 'mflag:' + old],
    finRecurringAmountOverride: { [old]: { mode: 'manual', amount: 90 } },
    finManualRecurringGroups: [{ id: 'g', vendorKeys: [old] }],
    finHiddenTopVendors: [old],
  })
  a.migrateBitNames_v1()
  const now = 'ביט מיכאל כהן'
  assert.equal(a.matchVendorToCategory(now, ''), 'cat_rent')
  deepEq(a.stored('finRecurringHidden'), [old, 'mflag:' + old, now, 'mflag:' + now])
  assert.equal(a.stored('finRecurringAmountOverride')[now].amount, 90)
  deepEq(a.stored('finManualRecurringGroups')[0].vendorKeys, [old, now])
  deepEq(a.stored('finHiddenTopVendors'), [old, now])
})

test('a united vendor stays united after the repair', () => {
  const a = app({
    finTransactions: [bit('1', 'מיכ כהן', 'העברה בביט אל מיכאל כהן')],
    finVendorAliases: [{ id: 'a1', patterns: ['מיכ כהן'], displayName: 'שכר דירה' }],
    finRecurringHidden: ['שכר דירה'],
  })
  a.migrateBitNames_v1()
  assert.equal(a.resolveVendor(a.getTransactions()[0].vendor), 'שכר דירה')
  deepEq(a.stored('finRecurringHidden'), ['שכר דירה'])   // same display name, same key
})

test('a person mistaken for a card brand is unlinked; real and manual links stay', () => {
  const row = (id, vendor, extra = {}) => ({ id, accountId: 'chk', date: '2026-05-10', amount: -500, type: 'expense', vendor, ccPaymentForAccountId: 'cal', ...extra })
  const a = app({
    finAccounts: [{ id: 'chk', name: 'בנק', type: 'checking' }, { id: 'cal', name: 'ויזה כאל', type: 'credit_card', identifiers: ['7519'] }],
    finTransactions: [row('p', 'העברה למיכאל כהן'), row('m', 'מיכאל', { ccLinkManual: true }), row('c', 'כאל חיוב חודשי'), row('n', 'חיוב 7519'), row('u', 'תשלום כלשהו')],
  })
  a.migrateFalseCardLinks_v1()
  deepEq(a.getTransactions().map(t => [t.id, t.ccPaymentForAccountId || null]),
    [['p', null], ['m', 'cal'], ['c', 'cal'], ['n', 'cal'], ['u', 'cal']])
})

test('transactions that share an id get one each, and the first keeps it', () => {
  const a = app({ finTransactions: [{ id: 'x', amount: 1 }, { id: 'y', amount: 2 }, { id: 'x', amount: 3 }, { amount: 4 }] })
  a.migrateDuplicateIds_v1()
  const ids = a.getTransactions().map(t => t.id)
  deepEq(ids.slice(0, 2), ['x', 'y'])
  assert.equal(new Set(ids).size, 4)
  assert.ok(ids.every(Boolean))
})

test('an import of thousands of rows never repeats an id', () => {
  const a = app()
  const ids = Array.from({ length: 20000 }, () => a.genId())
  assert.equal(new Set(ids).size, ids.length)
})

test('old balance adjustments stop counting as income or expense', () => {
  const a = app({
    finAccounts: [{ id: 'chk', type: 'checking', openingBalance: 0 }],
    finTransactions: [
      { id: '1', accountId: 'chk', date: '2026-05-31', amount: -120, type: 'expense', balanceAdjustment: true, categoryId: 'cat_food', categorySource: 'ai',
        notes: 'התאמת יתרה אוטומטית · <span class="cur">₪120.00</span> · 05/2026' },
      { id: '2', accountId: 'chk', date: '2026-05-31', amount: -50, type: 'expense', balanceAdjustment: true, categoryId: 'cat_food', categorySource: 'manual' },
      { id: '3', accountId: 'chk', date: '2026-05-31', amount: -30, type: 'expense' },
    ],
  })
  a.migrateBalanceAdjustments_v1()
  const txs = a.getTransactions()
  deepEq(txs.map(t => t.type), ['transfer', 'expense', 'expense'])
  assert.equal(txs[0].notes, 'התאמת יתרה אוטומטית · ₪120.00 · 05/2026')
  assert.equal(a.txTypeLabel(txs[0]), 'התאמת יתרה')
  assert.equal(a.txTypeLabel(txs[2]), 'הוצאה')
  assert.equal(a.sumExpenses(txs), 80)
  assert.equal(a.getAccountBalance('chk'), -200)       // the balance still moves
})

test('retired AI models leave a saved list, the user\'s own ones stay first', () => {
  const list = saved => {
    const a = app()
    if (saved) a.localStorage.setItem('geminiModels', JSON.stringify(saved))
    a.migrateGeminiModels_v1()
    a.migrateGeminiModels_v2()
    return a.getGeminiModels()
  }
  const now = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
  deepEq(list(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite']), now)
  deepEq(list(null), now)
  deepEq(list(['gemini-2.5-flash', 'gemini-2.5-flash-lite']), now)
  deepEq(list(['my-model', 'gemini-2.5-flash', 'gemini-3.6-flash']), ['my-model', ...now])
})

test('a new version keeps a copy from before it changed anything, once', () => {
  const a = app({ finTransactions: [bit('1', 'מיכ כהן', 'העברה בביט אל מיכאל כהן')], finAccounts: [{ id: 'chk', type: 'checking' }] })
  const copies = []
  a.writeLocalSnapshot = (reason, data) => copies.push([reason, data.transactions[0].vendor, data])
  a._copyBeforeMigrations()
  a.migrateBitNames_v1()
  assert.equal(a.stored('finTransactions')[0].vendor, 'ביט מיכאל כהן')
  deepEq(copies.map(c => c.slice(0, 2)), [['pre-update', 'ביט מיכ כהן']])
  assert.equal(copies[0][2].transactions[0].vendor, 'ביט מיכ כהן', 'the copy is not the object the repair changed')
  a._eval('MIGRATIONS').forEach(([key]) => a.localStorage.setItem(key, '1'))
  a._copyBeforeMigrations()
  assert.equal(copies.length, 1)
})
