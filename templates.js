// ===== IMPORT TEMPLATES =====
// Deterministic parser for structured files (xlsx, csv, txt).
// Each template maps a specific source's columns to the transaction shape
// produced by the Gemini flow: { date, amount, vendor, description, type, category }
// Templates are matched by hashing the normalized header row.

function getTemplates() { return DB.get('finImportTemplates', []) }
function saveTemplates(list) { DB.set('finImportTemplates', list) }

function upsertTemplate(tpl) {
  const list = getTemplates()
  const idx = list.findIndex(t => t.id === tpl.id)
  if (idx >= 0) list[idx] = tpl
  else list.push(tpl)
  saveTemplates(list)
}

// Bind a template to an account after the user answered the question manually.
// Used only when the file carried no identifier to learn from — otherwise the
// identifier is the better rule, since one layout serves several cards. An
// existing binding is never overwritten: that was a deliberate choice by the
// user (or an earlier answer) and silently changing it would misfile imports.
// `replace` is for the user's own choice, made in the wizard.
function learnTemplateAccount(templateId, accountId, { replace = false } = {}) {
  if (!templateId || !accountId) return false
  const list = getTemplates()
  const tpl = list.find(t => t.id === templateId)
  if (!tpl || tpl.accountId === accountId || (tpl.accountId && !replace)) return false
  tpl.accountId = accountId
  saveTemplates(list)
  return true
}

function deleteTemplate(id) {
  saveTemplates(getTemplates().filter(t => t.id !== id))
}

function findTemplateForSignature(sig) {
  return getTemplates().find(t => t.signature === sig) || null
}

function bumpTemplateUsage(id, txCount) {
  const list = getTemplates()
  const tpl = list.find(t => t.id === id)
  if (!tpl) return
  tpl.lastUsedAt = Date.now()
  tpl.txCount = (tpl.txCount || 0) + txCount
  saveTemplates(list)
}

// Normalize a header cell: lowercase, strip non-alphanumeric (incl. Hebrew),
// collapse whitespace.
function _normHeaderCell(s) {
  return String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function _hashHeaderJoined(joined) {
  let h = 0
  for (let i = 0; i < joined.length; i++) h = (Math.imul(31, h) + joined.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

function computeHeaderSignature(headerRow) {
  return _hashHeaderJoined((headerRow || []).map(_normHeaderCell).join('|'))
}

// Legacy signature: versions where _normHeaderCell was accidentally shadowed by
// the label normalizer (whitespace-collapse only, no lowercase/strip) hashed
// headers with that weaker normalization. Templates saved then carry these
// signatures, so matching tries both.
function computeHeaderSignatureLegacy(headerRow) {
  return _hashHeaderJoined((headerRow || []).map(_normHeaderLabel).join('|'))
}

// Match a template by header row, accepting either signature era.
function findTemplateForHeaderRow(headerRow) {
  return findTemplateForSignature(computeHeaderSignature(headerRow))
    || findTemplateForSignature(computeHeaderSignatureLegacy(headerRow))
}

// ===== FILE → rows =====

// Every visible sheet, as [{ name, rows }]. Card issuers put purchases abroad on
// a sheet of their own, and an .xls that is really a saved web page (several
// banks) opens as one sheet per table.
async function excelFileToSheets(file) {
  const X = await loadXlsx()
  // cellDates: real date cells arrive as Date objects, whatever the workbook's
  // epoch (1900 or 1904). raw: text stays text — otherwise a "05/11/2026" in a
  // saved web page is read the American way, as 11 May.
  const wb = X.read(await file.arrayBuffer(), { type: 'array', cellDates: true, raw: true })
  const hidden = new Set((wb.Workbook?.Sheets || []).filter(s => s.Hidden).map(s => s.name))
  return wb.SheetNames.filter(name => !hidden.has(name)).map(name => ({
    name, rows: X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }),
  }))
}

function detectDelimiter(sampleText) {
  const line = (sampleText.split(/\r?\n/).find(l => l.trim()) || '')
  const counts = {
    ',':  (line.match(/,/g)  || []).length,
    ';':  (line.match(/;/g)  || []).length,
    '\t': (line.match(/\t/g) || []).length,
    '|':  (line.match(/\|/g) || []).length,
  }
  let best = ',', max = 0
  for (const [d, n] of Object.entries(counts)) if (n > max) { max = n; best = d }
  return max === 0 ? ',' : best
}

function parseCSVText(text, delimiter) {
  const rows = []
  let row = [], field = '', inQ = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inQ) {
      if (c === '"' && text[i+1] === '"') { field += '"'; i++ }
      else if (c === '"') inQ = false
      else field += c
    } else {
      // A quote only opens a quoted field at the START of one. Mid-field it is
      // literal text — which matters a lot in Hebrew, where `בע"מ` is ordinary
      // and unescaped in plenty of exports. Treating it as an opening quote
      // swallowed the rest of the file into a single cell.
      if (c === '"' && field === '') inQ = true
      else if (c === delimiter) { row.push(field); field = '' }
      else if (c === '\r') { /* ignore */ }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = '' }
      else field += c
    }
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  return rows
}

