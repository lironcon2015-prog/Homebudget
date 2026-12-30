// From a file to rows: every sheet, every way an amount or a date is written,
// several files in one go, and AI answers that stop in the middle.
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { loadApp, deepEq } from './helpers.mjs'

// ---------- harness ----------

const vendor = f => readFileSync(new URL('../vendor/' + f, import.meta.url), 'utf8')
const XLSX = (() => {
  const box = { console, Date, Math, JSON, Uint8Array, ArrayBuffer, DataView, Buffer, setTimeout, clearTimeout, process: undefined }
  box.window = box.self = box.globalThis = box
  vm.createContext(box)
  vm.runInContext(vendor('xlsx-0.20.3.min.js'), box)
  return box.XLSX
})()

const HEAD = ['תאריך', 'שם בית עסק', 'סכום']
const CARD_TPL = { id: 'tCard', name: 'כרטיס', accountId: null, headerRowIndex: 0,
  signature: loadApp(['templates.js']).computeHeaderSignature(HEAD),
  columns: { date: { index: 0, format: 'DD/MM/YYYY' }, vendor: { index: 1 }, amount: { index: 2, mode: 'signed', flipSign: true } } }
const BANK = { id: 'b1', name: 'עו"ש', type: 'checking', identifiers: ['123456'] }
const VISA = { id: 'c1', name: 'ויזה', type: 'credit_card', billingDay: 10, identifiers: ['4417'] }
const MAX  = { id: 'c2', name: 'מקס', type: 'credit_card', billingDay: 10, identifiers: ['8821'] }

const book = (...sheets) => {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), name)
  return wb
}
const file = (name, data) => {
  const bytes = Buffer.from(data)
  return { name, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }
}
const xlsx = (name, ...sheets) => file(name, XLSX.write(book(...sheets), { type: 'array', bookType: 'xlsx' }))
const csv = (name, rows) => file(name, rows.map(r => r.join(',')).join('\n'))

function app({ accounts = [BANK, VISA, MAX], transactions = [], templates = [CARD_TPL], globals = {} } = {}) {
  const els = new Map(), toasts = [], wizard = []
  const ctx = loadApp(['app.js', 'core.js', 'txmatch.js', 'detect.js', 'autocat.js', 'source.js', 'templates.js', 'import.js'], {
    setTimeout: () => 0, window: { addEventListener: () => {} }, uiIcon: () => '', catIconHTML: () => '',
    toast: m => toasts.push(m), TextDecoder, Uint8Array, crypto: globalThis.crypto, indexedDB: undefined,
    loadXlsx: async () => XLSX, openTplWizard: (...a) => wizard.push(a),
    document: {
      addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null,
      getElementById: id => {
        if (!els.has(id)) els.set(id, { style: {}, classList: { toggle() {} }, textContent: '', innerHTML: '', value: '' })
        return els.get(id)
      },
    },
    FileReader: class { readAsArrayBuffer(f) { f.arrayBuffer().then(b => this.onload({ target: { result: b } })) } },
    ...globals,
  })
  const db = ctx._eval('DB')
  db.set('finAccounts', accounts); db.set('finTransactions', transactions); db.set('finImportTemplates', templates)
  return Object.assign(ctx, {
    toasts, wizard, el: id => ctx.document.getElementById(id),
    step: () => ['importStep1', 'importStep2', 'importStep3', 'importStep4', 'importStepError', 'importStepKnown', 'importStepAccount']
      .find(s => els.get(s)?.style.display === 'block'),
    parsed: () => ctx._eval('_parsedTx'), results: () => ctx._eval('_importResults'),
    brief: () => ctx._eval('_parsedTx').map(t => [t.date, t.amount, t.vendor]),
  })
}

// ---------- values ----------

