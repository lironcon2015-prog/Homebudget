// ===== IMPORT =====
// An import is a RECONCILIATION, not an append. A statement is an authoritative
// claim about the contents of one billing cycle, so the question this screen
// answers is "how does this file differ from what I already have?" — with an
// account of every row on both sides, including the rows the file omits. That
// last bucket is the safety net: when matching fails, the row that should have
// matched appears there instead of vanishing, so a miss is visible.
//
// Deliberately NOT done here any more:
//   * guessing one billing cycle for the whole file from its latest date
//   * overwriting `date` so installments sort into that guessed cycle
// Both made the same source row parse to different values depending on what
// else happened to be in the file, which is what broke duplicate detection.
// The cycle now comes from the statement itself and lives in `billingMonth`.

let _parsedTx = []
let _importFileName = ''
let _importAccountId = ''
let _importDoc = null          // what is known about the open file: hash, period, sheets, how it was read
let _importScopeMonths = []
let _importOrphans = []
let _importTxRev = 0           // revision of the transactions the review was compared with
let _lastParseStats = null
let _lastTemplateName = ''

// ---------- files ----------
// Any number of files at once. They are opened one after the other, each with an
// account of its own, and every one ends in a line of result — a file never
// drops out without a word.
let _importQueue = []          // { file, chosen, sheets?, part?, again? } waiting to be opened
let _importCurrent = null      // the one being read or reviewed
let _importTotal = 0
let _importResults = []        // { name, account?, text, kind: 'ok' | 'skip' | 'error', item? }
let _importRun = 0             // changes with every file, so an answer that arrives late is dropped

const _IMPORT_TYPES = /\.(pdf|xlsx?|csv|txt)$/i

function initImport() {
  // Coming back to an import that was left in the middle finds it as it was. If
  // the data changed meanwhile, the comparison is made again.
  if (_importCurrent) {
    if (_importPendingParsed) _showAccountPrompt(_importPendingParsed.parsed, _importPendingParsed.scope)
    else if (_parsedTx.length && _importTxRev !== DB.rev('finTransactions')) _reconcileAgain()
    return
  }
  resetImport()
}

function resetImport() {
  _importQueue = []; _importResults = []; _importTotal = 0
  _clearImportFile()
  _renderImportAccountPicker()
  _renderImportStatus()
  _renderImportQueue()
  _importShowStep('importStep1')
}

function _clearImportFile() {
  _importRun++
  _importCurrent = null
  _parsedTx = []
  _importFileName = ''
  _importAccountId = ''
  _importDoc = null
  _importScopeMonths = []
  _importOrphans = []
  _importPendingParsed = null
  _importAiIdentifiers = []
  const input = document.getElementById('fileInput')
  if (input) input.value = ''
}

function _renderImportAccountPicker() {
  const sel = document.getElementById('importAccount')
  if (!sel) return
  const keep = sel.value
  const accounts = getAccounts()
  sel.innerHTML = '<option value="">זיהוי אוטומטי מהקובץ</option>' + _accountOptions(accounts, keep)
}

function _accountOptions(accounts, selectedId) {
  return accounts.map(a => `<option value="${a.id}"${a.id === selectedId ? ' selected' : ''}>${escHtml(a.name)}${a.institution ? ' – ' + escHtml(a.institution) : ''}</option>`).join('')
}

function _importShowStep(id) {
  ;['importStep1','importStep2','importStep3','importStep4','importStepError','importStepKnown','importStepAccount']
    .forEach(s => { const el = document.getElementById(s); if (el) el.style.display = s === id ? 'block' : 'none' })
  // These two have a panel beside them, and their cards stand on their own.
  document.getElementById('importCard')?.classList.toggle('is-split', id === 'importStep1' || id === 'importStep3')
}

function _importLoading(text) {
  _importShowStep('importStep2')
  const msg = document.getElementById('importLoadingMsg')
  if (msg) msg.textContent = text
  const name = document.getElementById('importFilename')
  if (name) name.textContent = _importFileName
}

// `sheet`: the file was read but its columns gave nothing — offer to map them again.
function _importFail(msg, sheet = null) {
  _importShowStep('importStepError')
  const el = document.getElementById('importErrMsg')
  if (el) el.textContent = msg
  const remap = document.getElementById('importRemapBtn')
  if (remap) {
    remap.style.display = sheet ? '' : 'none'
    remap.onclick = sheet ? () => _mapLayout(_importCurrent, sheet) : null
  }
}

function handleFileSelect(input) { return importFiles(input.files) }

function importFiles(files) {
  const list = [...(files || [])]
  if (!list.length) return
  const chosen = document.getElementById('importAccount')?.value || ''
  const waiting = !!_importCurrent
  if (!waiting) { _importQueue = []; _importResults = []; _importTotal = 0 }
  for (const file of list) {
    if (_IMPORT_TYPES.test(file.name)) { _importQueue.push({ file, chosen: waiting ? '' : chosen }); _importTotal++ }
    else _importResults.push({ name: file.name, kind: 'error', text: 'סוג הקובץ לא נתמך. אפשר PDF, Excel ו-CSV' })
  }
  if (waiting) { _renderImportQueue(); toast('הקבצים נוספו וייפתחו אחרי הקובץ הנוכחי'); return }
  return _openNextFile()
}

async function _openNextFile() {
  _clearImportFile()
  const item = _importQueue.shift()
  if (!item) { _finishImport(); return }
  _importCurrent = item
  _importFileName = item.file.name
  const run = _importRun
  _renderImportQueue()
  _importLoading('פותח את הקובץ...')
  try {
    // Has this exact file been imported before? Answered from the document log
    // before a single row is interpreted.
    const hash = await fileContentHash(item.file) + (item.part ? '#' + item.part : '')
    if (run !== _importRun) return
    _importDoc = { contentHash: hash, filename: item.file.name }
    const known = item.again ? null : findSourceDocByHash(hash)
    if (known && isDocStillHere(known)) {
      // One file: ask. Several: say so in the summary and go on to the next.
      if (_importTotal === 1) { _showKnownDocument(known); return }
      _importResults.push({ name: item.file.name, account: known.accountId, kind: 'skip', text: _knownText(known), item })
      return _openNextFile()
    }
    if (/\.pdf$/i.test(item.file.name)) await _readWithAi(item, run)
    else await _readStructured(item, run)
  } catch (err) {
    if (run !== _importRun) return
    console.error('Import error:', err)
    _importFail(errorText(err, 'הקובץ לא נקרא. כדאי להוריד אותו שוב מהבנק ולנסות שוב'))
  }
}

function _knownText(doc) {
  const when = doc.importedAt ? ' ב-' + formatDate(_iso(new Date(doc.importedAt))) : ''
  return `הקובץ כבר יובא${when}`
}

function _showKnownDocument(doc) {
  const acc = getAccounts().find(a => a.id === doc.accountId)
  const el = document.getElementById('importKnownMsg')
  if (el) {
    el.innerHTML = `${escHtml(_knownText(doc))}${acc ? ` לחשבון <b>${escHtml(acc.name)}</b>` : ''}` +
      `${doc.txCount ? ` (${countOf(doc.txCount, 'עסקה אחת', 'עסקאות')})` : ''}.`
  }
  _importShowStep('importStepKnown')
}

// Opens the same file again: "compare anyway" on a file that was already
// imported, another try after an error, a re-read after a sheet was mapped.
// Matched rows are not imported twice, so the worst case is "nothing new".
function reopenImportFile() {
  if (!_importCurrent) return
  _importQueue.unshift({ ..._importCurrent, again: true })
  return _openNextFile()
}

function skipImportFile() {
  if (_importTotal <= 1) { resetImport(); return }
  _importResults.push({ name: _importFileName, kind: 'skip', text: 'דילגת על הקובץ', item: _importCurrent })
  return _openNextFile()
}

// Leaves the files that were not opened yet.
function stopImport() {
  for (const item of [_importCurrent, ..._importQueue]) {
    if (item) _importResults.push({ name: item.file.name, kind: 'skip', text: 'לא יובא', item })
  }
  _importQueue = []
  _clearImportFile()
  _finishImport()
}

// Where the rows went. A purchase on a card belongs to the month of its bill, so a
// file of November may well be under December.
function _importMonthsText({ account, months }) {
  const card = getAccounts().find(a => a.id === account)?.type === 'credit_card', [a, b] = [months[0], months[months.length - 1]].map(formatMonth)
  return `${card ? 'בחיוב של' : 'בחודש'} ${a === b ? a : `${a} עד ${b}`}`
}

// The list opens on the months just imported. It used to open on the current one, and
// a file of an earlier month looked as if it had not been saved.
function openImported() {
  const months = _importResults.flatMap(r => r.months || []).sort()
  if (!months.length) { navigate('transactions'); return }
  const [a, b] = [months[0], months[months.length - 1]]
  openTransactions({ period: a === b ? monthPeriod(a) : { ...monthPeriod(a), label: `${formatMonth(a)} עד ${formatMonth(b)}`, end: monthPeriod(b).end } })
}

