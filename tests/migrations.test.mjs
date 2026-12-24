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