test('amounts: the sign on either side, currency as a symbol, a code or a word', () => {
  const { parseAmountValue: p } = app()
  const cases = { '100-': -100, '1,234.56-': -1234.56, '45.5 ₪-': -45.5, '45.5- ₪': -45.5, '−80': -80, '\u200F-100': -100,
    '\u200E100-\u200F': -100, 'ILS 50': 50, '50 ILS': 50, 'ILS-50': -50, 'NIS 1,200.00-': -1200, '$12.50 USD': 12.5,
    '50 ש"ח': 50, '50 ש״ח-': -50, '50 שח': 50, '(120 ₪)': -120, '+30': 30, '30+': 30, '1.234,56-': -1234.56, '0.00': 0 }
  for (const [s, n] of Object.entries(cases)) assert.equal(p(s), n, s)
  for (const s of ['', '-', 'abc', 'תשלום', 'NIS']) assert.equal(p(s), null, s)
})

test('a date cell gives its own day, also when the library lands seconds short of midnight', () => {
  const { parseDateValue: p } = app()
  assert.equal(p(new Date(2026, 10, 5)), '2026-11-05')
  assert.equal(p(new Date(2026, 10, 4, 23, 59, 20)), '2026-11-05')
  assert.equal(p(new Date(2026, 10, 5, 18, 30)), '2026-11-05')
  assert.equal(p('\u200F05/11/2026\u200E'), '2026-11-05')
})

// ---------- sheets ----------

test('a real workbook: date cells keep their day', async () => {
  const a = app()
  const [s] = await a.extractSheetsFromFile(xlsx('x.xlsx', ['גיליון', [HEAD, [new Date(2026, 10, 5), 'סופר', 50]]]))
  assert.equal(a.parseDateValue(s.rows[1][0]), '2026-11-05')
})

test('a web page saved as .xls: day before month, one sheet per table', async () => {
  const a = app()
  const table = rows => '<table>' + rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') + '</table>'
  const html = '<html><meta charset="utf-8"><body>' +
    table([HEAD, ['05/11/2026', 'סופר', '1,250.40'], ['25/11/2026', 'דלק', '210.00']]) +
    table([HEAD, ['02/11/2026', 'AMAZON', '99.90']]) + '</body></html>'
  const read = a.readSheets(await a.extractSheetsFromFile(file('bank.xls', html)))
  deepEq(read.tables.map(t => t.transactions.map(x => [x.date, x.amount])),
    [[['2026-11-05', -1250.4], ['2026-11-25', -210]], [['2026-11-02', -99.9]]])
})

test('every sheet is read; hidden and empty ones are not', async () => {
  const a = app()
  const wb = book(['עסקאות', [HEAD, ['05/11/2026', 'סופר', 50]]], ['ריק', []], ['חו"ל', [HEAD, ['06/11/2026', 'AMAZON', 30]]],
    ['טיוטה', [HEAD, ['07/11/2026', 'ישן', 10]]])
  wb.Workbook = { Sheets: [{}, {}, {}, { Hidden: 1 }] }
  const sheets = await a.extractSheetsFromFile(file('x.xlsx', XLSX.write(wb, { type: 'array', bookType: 'xlsx' })))
  deepEq(sheets.map(s => s.name), ['עסקאות', 'חו"ל'])
  const read = a.readSheets(sheets)
  deepEq(read.tables.map(t => t.transactions.length), [1, 1])
  // One running index over the file, so a stored row can be traced back.
  deepEq(read.tables.flatMap(t => t.transactions).map(t => read.rows[t._rowIndex][1]), ['סופר', 'AMAZON'])
})

test('a sheet that repeats another one is not counted twice; two alike rows still are', () => {
  const a = app()
  const one = ['05/11/2026', 'קפה', 12], two = ['06/11/2026', 'סופר', 50], three = ['07/11/2026', 'דלק', 200]
  const read = a.readSheets([{ name: 'הכל', rows: [HEAD, one, one, two, three] }, { name: '4417', rows: [HEAD, one, one, two] }])
  deepEq([read.tables.map(t => t.name), read.copies.map(t => t.name), read.stats.parsed], [['הכל'], ['4417'], 4])
  // Two identical sheets: one of them stays.
  const twins = a.readSheets([{ name: 'א', rows: [HEAD, one, two] }, { name: 'ב', rows: [HEAD, one, two] }])
  deepEq([twins.tables.length, twins.copies.length], [1, 1])
  // A small sheet that is only partly alike is a sheet of its own.
  const apart = a.readSheets([{ name: 'א', rows: [HEAD, one, two] }, { name: 'ב', rows: [HEAD, one, three] }])
  deepEq([apart.tables.length, apart.copies.length], [2, 0])
})

