// ===== SOURCE DOCUMENTS =====
// Until now the app stored derived transactions and threw the source away.
// That is why "have I already imported this line?" was unanswerable: every
// re-parse produced a slightly different derivation and there was nothing
// stable to compare against. This module keeps the source.
//
// Split by cost:
//   * localStorage `finSourceDocs` — one small record per imported file
//     (content hash, detected account, detected cycle, row signatures).
//     Small enough to live in the Drive backup, and sufficient for dedup.
//   * IndexedDB `finSourceRows`    — the raw rows, for audit and re-parsing.
//     Local only, pruned by age. Losing it degrades nothing but forensics.
//
// The payoff is that re-uploading a file you already imported is answered
// outright, before a single row is interpreted.

const SRC_DOCS_KEY = 'finSourceDocs'
const SRC_MAX_DOCS = 400          // ~1 file/day for a year across all accounts
const SRC_IDB_NAME = 'finSourceRows'

function getSourceDocs()      { return DB.get(SRC_DOCS_KEY, []) }
function saveSourceDocs(list) { DB.set(SRC_DOCS_KEY, list) }

// ---------- file identity ----------

// SHA-256 of the file bytes when the platform offers it, else a cheap rolling
// hash. Either way the same bytes always produce the same id, which is all the
// "already imported this file" check needs.
async function fileContentHash(file) {
  const buf = await file.arrayBuffer()
  try {
    if (globalThis.crypto?.subtle) {
      const d = await crypto.subtle.digest('SHA-256', buf)
      return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {}
  const bytes = new Uint8Array(buf)
  let h = 0
  for (let i = 0; i < bytes.length; i++) h = (Math.imul(31, h) + bytes[i]) | 0
  return 'r' + Math.abs(h).toString(36) + '-' + bytes.length.toString(36)
}

// A file whose rows were all removed since (one by one, or by taking the other
// device's data) is not here any more: calling it known left no way to bring them back.
function isDocStillHere(doc) {
  return !(doc.txCount > 0) || getTransactions().some(t => t.srcDoc === doc.id || (!t.srcDoc && t.sourceFile && t.sourceFile === doc.filename))
}

function findSourceDocByHash(contentHash) {
  if (!contentHash) return null
  return getSourceDocs().find(d => d.contentHash === contentHash) || null
}

function recordSourceDoc(doc) {
  const docs = getSourceDocs()
  const existing = docs.findIndex(d => d.contentHash === doc.contentHash)
  let rec = { id: doc.id || genId(), importedAt: Date.now(), ...doc }
  // The same file again keeps its first id — and the caller must be told that
  // id: the rows it saves next point at it.
  if (existing >= 0) rec = docs[existing] = { ...docs[existing], ...rec, id: docs[existing].id }
  else docs.push(rec)
  // Keep the log bounded; oldest first.
  docs.sort((a, b) => (a.importedAt || 0) - (b.importedAt || 0))
  while (docs.length > SRC_MAX_DOCS) docs.shift()
  saveSourceDocs(docs)
  return rec
}

// ---------- raw rows (IndexedDB, best effort) ----------

function _srcOpenDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    const req = indexedDB.open(SRC_IDB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('rows')) req.result.createObjectStore('rows', { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Never let a storage failure block an import — the row signatures in
// localStorage carry the dedup work on their own.
async function putSourceRows(docId, rows) {
  try {
    const db = await _srcOpenDb()
    await new Promise((res, rej) => {
      const tx = db.transaction('rows', 'readwrite')
      tx.oncomplete = res; tx.onerror = () => rej(tx.error)
      tx.objectStore('rows').put({ id: docId, rows })
    })
    return true
  } catch (err) {
    console.warn('source rows not persisted:', err?.message)
    return false
  }
}

async function getSourceRows(docId) {
  try {
    const db = await _srcOpenDb()
    return await new Promise((res, rej) => {
      const req = db.transaction('rows').objectStore('rows').get(docId)
      req.onsuccess = () => res(req.result?.rows || null)
      req.onerror = () => rej(req.error)
    })
  } catch { return null }
}

// Drop stored rows for documents no longer in the log.
async function pruneSourceRows() {
  try {
    const live = new Set(getSourceDocs().map(d => d.id))
    const db = await _srcOpenDb()
    const keys = await new Promise((res, rej) => {
      const req = db.transaction('rows').objectStore('rows').getAllKeys()
      req.onsuccess = () => res(req.result || []); req.onerror = () => rej(req.error)
    })
    const dead = keys.filter(k => !live.has(k))
    if (!dead.length) return 0
    await new Promise((res, rej) => {
      const tx = db.transaction('rows', 'readwrite')
      tx.oncomplete = res; tx.onerror = () => rej(tx.error)
      dead.forEach(k => tx.objectStore('rows').delete(k))
    })
    return dead.length
  } catch { return 0 }
}

// ---------- dates an earlier version misread ----------
// Until 1.55.0 two kinds of date cells were read wrong, and stored that way:
//   * in Israel's time zone a real date cell came out as 23:59:20 of the day
//     before, so every row of an .xlsx was stored one day early;
//   * in a web page saved as .xls, "05/11/2026" came out as 11 May, while the
//     dates whose day is above 12 stayed text and were read right.
// The raw rows are still on the device that imported them, so a stored date can
// be checked against its own cell. Only a date that is still exactly what the
// misread cell gave is changed — one that was corrected by hand is left alone.

const _MISREAD_KEY = 'excelDateDocs'   // ids of the documents with such cells; stays on this device

// The columns read month-first, or null when nothing in the file was misread.
function _misreadColumns(rows) {
  const swapped = new Set()
  let late = false
  const width = Math.max(0, ...rows.map(r => (r || []).length))
  const lines = rows.filter(_looksLikeTxRow)
  for (let c = 0; c < width; c++) {
    const cells = lines.map(r => r[c])
    const dates = cells.filter(v => v instanceof Date)
    if (dates.some(d => d.getHours() === 23 && d.getMinutes() === 59)) late = true
    // Every date that came out as a date has a month for a day, and the rest of
    // the column is text with a day above 12: the mark of a month-first reading.
    const text = cells.some(v => /^(1[3-9]|2\d|3[01])[\/.\-](0?[1-9]|1[0-2])[\/.\-]\d{2,4}$/.test(String(v ?? '').trim()))
    if (text && dates.length && dates.every(d => Number(parseDateValue(d).slice(8)) <= 12)) swapped.add(c)
  }
  return late || swapped.size ? swapped : null
}

async function repairExcelDates() {
  let ids = null
  try { ids = JSON.parse(localStorage.getItem(_MISREAD_KEY)) } catch {}
  const docs = getSourceDocs()
  const found = new Map()
  for (const doc of Array.isArray(ids) ? docs.filter(d => ids.includes(d.id)) : docs) {
    const rows = await getSourceRows(doc.id)
    const swapped = rows && _misreadColumns(rows)
    if (swapped) found.set(doc.id, { doc, rows, swapped, txs: [] })
  }
  if (!Array.isArray(ids)) localStorage.setItem(_MISREAD_KEY, JSON.stringify([...found.keys()]))
  if (!found.size) return 0

  // From here on nothing waits, so no change made meanwhile can be lost.
  const all = getTransactions()
  const known = new Set(docs.map(d => d.id))
  const byName = new Map([...found.values()].map(f => [f.doc.filename, f]))
  for (const t of all) {
    if (t.srcRow == null) continue
    const f = found.get(t.srcDoc) || (known.has(t.srcDoc) ? null : byName.get(t.sourceFile))
    if (f && f.rows[t.srcRow]) f.txs.push(t)
  }
  const accounts = new Map(getAccounts().map(a => [a.id, a]))
  const fixed = new Map()
  for (const f of found.values()) {
    // The column a field was read from is the one that agrees with it most often.
    const columnOf = field => {
      const hits = new Map()
      for (const t of f.txs) f.rows[t.srcRow].forEach((c, i) => {
        if (c instanceof Date && _iso(c) === t[field]) hits.set(i, (hits.get(i) || 0) + 1)
      })
      return [...hits].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? -1
    }
    const right = (t, field, col) => {
      const cell = f.rows[t.srcRow][col]
      if (!(cell instanceof Date) || _iso(cell) !== t[field]) return t[field]
      const iso = parseDateValue(cell)
      return f.swapped.has(col) ? `${iso.slice(0, 4)}-${iso.slice(8)}-${iso.slice(5, 7)}` : iso
    }
    const dateCol = columnOf('date'), chargeCol = columnOf('chargeDate')
    for (const t of f.txs) {
      const date = right(t, 'date', dateCol)
      let chargeDate = right(t, 'chargeDate', chargeCol)
      if (date === t.date && chargeDate === t.chargeDate) continue
      const acc = accounts.get(t.accountId)
      const card = acc?.type === 'credit_card'
      // The billing month and an instalment's charge date follow only if they
      // were themselves derived from the date that was wrong.
      const cycle = (d, c) => c ? billingMonthForChargeDate(c, acc.billingDay)
        : card && !t.immediateCharge ? getTxEffectiveMonth({ date: d, accountId: t.accountId }) : d.slice(0, 7)
      const stated = card && !t.immediateCharge && (f.doc.billingMonths || []).length < 2
      const fromCharge = card && chargeCol >= 0 && t.chargeDate && !t.immediateCharge
      let billingMonth = t.billingMonth
      if (billingMonth && !stated && billingMonth === cycle(t.date, fromCharge ? t.chargeDate : '')) {
        billingMonth = cycle(date, fromCharge ? chargeDate : '')
      }
      if (t.installmentCurrent && chargeCol < 0 && t.chargeDate && t.billingMonth
          && t.chargeDate === _installmentChargeDate(t.date, t.billingMonth, acc?.billingDay)) {
        chargeDate = _installmentChargeDate(date, billingMonth, acc?.billingDay)
      }
      fixed.set(t.id, { ...t, date, ...(chargeDate ? { chargeDate } : {}), ...(billingMonth ? { billingMonth } : {}) })
    }
  }
  if (!fixed.size) return 0
  if (typeof writeLocalSnapshot === 'function') writeLocalSnapshot('pre-dates', collectBackupData())
  if (!DB.set('finTransactions', all.map(t => fixed.get(t.id) || t))) return 0
  if (typeof UK_rerenderActiveScreen === 'function') UK_rerenderActiveScreen()
  toast(fixed.size === 1 ? 'תוקן תאריך של עסקה אחת שנקרא לא נכון מקובץ אקסל'
    : `תוקנו התאריכים של ${countOf(fixed.size, '', 'עסקאות')} שנקראו לא נכון מקובצי אקסל`, { duration: 9000 })
  return fixed.size
}

// ---------- statement scope ----------
// A credit-card statement states which bill it is, in its own preamble. Reading
// it is far better than the old approach of guessing the cycle from the latest
// transaction date, which produced a different answer for the same rows
// depending on what else happened to be in the file.

const _SRC_HEB_MONTHS = {
  'ינואר': 1, 'פברואר': 2, 'מרץ': 3, 'מרס': 3, 'אפריל': 4, 'מאי': 5, 'יוני': 6,
  'יולי': 7, 'אוגוסט': 8, 'ספטמבר': 9, 'אוקטובר': 10, 'נובמבר': 11, 'דצמבר': 12,
}

function _srcMonthOf(y, m) {
  if (!y || !m || m < 1 || m > 12) return ''
  return `${y}-${String(m).padStart(2, '0')}`
}

// Scans free text (statement preamble / filename) for an explicit statement
// period. Returns { month, source } or null. Ordered most-specific first: an
// explicit charge date beats a bare month name.
function detectStatementScope(text) {
  const s = String(text || '').replace(/\s+/g, ' ')
  if (!s) return null

  const MONTHS = Object.keys(_SRC_HEB_MONTHS).join('|')

  // "מועד חיוב 10/06/2026" / "חיוב לתאריך 10.06.2026" / "לחיוב ב-10/06/26"
  const chargeRe = new RegExp(
    '(?:מועד\\s*חיוב|תאריך\\s*ה?חיוב|חיוב\\s*לתאריך|לחיוב\\s*בתאריך|לחיוב\\s*ב|לתשלום\\s*בתאריך' +
    '|יום\\s*חיוב|סה["״׳\'`]?כ\\s*לחיוב|billing\\s*date|statement\\s*date)' +
    '\\D{0,12}(\\d{1,2})[\\/.\\-](\\d{1,2})[\\/.\\-](\\d{2,4})', 'i')
  const cm = s.match(chargeRe)
  if (cm) {
    let y = Number(cm[3]); if (y < 100) y += 2000
    const month = _srcMonthOf(y, Number(cm[2]))
    if (month) return { month, source: 'charge-date', chargeDay: Number(cm[1]) }
  }

  // "עסקאות לחודש יוני 2026" / "פירוט לחודש 06/2026"
  const hm = s.match(new RegExp(`לחודש\\s*(${MONTHS})\\s*(\\d{4})`))
  if (hm) {
    const month = _srcMonthOf(Number(hm[2]), _SRC_HEB_MONTHS[hm[1]])
    if (month) return { month, source: 'month-name' }
  }
  // "לחודש 06/2026" / "חיוב 06/2026" / "חודש 06/2026" / "תקופה 06.2026"
  const nm = s.match(/(?:לחודש|חודש|חיוב|תקופה|תשלום)\s*(\d{1,2})[\/.\-](\d{4})/)
  if (nm) {
    const month = _srcMonthOf(Number(nm[2]), Number(nm[1]))
    if (month) return { month, source: 'month-number' }
  }

  // A period range — the cycle is the month the range ENDS in.
  const rangeRe = /(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\s*(?:עד|-|–|until)\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/
  const rm = s.match(rangeRe)
  if (rm) {
    let y = Number(rm[6]); if (y < 100) y += 2000
    const month = _srcMonthOf(y, Number(rm[5]))
    if (month) return { month, source: 'period-range' }
  }

  // Weakest: a bare Hebrew month and year anywhere in the preamble
  // ("חיוב אוגוסט 2026", "עסקאות אוגוסט 2026"). Ranked last because it carries
  // no statement of what the month MEANS — but the preamble is a handful of
  // title lines, so a month named there is overwhelmingly the report's own.
  const bm = s.match(new RegExp(`(?:^|[^א-ת])(${MONTHS})\\s+(\\d{4})`))
  if (bm) {
    const month = _srcMonthOf(Number(bm[2]), _SRC_HEB_MONTHS[bm[1]])
    if (month) return { month, source: 'bare-month-name' }
  }
  return null
}

// A statement that prints its charge date as a bare cell, with no adjacent
// label the keyword patterns can latch onto — MAX puts 10/08/2026 alone at the
// top of the sheet. The date is still identifiable by position in time: a
// charge date falls after every purchase it bills, and not long after.
//
// `notBefore` is the latest transaction date in the file. Candidates earlier
// than that are purchases, not charge dates. The earliest qualifying date wins,
// so a "next charge" line further down the sheet can't displace this bill's.
const _SRC_MAX_CHARGE_LAG_DAYS = 75

function detectScopeFromLooseDates(text, notBefore) {
  const s = String(text || '')
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(String(notBefore))) return null
  const floor = Date.parse(notBefore + 'T00:00:00Z')
  const ceiling = floor + _SRC_MAX_CHARGE_LAG_DAYS * 86400000
  let best = null
  for (const m of s.matchAll(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/g)) {
    let y = Number(m[3]); if (y < 100) y += 2000
    const mo = Number(m[2]), d = Number(m[1])
    if (!y || mo < 1 || mo > 12 || d < 1 || d > 31) continue
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const t = Date.parse(iso + 'T00:00:00Z')
    if (isNaN(t) || t < floor || t > ceiling) continue
    if (!best || t < best.t) best = { t, iso, day: d, month: `${y}-${String(mo).padStart(2, '0')}` }
  }
  if (!best) return null
  return { month: best.month, source: 'loose-charge-date', chargeDay: best.day, chargeDate: best.iso }
}

// The preamble is everything above the table header, where issuers print the
// card number and the billing period. Joined into one string for scanning.
function statementPreamble(rows, headerRowIndex) {
  const upTo = Math.max(0, Math.min(headerRowIndex ?? 0, rows.length))
  return rows.slice(0, upTo)
    .map(r => (r || []).map(c => String(c ?? '').trim()).filter(Boolean).join(' '))
    .filter(Boolean)
    .join(' | ')
}

// Everything in the file that is NOT a transaction: the preamble, the section
// headers of a multi-table statement, and the totals in the footer.
//
// Looking only above the first header row is not enough. Issuers stack several
// tables in one sheet — one file here skipped nine section headers — and the
// line that states the billing period often sits between those sections or in
// a footer, well below where the preamble ends. Rows that parsed into
// transactions are excluded, so a date inside the data can never be mistaken
// for the statement's own period.
function statementChromeText(rows, parsedRowIndices) {
  if (!Array.isArray(rows)) return ''
  const used = parsedRowIndices instanceof Set ? parsedRowIndices : new Set(parsedRowIndices || [])
  const out = []
  for (let i = 0; i < rows.length; i++) {
    if (used.has(i)) continue
    const text = (rows[i] || []).map(c => String(c ?? '').trim()).filter(Boolean).join(' ')
    if (text) out.push(text)
  }
  return out.join(' | ')
}

// ---------- account identification ----------
// Accounts carry `identifiers`: card last-4 digits, bank account numbers. The
// system learns them — on a confirmed import the identifier found in the file
// is attached to the chosen account, so the next file of that shape needs no
// question at all.

function accountIdentifiers(acc) {
  return (acc.identifiers || []).map(s => normalizeAccountIdentifier(s)).filter(Boolean)
}

// Digits only; a bank account written "12-345-678" and "12345678" are the same
// account. Card identifiers keep only the last 4 digits.
function normalizeAccountIdentifier(raw) {
  const digits = String(raw || '').replace(/\D/g, '')
  if (digits.length < 4) return ''
  return digits
}

function _srcIdentifierVariants(digits) {
  const out = new Set([digits])
  if (digits.length > 4) out.add(digits.slice(-4))
  return out
}

// Pull candidate identifiers out of statement text. A bare 4-digit number is
// far too common to trust, so a keyword must appear alongside it.
function extractAccountIdentifiers(text) {
  const s = String(text || '').replace(/\s+/g, ' ')
  const found = []
  const push = (raw, kind, conf) => {
    const n = normalizeAccountIdentifier(raw)
    if (n && !found.some(f => f.value === n)) found.push({ value: n, kind, confidence: conf })
  }

  // Masked card numbers: ****1234 / XXXX-XXXX-XXXX-1234 / 4580****1234
  for (const m of s.matchAll(/(?:[*xX•·]{2,}[\s\-]?){1,4}(\d{4})\b/g)) push(m[1], 'card', 'high')
  // "כרטיס 1234" / "כרטיס 4580123412341234" / "card 1234". The digit run is
  // captured whole — normalization keeps every digit and matching also tries
  // the last four, so a full PAN in the file still finds an account that was
  // only ever told the last four.
  // The gap allows for a full card description between the word and the number
  // ("כרטיס: MAX מאסטרקארד חיוב מיידי - 7519"). Only non-digits may intervene,
  // so a longer reach can't skip over an unrelated number to find this one.
  for (const m of s.matchAll(/(?:כרטיס|card)\D{0,40}?(\d{4,19})\b/g)) push(m[1], 'card', 'high')
  for (const m of s.matchAll(/(?:מסתיים|ending|last)\D{0,12}?(\d{4})\b/gi)) push(m[1], 'card', 'high')
  for (const m of s.matchAll(/(\d{4})\s*(?:ספרות\s*אחרונות)/g)) push(m[1], 'card', 'high')
  // Bank accounts: "חשבון 12-345-678" / "מספר חשבון 123456" / "ח-ן 123456"
  for (const m of s.matchAll(/(?:מספר\s*חשבון|חשבון|ח["״׳'`]?ן|account)\D{0,10}?(\d{2,3}[-\s]\d{3}[-\s]\d{3,9}|\d{5,12})\b/g)) {
    push(m[1], 'account', 'high')
  }
  return found
}

// Match extracted identifiers against the configured accounts.
// Returns { accountId, identifier, confidence } or null. Ambiguity — two
// accounts claiming the same identifier — resolves to null so the user picks.
function matchAccountByIdentifiers(identifiers, accounts) {
  if (!identifiers?.length || !accounts?.length) return null
  const hits = []
  for (const cand of identifiers) {
    const variants = _srcIdentifierVariants(cand.value)
    for (const acc of accounts) {
      for (const known of accountIdentifiers(acc)) {
        const knownVariants = _srcIdentifierVariants(known)
        const overlap = [...variants].some(v => knownVariants.has(v))
        if (overlap) hits.push({ accountId: acc.id, identifier: cand.value, confidence: cand.confidence })
      }
    }
  }
  if (!hits.length) return null
  const uniqueAccounts = new Set(hits.map(h => h.accountId))
  if (uniqueAccounts.size > 1) return null
  return hits[0]
}

// Full identification ladder for a structured file. Deterministic sources only;
// the AI step lives in the import flow and runs solely when this returns null.
//   1. identifiers printed in the statement preamble
//   2. identifiers in the filename
//   3. the profile/template this file matched, if it is bound to an account
function identifyAccountForFile({ preamble, filename, template, accounts }) {
  const fromText = matchAccountByIdentifiers(extractAccountIdentifiers(preamble), accounts)
  if (fromText) return { ...fromText, via: 'statement' }

  const fromName = matchAccountByIdentifiers(extractAccountIdentifiers(filename), accounts)
  if (fromName) return { ...fromName, via: 'filename' }

  if (template?.accountId && accounts.some(a => a.id === template.accountId)) {
    return { accountId: template.accountId, identifier: null, confidence: 'medium', via: 'template' }
  }
  return null
}

// Attach a newly-confirmed identifier to an account so the next file of the
// same shape is recognised without asking.
function learnAccountIdentifier(accountId, identifier) {
  const norm = normalizeAccountIdentifier(identifier)
  if (!norm) return false
  const accs = getAccounts()
  const acc = accs.find(a => a.id === accountId)
  if (!acc) return false
  const known = new Set(acc.identifiers || [])
  if (known.has(norm)) return false
  acc.identifiers = [...known, norm]
  DB.set('finAccounts', accs)
  if (typeof invalidateAccountCache === 'function') invalidateAccountCache()
  return true
}