async function csvFileToRows(file) {
  const text = await readTextFile(file)
  const delim = detectDelimiter(text)
  return parseCSVText(text, delim)
}

// The sheets that hold anything at all. A text file is a single, unnamed sheet.
async function extractSheetsFromFile(file) {
  const sheets = /\.xlsx?$/i.test(file.name) ? await excelFileToSheets(file)
                                             : [{ name: '', rows: await csvFileToRows(file) }]
  return sheets.filter(s => s.rows.some(r => (r || []).some(c => String(c ?? '').trim())))
}

// ===== WHICH SHEETS HOLD TRANSACTIONS =====

const _DATE_CELL = /^\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}$/

// A date, an amount and some text in one row — whatever the layout.
function _looksLikeTxRow(row) {
  let date = false, money = false, text = false
  for (const c of row || []) {
    const s = String(c ?? '').trim()
    if (c instanceof Date || _DATE_CELL.test(s)) date = true
    else if (/[\u05D0-\u05EAA-Za-z]{2}/.test(s.replace(/ILS|NIS|USD|EUR/gi, ''))) text = true
    else if (parseAmountValue(c)) money = true
  }
  return date && money && text
}

// The account numbers a sheet names, above its table or in its title — which is
// often the card's number and nothing else.
function _sheetNumbers(name, preamble) {
  if (typeof extractAccountIdentifiers !== 'function') return []
  const stated = extractAccountIdentifiers(`${preamble} | ${name}`).map(i => i.value)
  return stated.length ? stated : String(name).split(/\D+/).filter(n => n.length >= 4 && !/^(19|20)\d\d$/.test(n))
}