function _finishImport() {
  _renderImportQueue(true)
  if (!_importResults.length) { resetImport(); return }
  const one = _importResults.length === 1 && !_importResults[0].item
  const saved = _importResults.reduce((n, r) => n + (r.saved || 0), 0)
  document.getElementById('importDoneMsg').textContent = one ? [_importResults[0].text, _importResults[0].months?.length ? _importMonthsText(_importResults[0]) : ''].filter(Boolean).join(' · ')
    : saved ? `${saved === 1 ? 'נשמרה' : 'נשמרו'} ${countOf(saved, 'עסקה אחת', 'עסקאות')} מ-${countOf(_importResults.filter(r => r.saved).length, 'קובץ אחד', 'קבצים')}`
    : 'לא נוספו עסקאות'
  // Only when the user asked for it in the settings; it proposes, and writes nothing.
  if (saved && localStorage.getItem('aiAfterImport') === '1' && getApiKey()) runGeminiCategorize({ quiet: true })
  document.getElementById('importDoneList').innerHTML = one ? '' : _importResults.map((r, i) => {
    const acc = getAccounts().find(a => a.id === r.account)
    return `<div class="import-result">
      <span class="sev-dot ${r.kind === 'error' ? 'sev-high' : r.kind === 'skip' ? 'sev-low' : 'import-ok'}"></span>
      <span class="import-result-name">${escHtml(r.name)}${acc ? `<small>${escHtml(acc.name)}</small>` : ''}</span>
      <span class="import-result-text">${escHtml(r.text)}${r.months?.length ? `<small>${_importMonthsText(r)}</small>` : ''}</span>
      ${r.item ? `<button class="btn-ghost" onclick="openResultAgain(${i})">פתיחה</button>` : ''}
    </div>`
  }).join('')
  _importShowStep('importStep4')
}

function openResultAgain(i) {
  const item = _importResults[i]?.item
  if (!item) return
  _importQueue = [{ ...item, again: true }]
  _importResults = []
  _importTotal = 1
  return _openNextFile()
}

// "קובץ 2 מתוך 3", and what the buttons mean while there are more to come.
function _renderImportQueue(done = false) {
  const many = _importTotal > 1 && !done
  const bar = document.getElementById('importQueueBar')
  if (bar) {
    bar.style.display = many ? 'flex' : 'none'
    if (many) bar.innerHTML = `<span>קובץ ${_importTotal - _importQueue.length} מתוך ${_importTotal} · <b>${escHtml(_importFileName)}</b></span>
      <button class="btn-ghost" onclick="stopImport()">עצירה כאן</button>`
  }
  document.querySelectorAll('[data-import-cancel]').forEach(b => { b.textContent = many ? 'בלי הקובץ הזה' : 'ביטול' })
}

// Files can be dropped anywhere on the import screen, and on the other screens
// too — that opens it. Not on the property screen, where a PDF is a document to
// file, and not over an open dialog.
function initImportDrop() {
  const zone = document.getElementById('dropZone')
  const accepts = e => [...(e.dataTransfer?.types || [])].includes('Files')
    && _currentScreen !== 'property' && _currentScreen !== 'invest'
    && !document.querySelector('.modal-overlay.open')
  const mark = on => zone?.classList.toggle('drag-over', on)
  document.addEventListener('dragover', e => { if (accepts(e)) { e.preventDefault(); mark(true) } })
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) mark(false) })
  document.addEventListener('drop', e => {
    mark(false)
    if (!accepts(e)) return
    e.preventDefault()
    const files = [...e.dataTransfer.files]
    if (_currentScreen !== 'import') navigate('import')
    importFiles(files)
  })
}

// ---------- how up to date each account is ----------

// { lastImport, until, missing }: when a file was last read for the account, how
// far its data reaches (a day for a bank account, a bill for a card), and which
// of a card's last three bills have no detail.
function accountImportStatus(acc, txs, docs, today) {
  let lastImport = 0, until = ''
  const bills = new Set()
  for (const d of docs) if (d.accountId === acc.id) lastImport = Math.max(lastImport, d.importedAt || 0)
  for (const t of txs) {
    if (t.accountId !== acc.id) continue
    lastImport = Math.max(lastImport, t.importedAt || 0)
    if (acc.type === 'credit_card') bills.add(getTxEffectiveMonth(t))
    else if (t.date > until && t.date <= today) until = t.date
  }
  if (acc.type !== 'credit_card') return { lastImport, until, missing: [] }
  // The bill of this month exists once its charge day has passed.
  const month = today.slice(0, 7)
  const last = Number(today.slice(8, 10)) > (acc.billingDay || 10) ? month : shiftMonth(month, -1)
  const known = [...bills].filter(Boolean).sort()
  const missing = [-2, -1, 0].map(n => shiftMonth(last, n)).filter(m => known.length && m > known[0] && !bills.has(m))
  return { lastImport, until: known[known.length - 1] || '', missing }
}

function _renderImportStatus() {
  const el = document.getElementById('importStatus')
  if (!el) return
  const txs = getTransactions(), docs = getSourceDocs(), today = _iso(new Date())
  const rows = getAccounts()
    .map(acc => ({ acc, ...accountImportStatus(acc, txs, docs, today) }))
    .filter(r => r.lastImport || ['checking', 'credit_card'].includes(r.acc.type))
    .map(r => {
      const card = r.acc.type === 'credit_card'
      const days = !card && r.until ? Math.round((new Date(today) - new Date(r.until)) / 86400000) : 0
      const late = r.missing.length > 0 || days > 35 || !r.lastImport
      const text = !r.lastImport ? 'עוד לא יובא קובץ'
        : r.missing.length ? `חסר פירוט לחיוב ${r.missing.map(formatMonth).join(', ')}`
        : card ? `פירוט עד חיוב ${formatMonth(r.until)}`
        : `עסקאות עד ${formatDate(r.until)}`
      return { ...r, late, text }
    })
    .sort((a, b) => b.late - a.late)
  el.innerHTML = !rows.length ? '' : `<div class="card-title">מה כבר יובא</div>` + rows.map(r => `
    <div class="import-status-row">
      <span class="sev-dot ${r.late ? 'sev-med' : 'import-ok'}"></span>
      <span class="import-status-name">${escHtml(r.acc.name)}</span>
      <span class="import-status-text">${r.text}</span>
      <span class="import-status-when">${r.lastImport ? 'יובא ' + formatDate(_iso(new Date(r.lastImport))) : ''}</span>
    </div>`).join('')
}

// ---------- structured files ----------

async function _readStructured(item, run) {
  _importLoading('קורא את הקובץ...')
  if (!item.sheets) item.sheets = await extractSheetsFromFile(item.file)
  if (run !== _importRun) return
  if (!item.sheets.length) throw new Error('הקובץ ריק')
  let read = readSheets(item.sheets)

  // A layout seen for the first time: the user maps it once, on the sheet that
  // holds most of the transactions.
  if (!read.tables.length) {
    _mapLayout(item, read.unread.sort((a, b) => b.count - a.count)[0] || item.sheets[0])
    return
  }
  const groups = item.chosen ? [] : _splitByAccount(read.tables)
  if (groups.length > 1) {
    const only = names => item.sheets.filter(s => names.has(s.name))
    groups.slice(1).reverse().forEach((names, i, all) =>
      _importQueue.unshift({ ...item, sheets: only(names), part: all.length - i + 1 }))
    _importTotal += groups.length - 1
    // Sheets nobody claimed stay with the first part, where they are reported.
    const taken = new Set(groups.slice(1).flatMap(names => [...names]))
    item.sheets = item.sheets.filter(s => !taken.has(s.name))
    read = readSheets(item.sheets)
    _renderImportQueue()
  }
  await _reviewTables(item, read, run)
}

// A workbook can hold a sheet per card. Sheets that name different accounts are
// imported apart; a sheet that names none belongs with the one before it.
// Returns sets of sheet names.
function _splitByAccount(tables) {
  const groups = []
  for (const t of tables) {
    const known = matchAccountByIdentifiers(t.numbers.map(value => ({ value })), getAccounts())
    const key = known?.accountId || t.numbers.map(n => n.slice(-4)).sort().join()
    let home = key ? groups.find(g => g.key === key) : groups[groups.length - 1]
    if (!home && groups.length && !groups[groups.length - 1].key) { home = groups[groups.length - 1]; home.key = key }
    if (home) home.names.add(t.name)
    else groups.push({ key, names: new Set([t.name]) })
  }
  return groups.map(g => g.names)
}

function _mapLayout(item, sheet) {
  _importShowStep('importStep2')
  _importLoading('ממתין להגדרת העמודות...')
  openTplWizard(item.file.name, sheet, {
    onSave: (template, lock) => {
      if (lock) item.lockTemplate = template.id
      return reopenImportFile()
    },
    onCancel: skipImportFile,
  })
}

