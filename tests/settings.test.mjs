// The settings screen: the comparison with the bank, the log of imported files,
// and the names the whole app goes by.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadApp, deepEq } from './helpers.mjs'

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')

function app(seed = {}, today = '2026-12-24') {
  class Clock extends Date { constructor(...a) { a.length ? super(...a) : super(`${today}T10:00:00`) } }
  const toasts = []
  const ctx = loadApp(['app.js', 'core.js', 'budget.js', 'property.js', 'templates.js', 'source.js', 'ui.js', 'settings.js', 'analysis.js', 'chat.js'], {
    Date: Clock, window: { addEventListener: () => {} }, setTimeout: () => 0, uiIcon: () => '', catIconHTML: () => '',
    UK_rerenderActiveScreen: () => {},
  })
  ctx._eval('renderSettings = () => {}; renderImportBatches = () => {}; renderReconcileTable = () => {}; confirmDialog = async () => true')
  ctx.toast = (msg, o) => toasts.push({ msg, ...o })
  const db = ctx._eval('DB')
  for (const [k, v] of Object.entries({ finAccounts: [{ id: 'a', name: 'עו"ש', type: 'checking', openingBalance: 1000 }], ...seed })) db.set(k, v)
  return Object.assign(ctx, { db, toasts })
}

test('the balance is compared month by month, from the first transaction', () => {
  const c = app({
    finTransactions: [{ id: 1, accountId: 'a', date: '2026-10-05', amount: -100, type: 'expense' }, { id: 2, accountId: 'a', date: '2026-12-01', amount: 50.1, type: 'income' }],
    finReconciliation: { a: { '2026-10': 900, '2026-11': 870 } },
  })
  deepEq(c.reconcileRows('a').map(r => [r.month, r.bank, r.gap]), [['2026-10', 900, 0], ['2026-11', 870, -30], ['2026-12', null, null]])
  deepEq(c.reconcileRows('b'), [])
})

test('an adjustment closes the gap, and never carries a date that has not come', async () => {
  const c = app({
    finTransactions: [{ id: 1, accountId: 'a', date: '2026-11-05', amount: -100, type: 'expense' }],
    finReconciliation: { a: { '2026-11': 950, '2026-12': 980 } },
  })
  await c.performBalanceAdjustment('a', '2026-11')
  await c.performBalanceAdjustment('a', '2026-12')
  const rows = c.db.get('finTransactions').slice(1)
  deepEq(rows.map(t => [t.date, t.amount, t.type]), [['2026-11-30', 50, 'transfer'], ['2026-12-24', 30, 'transfer']])
  deepEq(c.reconcileRows('a').map(r => r.gap), [0, 0])
})

test('a file whose transactions were deleted can be imported again; undo brings both back', async () => {
  const row = (id, doc, batch) => ({ id, accountId: 'a', date: '2026-12-0' + id, amount: -1, type: 'expense', srcDoc: doc, importBatch: batch, sourceFile: doc + '.xlsx', importedAt: id })
  const c = app({
    finTransactions: [row(1, 'd1', 'b1'), row(2, 'd1', 'b1'), row(3, 'd2', 'b2'), row(4, 'd2', 'b3'), { id: 5, accountId: 'a', date: '2026-12-05', amount: -1, type: 'expense' }],
    finSourceDocs: [{ id: 'd1', contentHash: 'h1' }, { id: 'd2', contentHash: 'h2' }],
  })
  c._eval('_batches = _listBatches()')
  deepEq(c._eval('_batches').map(b => [b.file, b.count]), [['d2.xlsx', 1], ['d2.xlsx', 1], ['d1.xlsx', 2], ['עסקאות שנוספו ידנית', 1]])
  await c.deleteImportBatch(0)   // the same document was imported twice: its other rows are still here
  deepEq(c.getSourceDocs().map(d => d.id), ['d1', 'd2'])
  await c.deleteImportBatch(2)
  deepEq([c.db.get('finTransactions').map(t => t.id), c.getSourceDocs().map(d => d.id)], [[3, 5], ['d2']])
  c.toasts.at(-1).action.onClick()
  deepEq([c.db.get('finTransactions').length, c.getSourceDocs().length], [4, 2])
})

test('every screen has one name, in the menus and in its title', () => {
  const names = app()._eval('SCREEN_NAMES')
  const seen = new Set()
  for (const [, screen, inner] of html.matchAll(/<a class="(?:nav-link|bnav-item)[^>]*data-screen="(\w+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const text = inner.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim()
    assert.equal(text, names[screen], `the menu entry of ${screen}`)
    seen.add(screen)
  }
  deepEq([...seen].sort(), Object.keys(names).sort())
  for (const [, screen, title] of html.matchAll(/id="screen-(\w+)"[\s\S]*?<h1 class="page-title">([^<]+)<\/h1>/g)) assert.equal(title, names[screen])
})

test('every entry of the settings menu has its panel', () => {
  const menu = app()._eval('SETTINGS_MENU.flatMap(g => g[1].map(t => t[0]))')
  const panels = [...html.matchAll(/class="settings-panel" id="tab-(\w+)"/g)].map(m => m[1])
  deepEq([...menu].sort(), panels.sort())
})

test('an answer in the chat keeps its shape and carries no markup of its own', () => {
  const c = app()
  assert.equal(c.chatHTML('**סה"כ**\n- אוכל <b>\n- דלק\n\nסוף'), '<p><strong>סה&quot;כ</strong></p><ul><li>אוכל &lt;b&gt;</li><li>דלק</li></ul><p>סוף</p>')
  assert.equal(c.chatHTML('| א | ב |\n|---|---|\n| 1 | 2 |'), '<table><tr><th>א</th><th>ב</th></tr><tr><td>1</td><td>2</td></tr></table>')
})
