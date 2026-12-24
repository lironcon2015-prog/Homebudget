// Deleting a category or an account, and taking it back.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const CATS = [
  { id: 'trip', name: 'טיולים', type: 'expense' }, { id: 'fun', name: 'פנאי', type: 'expense', system: true },
  { id: 'pay', name: 'שכר', type: 'income' },
]
function app(seed = {}) {
  const toasts = []
  const ctx = loadApp(['app.js', 'core.js', 'budget.js', 'property.js', 'templates.js', 'source.js', 'settings.js'], {
    window: { addEventListener: () => {} }, setTimeout: () => 0, uiIcon: () => '', catIconHTML: () => '',
    toast: (msg, o) => toasts.push({ msg, ...o }), confirmDialog: async () => true, UK_rerenderActiveScreen: () => {},
  })
  const db = ctx._eval('DB')
  const all = { finCategories: CATS, finAccounts: [{ id: 'a', name: 'עו"ש', type: 'checking' }, { id: 'b', name: 'ויזה', type: 'credit_card' }], ...seed }
  for (const [k, v] of Object.entries(all)) db.set(k, v)
  ctx._eval('renderSettings = () => {}; renderImportBatches = () => {}')
  return Object.assign(ctx, { db, toasts })
}
const full = () => app({
  finTransactions: [{ id: 1, categoryId: 'trip', categorySource: 'rule', amount: -5 }, { id: 2, categoryId: 'fun', amount: -7 }],
  finBudgets: [{ id: 1, categoryId: 'trip', monthKey: '2026-12', amount: 300, type: 'expense' }, { id: 2, categoryId: 'fun', monthKey: '2026-12', amount: 200, type: 'expense' },
    { id: 3, categoryId: 'trip', monthKey: '2026-11', amount: 100, type: 'expense' }],
  finCategoryRules: [{ id: 1, pattern: 'אל על', categoryId: 'trip' }, { id: 2, pattern: 'יס', categoryId: 'fun' }],
  finProperty: { mortgageCategoryId: 'trip', extraCategoryIds: ['fun', 'trip'] },
  finAnalysisExcludedCats: ['trip', '__none__'],
})

test('a deleted category leaves nothing behind that points at it', () => {
  const ctx = full()
  ctx._deleteCategoryAndScrub('trip')
  const { db } = ctx
  deepEq(db.get('finTransactions').map(t => [t.categoryId, t.categorySource ?? null]), [['', null], ['fun', null]])
  deepEq(db.get('finBudgets').map(b => b.categoryId), ['fun'])
  deepEq(db.get('finCategoryRules').map(r => r.categoryId), ['fun'])
  deepEq(db.get('finProperty'), { mortgageCategoryId: '', extraCategoryIds: ['fun'] })
  deepEq(db.get('finAnalysisExcludedCats'), ['__none__'])
})

test('with a destination everything moves there and the budgets add up', () => {
  const ctx = full()
  ctx._deleteCategoryAndScrub('trip', 'fun')
  const { db } = ctx
  deepEq(db.get('finTransactions').map(t => t.categoryId), ['fun', 'fun'])
  deepEq(db.get('finBudgets').map(b => [b.categoryId, b.monthKey, b.amount]), [['fun', '2026-12', 500], ['fun', '2026-11', 100]])
  deepEq(db.get('finCategoryRules').map(r => r.categoryId), ['fun', 'fun'])
  assert.equal(db.get('finProperty').mortgageCategoryId, 'fun')
})

test('what the question says before the deletion', () => {
  const ctx = full()
  assert.equal(ctx._joinHebrew(ctx._categoryUsage('trip')), 'עסקה אחת, תקציב ל-2 חודשים וכלל סיווג אחד')
  assert.equal(ctx._joinHebrew(['עסקה אחת', '2 כללי סיווג']), 'עסקה אחת ו-2 כללי סיווג')
  deepEq(ctx._categoryUsage('pay'), [])
})

test('categories deleted in the past are cleaned up once', () => {
  const ctx = app({
    finTransactions: [{ id: 1, categoryId: 'ghost' }, { id: 2, categoryId: 'fun' }],
    finBudgets: [{ categoryId: 'ghost', monthKey: '2026-12', amount: 5 }, { categoryId: '__unforeseen__', monthKey: '2026-12', amount: 9 }, { categoryId: 'fun', monthKey: '2026-12', amount: 1 }],
    finCategoryRules: [{ id: 1, pattern: 'x', categoryId: 'ghost' }],
  })
  const virtual = ctx._eval('UNFORESEEN_ID')
  ctx.db.set('finBudgets', ctx.db.get('finBudgets').map(b => b.categoryId === '__unforeseen__' ? { ...b, categoryId: virtual } : b))
  ctx.migrateDeletedCategoryRefs_v1()
  deepEq(ctx.db.get('finTransactions').map(t => t.categoryId), ['', 'fun'])
  deepEq(ctx.db.get('finBudgets').map(b => b.categoryId), [virtual, 'fun'])
  deepEq(ctx.db.get('finCategoryRules'), [])
})

test('a budget of a missing category cannot break the budget screen', () => {
  const ctx = app({ finBudgets: [{ categoryId: 'ghost', monthKey: '2026-12', amount: 5, type: 'expense' }] })
  assert.ok(ctx.computeBudgetStatus('2026-12').every(r => r.cat && r.cat.name))
})

test('deleting an account can be taken back, links included', async () => {
  const ctx = app({
    finTransactions: [{ id: 1, accountId: 'b', amount: -5 }, { id: 2, accountId: 'a', amount: -5, ccPaymentForAccountId: 'b' }],
    finImportTemplates: [{ id: 't', accountId: 'b' }], finSourceDocs: [{ id: 'd', accountId: 'b' }], finReconciliation: { b: { '2026-12': 1 }, a: {} },
  })
  const before = JSON.stringify([...ctx.localStorage._store].filter(([k]) => /^fin/.test(k)).sort())
  await ctx.deleteAccount('b')
  deepEq(ctx.db.get('finTransactions'), [{ id: 2, accountId: 'a', amount: -5 }])
  deepEq(ctx.db.get('finImportTemplates'), [{ id: 't', accountId: null }])
  deepEq(ctx.db.get('finSourceDocs'), [])
  deepEq(ctx.db.getObj('finReconciliation'), { a: {} })
  ctx.toasts[0].action.onClick()
  assert.equal(JSON.stringify([...ctx.localStorage._store].filter(([k]) => /^fin/.test(k)).sort()), before)
})

test('undo refuses when the data was changed again since', () => {
  const ctx = app({ finTransactions: [{ id: 1 }, { id: 2 }] })
  const undoFirst = ctx.undoable(['finTransactions'], () => ctx.db.set('finTransactions', [{ id: 2 }]))
  const undoSecond = ctx.undoable(['finTransactions'], () => ctx.db.set('finTransactions', []))
  undoFirst()
  deepEq(ctx.db.get('finTransactions'), [])
  assert.match(ctx.toasts[0].msg, /אי אפשר לבטל/)
  undoSecond(); undoFirst()                       // in the right order both go back
  deepEq(ctx.db.get('finTransactions'), [{ id: 1 }, { id: 2 }])
})