test('a sheet of everything beside a sheet per card: the cards are kept', () => {
  const a = app()
  const one = ['05/11/2026', 'קפה', 12], two = ['06/11/2026', 'סופר', 50], three = ['07/11/2026', 'דלק', 200]
  const read = a.readSheets([{ name: 'הכל', rows: [HEAD, one, two, three] }, { name: '4417', rows: [HEAD, one, two] }, { name: '8821', rows: [HEAD, three] }])
  deepEq([read.tables.map(t => t.name), read.copies.map(t => t.name)], [['4417', '8821'], ['הכל']])
})

test('a sheet in an unknown layout is reported, not dropped', () => {
  const a = app()
  const read = a.readSheets([{ name: 'עסקאות', rows: [HEAD, ['05/11/2026', 'סופר', 50]] },
    { name: 'חו"ל', rows: [['מתי', 'איפה', 'כמה'], ['06/11/2026', 'AMAZON', '$30.00']] }, { name: 'הסבר', rows: [['מקרא'], ['טקסט בלבד']] }])
  deepEq(read.unread.map(s => [s.name, s.count]), [['חו"ל', 1]])
})

// ---------- files ----------

test('several files: each goes to its own account and ends in a line of result', async () => {
  const a = app()
  const nov = [HEAD, ['05/11/2026', 'סופר', 50], ['06/11/2026', 'דלק', 200]]
  await a.importFiles([csv('כרטיס 4417.csv', nov), csv('כרטיס 8821.csv', [HEAD, ['07/11/2026', 'קפה', 14]]), file('תמונה.png', 'x')])
  deepEq([a.step(), a._eval('_importAccountId'), a.brief().length], ['importStep3', 'c1', 2])
  await a.saveImport()
  deepEq([a.step(), a._eval('_importAccountId')], ['importStep3', 'c2'])
  await a.saveImport()
  assert.equal(a.step(), 'importStep4')
  deepEq(a.getTransactions().map(t => [t.accountId, t.amount]), [['c1', -50], ['c1', -200], ['c2', -14]])
  deepEq(a.results().map(r => [r.name, r.kind]), [['תמונה.png', 'error'], ['כרטיס 4417.csv', 'ok'], ['כרטיס 8821.csv', 'ok']])

  // The same files again, with a new one: only the new one asks for anything.
  await a.importFiles([csv('כרטיס 4417.csv', nov), csv('כרטיס 4417 ב.csv', [HEAD, ['08/11/2026', 'ספרים', 80]])])
  deepEq([a.step(), a.brief()], ['importStep3', [['2026-11-08', -80, 'ספרים']]])
  await a.saveImport()
  deepEq(a.results().map(r => r.kind), ['skip', 'ok'])
  assert.match(a.results()[0].text, /כבר יובא/)
})

test('a file with nothing new in a batch closes by itself', async () => {
  const a = app()
  const rows = [HEAD, ['05/11/2026', 'סופר', 50]]
  await a.importFiles([csv('כרטיס 4417.csv', rows)]); await a.saveImport()
  await a.importFiles([csv('כרטיס 4417 שוב.csv', [...rows, ['', '', '']]), csv('כרטיס 8821.csv', [HEAD, ['07/11/2026', 'קפה', 14]])])
  deepEq([a.step(), a._eval('_importAccountId')], ['importStep3', 'c2'])
  assert.equal(a.results()[0].text, 'אין עסקאות חדשות · אחת כבר הייתה במערכת')
})