async function _reviewTables(item, { rows, tables, copies, unread, stats }, run) {
  const transactions = tables.flatMap(t => t.transactions)
  if (!transactions.length) {
    const why = Object.entries(stats.skippedReasons).filter(([r]) => !_QUIET_SKIPS.has(r)).sort((a, b) => b[1] - a[1])[0]
    _importFail(`לא נמצאו עסקאות בקובץ${why ? ` (${countOf(why[1], 'שורה אחת', 'שורות')}: ${why[0]})` : ''}. ייתכן שהעמודות בקובץ השתנו.`,
      item.sheets.find(s => s.name === tables[0].name))
    return
  }
  _lastParseStats = stats
  _lastTemplateName = [...new Set(tables.map(t => t.template.name))].join(', ')

  // What the statement says about itself. The preamble first — it is the most
  // likely place and the least ambiguous — then every other non-transaction
  // row in the file, because a multi-section statement states its billing
  // period between sections or in a footer, far below the first header.
  const preamble = [statementPreamble(rows, tables[0].headerRowIndex), ...tables.slice(1).map(t => t.preamble),
    ...tables.flatMap(t => t.numbers).map(n => 'כרטיס ' + n)].filter(Boolean).join(' | ')
  const chrome = statementChromeText(rows, new Set(transactions.map(t => t._rowIndex)))
  // A labelled period first. Failing that, a bare date sitting in the file's
  // chrome that is too late to be a purchase — which is how MAX prints its
  // charge date: alone in a cell, with no keyword beside it.
  const maxTxDate = transactions.map(t => t.date).filter(Boolean).sort().pop() || ''
  const scope = detectStatementScope(preamble)
    || detectStatementScope(chrome)
    || detectScopeFromLooseDates(preamble, maxTxDate)
    || detectScopeFromLooseDates(chrome, maxTxDate)
    || detectStatementScope(item.file.name)

  const template = tables[0].template
  const ident = identifyAccountForFile({ preamble, filename: item.file.name, template, accounts: getAccounts() })
  for (const t of tables) bumpTemplateUsage(t.template.id, t.transactions.length)
  const brief = t => ({ name: t.name, count: t.transactions ? t.transactions.length : t.count })
  _importDoc = { ..._importDoc, scope, preamble, template: template.id, rows,
    sheets: tables.map(brief), copies: copies.map(brief), unread }
  await _resolveAccountThenReconcile(transactions, item.chosen, ident, scope, run)
}

// A sheet in a layout of its own was left out; map it and read the file again.
function mapUnreadSheet(i) {
  const sheet = _importDoc?.unread?.[i]
  if (sheet && _importCurrent) openTplWizard(_importFileName, sheet, { onSave: reopenImportFile })
}

// ---------- AI parsing ----------

async function _readWithAi(item, run) {
  const apiKey = getApiKey()
  if (!apiKey) throw new Error('כדי לקרוא PDF צריך מפתח AI, שמוסיפים בהגדרות. אפשר גם להוריד מהבנק את אותו דוח כקובץ אקסל')
  _importLoading('ה-AI קורא את הדוח...')
  const source = [{ text: getPrompt() }, { inline_data: { mime_type: 'application/pdf', data: await fileToBase64(item.file) } }]
  const { rows, meta, whole, parts } = await readStatementWithAi(apiKey, source, part => {
    if (run === _importRun) _importLoading(`הדוח ארוך, קורא את ההמשך (חלק ${part})...`)
  })
  if (run !== _importRun) return
  if (!rows.length) throw new Error('ה-AI לא מצא עסקאות בקובץ')

  _lastParseStats = null
  _lastTemplateName = ''
  const scope = /^\d{4}-\d{2}$/.test(meta.billingMonth || '') ? { month: meta.billingMonth, source: 'ai' } : null
  const ids = [meta.cardLast4, meta.accountNumber].filter(Boolean).map(v => normalizeAccountIdentifier(String(v))).filter(Boolean)
  let ident = matchAccountByIdentifiers(ids.map(value => ({ value, confidence: 'high' })), getAccounts())
  if (ident) ident = { ...ident, via: 'ai' }
  else _importAiIdentifiers = ids
  _importDoc = { ..._importDoc, scope, parser: 'ai', aiWhole: whole, aiParts: parts }
  await _resolveAccountThenReconcile(rows, item.chosen, ident, scope, run)
}

// A long statement hits the limit on the length of one answer and stops in the
// middle of a row. The complete rows are kept and the rest is asked for, until
// an answer ends by itself. `whole` is false when that never happened.
const AI_MAX_PARTS = 5
async function readStatementWithAi(apiKey, source, onPart = () => {}) {
  let rows = [], meta = {}, whole = false, part = 0
  while (!whole && part < AI_MAX_PARTS) {
    part++
    let got
    try {
      if (part > 1) onPart(part)
      const data = await callGemini(apiKey, {
        contents: [{ parts: part === 1 ? source : [...source, { text: _aiContinuePrompt(rows) }] }],
      }, { task: 'statement' })
      const answer = data.candidates?.[0]
      const all = (answer?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('')
      if (!all.trim()) { console.warn('Empty answer:', answer?.finishReason); throw new Error('ה-AI החזיר תשובה ריקה. כדאי לנסות שוב') }
      got = parseAiRows(all)
      if (answer.finishReason === 'MAX_TOKENS') got.whole = false
    } catch (err) {
      // What was already read is worth more than an error; the review says it is partial.
      if (part > 1) { console.warn('Statement continuation failed:', err); break }
      throw err
    }
    if (part === 1) meta = got.meta
    const fresh = part === 1 ? got.rows : got.rows.slice(_repeatedRows(rows, got.rows))
    rows = rows.concat(fresh)
    whole = got.whole
    if (part > 1 && !fresh.length) break
  }
  return { rows, meta, whole, parts: part }
}

function _aiContinuePrompt(rows) {
  const last = rows.slice(-3).map(({ date, amount, vendor }) => ({ date, amount, vendor }))
  return `התשובה הקודמת נקטעה כי הדוח ארוך. התקבלו כבר ${rows.length} עסקאות, והאחרונות הן, לפי הסדר:\n${JSON.stringify(last)}\n` +
    'המשך מהעסקה שאחרי האחרונה, באותו סדר ובאותו פורמט JSON, בלי לחזור על עסקאות שכבר התקבלו. אם אין עוד עסקאות, החזר {"transactions":[]}.'
}

// The model may open the next part with the rows that closed the last one.
function _repeatedRows(before, next) {
  const key = t => `${t?.date}|${t?.amount}|${t?.vendor}`
  for (let n = Math.min(before.length, next.length, 20); n > 0; n--) {
    if (before.slice(-n).every((t, i) => key(t) === key(next[i]))) return n
  }
  return 0
}

// The model's answer as { rows, meta, whole }. An answer that was cut keeps
// every complete row, with `whole` false.
function parseAiRows(text) {
  const clean = String(text || '').replace(/```(json)?\n?/g, '').trim()
  const from = clean.search(/[[{]/)
  if (from < 0) throw new Error('תשובת ה-AI לא הכילה עסקאות. כדאי לנסות שוב')
  const body = clean.slice(from)
  try {
    const parsed = JSON.parse(body.slice(0, body.lastIndexOf(body[0] === '{' ? '}' : ']') + 1))
    if (Array.isArray(parsed)) return { rows: parsed, meta: {}, whole: true }
    const { transactions, rows, ...meta } = parsed
    const list = transactions || rows
    return { rows: Array.isArray(list) ? list : [], meta, whole: true }
  } catch {}

  const listAt = body[0] === '[' ? 0 : body.search(/\[/)
  const rows = listAt < 0 ? [] : _completeObjects(body.slice(listAt + 1))
  if (!rows.length) throw new Error('תשובת ה-AI נקטעה או לא תקינה. כדאי לנסות שוב')
  const head = body.slice(0, listAt)
  const meta = {}
  for (const k of ['billingMonth', 'cardLast4', 'accountNumber']) {
    const m = head.match(new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`))
    if (m) meta[k] = m[1]
  }
  return { rows, meta, whole: false }
}

// The objects that are complete in a list that may stop anywhere.
function _completeObjects(s) {
  const out = []
  let depth = 0, start = 0, inText = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inText) { if (c === '\\') i++; else if (c === '"') inText = false }
    else if (c === '"') inText = true
    else if (c === '{') { if (depth++ === 0) start = i }
    else if (c === '}') { if (--depth === 0) { try { out.push(JSON.parse(s.slice(start, i + 1))) } catch {} } }
    else if (c === ']' && depth === 0) break
  }
  return out
}

// ---------- account resolution ----------
// The ladder, in order:
//   1. an explicit choice by the user
//   2. deterministic identification from the file (identifiers, filename, template)
//   3. Gemini reads the statement header once — and whatever it finds is LEARNED
//      onto the account, so this rung is never reached again for that card
//   4. the rows are shown anyway and the account is picked there
// An unidentified account never blocks the parse.