// Reads every sheet whose layout is known. All sheets share one running row
// index, so the scan for the statement's period and the stored source rows see
// the file as one table.
//   tables — read: { name, transactions, headerRowIndex, template, preamble, numbers }
//   copies — sheets that only repeat the rows of others; not counted twice
//   unread — sheets with transactions in a layout nobody has mapped yet
function readSheets(sheets) {
  const rows = [], tables = [], unread = []
  const stats = { total: 0, parsed: 0, skipped: 0, skippedReasons: {} }
  for (const { name, rows: own } of sheets) {
    const start = rows.length
    for (const r of own) rows.push(r)
    let template = null
    for (let i = 0; i < Math.min(own.length, 15) && !template; i++) {
      const tpl = findTemplateForHeaderRow(own[i] || [])
      // The header is at row `i` in THIS file — that is what the signature just
      // matched. The index saved with the template is where it sat in whichever
      // file created the template, and issuers move it: a "מועד חיוב" line
      // appears in some months and not others. Trusting the saved index shifted
      // the data window by a row, so the header got parsed as a transaction and
      // the preamble scan read the wrong lines. The detected index wins.
      if (tpl) template = { ...tpl, headerRowIndex: i }
    }
    if (!template) {
      const count = own.filter(_looksLikeTxRow).length
      if (count) unread.push({ name, rows: own, count })
      continue
    }
    const read = parseWithTemplate(own, template)
    for (const t of read.transactions) t._rowIndex += start
    const preamble = (typeof statementPreamble === 'function') ? statementPreamble(own, template.headerRowIndex) : ''
    tables.push({
      name, template, transactions: read.transactions, stats: read.stats,
      headerRowIndex: start + template.headerRowIndex, preamble, numbers: _sheetNumbers(name, preamble),
    })
  }

  const count = t => {
    const m = new Map()
    for (const x of t.transactions) { const k = `${x.date}|${x.amount}|${x.vendor}`; m.set(k, (m.get(k) || 0) + 1) }
    return m
  }
  const counts = new Map(tables.map(t => [t, count(t)]))
  const within = (a, b) => [...counts.get(a)].every(([k, n]) => (counts.get(b).get(k) || 0) >= n)
  // A sheet of everything beside a sheet per card: the cards are the ones kept,
  // because they say whose row it is.
  const copies = tables.filter(t => {
    const parts = tables.filter(o => o !== t && o.numbers.length && within(o, t))
    return new Set(parts.map(o => o.numbers.join())).size > 1
      && parts.reduce((n, o) => n + o.transactions.length, 0) === t.transactions.length
  })
  // Any other sheet that is wholly inside a bigger one repeats it.
  for (const t of [...tables].sort((a, b) => a.transactions.length - b.transactions.length)) {
    if (t.transactions.length < 2 || copies.includes(t)) continue
    if (tables.some(o => o !== t && !copies.includes(o) && within(t, o))) copies.push(t)
  }
  const kept = tables.filter(t => !copies.includes(t))
  for (const { stats: s } of kept) {
    stats.total += s.total; stats.parsed += s.parsed; stats.skipped += s.skipped
    for (const [why, n] of Object.entries(s.skippedReasons)) stats.skippedReasons[why] = (stats.skippedReasons[why] || 0) + n
  }
  return { rows, tables: kept, copies, unread, stats }
}

// ===== VALUE PARSERS =====

// Invisible direction marks that exports from right-to-left systems leave in cells.
const _BIDI_MARKS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g