test('a file that fails does not take the rest with it', async () => {
  const a = app()
  await a.importFiles([csv('ריק.csv', []), csv('כרטיס 8821.csv', [HEAD, ['07/11/2026', 'קפה', 14]])])
  assert.equal(a.step(), 'importStepError')
  await a.skipImportFile()
  deepEq([a.step(), a._eval('_importAccountId')], ['importStep3', 'c2'])
})

test('the same file imported again: old and new rows point at one document', async () => {
  const a = app()
  const f = csv('כרטיס 4417.csv', [HEAD, ['05/11/2026', 'סופר', 50], ['06/11/2026', 'דלק', 200]])
  await a.importFiles([f])
  a.parsed()[1]._keep = false
  await a.saveImport()
  assert.equal(a.results()[0].text, 'נשמרה עסקה אחת · אחת לא סומנה ולא נשמרה')
  await a.importFiles([f])
  assert.equal(a.step(), 'importStepKnown')
  await a.reopenImportFile()
  deepEq(a.parsed().map(t => t._state), ['matched', 'fresh'])
  await a.saveImport()
  const [doc] = a.getSourceDocs()
  deepEq([a.getSourceDocs().length, a.getTransactions().map(t => t.srcDoc === doc.id)], [1, [true, true]])
})

test('a full storage is reported and the rows stay on the screen', async () => {
  const a = app()
  await a.importFiles([csv('כרטיס 4417.csv', [HEAD, ['05/11/2026', 'סופר', 50]])])
  a.localStorage.setItem = () => { throw new Error('QuotaExceededError') }
  await a.saveImport()
  assert.equal(a.step(), 'importStep3')
  assert.match(a.el('importSaveError').textContent, /לא נשמרה אף עסקה/)
  deepEq([a.parsed().length, a.getTransactions().length, a.results().length], [1, 0, 0])
})

test('a workbook with a sheet per card is split between the cards', async () => {
  const a = app()
  const wb = xlsx('כרטיסים.xlsx',
    ['ויזה 4417', [['כרטיס 4417'], HEAD, ['05/11/2026', 'סופר', 50]]],
    ['חו"ל', [HEAD, ['06/11/2026', 'AMAZON', 30]]],
    ['8821', [HEAD, ['07/11/2026', 'קפה', 14]]])
  await a.importFiles([wb])
  deepEq([a._eval('_importAccountId'), a.brief().map(r => r[2])], ['c1', ['סופר', 'AMAZON']])
  await a.saveImport()
  deepEq([a._eval('_importAccountId'), a.brief().map(r => r[2])], ['c2', ['קפה']])
  await a.saveImport()
  deepEq(a.getSourceDocs().map(d => d.accountId), ['c1', 'c2'])
})

test('an unknown layout opens the mapping, and the file is read again after it', async () => {
  const a = app({ templates: [] })
  await a.importFiles([csv('כרטיס 4417.csv', [HEAD, ['05/11/2026', 'סופר', 50]])])
  assert.equal(a.wizard.length, 1)
  a._eval('DB').set('finImportTemplates', [CARD_TPL])
  await a.wizard[0][2].onSave(CARD_TPL, true)
  deepEq([a.step(), a.brief()], ['importStep3', [['2026-11-05', -50, 'סופר']]])
  // "Always the same account" is kept on the template once the account is known.
  assert.equal(a.getTemplates()[0].accountId, 'c1')
})

test('another account for the open file: compared again, nothing saved', async () => {
  const a = app({ transactions: [{ id: 'x', accountId: 'c2', date: '2026-11-05', amount: -50, vendor: 'סופר', type: 'expense', billingMonth: '2026-11' }] })
  await a.importFiles([csv('כרטיס 4417.csv', [HEAD, ['05/11/2026', 'סופר', 50]])])
  deepEq(a.parsed().map(t => t._state), ['fresh'])
  a.setImportAccount('c2')
  deepEq([a.parsed().map(t => t._state), a.getTransactions().length], [['matched'], 1])
})

// ---------- how up to date ----------