// Rung 3. Reads only the statement header, never the transaction rows, so the
// call stays small and carries no spending detail. Returns identifier strings.
async function _aiIdentifyAccount(preamble, filename) {
  const apiKey = (typeof getApiKey === 'function') ? getApiKey() : ''
  const text = `${preamble || ''}\n${filename || ''}`.trim()
  if (!apiKey || !text) return []
  const prompt =
    'להלן טקסט הכותרת של דוח בנק או כרטיס אשראי ישראלי. ' +
    'החזר JSON בלבד, ללא backticks, בפורמט {"cardLast4":"1234","accountNumber":"123456"}. ' +
    'כלול רק שדות שמופיעים במפורש בטקסט. אם אין אף אחד מהם – החזר {}.\n\n' + text
  try {
    const data = await callGemini(apiKey, {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { cardLast4: { type: 'STRING' }, accountNumber: { type: 'STRING' } } } },
    }, { task: 'small' })
    const parts = data.candidates?.[0]?.content?.parts || []
    const raw = parts.filter(p => !p.thought).map(p => p.text || '').join('')
      .replace(/```json\n?/g, '').replace(/```\n?/g, '').trim()
    const obj = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
    return [obj.cardLast4, obj.accountNumber].filter(Boolean).map(String)
  } catch (err) {
    console.warn('AI account identification failed:', err?.message)
    return []
  }
}

async function _resolveAccountThenReconcile(parsed, chosenAccountId, ident, scope, run = _importRun) {
  const accounts = getAccounts()
  if (!accounts.length) throw new Error('עוד אין חשבונות. מוסיפים חשבון בהגדרות, וחוזרים לכאן')

  let resolved = ident
  if (!chosenAccountId && !resolved?.accountId && typeof _aiIdentifyAccount === 'function') {
    _importLoading('מזהה את החשבון...')
    const aiIds = await _aiIdentifyAccount(_importDoc?.preamble, _importFileName)
    if (run !== _importRun) return
    if (aiIds.length && typeof matchAccountByIdentifiers === 'function') {
      const hit = matchAccountByIdentifiers(
        aiIds.map(v => ({ value: normalizeAccountIdentifier(v), confidence: 'high' })), accounts)
      if (hit) resolved = { ...hit, via: 'ai' }
    }
    // Even without a match, remember what the AI saw — the manual prompt turns
    // it into a rule the moment the user names the account.
    if (!resolved?.accountId && aiIds.length) _importAiIdentifiers = aiIds
  }

  const accountId = chosenAccountId || resolved?.accountId || ''
  if (!accountId) {
    _importPendingParsed = { parsed, scope }
    _showAccountPrompt(parsed, scope)
    return
  }
  ident = resolved
  if (ident?.identifier && !chosenAccountId && typeof learnAccountIdentifier === 'function') {
    learnAccountIdentifier(accountId, ident.identifier)
  }
  _importDoc = { ..._importDoc, detectedVia: ident?.via || (chosenAccountId ? 'user' : ''), identifier: ident?.identifier || null }
  return _reconcileParsed(parsed, accountId, scope)
}

let _importPendingParsed = null
let _importAiIdentifiers = []
let _importExistingRecords = []
let _importIncomingRecords = []
let _importOtherAccountRecords = []

function _showAccountPrompt(parsed, scope) {
  const accounts = getAccounts()
  const el = document.getElementById('importAccountPromptBody')
  if (el) {
    const dates = parsed.map(t => t.date).filter(Boolean).sort()
    el.innerHTML = `
      <div style="color:var(--text-muted);font-size:.9rem;margin-bottom:.75rem">
        בקובץ ${parsed.length === 1 ? 'עסקה אחת' : `${parsed.length} עסקאות`}${dates.length ? `, ${formatDate(dates[0])} עד ${formatDate(dates[dates.length - 1])}` : ''}.
        ${scope?.month ? `חודש החיוב: <b>${formatMonth(scope.month)}</b>. ` : ''}
      </div>
      <label class="form-label" for="importAccountPromptSel">לאיזה חשבון הקובץ שייך? הבחירה תיזכר לפעם הבאה</label>
      <select id="importAccountPromptSel">
        <option value="">בחירת חשבון</option>${_accountOptions(accounts, '')}
      </select>`
  }
  _importShowStep('importStepAccount')
}

function confirmImportAccount() {
  const accountId = document.getElementById('importAccountPromptSel')?.value
  if (!accountId) { toast('צריך לבחור חשבון', { type: 'error' }); return }
  if (!_importPendingParsed) return
  const { parsed, scope } = _importPendingParsed
  _importPendingParsed = null
  // Turn this one manual answer into a rule: whatever identifier the file
  // carried is attached to the account, so the question is asked once per card
  // rather than once per file. The AI's reading is used when the deterministic
  // scan found nothing — that is the whole point of rung 3.
  const scanned = (typeof extractAccountIdentifiers === 'function')
    ? extractAccountIdentifiers(`${_importDoc?.preamble || ''} ${_importFileName}`).map(f => f.value) : []
  const candidates = scanned.length ? scanned
    : (typeof normalizeAccountIdentifier === 'function'
        ? _importAiIdentifiers.map(normalizeAccountIdentifier).filter(Boolean) : [])
  // Only an unambiguous single reading becomes a rule — two candidates would
  // teach the account something that may belong to a different card.
  const learned = candidates.length === 1 ? candidates[0] : null
  if (learned && typeof learnAccountIdentifier === 'function') learnAccountIdentifier(accountId, learned)
  // Some statements carry no account number anywhere — a bank's rendering of a
  // card bill often doesn't. With nothing to learn, the answer would be thrown
  // away and the question asked again on every single import. Binding the
  // template captures it instead. Identifiers still outrank this, so a later
  // file that does name its card is unaffected.
  if (!learned && _importDoc?.template && typeof learnTemplateAccount === 'function') {
    learnTemplateAccount(_importDoc.template, accountId)
  }
  _importAiIdentifiers = []
  _importDoc = { ..._importDoc, detectedVia: 'user', identifier: learned }
  _reconcileParsed(parsed, accountId, scope)
}

// ---------- billing cycle ----------
// Per row, from strongest evidence to weakest. `date` is never touched.

// Some export formats put the CHARGE date in the date column rather than the
// purchase date — the bank's rendering of a card bill typically does, while the
// issuer's own export gives the real purchase date. Comparing one against the
// other as if both were purchase dates makes them look like different charges.
//
// When the statement states its charge date and a row's date is exactly that
// date, the row is telling us the cycle, not when the purchase happened. We
// keep `date` as the file gave it — that is what the source says — but report
// the purchase date as UNKNOWN, so matching scores it as a missing signal
// instead of a conflicting one.
function _purchaseDateForRow(t, account, scope) {
  const date = t.originalTransactionDate || t.date || null
  if (!date || !account || account.type !== 'credit_card') return date
  const stated = _scopeChargeDate(scope)
  return stated && date === stated ? null : date
}

function _scopeChargeDate(scope) {
  if (!scope) return ''
  if (scope.chargeDate) return scope.chargeDate
  if (scope.month && scope.chargeDay) return `${scope.month}-${String(scope.chargeDay).padStart(2, '0')}`
  return ''
}

// When a statement prints no period we can parse, the rows themselves give it
// away: a card bill rendered by the bank stamps the SAME charge date on every
// line, while real purchase dates are spread across the cycle. A single date
// dominating the file is therefore the bill's charge date, not a day on which
// everything happened to be bought.
//
// This matters twice over. It supplies the cycle — and directly, not through
// billing-day rollover, which reads a charge date of the 10th on a card that
// bills on the 10th as belonging to the NEXT cycle. And it marks those dates as
// charge dates, so they are not compared against the issuer export's real
// purchase dates and scored as a conflict. Both errors together are what made a
// bank-rendered bill look entirely new.
const _SCOPE_DOMINANT_SHARE = 0.6
const _SCOPE_MIN_ROWS = 4

function _inferScopeFromRows(parsed, account) {
  if (!account || account.type !== 'credit_card') return null
  const dates = (parsed || []).map(t => t && t.date).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d)))
  if (dates.length < _SCOPE_MIN_ROWS) return null
  const counts = new Map()
  for (const d of dates) counts.set(d, (counts.get(d) || 0) + 1)
  let best = null
  for (const [d, n] of counts) if (!best || n > best.n) best = { d, n }
  if (!best || best.n / dates.length < _SCOPE_DOMINANT_SHARE) return null
  // A charge date cannot fall before the purchases it bills. If the repeated
  // date is not the latest in the file, it is a busy shopping day, not a
  // charge date — and treating it as one would discard real purchase dates.
  if (best.d !== dates.reduce((a, b) => (a > b ? a : b))) return null
  return {
    month: best.d.slice(0, 7),
    chargeDay: Number(best.d.slice(8, 10)),
    chargeDate: best.d,
    source: 'repeated-row-date',
  }
}