function parseDateValue(raw, format) {
  if (raw == null || raw === '') return null

  // XLSX with cellDates:true returns JS Date (local time) for date cells.
  // Use local getters here — UTC getters would shift a day back in UTC+2/3.
  // The minute added: a library that computes the cell's midnight a few seconds
  // short must not move the date to the day before (docs/dev/import.md).
  if (raw instanceof Date) {
    const at = new Date(raw.getTime() + 60000)
    const y = at.getFullYear(), m = at.getMonth() + 1, d = at.getDate()
    if (!y || !m || !d) return null
    return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`
  }

  // Excel serial date (numeric) — fallback for CSVs / sources that deliver
  // the raw serial as a number. Assumes the 1900 epoch; 1904-epoch files are
  // handled above via cellDates:true.
  if (typeof raw === 'number' && isFinite(raw) && raw > 1000 && raw < 80000) {
    const epoch = new Date(Date.UTC(1899, 11, 30))
    const d = new Date(epoch.getTime() + raw * 86400000)
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`
  }

  const s = String(raw).replace(_BIDI_MARKS, '').trim()
  if (!s) return null

  // Already ISO
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`

  const parts = s.split(/[\/\-.]/).map(p => p.trim())
  if (parts.length < 3) return null
  let y, m, d
  const fmt = format || 'DD/MM/YYYY'

  const [p1, p2, p3] = parts
  if (fmt === 'DD/MM/YYYY' || fmt === 'DD/MM/YY') { d = p1; m = p2; y = p3 }
  else if (fmt === 'MM/DD/YYYY')                  { m = p1; d = p2; y = p3 }
  else if (fmt === 'YYYY-MM-DD')                  { y = p1; m = p2; d = p3 }
  else                                            { d = p1; m = p2; y = p3 }

  if (!y || !m || !d) return null
  if (y.length === 2) y = (Number(y) >= 70 ? '19' : '20') + y
  const yN = Number(y), mN = Number(m), dN = Number(d)
  if (!yN || !mN || !dN || mN > 12 || dN > 31) return null
  return `${String(yN).padStart(4,'0')}-${String(mN).padStart(2,'0')}-${String(dN).padStart(2,'0')}`
}

const _CURRENCY_CODE = /^([-+]?)(?:ILS|NIS|USD|EUR|GBP|CHF|JPY|CAD|AUD)(?=[-+\d(])|([\d)+-])(?:ILS|NIS|USD|EUR|GBP|CHF|JPY|CAD|AUD)$/i

function parseAmountValue(raw) {
  if (raw == null || raw === '') return null
  if (typeof raw === 'number' && isFinite(raw)) return raw
  // Everything that is not part of the number: direction marks, spaces, the
  // currency as a symbol ("₪50"), a code ("ILS 50") or a word ("50 ש״ח").
  let s = String(raw).replace(_BIDI_MARKS, '').replace(/\s/g, '')
    .replace(/[\u2010-\u2013\u2212]/g, '-')
    .replace(/[₪$€£]/g, '').replace(/ש["'״׳]{0,2}ח/g, '')
    .replace(_CURRENCY_CODE, '$1$2')
  if (!s) return null

  // Accounting negatives: (1,234.56) or [1,234.56]
  let negative = false
  if ((/^\(.*\)$/.test(s)) || (/^\[.*\]$/.test(s))) { negative = true; s = s.slice(1, -1) }
  // The minus may stand on either side: "-100", and "100-" as Hebrew systems print it.
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1) }
  else if (/\d-$/.test(s)) { negative = !negative; s = s.slice(0, -1) }
  s = s.replace(/^\+|\+$/g, '')

  // Heuristic: if both . and , appear, the rightmost is the decimal.
  const lastDot = s.lastIndexOf('.')
  const lastCom = s.lastIndexOf(',')
  if (lastDot >= 0 && lastCom >= 0) {
    if (lastDot > lastCom) s = s.replace(/,/g, '')        // US: 1,234.56
    else                   s = s.replace(/\./g, '').replace(',', '.')  // EU: 1.234,56
  } else if (lastCom >= 0 && lastDot < 0) {
    // Only commas — ambiguous. If there are 3 digits after the last comma -> thousands.
    const tail = s.slice(lastCom + 1)
    if (/^\d{3}$/.test(tail)) s = s.replace(/,/g, '')
    else                       s = s.replace(',', '.')
  }
  const n = parseFloat(s)
  if (!isFinite(n)) return null
  return negative ? -Math.abs(n) : n
}

// ===== MAIN PARSER =====
// Apply a template to extracted rows. Returns { transactions, stats }.
// Transaction shape matches Gemini's output so downstream code is agnostic.
// Some sources (e.g. MAX credit statements) stack several tables in one sheet,
// each with its OWN header row and a slightly different column layout — the
// off-cycle table inserts a "תאריך חיוב" column, the FX table adds currency
// columns. A single fixed index-map therefore mis-aligns every section after
// the first. To stay robust we re-resolve column indices by matching each
// section's header LABELS (taken from the primary header) whenever a new
// header row appears mid-sheet.
// NOTE: distinct from _normHeaderCell above — this one preserves case and
// punctuation because section-header labels are matched by exact cell text.
function _normHeaderLabel(s) { return String(s ?? '').replace(/\s+/g, ' ').trim() }

// Build { field: label } from the template's mapped indices applied to the
// primary header row — the labels we'll hunt for in later section headers.
function _templateFieldLabels(columns, headerRow) {
  const at = idx => (idx == null ? null : _normHeaderLabel(headerRow[idx]) || null)
  return {
    date:        at(columns.date?.index),
    vendor:      at(columns.vendor?.index),
    description: at(columns.description?.index),
    category:    at(columns.category?.index),
    chargeDate:  at(columns.chargeDate?.index),
    amount:      at(columns.amount?.index),
    debit:       at(columns.amount?.debitIndex),
    credit:      at(columns.amount?.creditIndex),
  }
}

// A row is a section header if one of its cells exactly matches the (required)
// date label — data rows hold a date VALUE there, never the label text.
function _isSectionHeaderRow(row, labels) {
  if (!labels.date) return false
  return row.some(c => _normHeaderLabel(c) === labels.date)
}

// Re-resolve indices for this section by locating each field's label in its
// header row; keep the previous index when a label isn't found.
function _remapColumnsToHeader(baseColumns, headerRow, labels) {
  const find = label => {
    if (!label) return null
    const i = headerRow.findIndex(c => _normHeaderLabel(c) === label)
    return i >= 0 ? i : null
  }
  const c = JSON.parse(JSON.stringify(baseColumns))
  const setIdx = (obj, key, label) => { const i = find(label); if (i != null && obj) obj[key] = i }
  setIdx(c.date, 'index', labels.date)
  setIdx(c.vendor, 'index', labels.vendor)
  setIdx(c.description, 'index', labels.description)
  setIdx(c.category, 'index', labels.category)
  setIdx(c.chargeDate, 'index', labels.chargeDate)
  if (c.amount) {
    setIdx(c.amount, 'index', labels.amount)
    setIdx(c.amount, 'debitIndex', labels.debit)
    setIdx(c.amount, 'creditIndex', labels.credit)
  }
  return c
}

function parseWithTemplate(rows, template) {
  let { columns, headerRowIndex = 0, skipFooterRows = 0 } = template
  const dataRows = rows.slice(headerRowIndex + 1, rows.length - (skipFooterRows || 0))

  // If the saved template predates chargeDate support (or the user never mapped
  // the column), auto-detect it from the header now so immediate-charge rows
  // (where יום חיוב = purchase date) land in the right billing month without
  // requiring the user to recreate or edit their template.
  if (!columns.chargeDate) {
    const _CD_PATS = ['תאריך חיוב', 'מועד חיוב', 'יום חיוב', 'charge date', 'billing date']
    const hdr = rows[headerRowIndex] || []
    const cdIdx = hdr.findIndex(c => _CD_PATS.some(p => _normHeaderCell(c).includes(p)))
    if (cdIdx >= 0) columns = { ...columns, chargeDate: { index: cdIdx } }
  }

  const labels = _templateFieldLabels(columns, rows[headerRowIndex] || [])
  let cur = columns  // active mapping; switches when a new section header appears

  const stats = { total: dataRows.length, parsed: 0, skipped: 0, skippedReasons: {} }
  const skip = (reason) => { stats.skipped++; stats.skippedReasons[reason] = (stats.skippedReasons[reason]||0) + 1 }

  const transactions = []
  let _rowOffset = headerRowIndex  // absolute index of `row` within `rows`
  for (const row of dataRows) {
    _rowOffset++
    // Empty row?
    if (!row || row.every(c => c == null || String(c).trim() === '')) { skip('ריקה'); continue }

    // New section header → re-map columns for the rows that follow, skip it.
    if (_isSectionHeaderRow(row, labels)) { cur = _remapColumnsToHeader(columns, row, labels); skip('כותרת מקטע'); continue }

    const columns_ = cur
    const dateRaw = row[columns_.date?.index]
    const date = parseDateValue(dateRaw, columns_.date?.format)
    if (!date) { skip('תאריך לא תקין'); continue }

    let amount = null
    if (columns_.amount?.mode === 'debit_credit') {
      const debit  = parseAmountValue(row[columns_.amount.debitIndex])
      const credit = parseAmountValue(row[columns_.amount.creditIndex])
      if (debit && debit !== 0)       amount = -Math.abs(debit)
      else if (credit && credit !== 0) amount = Math.abs(credit)
      else                             amount = null
    } else if (columns_.amount?.mode === 'signed' || !columns_.amount?.mode) {
      // Single signed-amount column. `flipSign` handles sources that use
      // positives for expenses.
      amount = parseAmountValue(row[columns_.amount?.index])
      if (amount != null && columns_.amount?.flipSign) amount = -amount
    }
    if (amount == null || amount === 0) { skip('סכום לא תקין'); continue }

    const vendor = columns_.vendor?.index != null ? String(row[columns_.vendor.index] ?? '').trim() : ''
    if (!vendor) { skip('ספק חסר'); continue }

    const description = columns_.description?.index != null ? String(row[columns_.description.index] ?? '').trim() : ''
    const category    = columns_.category?.index    != null ? String(row[columns_.category.index]    ?? '').trim() : ''

    // Optional explicit "charge date" column on CC bills. If present and parsable,
    // we surface it on the row; getTxEffectiveMonth then uses it directly instead
    // of inferring the billing month from billingDay rollover.
    let chargeDate = ''
    if (columns_.chargeDate?.index != null) {
      const cdRaw = row[columns_.chargeDate.index]
      const parsed = parseDateValue(cdRaw, columns_.chargeDate.format || columns_.date?.format)
      if (parsed) chargeDate = parsed
    }

    // Cells the template does NOT map to a known field (e.g. a "פירוט"/"הערות"
    // column the user chose to ignore) can still hold the Bit/Paybox recipient.
    // Stash them so enrichment can surface the recipient as a NOTE. We use only
    // unmapped cells (date/amount/vendor/category/chargeDate/description are
    // excluded) so account names, categories etc. don't leak into the name.
    const _mappedIdx = new Set([
      columns_.date?.index,
      columns_.amount?.index, columns_.amount?.debitIndex, columns_.amount?.creditIndex,
      columns_.vendor?.index, columns_.category?.index,
      columns_.chargeDate?.index, columns_.description?.index,
    ].filter(i => i != null))
    const _detectText = row
      .map((c, i) => (_mappedIdx.has(i) ? '' : String(c ?? '').trim()))
      .filter(Boolean)
      .join(' ')

    // Signature of the RAW row, before any interpretation. Two exports of the
    // same statement from the same system produce byte-identical rows, so this
    // identifies a re-import outright — no field-by-field scoring needed.
    const _rowSig = (typeof txmRowSignature === 'function') ? txmRowSignature(row) : ''

    transactions.push({
      date,
      amount,
      vendor,
      description,
      type: amount > 0 ? 'income' : 'expense',
      category,
      ...(chargeDate ? { chargeDate } : {}),
      ...(_detectText ? { _detectText } : {}),
      ...(_rowSig ? { _rowSig } : {}),
      _rowIndex: _rowOffset,
    })
    stats.parsed++
  }

  return { transactions, stats }
}

// Try to auto-detect the header row: first row with ≥3 non-empty cells
// that are mostly non-numeric (labels, not data).
function guessHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const r = rows[i] || []
    const nonEmpty = r.filter(c => c != null && String(c).trim() !== '')
    if (nonEmpty.length < 3) continue
    const numericCount = nonEmpty.filter(c => {
      const n = parseAmountValue(c)
      return n != null && !isNaN(n)
    }).length
    if (numericCount / nonEmpty.length < 0.5) return i
  }
  return 0
}