test('account status: how far the data reaches, and which bills are missing', () => {
  const a = app()
  const bill = m => ({ accountId: 'c1', date: m + '-03', billingMonth: m, amount: -1, importedAt: 5 })
  const status = (acc, txs, docs, today) => a.accountImportStatus(acc, txs, docs, today)
  deepEq(status(VISA, [bill('2026-09'), bill('2026-11')], [], '2026-12-24'), { lastImport: 5, until: '2026-11', missing: ['2026-10', '2026-12'] })
  // Before the charge day this month's bill does not exist yet.
  deepEq(status(VISA, [bill('2026-10'), bill('2026-11')], [], '2026-12-09').missing, [])
  // Months before the first import are not missing.
  deepEq(status(VISA, [bill('2026-12')], [], '2026-12-24').missing, [])
  deepEq(status(BANK, [{ accountId: 'b1', date: '2026-12-01' }, { accountId: 'b1', date: '2027-01-05' }], [{ accountId: 'b1', importedAt: 9 }], '2026-12-24'),
    { lastImport: 9, until: '2026-12-01', missing: [] })
  deepEq(status(BANK, [], [], '2026-12-24'), { lastImport: 0, until: '', missing: [] })
})

// ---------- long answers ----------

const row = i => ({ date: '2026-11-05', amount: -i, vendor: 'עסק {' + i + '}' })
const answer = (text, finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts: [{ text }] } }] })
const ai = (...answers) => {
  const asked = []
  const a = app()
  a.callGemini = async (_, body) => { asked.push(body); const r = answers.shift(); if (r instanceof Error) throw r; return r }
  a.asked = asked
  return a
}

test('a cut answer keeps its complete rows and asks for the rest', async () => {
  const head = '```json\n{"billingMonth":"2026-11","cardLast4":"4417","transactions":['
  const cut = head + [1, 2, 3].map(i => JSON.stringify(row(i))).join(',') + ',{"date":"2026-11-0'
  const a = ai(answer(cut, 'MAX_TOKENS'), answer(JSON.stringify({ transactions: [row(3), row(4)] }) + '\n```'))
  const got = await a.readStatementWithAi('k', [{ text: 'p' }])
  deepEq(got, { rows: [1, 2, 3, 4].map(row), meta: { billingMonth: '2026-11', cardLast4: '4417' }, whole: true, parts: 2 })
  assert.match(a.asked[1].contents[0].parts.at(-1).text, /3 עסקאות/)
})

test('an answer that never ends, or stops with an error, is marked as partial', async () => {
  const cut = i => answer('{"transactions":[' + JSON.stringify(row(i)) + ',{"da', 'MAX_TOKENS')
  const never = ai(cut(1), cut(2), cut(3), cut(4), cut(5), cut(6))
  const got = await never.readStatementWithAi('k', [])
  deepEq([got.rows.length, got.whole, got.parts], [5, false, 5])
  const failed = await ai(cut(1), new Error('503')).readStatementWithAi('k', [])
  deepEq([failed.rows.length, failed.whole], [1, false])
  // Nothing new in a part: no point in asking again.
  const stuck = await ai(cut(1), cut(1), cut(1)).readStatementWithAi('k', [])
  deepEq([stuck.rows.length, stuck.parts], [1, 2])
})

test('an unreadable or empty answer is an error, not an empty statement', async () => {
  await assert.rejects(ai(answer('לא הצלחתי')).readStatementWithAi('k', []), /לא הכילה עסקאות/)
  await assert.rejects(ai(answer('')).readStatementWithAi('k', []), /תשובה ריקה/)
  await assert.rejects(ai(answer('{"transactions":[{"da')).readStatementWithAi('k', []), /נקטעה/)
  deepEq((await ai(answer('[' + JSON.stringify(row(1)) + ']')).readStatementWithAi('k', [])).rows, [row(1)])
})

// ---------- dates stored by the version that misread them ----------