// Once the statement's own period is known it is the default for EVERY line on
// it — that is what a monthly bill means. Only two things outrank it: a charge
// date the issuer printed on the row itself, and an immediate charge.
//
// Immediate charges (foreign currency, overseas) are not deferred to the bill's
// cycle; they are billed in the month the transaction was executed. Without that
// exception they would be pulled into the statement month along with everything
// else and land a cycle or more away from where the money actually moved.
function _billingMonthForRow(t, account, scope) {
  if (!account || account.type !== 'credit_card') return (t.date || '').slice(0, 7)
  // 1. the issuer's own charge-date column — a stated fact, per row. The cycle
  // is the one CONTAINING that date, not its calendar month: an instalment
  // charged on the purchase's day-of-month lands mid-cycle, so 30/07 on a card
  // billing on the 10th is the August bill.
  if (t.chargeDate && typeof billingMonthForChargeDate === 'function') {
    const m = billingMonthForChargeDate(t.chargeDate, account.billingDay)
    if (m) return { month: m, provenance: 'explicit' }
  }
  // 2. an immediate charge is billed when it happened, not when the bill closed
  if (t.immediateCharge && t.date) {
    return { month: t.date.slice(0, 7), provenance: 'immediate' }
  }
  // 3. the period the statement states for itself — the default for the rest
  if (scope?.month) return { month: scope.month, provenance: 'explicit' }
  // 4. An installment's cycle follows its INDEX, not its purchase date:
  // instalment N of an April purchase lands N cycles later, so deriving every
  // instalment of one plan from the same purchase date would pile them all into
  // one cycle — and then the cycle could no longer tell them apart.
  const purchase = t.originalTransactionDate || t.date
  if (t.installmentCurrent && purchase && typeof installmentBillCycleMonth === 'function') {
    const m = installmentBillCycleMonth(purchase, t.installmentCurrent)
    if (m) return { month: m, provenance: 'derived' }
  }
  // 5. billing-day rollover on the purchase date
  const m = (typeof getTxEffectiveMonth === 'function')
    ? getTxEffectiveMonth({ date: t.date, accountId: account.id }) : (t.date || '').slice(0, 7)
  return { month: m, provenance: 'derived' }
}

// The charge date of one instalment: it keeps the day-of-month of the original
// purchase, and the month is whichever one places that day inside this bill's
// cycle. A purchase on the 30th billed in August is charged 30/07 (the cycle
// runs 11/07–10/08); a purchase on the 2nd billed in August is charged 02/08.
// Derived, never overwriting `date` — the purchase date stays the purchase date.
function _installmentChargeDate(purchaseDate, billingMonth, billingDay) {
  if (typeof remapInstallmentDateToBillCycle !== 'function') return ''
  return remapInstallmentDateToBillCycle(purchaseDate, billingMonth, billingDay || 10)
}

// ---------- reconciliation ----------

function _reconcileParsed(parsed, accountId, declaredScope) {
  _importAccountId = accountId
  _importTxRev = DB.rev ? DB.rev('finTransactions') : 0
  // "This layout belongs to this account" was ticked before the account was known.
  if (_importCurrent?.lockTemplate) learnTemplateAccount(_importCurrent.lockTemplate, accountId, { replace: true })
  const account = getAccounts().find(a => a.id === accountId)
  const cats = getCategories()
  const existingAll = getTransactions()

  // What the statement said about itself, else what its rows imply.
  const scope = declaredScope || _inferScopeFromRows(parsed, account)

  const matchCategory = (t) => {
    const catName = (t.category || '').trim()
    if (!catName) return ''
    const match = cats.find(c => c.name === catName || catName.includes(c.name) || c.name.includes(catName))
    return match?.id || ''
  }
  const autocatRules = (typeof _buildVendorCategoryRules === 'function') ? _buildVendorCategoryRules(existingAll) : {}
  const suggestFromAutocat = (vendor) => {
    if (!vendor) return ''
    const k = (typeof normalizeVendorForAutocat === 'function') ? normalizeVendorForAutocat(vendor) : ''
    if (!k || !autocatRules[k]) return ''
    const entries = Object.entries(autocatRules[k])
    const total = entries.reduce((s, [, n]) => s + n, 0)
    entries.sort((a, b) => b[1] - a[1])
    const [topCat, topN] = entries[0]
    return (topN / total) >= AUTOCAT_CONFIDENCE_THRESHOLD ? topCat : ''
  }

  const chosenFor = chosenCategoryByVendor(existingAll)

  // Enrich, categorise and resolve the cycle — without mutating any date.
  const rows = (Array.isArray(parsed) ? parsed : []).map(raw => {
    const t = (typeof enrichDetectedFields === 'function') ? enrichDetectedFields(raw) : { ...raw }
    const bm = _billingMonthForRow(t, account, scope)
    t.type = importedTxType(t, account)
    // The user's own rule, what they chose for this vendor, what AI taught, then guesses.
    const own = matchVendorToCategory(t.vendor, t.description, { builtIn: false }), chosen = own ? '' : chosenFor(t.vendor)
    const learned = own || chosen ? '' : learnedCategoryFor(t.vendor)
    const guess = !own && !chosen && !learned && !isNamelessPayment(t.vendor)
    const catFromName    = guess ? matchCategory(t) : ''
    const catFromRules   = own || learned || (guess && !catFromName ? matchVendorToCategory(t.vendor, t.description) : '')
    const catFromAutocat = chosen || (!guess || catFromName || catFromRules ? '' : suggestFromAutocat(t.vendor))
    const catSource = catFromName ? (_lastTemplateName ? 'import' : 'ai')
                    : catFromRules ? 'rule' : catFromAutocat ? 'autocat' : ''
    // A credit belongs to what was bought, never to a kind of income.
    const found = catFromName || catFromRules || catFromAutocat
    const category = t.type === 'refund' && cats.find(c => c.id === found)?.type === 'income' ? '' : found
    const billingMonth = typeof bm === 'string' ? bm : bm.month
    // Last charge of an installment plan, counted forward from THIS
    // installment's own cycle: cycle + (total - current). Never reconstructs a
    // purchase date, so it holds whatever convention the issuer uses.
    let installmentFinalMonth = ''
    if (t.installmentCurrent && t.installmentTotal && billingMonth
        && typeof installmentFinalMonthFromCharge === 'function') {
      installmentFinalMonth = installmentFinalMonthFromCharge(billingMonth, t.installmentCurrent, t.installmentTotal)
    }
    // The per-cycle charge date for an instalment. Only derived when the file
    // didn't state one, and only for instalments — an ordinary purchase is
    // charged on the bill's own charge date, not on its purchase day.
    const purchaseDate = t.originalTransactionDate || t.date
    const derivedChargeDate = (!t.chargeDate && t.installmentCurrent && purchaseDate && billingMonth
                               && account && account.type === 'credit_card')
      ? _installmentChargeDate(purchaseDate, billingMonth, account.billingDay)
      : ''
    return {
      ...t,
      ...(derivedChargeDate ? { chargeDate: derivedChargeDate, _derivedChargeDate: true } : {}),
      _purchaseDate: _purchaseDateForRow(t, account, scope),
      _installmentFinalMonth: installmentFinalMonth,
      _billingMonth: billingMonth,
      _billingProvenance: typeof bm === 'string' ? 'derived' : bm.provenance,
      _categoryId: category,
      _categorySource: category ? catSource : '',
      _accountId: accountId,
    }
  })

  // The cycles this file claims to cover — the window orphans are drawn from.
  _importScopeMonths = [...new Set(rows.map(r => r._billingMonth).filter(Boolean))]

  const toRecord = (t, ref) => txmRecord(
    { ...t, accountId, srcRowHash: t._rowSig || t.srcRowHash || null },
    { purchaseDate: t._purchaseDate !== undefined ? t._purchaseDate : (t.originalTransactionDate || t.date || null),
      billingMonth: t._billingMonth || t.billingMonth || null, ref }
  )
  const incoming = rows.map(r => toRecord(r, r))
  const existing = existingAll
    .filter(t => t.accountId === accountId)
    .map(t => txmRecord(t, {
      billingMonth: t.billingMonth || ((typeof getTxEffectiveMonth === 'function') ? getTxEffectiveMonth(t) : null),
      ref: t,
    }))

  const rec = reconcileTransactions(incoming, existing, { scopeMonths: _importScopeMonths })
  // Kept so a row marked new can explain itself on demand. The other accounts
  // are kept too — matching ignores them by design, but "it exists, just not
  // here" is one of the likeliest reasons a row looks new, and the explainer
  // has to be able to say that.
  _importExistingRecords = existing
  _importIncomingRecords = incoming
  _importOtherAccountRecords = existingAll
    .filter(t => t.accountId !== accountId)
    .map(t => txmRecord(t, {
      billingMonth: t.billingMonth || ((typeof getTxEffectiveMonth === 'function') ? getTxEffectiveMonth(t) : null),
      ref: t,
    }))

  // Project the outcome back onto the display rows.
  const state = new Map()
  rec.matched.forEach(m => state.set(m.row.ref, { kind: 'matched', against: m.existing.ref, reasons: m.reasons }))
  rec.review.forEach(v => state.set(v.row.ref, { kind: 'review', candidates: v.candidates }))
  rec.fresh.forEach(f => state.set(f.ref, { kind: 'fresh' }))
  _importOrphans = rec.orphans.map(o => o.ref)

  _parsedTx = rows.map(r => {
    const s = state.get(r) || { kind: 'fresh' }
    return {
      ...r,
      _state: s.kind,
      _matchAgainst: s.against || null,
      _candidates: s.candidates || null,
      // Matched rows are off by default; ambiguous ones too — the user opts in
      // after looking at the candidate shown beside them.
      _keep: s.kind === 'fresh',
    }
  })

  // One of several files, with nothing in it to decide or to know: on to the next.
  if (_importTotal > 1 && !_importOrphans.length && !_importDoc?.unread?.length && _importDoc?.aiWhole !== false
      && _parsedTx.length && _parsedTx.every(t => t._state === 'matched')) return saveImport()
  showImportReview()
}

// The same rows, compared again: another account, another bill, or data that
// changed meanwhile. Nothing was saved yet, so this costs nothing.
function _reconcileAgain(accountId = _importAccountId, scope = _importDoc?.scope || null) {
  _reconcileParsed(_parsedTx.map(_stripImportState), accountId, scope)
}

// ---------- review ----------

function showImportReview() {
  document.getElementById('importSaveError').textContent = ''
  const counts = {
    fresh:   _parsedTx.filter(t => t._state === 'fresh').length,
    matched: _parsedTx.filter(t => t._state === 'matched').length,
    review:  _parsedTx.filter(t => t._state === 'review').length,
    orphans: _importOrphans.length,
  }

  const chips = [
    { label: 'בדוח',    value: _parsedTx.length, color: 'var(--accent)' },
    { label: 'חדשות',   value: counts.fresh,     color: 'var(--income)' },
    { label: 'כבר קיימות', value: counts.matched, color: 'var(--text-muted)' },
    ...(counts.review  ? [{ label: 'לבדיקה',        value: counts.review,  color: 'var(--warning)' }] : []),
    ...(counts.orphans ? [{ label: 'קיימות ולא בדוח', value: counts.orphans, color: 'var(--warning)' }] : []),
  ]
  document.getElementById('importChips').innerHTML = chips.map(c => `
    <div class="import-chip">
      <div class="chip-label">${c.label}</div>
      <div class="chip-value" style="color:${c.color}">${c.value}</div>
    </div>`).join('')

  const bannerEl = document.getElementById('importAccountBanner')
  if (bannerEl) bannerEl.innerHTML = _buildAccountBanner()

  const summaryEl = document.getElementById('importParseSummary')
  if (summaryEl) summaryEl.innerHTML = _buildParseSummary()

  const cats = getCategories()
  const accs = getAccounts()
  const importAcc = accs.find(a => a.id === _importAccountId)
  const showBillingMonth = importAcc?.type === 'credit_card'
  const typeCls = tp => ({ income: 'type-income', expense: 'type-expense', transfer: 'type-transfer', refund: 'type-refund' }[tp] || 'type-expense')

  const rows = _parsedTx.map((t, i) => {
    const cat = cats.find(c => c.id === t._categoryId)
    const matched = t._state === 'matched'
    const review  = t._state === 'review'
    const badge = matched ? 'קיים' : review ? '<span style="color:var(--warning)">לבדיקה</span>' : txTypeLabel(t)
    const badgeCls = (matched || review) ? '' : typeCls(t.type)

    // An ambiguous row shows what it might be, so the call can be made here
    // rather than by digging through the transactions screen afterwards.
    let hint = ''
    if (review && t._candidates?.length) {
      const c = t._candidates[0].existing.ref
      hint = `<div style="font-size:.72rem;color:var(--warning);margin-top:.15rem">דומה לקיימת: ${escHtml(c.vendor || '')} · ${formatDate(c.date)}</div>`
    } else if (matched && t._matchAgainst) {
      hint = `<div style="font-size:.72rem;color:var(--text-muted);margin-top:.15rem">תואם עסקה קיימת מ-${formatDate(t._matchAgainst.date)}</div>`
    } else if (t._state === 'fresh') {
      hint = `<div><button class="link-btn" onclick="explainImportRow(${i})">למה חדשה?</button></div>`
    }

    const billingCell = showBillingMonth ? `<td>
      <input type="text" inputmode="numeric" maxlength="7" placeholder="mm/yyyy" value="${formatMonth(t._billingMonth)}" aria-label="חודש חיוב של ${escAttr(t.vendor)}"
        title="חודש חיוב${t._billingProvenance === 'explicit' ? ' (מהדוח)' : ' (מחושב)'}"
        class="import-billing-month-input${t._billingProvenance === 'explicit' ? ' import-billing-month-overridden' : ''}"
        oninput="_onMonthMaskInput(this)" onchange="_overrideBillingMonth(${i},this)">
    </td>` : ''

    return `
    <tr style="opacity:${matched ? '.45' : review ? '.8' : '1'};${review ? 'background:var(--warning-bg)' : ''}">
      <td><input type="checkbox" aria-label="לשמור את ${escAttr(t.vendor)}" ${t._keep ? 'checked' : ''}
        onchange="_parsedTx[${i}]._keep=this.checked;_updateSaveBtn()"
        ${matched ? 'title="העסקה כבר קיימת. סימון כאן מוסיף אותה שוב"' : ''}
        style="width:auto;cursor:pointer"></td>
      <td>${formatDate(t.date)}${t.chargeDate && t.chargeDate !== t.date
        ? `<div style="font-size:.7rem;color:var(--text-muted)">חיוב: ${formatDate(t.chargeDate)}</div>` : ''}</td>
      <td style="font-weight:500">${escHtml(t.vendor)}${hint}</td>
      <td style="font-weight:700;color:${t.amount > 0 ? 'var(--income)' : 'var(--expense)'}">${formatCurrency(t.amount, { sign: true })}</td>
      <td>${cat ? `<span style="font-size:.8rem">${catIconHTML(cat)} ${escHtml(cat.name)}</span>` : '<span style="color:var(--text-muted);font-size:.8rem">—</span>'}</td>
      <td><span class="${badgeCls ? `type-badge ${badgeCls}` : ''}">${badge}</span></td>
      ${billingCell}
    </tr>`
  }).join('')

  document.getElementById('importTable').innerHTML = `
    <thead><tr><th>לשמור</th><th>תאריך</th><th>ספק</th><th>סכום</th><th>קטגוריה</th><th>סטטוס</th>${showBillingMonth ? '<th>חודש חיוב</th>' : ''}</tr></thead>
    <tbody>${rows}</tbody>`

  const orphEl = document.getElementById('importOrphans')
  if (orphEl) orphEl.innerHTML = _buildOrphanPanel()

  _importShowStep('importStep3')
  _updateSaveBtn()
}

// "Why is this row new?" — matching is a scored decision, so a row marked new
// has to be able to justify itself. Without this the only way to tell a correct
// "new" from a missed match is to go hunting through the transactions screen.
function explainImportRow(i) {
  const row = _importIncomingRecords[i]
  if (!row || typeof txmExplain !== 'function') return
  const info = txmExplain(row, _importExistingRecords, { otherAccounts: _importOtherAccountRecords })
  const label = (typeof TXM_VERDICT_LABEL === 'object' && TXM_VERDICT_LABEL[info.verdict]) || info.verdict
  const src = _parsedTx[i] || {}
  const accName = id => getAccounts().find(a => a.id === id)?.name || ''

  const line = (r, extra = '', showAcc = false) =>
    `<div style="padding:.35rem 0;border-bottom:1px solid var(--border)">
       ${formatDate(r.date)} · ${escHtml(r.vendor || '')} · ${formatCurrency(r.amount)}
       ${showAcc ? `<span style="color:var(--accent);font-size:.78rem"> · ${escHtml(accName(r.accountId))}</span>` : ''}${extra}
     </div>`
  const section = (title, html) => `<div style="margin-top:.6rem"><b>${title}</b>${html}</div>`

  let detail = ''
  if (info.candidates.length) {
    detail += section('עסקאות באותו סכום בחשבון הזה:', info.candidates.map(c => line(c.existing.ref,
      ` <span style="color:var(--text-muted);font-size:.78rem">— ניקוד ${c.score}` +
      `${c.dayDiff != null ? `, פער ימים ${c.dayDiff}` : ', אין תאריך רכישה להשוואה'}` +
      `${c.monthDiff != null ? `, פער חודשי חיוב ${c.monthDiff}` : ''}` +
      `${c.disqualified ? ', נפסל' : c.inWindow ? '' : ', מחוץ לחלון'}</span>`)).join(''))
  }
  if (info.nearAmount.length) {
    detail += section('סכומים קרובים (לא זהים):', info.nearAmount.map(n => line(n.existing.ref,
      ` <span style="color:var(--text-muted);font-size:.78rem">— ${n.why === 'sign' ? 'סימן הפוך' : 'הפרש ' + Math.abs(n.diff / 100).toFixed(2)}</span>`)).join(''))
  }
  if (info.crossAccount.length) {
    detail += section('קיים באותו סכום — אבל בחשבון אחר:',
      info.crossAccount.map(c => line(c.existing.ref, '', true)).join(''))
  }
  if (info.neighbours.length) {
    detail += section('מה שכן קיים בחודש הזה בחשבון הזה:', info.neighbours.map(n => line(n.existing.ref,
      ` <span style="color:var(--text-muted);font-size:.78rem">— הפרש סכום ${Math.abs(n.delta / 100).toFixed(2)}</span>`)).join(''))
  }
  if (!detail) {
    detail = `<div style="margin-top:.6rem;color:var(--text-muted)">אין במערכת אף עסקה בחודש הזה בחשבון "${escHtml(accName(_importAccountId))}".</div>`
  }

  const body = `
    <div style="font-size:.9rem">
      <div style="margin-bottom:.5rem">${formatDate(src.date)} · <b>${escHtml(src.vendor || '')}</b> · ${formatCurrency(src.amount)}
        ${src._billingMonth ? `<span style="color:var(--text-muted);font-size:.78rem"> · חודש חיוב ${formatMonth(src._billingMonth)}</span>` : ''}</div>
      <div style="color:var(--text-muted)">${escHtml(label)}</div>
      <div style="color:var(--text-muted);font-size:.78rem;margin-top:.25rem">
        ההשוואה רצה מול ${_importExistingRecords.length} עסקאות בחשבון "${escHtml(accName(_importAccountId))}".
      </div>
      ${detail}
    </div>`
  UK_sheet({ title: 'למה זו עסקה חדשה?', content: body })
}