// What the old library made of a cell: 40 seconds short of midnight, or month first.
const early = (y, m, d) => new Date(y, m - 1, d - 1, 23, 59, 20)
const flipped = (y, m, d) => new Date(y, d - 1, m)
const stored = (doc, srcRow, date, o = {}) => ({ id: doc + srcRow, srcDoc: doc, srcRow, accountId: 'b1', date, amount: -1, vendor: 'x', type: 'expense', billingMonth: date.slice(0, 7), ...o })

function repairApp(docs, rowsOf, transactions) {
  const a = app({ transactions })
  a._eval('DB').set('finSourceDocs', docs)
  a.getSourceRows = async id => rowsOf[id] || null
  a.renderDashboard = () => {}
  return a
}
const dates = a => a.getTransactions().map(t => [t.id, t.date, t.billingMonth])

test('repair: rows of an .xlsx move forward the day they lost, once', async () => {
  const rows = [HEAD, [early(2026, 11, 5), 'סופר', 50], [early(2026, 12, 1), 'דלק', 20], [early(2026, 12, 2), 'קפה', 9]]
  const a = repairApp([{ id: 'd', filename: 'a.xlsx', accountId: 'b1', billingMonths: ['2026-11'] }], { d: rows }, [
    stored('d', 1, '2026-11-04'), stored('d', 2, '2026-11-30'),
    stored('d', 3, '2026-12-05'),                       // corrected by hand: not the cell's date any more
    { id: 'manual', accountId: 'b1', date: '2026-11-04', amount: -5, vendor: 'y', type: 'expense' },
  ])
  assert.equal(await a.repairExcelDates(), 2)
  deepEq(dates(a), [['d1', '2026-11-05', '2026-11'], ['d2', '2026-12-01', '2026-12'], ['d3', '2026-12-05', '2026-12'], ['manual', '2026-11-04', undefined]])
  assert.equal(await a.repairExcelDates(), 0)
  // An older copy of the data comes back from the cloud: repaired again.
  a._eval('DB').set('finTransactions', [stored('d', 1, '2026-11-04')])
  assert.equal(await a.repairExcelDates(), 1)
})

test('repair: day and month change places only when the column proves it', async () => {
  const html = [HEAD, [flipped(2026, 11, 5), 'סופר', 50], ['25/11/2026', 'דלק', 20]]
  const real = [HEAD, ['25/11/2026', '', ''], [new Date(2026, 4, 11), 'סופר', 50], [new Date(2026, 4, 25), 'דלק', 20]]
  const a = repairApp([{ id: 'h', filename: 'h.xls' }, { id: 'r', filename: 'r.xls' }], { h: html, r: real },
    [stored('h', 1, '2026-05-11'), stored('h', 2, '2026-11-25'), stored('r', 2, '2026-05-11'), stored('r', 3, '2026-05-25')])
  await a.repairExcelDates()
  deepEq(dates(a).map(r => r.slice(1)), [['2026-11-05', '2026-11'], ['2026-11-25', '2026-11'], ['2026-05-11', '2026-05'], ['2026-05-25', '2026-05']])
})

test('repair: a card row changes bills only when the bill came from its date', async () => {
  const rows = [HEAD, [early(2026, 11, 10), 'סופר', 1], [early(2026, 11, 10), 'דלק', 1], [early(2026, 12, 1), 'AMAZON', 1]]
  const card = (doc, i, date, bm, o) => stored(doc, i, date, { accountId: 'c1', billingMonth: bm, ...o })
  const a = repairApp([{ id: 'one', filename: '1', billingMonths: ['2026-11'] }, { id: 'wide', filename: '2', billingMonths: ['2026-11', '2026-12'] }],
    { one: rows, wide: rows }, [
      card('one', 1, '2026-11-09', '2026-11'),                                  // the statement said November
      card('wide', 1, '2026-11-09', '2026-11'),                                 // derived: the 10th is the next bill
      card('wide', 3, '2026-11-30', '2026-11', { immediateCharge: true }),      // billed when it happened
    ])
  await a.repairExcelDates()
  deepEq(dates(a), [['one1', '2026-11-10', '2026-11'], ['wide1', '2026-11-10', '2026-12'], ['wide3', '2026-12-01', '2026-12']])
})