// The account is chosen for the user now, so it has to be visible and
// reversible on the review screen — an import into the wrong account is silent
// damage that only shows up months later in the balances.
const _IMPORT_VIA_LABEL = {
  statement: 'זוהה מתוך הדוח',
  filename:  'זוהה משם הקובץ',
  template:  'לפי מבנה הקובץ',
  ai:        'זוהה על ידי AI',
  user:      'נבחר על ידך',
}

function _buildAccountBanner() {
  const acc = getAccounts().find(a => a.id === _importAccountId)
  if (!acc) return ''
  const via = _IMPORT_VIA_LABEL[_importDoc?.detectedVia] || ''
  // A template binding is the weakest rung — the same layout serves several
  // cards — so it gets a visible nudge rather than quiet acceptance.
  const weak = _importDoc?.detectedVia === 'template'
  const accountRow = `
    <div class="import-account-banner${weak ? ' import-account-banner-weak' : ''}">
      <label for="importAccountChange">חשבון${via ? ` <span style="color:var(--text-muted)">· ${via}</span>` : ''}</label>
      <select id="importAccountChange" onchange="setImportAccount(this.value)">${_accountOptions(getAccounts(), acc.id)}</select>
    </div>`

  if (acc.type !== 'credit_card') return accountRow

  // Which bill this report is. Read from the statement when it says so; when it
  // doesn't, the months scatter by billing-day rollover and the user needs one
  // place to say "this is the August bill" for the whole file.
  const scopeMonth = _importDoc?.scope?.month || ''
  const spread = [...new Set(_parsedTx.map(t => t._billingMonth).filter(Boolean))].sort()
  const unknown = !scopeMonth && spread.length > 1
  const label = scopeMonth
    ? `חודש חיוב הדוח: <b>${formatMonth(scopeMonth)}</b> <span style="color:var(--text-muted)">· ${
        _importDoc.scope.source === 'user' ? 'נבחר ידנית' : 'מתוך הדוח'}</span>`
    : `<b style="color:var(--warning)">לא זוהה חודש חיוב לדוח</b> <span style="color:var(--text-muted)">· השורות חולקו ל-${spread.length} חודשים לפי תאריך הרכישה</span>`
  return accountRow + `
    <div class="import-account-banner${unknown ? ' import-account-banner-weak' : ''}">
      <span>${label}</span>
      <span style="display:flex;align-items:center;gap:.4rem">
        <label for="importBillMonth" style="font-size:.75rem;color:var(--text-muted);white-space:nowrap">החודש של כל הדוח:</label>
        <input type="text" inputmode="numeric" maxlength="7" placeholder="mm/yyyy" id="importBillMonth" class="import-billing-month-input" value="${formatMonth(scopeMonth || spread[spread.length - 1])}"
          title="כל שורות הדוח ישויכו לחודש הזה, חוץ מעסקאות מיידיות"
          oninput="_onMonthMaskInput(this)" onchange="setImportBillMonth(_typedMonth(this))">
      </span>
    </div>`
}

// Re-derived from the original parsed rows: cycle resolution and matching both
// depend on the account, so neither can be patched in place.
function setImportAccount(accountId) {
  if (!accountId || accountId === _importAccountId) return
  _importDoc = { ..._importDoc, detectedVia: 'user' }
  _reconcileAgain(accountId)
}

// Drop the fields the previous reconciliation added, so a re-run starts clean.
// The derived charge date goes too: it is computed FROM the billing month, so
// carrying it over would let a stale value decide the new one.
function _stripImportState(t) {
  const out = { ...t }
  if (out._derivedChargeDate) delete out.chargeDate
  for (const k of ['_state', '_matchAgainst', '_candidates', '_keep', '_billingMonth',
                   '_billingProvenance', '_purchaseDate', '_categoryId', '_categorySource',
                   '_installmentFinalMonth', '_accountId', '_derivedChargeDate']) delete out[k]
  return out
}

// Declare the bill this report is, for every row at once.
//
// Detection covers the statements that say what they are; this covers the ones
// that don't. It is the same rule the automatic path applies — the report's
// month is the default — just stated by the user instead of read from the file.
// Immediate charges keep their own month, as they do everywhere else.
// What was typed, as YYYY-MM. Anything that is not a month goes back to what was there.
function _typedMonth(input) {
  const month = _myToIso(input.value)
  if (month) return month
  input.value = input.defaultValue
  toast('אין חודש כזה', { type: 'error' })
  return ''
}

function setImportBillMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return
  const acc = getAccounts().find(a => a.id === _importAccountId)
  const scope = { month, source: 'user', chargeDay: acc?.billingDay || 10 }
  _importDoc = { ..._importDoc, scope }
  _reconcileAgain()
}

// The rows already stored inside the cycles this file covers, that the file
// does not contain. Never hidden: if the matcher missed something, the row it
// should have matched is listed here, right beside the "new" row it belongs to.
function _buildOrphanPanel() {
  if (!_importOrphans.length) return ''
  const shown = _importOrphans.slice(0, 12)
  return `
    <details class="import-orphans" style="margin-top:.75rem">
      <summary style="cursor:pointer;color:var(--warning);font-size:.85rem">
        ${countOf(_importOrphans.length, 'עסקה אחת קיימת בחודשים האלה ולא מופיעה', 'עסקאות קיימות בחודשים האלה ולא מופיעות')} בדוח. כדאי לוודא שאף אחת מהן אינה שורה שסומנה "חדשה"
      </summary>
      <div style="font-size:.8rem;color:var(--text-muted);margin-top:.5rem;display:grid;gap:.25rem">
        ${shown.map(o => `<div>${formatDate(o.date)} · ${escHtml(o.vendor || '')} · ${formatCurrency(o.amount)}</div>`).join('')}
        ${_importOrphans.length > shown.length ? `<div>ועוד ${_importOrphans.length - shown.length}…</div>` : ''}
      </div>
    </details>`
}

function _overrideBillingMonth(i, input) {
  const month = _typedMonth(input)
  if (!month || !_parsedTx[i]) return
  _parsedTx[i]._billingMonth = month
  _parsedTx[i]._billingProvenance = 'explicit'
  showImportReview()
}

// Skipped rows that are part of any statement and say nothing about it.
const _QUIET_SKIPS = new Set(['ריקה', 'כותרת מקטע'])

function _buildParseSummary() {
  const all = _parsedTx
  if (all.length === 0) return ''
  const sum = list => formatCurrency(list.reduce((s, t) => s + (t.amount || 0), 0))
  const dates = all.map(t => t.date).filter(Boolean).sort()
  const months = _importScopeMonths.slice().sort()
  const isCard = getAccounts().find(a => a.id === _importAccountId)?.type === 'credit_card'
  const skipped = Object.entries(_lastParseStats?.skippedReasons || {}).filter(([why]) => !_QUIET_SKIPS.has(why))
  const skippedCount = skipped.reduce((n, [, c]) => n + c, 0)
  return `
    <div class="parse-summary">
      ${_lastTemplateName ? `<span class="parse-summary-badge">מבנה: ${escHtml(_lastTemplateName)}</span>`
                          : '<span class="parse-summary-badge parse-summary-ai">נקרא על ידי AI</span>'}
      <span>סה"כ בדוח: <b>${sum(all)}</b></span>
      <span>לייבוא: <b>${sum(all.filter(t => t._keep))}</b></span>
      ${dates.length ? `<span>${formatDate(dates[0])} עד ${formatDate(dates[dates.length - 1])}</span>` : ''}
      ${isCard && months.length ? `<span>חודשי חיוב: ${months.map(formatMonth).join(', ')}</span>` : ''}
      ${skippedCount ? `<span style="color:var(--text-secondary)" title="${escAttr(skipped.map(([why, n]) => `${why}: ${n}`).join(', '))}">${countOf(skippedCount, 'שורה אחת', 'שורות')} בלי תאריך או סכום לא נקראו</span>` : ''}
    </div>${_buildReadNotes()}`
}

// What was read from the file and what was not. Anything left out is said here.
function _buildReadNotes() {
  const { sheets = [], copies = [], unread = [], aiWhole = true, aiParts = 1 } = _importDoc || {}
  const rows = n => countOf(n, 'שורה אחת', 'שורות')
  const quoted = s => `"${escHtml(s.name)}"`
  const last = _parsedTx[_parsedTx.length - 1]
  const notes = []
  if (!aiWhole) notes.push(['warn', `הדוח ארוך וה-AI לא קרא אותו עד הסוף. נקראו ${countOf(_parsedTx.length, 'עסקה אחת', 'עסקאות')}, והאחרונה היא מ-${formatDate(last?.date)}. אפשר לשמור אותן, ולהשלים מקובץ אקסל של אותו דוח.`])
  else if (aiParts > 1) notes.push(['info', `הדוח ארוך ונקרא ב-${aiParts} חלקים. כדאי לוודא שהסכום הכולל זהה לסכום שבדוח.`])
  if (sheets.length > 1) notes.push(['info', `נקראו ${sheets.length} גיליונות: ${sheets.map(s => `${quoted(s)} (${rows(s.count)})`).join(', ')}.`])
  for (const s of copies) notes.push(['info', `הגיליון ${quoted(s)} חוזר על שורות של גיליון אחר, ולכן לא נספר שוב.`])
  unread.forEach((s, i) => notes.push(['warn', `הגיליון ${quoted(s)} לא נקרא, כי הוא במבנה אחר (${rows(s.count)}).`,
    `<button class="link-btn" onclick="mapUnreadSheet(${i})">בחירת העמודות שלו</button>`]))
  return notes.map(([kind, text, action = '']) => `<div class="import-note import-note-${kind}">${text} ${action}</div>`).join('')
}

function _updateSaveBtn() {
  const n = _parsedTx.filter(t => t._keep).length
  const btn = document.getElementById('importSaveBtn')
  if (!btn) return
  const next = _importQueue.length > 0
  btn.textContent = n ? `שמירת ${countOf(n, 'עסקה אחת', 'עסקאות')}${next ? ' ומעבר לקובץ הבא' : ''}` : next ? 'לקובץ הבא' : 'סיום, אין מה לשמור'
}

// ---------- save ----------

function saveImport() {
  const toSave = _parsedTx.filter(t => t._keep)
  const existing = getTransactions()
  const batchId = genId()
  const importedAt = Date.now()
  // The same file again keeps its first id, so its old and new rows point at one document.
  const docId = findSourceDocByHash(_importDoc?.contentHash)?.id || genId()

  const newTx = toSave.map(t => ({
    id:          genId(),
    accountId:   t._accountId,
    date:        t.date,
    amount:      t.amount,
    vendor:      t.vendor,
    description: t.description || '',
    type:        t.type,
    categoryId:  t._categoryId || '',
    ...(t._billingMonth ? { billingMonth: t._billingMonth } : {}),
    ...(t.chargeDate ? { chargeDate: t.chargeDate } : {}),
    ...(t._categoryId && t._categorySource ? { categorySource: t._categorySource } : {}),
    notes: (typeof buildAutoNotes === 'function') ? buildAutoNotes({
      installmentCurrent: t.installmentCurrent,
      installmentTotal:   t.installmentTotal,
      installmentFinalMonth: t._installmentFinalMonth,
      standingOrder:      t.standingOrder,
      detectedRecipient:  t.detectedRecipient,
    }) : '',
    ...(t.installmentCurrent ? { installmentCurrent: t.installmentCurrent } : {}),
    ...(t.installmentTotal   ? { installmentTotal:   t.installmentTotal   } : {}),
    ...(t._installmentFinalMonth ? { installmentFinalMonth: t._installmentFinalMonth } : {}),
    ...(t.standingOrder ? { standingOrder: true } : {}),
    ...(t.immediateCharge ? { immediateCharge: true } : {}),
    ...(t.detectedProvider ? { detectedProvider: t.detectedProvider } : {}),
    ...(t.detectedRecipient ? { detectedRecipient: t.detectedRecipient } : {}),
    // Provenance: which document and which line of it this row came from.
    ...(t._rowSig ? { srcRowHash: t._rowSig } : {}),
    ...(t._rowIndex != null ? { srcRow: t._rowIndex } : {}),
    srcDoc:      docId,
    sourceFile:  _importFileName,
    importBatch: batchId,
    importedAt,
    createdAt:   importedAt,
  }))

  if (newTx.length && !DB.set('finTransactions', [...existing, ...newTx])) {
    const err = document.getElementById('importSaveError')
    if (err) err.textContent = 'לא נשמרה אף עסקה: נגמר מקום האחסון בדפדפן. השורות עדיין כאן.'
    return
  }

  // Link the rows we just wrote to their destination account (CC / savings /
  // investment) NOW. The link is STORED on the row, not re-derived from the
  // payee text on every render, so a month where the bank worded the line
  // differently can't silently un-hide a card's aggregate charge. The cache is
  // dropped first because this import may have just learned the card's
  // identifiers (learnAccountIdentifier) — the detector must see them.
  if (typeof invalidateCcLumpDetectCache === 'function') invalidateCcLumpDetectCache()
  if (typeof invalidateAccountCache === 'function') invalidateAccountCache()
  // A vendor that AI put in a category while reading the file is known from now on.
  learnCategories(newTx.filter(t => t.categorySource === 'ai'))
  // The user's own rules first: what they link, the text does not decide again.
  const written = getTransactions(), ids = new Set(newTx.map(t => t.id))
  if (applyRuleActions(written.filter(t => ids.has(t.id)))) DB.set('finTransactions', written)
  if (typeof autoLinkTransfersByPattern === 'function') autoLinkTransfersByPattern()

  if (typeof recordSourceDoc === 'function' && _importDoc?.contentHash) {
    const doc = recordSourceDoc({
      id: docId,
      contentHash: _importDoc.contentHash,
      filename: _importFileName,
      accountId: _importAccountId,
      billingMonths: _importScopeMonths,
      detectedVia: _importDoc.detectedVia || '',
      parser: _lastTemplateName ? `template:${_lastTemplateName}` : 'ai',
      txCount: newTx.length,
      rowCount: _parsedTx.length,
      importedAt,
    })
    // Raw rows are a best-effort convenience for audit and re-parsing; a
    // failure here must never affect the import that just succeeded.
    if (typeof putSourceRows === 'function' && _importDoc.rows) {
      putSourceRows(doc.id, _importDoc.rows).then(() => {
        if (typeof pruneSourceRows === 'function') pruneSourceRows()
      })
    }
  }

  const months = [...new Set(newTx.map(getTxEffectiveMonth).filter(Boolean))].sort()
  _importResults.push({
    name: _importFileName, account: _importAccountId, kind: newTx.length ? 'ok' : 'skip', saved: newTx.length,
    text: _importResultText(newTx.length), months,
  })
  return _openNextFile()
}

// What really happened to the rows of the file: saved, already here, left out.
function _importResultText(saved) {
  const known = _parsedTx.filter(t => !t._keep && t._state === 'matched').length
  const left = _parsedTx.filter(t => !t._keep && t._state !== 'matched').length
  return [
    saved === 1 ? 'נשמרה עסקה אחת' : saved ? `נשמרו ${countOf(saved, '', 'עסקאות')}` : 'אין עסקאות חדשות',
    known === 1 ? 'אחת כבר הייתה במערכת' : known ? `${known} כבר היו במערכת` : '',
    left === 1 ? 'אחת לא סומנה ולא נשמרה' : left ? `${left} לא סומנו ולא נשמרו` : '',
  ].filter(Boolean).join(' · ')
}

// ===== HELPERS =====
function fileToBase64(file) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(r.result.split(',')[1])
    r.onerror = rej
    r.readAsDataURL(file)
  })
}

// Read a text file with encoding detection: UTF-8 first, fallback to
// windows-1255 (Hebrew) if the UTF-8 decode produced replacement characters.
function readTextFile(file) {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = e => {
      try {
        const buf = e.target.result
        const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf)
        if (!utf8.includes('\uFFFD')) { res(utf8); return }
        try { res(new TextDecoder('windows-1255', { fatal: false }).decode(buf)) }
        catch { res(utf8) }
      } catch (err) { rej(err) }
    }
    r.onerror = rej
    r.readAsArrayBuffer(file)
  })
}
