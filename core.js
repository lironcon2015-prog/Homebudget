// ===== CORE HELPERS =====
// Source of truth for counting income/expenses (fixes double-counting)
//
// P&L PHILOSOPHY: the checking account (and cash) is the authoritative source
// of real income/expenses. Credit-card and savings/investment account transactions
// are detail lines — they move money around but don't represent a fresh expense
// from the user's perspective. Only the bank-level debit to a CC counts as an
// expense; the detailed CC statement rows are informational (category breakdown,
// balance tracking) but excluded from P&L totals to avoid double counting.
//
// Transfers never count in P&L (they're movements between owned accounts).
//
// REFUNDS ARE A THIRD FLOW (since 1.47.0). They are neither income nor a
// negative expense: they get their own line/bucket everywhere they surface.
// The reason is that a refund almost never lands in the month (or the payment
// plan) of the expense it refunds — a purchase split over six installments can
// be refunded in cash next week. Netting it into the expense side therefore
// made one month look expensive and another artificially cheap, and made a
// category read as if the money had never gone out. Cash-flow attribution stays
// honest: every row sits in the month its money actually moved, and the
// PRESENTATION separates refunds instead.
//   expenses = gross outflow · refunds = credits back · net = inc - exp + ref
// Net is identical to what the old netting produced; only the two sides split.

const PL_ACCOUNT_TYPES = new Set(['checking', 'cash'])
const ACCOUNT_TYPE_NAMES = { checking: 'עו"ש', cash: 'מזומן', credit_card: 'כרטיס אשראי', savings: 'חיסכון', investment: 'השקעות' }

let _plAcctIdsCache = null
let _plAcctIdsCacheTs = 0
function _getPLAccountIds() {
  const now = Date.now()
  if (!_plAcctIdsCache || now - _plAcctIdsCacheTs > 500) {
    _plAcctIdsCache = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id))
    _plAcctIdsCacheTs = now
  }
  return _plAcctIdsCache
}
function invalidatePLCache() { _plAcctIdsCache = null }

let _accInfoCache = null
let _accInfoCacheTs = 0
function _getAccountInfo(accountId) {
  const now = Date.now()
  if (!_accInfoCache || now - _accInfoCacheTs > 500) {
    _accInfoCache = new Map(getAccounts().map(a => [a.id, { type: a.type, billingDay: a.billingDay }]))
    _accInfoCacheTs = now
  }
  return _accInfoCache.get(accountId) || null
}
function invalidateAccountCache() { _accInfoCache = null }

function isPLTransaction(t) { return _getPLAccountIds().has(t.accountId) }

// The refunds bucket is a DISPLAY bucket, not a category: the refund row keeps
// its own category (health, car…) so the drill-down can still say what was
// refunded. Turning it into a real category would have thrown that away.
const REFUND_BUCKET_ID = '__refunds__'
const REFUND_BUCKET_NAME = 'החזרים'
const REFUND_BUCKET_COLOR = '#38bdf8'

const TX_TYPE_LABELS = { income: 'הכנסה', expense: 'הוצאה', transfer: 'העברה', refund: 'החזר' }
// A balance adjustment is a transfer without another side: it moves the balance
// and is neither income nor expense, so every rule about transfers fits it.
function txTypeLabel(t) {
  return t.type === 'transfer' && t.balanceAdjustment ? 'התאמת יתרה' : TX_TYPE_LABELS[t.type] || t.type || ''
}

function isCountedIncome(t)  { return isPLTransaction(t) && t.amount > 0 && t.type !== 'transfer' && t.type !== 'refund' }
function isCountedExpense(t) { return isPLTransaction(t) && t.amount < 0 && t.type !== 'transfer' }
function isCountedRefund(t)  { return isPLTransaction(t) && t.type === 'refund' && t.amount > 0 }

function countedExpenseAmount(t) {
  if (!isPLTransaction(t)) return 0
  if (t.type === 'refund' && t.amount > 0) return 0
  if (t.amount < 0 && t.type !== 'transfer') return Math.abs(t.amount)
  return 0
}

// Positive = money that came back. A refund row with a NEGATIVE amount is a
// mislabelled outflow and stays on the expense side (see countedExpenseAmount).
function countedRefundAmount(t) { return isCountedRefund(t) ? t.amount : 0 }

function sumIncome(txs)   { return txs.filter(isCountedIncome).reduce((s,t)=>s+t.amount,0) }
function sumExpenses(txs) { return txs.reduce((s,t)=>s+countedExpenseAmount(t),0) }
function sumRefunds(txs)  { return txs.reduce((s,t)=>s+countedRefundAmount(t),0) }
function sumNet(txs)      { return sumIncome(txs) - sumExpenses(txs) + sumRefunds(txs) }

// ===== "HIDDEN SAVINGS" — expense categories tagged isSavings =====
// A user can mark any expense category as isSavings=true via the category
// editor. Amounts in those categories are still real outflows (money left
// the checking account), so we keep them in sumExpenses by default — but
// they represent money the user *kept* (moved to savings/investment/etc.)
// rather than consumed. These helpers let us present that separately.
let _savingsCatCache = null
let _savingsCatCacheTs = 0
function getSavingsCategoryIds() {
  const now = Date.now()
  if (!_savingsCatCache || now - _savingsCatCacheTs > 500) {
    _savingsCatCache = new Set(getCategories().filter(c => c.isSavings).map(c => c.id))
    _savingsCatCacheTs = now
  }
  return _savingsCatCache
}
function invalidateSavingsCache() { _savingsCatCache = null }

function isHiddenSavings(t) {
  if (!isPLTransaction(t)) return false
  if (t.type === 'transfer') return false
  if (!(t.amount < 0 || (t.type === 'refund' && t.amount > 0))) return false
  return t.categoryId && getSavingsCategoryIds().has(t.categoryId)
}

// Refunds stay NETTED here, unlike every other sum: this figure is "money the
// user kept", and a refund of a savings deposit means that much was never put
// aside. Splitting it out would have inflated the true-savings-rate numerator
// by the refund while net stayed flat.
function sumHiddenSavings(txs) {
  return txs.reduce((s, t) => s + (isHiddenSavings(t) ? countedExpenseAmount(t) - countedRefundAmount(t) : 0), 0)
}

// ===== "CAPITAL INCOME" — income categories tagged isSavingsReduction =====
// Income that is actually savings depletion (dividends, security sales,
// savings-account withdrawals). Still counted as income in raw sumIncome,
// but the savings-rate calculator subtracts it so the rate reflects only
// true earned income.
let _capitalIncomeCatCache = null
let _capitalIncomeCatCacheTs = 0
function getCapitalIncomeCategoryIds() {
  const now = Date.now()
  if (!_capitalIncomeCatCache || now - _capitalIncomeCatCacheTs > 500) {
    _capitalIncomeCatCache = new Set(getCategories().filter(c => c.isSavingsReduction).map(c => c.id))
    _capitalIncomeCatCacheTs = now
  }
  return _capitalIncomeCatCache
}
function invalidateCapitalIncomeCache() { _capitalIncomeCatCache = null }

function isCapitalIncome(t) {
  return isCountedIncome(t) && t.categoryId && getCapitalIncomeCategoryIds().has(t.categoryId)
}
function sumCapitalIncome(txs) {
  return txs.reduce((s, t) => s + (isCapitalIncome(t) ? t.amount : 0), 0)
}

// ===== WORDS INSIDE FREE TEXT =====
// Is `word` a word of its own in `text`? Merchant and brand names are short and
// live inside unrelated ones: כאל in מיכאל, טן in קטן, stan in Istanbul. A plain
// includes() hid transfers to people named מיכאל as card payments and filed a
// restaurant under fuel. (\b is no help — it only knows Latin letters.)
//
// Hebrew glues one-letter prefixes on, so "לכאל" counts. `glue: false` turns
// that off for words so short that the prefix makes a different one (טן → בטן).
// `open` lets the word continue: "מקדונלד" → "מקדונלדס".
// `text` must be lower-case.
const _wordReCache = new Map()
function _charClass(c) { return /[א-ת]/.test(c) ? 'א-ת' : /[a-z]/.test(c) ? 'a-z' : /\d/.test(c) ? '0-9' : '' }
function textHasWord(text, word, { open = false, glue = true } = {}) {
  const key = `${open ? 1 : 0}${glue ? 1 : 0}${word}`
  let re = _wordReCache.get(key)
  if (!re) {
    const before = _charClass(word[0]), after = _charClass(word[word.length - 1])
    const body = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    re = new RegExp((before ? `(?:^|[^${before}])` : '')
      + (glue && before === 'א-ת' ? '[בלמהוש]?' : '') + body
      + (!open && after ? `(?![${after}])` : ''))
    _wordReCache.set(key, re)
  }
  return re.test(text)
}

// ===== CC LUMP DETECTION (shared by analysis & budget) =====
// A "CC lump" is a bank-side aggregate payment that pays off a CC account.
// We drop it from expense breakdowns ONLY IF that CC account already has
// itemized statement data in the same tx set — otherwise the lump is the
// user's only visibility into the spend and must remain counted.
//
// Detection order (most specific → least):
//   1. explicit `ccPaymentForAccountId` flag set by autoLinkTransfersByPattern.
//   2. vendor/description matches a specific CC account's paymentVendorPatterns.
//   3. vendor/description hits a generic CC keyword → returns `_CC_LUMP_ANY`
//      (we know it's a CC payment but not which card).
const _CC_LUMP_ANY = '__any_cc__'

// A card's learned identifiers (source.js attaches them on every confirmed
// import) as the forms that can appear in a bank payment line: the whole run
// of digits, and its last four.
function _ccIdentifierVariants(identifiers) {
  const out = new Set()
  for (const raw of identifiers || []) {
    const d = String(raw || '').replace(/\D/g, '')
    if (d.length < 4) continue
    out.add(d)
    out.add(d.slice(-4))
  }
  return out
}

// Digit runs printed on the bank line, in the same two forms.
function _ccLineDigitRuns(text) {
  const out = new Set()
  for (const m of String(text || '').matchAll(/\d{4,}/g)) {
    out.add(m[0])
    out.add(m[0].slice(-4))
  }
  return out
}

// Chains whose name IS a card brand. Whole-word matching can't tell them apart.
const _CC_BRAND_LOOKALIKES = /(?:מקס\s*(?:סטוק|ברנר)|max\s*(?:stock|brenner|mara|fashion))/g
function ccBrandInText(text, brand) {
  return textHasWord(text.replace(_CC_BRAND_LOOKALIKES, ' '), brand)
}

let _ccLumpDetectCache = null
let _ccLumpDetectCacheTs = 0
function _getCcLumpDetect() {
  const now = Date.now()
  if (_ccLumpDetectCache && now - _ccLumpDetectCacheTs < 500) return _ccLumpDetectCache
  const ccAccs = getAccounts().filter(a => a.type === 'credit_card')
  const hasCc = ccAccs.length > 0
  const keywords = (hasCc && typeof CC_KEYWORDS !== 'undefined') ? CC_KEYWORDS.map(k => k.toLowerCase()) : []
  const ccAccPatterns = ccAccs.map(a => ({
    id: a.id,
    needles: (a.paymentVendorPatterns || [])
      .map(p => String(p || '').toLowerCase().trim())
      .filter(Boolean),
    // Learned automatically on import — no user configuration involved.
    idents: _ccIdentifierVariants(a.identifiers),
    // Brand words the card's OWN name/institution already carries ("ויזה כאל").
    brands: keywords.filter(k => ccBrandInText(((a.name || '') + ' ' + (a.institution || '')).toLowerCase(), k)),
  }))
  _ccLumpDetectCache = { hasCc, ccAccPatterns, keywords }
  _ccLumpDetectCacheTs = now
  return _ccLumpDetectCache
}
function invalidateCcLumpDetectCache() { _ccLumpDetectCache = null }

// Resolve a bank payment line to a SPECIFIC card. Ladder, most explicit first:
//   1. paymentVendorPatterns — the user said so.
//   2. identifiers[] — the card's digits, learned on every import.
//   3. the card's own name/institution brand word.
// Tiers 2-3 require a UNIQUE candidate: two cards that both fit mean we don't
// know which, and dropping the wrong lump hides real spending. Ambiguity falls
// through to _CC_LUMP_ANY, which is kept. Returns an account id, _CC_LUMP_ANY,
// or null.
function ccResolveCardFromText(text, det) {
  for (const acc of det.ccAccPatterns) {
    if (acc.needles.some(n => text.includes(n))) return acc.id
  }
  const runs = _ccLineDigitRuns(text)
  if (runs.size) {
    const hits = det.ccAccPatterns.filter(a => {
      for (const d of a.idents) if (runs.has(d)) return true
      return false
    })
    if (hits.length === 1) return hits[0].id
  }
  const brandHits = det.ccAccPatterns.filter(a => a.brands.some(b => ccBrandInText(text, b)))
  if (brandHits.length === 1) return brandHits[0].id
  if (det.keywords.some(k => ccBrandInText(text, k))) return _CC_LUMP_ANY
  return null
}

function ccLumpTargetForTx(t) {
  if (t.ccPaymentForAccountId) return t.ccPaymentForAccountId
  if (t.amount >= 0) return null
  if (t.type === 'transfer') return null
  const det = _getCcLumpDetect()
  if (!det.hasCc) return null
  const info = _getAccountInfo(t.accountId)
  if (info && info.type !== 'checking' && info.type !== 'cash') return null
  const text = ((t.vendor || '') + ' ' + (t.description || '')).toLowerCase()
  if (!text.trim()) return null
  return ccResolveCardFromText(text, det)
}

// What each card's own rows add up to, per bill: 'cardId|YYYY-MM' → purchases.
//
// Per bill, not per card. A card with a statement for June and none for July
// used to count as "has detail" for a period holding both, so July's lump — the
// only record of July — vanished from every total over more than one month.
//
// Built from ALL transactions rather than the list being shown: a filtered list
// (one category excluded, one account) must not change whether a bill is covered.
let _ccDetailCache = null
let _ccDetailCacheRev = null
function ccDetailByBill() {
  const rev = (typeof DB.rev === 'function') ? `${DB.rev('finTransactions')}:${DB.rev('finAccounts')}` : null
  if (rev !== null && _ccDetailCache && _ccDetailCacheRev === rev) return _ccDetailCache
  const cards = new Set(getAccounts().filter(a => a.type === 'credit_card').map(a => a.id))
  const out = new Map()
  if (cards.size) {
    for (const t of getTransactions()) {
      if (!cards.has(t.accountId) || !(t.amount < 0) || t.type === 'transfer') continue
      const key = t.accountId + '|' + getTxEffectiveMonth(t)
      out.set(key, (out.get(key) || 0) - t.amount)
    }
  }
  if (rev !== null) { _ccDetailCache = out; _ccDetailCacheRev = rev }
  return out
}

// The bill a bank payment settles: the calendar month it left the account.
// Except around a month's end, where a weekend moves the debit across it — a
// card billing on the 28th can be debited on the 1st.
function _ccLumpBillMonth(t, cardId) {
  const month = getTxEffectiveMonth(t)
  if (t.monthOverride) return month   // the user already said which month it is
  const day = Number(String(t.date || '').slice(8, 10))
  const billingDay = _getAccountInfo(cardId)?.billingDay || 10
  if (billingDay >= 25 && day <= 5) return shiftMonth(month, -1)
  if (billingDay <= 3 && day >= 28) return shiftMonth(month, 1)
  return month
}

// Is the card's own detail enough to stand in for this payment? Half is the
// point where dropping the lump misstates the total less than keeping it. It
// matters where a bill has a few stray rows and no statement: purchases abroad
// are billed in the month they were made, ahead of the statement they came in.
const CC_DETAIL_MIN_SHARE = 0.5
function _ccLumpCovered(t, cardId, detail) {
  const total = detail.get(cardId + '|' + _ccLumpBillMonth(t, cardId)) || 0
  return total > 0 && total >= Math.abs(t.amount) * CC_DETAIL_MIN_SHARE
}

// Waiting for a category. A card payment whose purchases are listed is not: the
// purchases carry the categories.
function needsCategory(t, detail = ccDetailByBill()) {
  return !t.categoryId && t.type !== 'transfer' && !shouldDropCcLump(t, detail)
}

function monthPeriod(month) {
  return { key: 'custom', label: formatMonth(month), start: `${month}-01`, end: `${month}-${_lastDayOf(month)}` }
}

function shouldDropCcLump(t, detail = ccDetailByBill()) {
  const target = ccLumpTargetForTx(t)
  if (!target) return false
  // Generic CC payment (matched a brand keyword but not a SPECIFIC card): we
  // can't tie it to a scraped card, and it's most likely a non-scraped card
  // whose lump is the only record of that spend — so KEEP it (counts as a
  // general credit-card expense in analysis/budget). Only a lump tied to a
  // specific card that has itemized detail for that bill is dropped (its detail
  // rows count instead). To neutralize a scraped card's lump, give that card
  // identifying paymentVendorPatterns (e.g. its 4-digit number) so it matches
  // specifically.
  if (target === _CC_LUMP_ANY) return false
  return _ccLumpCovered(t, target, detail)
}

// A row we can SEE is a credit-card payment but cannot tie to a specific card,
// while at least one card in the set does carry itemized detail. Such a row is
// deliberately KEPT (dropping a lump we can't attribute would hide real
// spending) — but it is exactly the row that used to reappear with no
// explanation, so the UI flags it and offers the one-click link instead of the
// user having to guess why the same charge is listed twice.
function ccLumpNeedsLink(t, detail = ccDetailByBill()) {
  if (detail.size === 0) return false
  if (t.ccPaymentForAccountId) return false
  return ccLumpTargetForTx(t) === _CC_LUMP_ANY
}

// ===== ANALYSIS EXPENSE SCOPE =====
// For the analysis screen's expense breakdown/pie, we want the DETAILED picture:
// show individual CC purchases with their categories instead of the lump-sum
// bank payment. Rules:
//   - skip transfers (internal money movement)
//   - skip CC lump payments whose target CC has itemized data in this tx set
//     (the detail rows already contribute; counting both = double-count).
//     If the target CC has no itemized data, KEEP the lump — it's the only
//     record of the spend.
//   - skip savings/investment account rows — prefer the bank-side transfer
//     (which already carries the "savings" category)
//   - include negative amounts on bank (checking/cash) AND on CC accounts
//   - refunds go to their own bucket (analysisRefundAmount), NOT as a negative
//     slice of the category they happen to carry — a negative pie slice is
//     unrenderable, and the refund's category is usually the refunded thing,
//     not this period's spending on it.
function _inAnalysisScope(t, savingsInvestIds, detail) {
  if (t.type === 'transfer') return false
  if (shouldDropCcLump(t, detail)) return false
  if (savingsInvestIds && savingsInvestIds.has(t.accountId)) return false
  return true
}
function analysisExpenseAmount(t, savingsInvestIds, detail) {
  if (!_inAnalysisScope(t, savingsInvestIds, detail)) return 0
  if (t.type === 'refund' && t.amount > 0) return 0
  if (t.amount < 0) return Math.abs(t.amount)
  return 0
}
function analysisRefundAmount(t, savingsInvestIds, detail) {
  if (!_inAnalysisScope(t, savingsInvestIds, detail)) return 0
  return (t.type === 'refund' && t.amount > 0) ? t.amount : 0
}
function analysisExpenseSavingsInvestIds() {
  return new Set(getAccounts().filter(a => a.type === 'savings' || a.type === 'investment').map(a => a.id))
}

// Refund rows grouped by their own category — the shared source for every
// "החזרים" bucket (dashboard, analysis, mobile, reports, budget). Same scope
// guards as the expense breakdown so the two panels can't disagree.
function refundBreakdownByCategory(txs) {
  const accs = analysisExpenseSavingsInvestIds(), detail = ccDetailByBill()
  return _byCategory(txs, t => analysisRefundAmount(t, accs, detail))
}

// What was bought, by category, cards included: the one split that every screen
// and report shows.
function expensesByCategory(txs) {
  const accs = analysisExpenseSavingsInvestIds(), detail = ccDetailByBill()
  return _byCategory(txs, t => analysisExpenseAmount(t, accs, detail))
}

function incomeByCategory(txs) {
  return _byCategory(txs, t => isCountedIncome(t) ? t.amount : 0)
}

const NO_CATEGORY = 'ללא קטגוריה'

// A category that was deleted falls in with the rows that have none.
function _byCategory(txs, amountOf) {
  const cats = new Map(getCategories().map(c => [c.id, c])), by = new Map()
  let total = 0, count = 0
  for (const t of txs) {
    const amount = amountOf(t)
    if (!(amount > 0)) continue
    const cat = cats.get(t.categoryId), catId = cat ? cat.id : ANALYSIS_EXCL_UNCATEGORIZED
    if (!by.has(catId)) by.set(catId, { catId, name: cat ? cat.name : NO_CATEGORY, color: cat?.color || '#64748b', total: 0, count: 0 })
    const row = by.get(catId)
    row.total += amount; row.count++
    total += amount; count++
  }
  return { total, count, rows: [...by.values()].sort((x, y) => y.total - x.total) }
}

// The totals of a set of rows and the one formula of the savings rate: capital
// income (a dividend, money taken out of savings) leaves both sides, and
// expenses marked as savings count as kept.
function periodFigures(txs) {
  const income = sumIncome(txs), expenses = sumExpenses(txs), refunds = sumRefunds(txs)
  const hiddenSavings = sumHiddenSavings(txs), capitalIncome = sumCapitalIncome(txs)
  const net = income - expenses + refunds, earned = income - capitalIncome
  return {
    income, expenses, refunds, net, hiddenSavings, capitalIncome,
    savingsRate: earned > 0 ? (net + hiddenSavings - capitalIncome) / earned : 0,
  }
}

// ===== ANALYSIS EXCLUSIONS ("what if I hadn't spent this?") =====
// A view-level lens for the analysis screen: the user neutralizes whole expense
// categories (the motivating case is savings/investments) and every analysis
// number is recomputed as if that money had never gone out.
//
// Three deliberate limits:
//   - It is a LENS, not a data change, and it lives only on the analysis
//     screen. The dashboard stays the honest picture, so the analysis screen
//     must announce the lens whenever it is on (see _renderAnalysisExcludeBanner).
//   - INCOME rows are never dropped. A category can carry both signs (a refund
//     year, a savings withdrawal), and zeroing the income side would move the
//     savings rate for reasons the user never asked for.
//   - Transfers are never dropped either — they are already outside every P&L
//     sum, and removing them would only corrupt balance math downstream.
const ANALYSIS_EXCL_UNCATEGORIZED = '__none__'

function getAnalysisExcludedCats() {
  const v = DB.get('finAnalysisExcludedCats', [])
  return Array.isArray(v) ? v : []
}
function saveAnalysisExcludedCats(list) {
  DB.set('finAnalysisExcludedCats', [...new Set(list)])
}
function analysisExcludedCatSet() { return new Set(getAnalysisExcludedCats()) }

function _analysisCatIds() { return new Set(getCategories().map(c => c.id)) }

// Bucket key for a transaction, matching how the expense breakdown groups it:
// a categoryId left pointing at a deleted category renders there as "ללא קטגוריה",
// so it has to neutralize together with the genuinely uncategorized rows —
// otherwise its money would sit in a bucket no picker row can reach.
function analysisCatKey(t, knownCatIds) {
  const id = t.categoryId
  return (id && (knownCatIds || _analysisCatIds()).has(id)) ? id : ANALYSIS_EXCL_UNCATEGORIZED
}

function isAnalysisExcluded(t, excl, knownCatIds) {
  if (!excl || excl.size === 0) return false
  if (t.type === 'transfer') return false
  if (!(t.amount < 0 || (t.type === 'refund' && t.amount > 0))) return false
  return excl.has(analysisCatKey(t, knownCatIds))
}

function applyAnalysisExclusions(txs, excl) {
  const set = excl || analysisExcludedCatSet()
  if (set.size === 0) return txs
  const known = _analysisCatIds()
  return txs.filter(t => !isAnalysisExcluded(t, set, known))
}

// Per-category expense totals in the SAME scope as the analysis breakdown
// (analysisExpenseAmount, not the PL-only sums), so the exclusion picker and
// the banner quote the very numbers the user is reading off the screen when
// they decide what to neutralize. Keyed by category id, uncategorized under
// ANALYSIS_EXCL_UNCATEGORIZED.
function analysisExcludableTotals(txs) {
  const savingsInvestIds = analysisExpenseSavingsInvestIds()
  const detail = ccDetailByBill()
  const known = _analysisCatIds()
  const out = new Map()
  for (const t of txs) {
    if (t.type === 'transfer') continue
    const ca = analysisExpenseAmount(t, savingsInvestIds, detail)
    if (ca === 0) continue
    const key = analysisCatKey(t, known)
    out.set(key, (out.get(key) || 0) + ca)
  }
  return out
}

// Expense total the exclusion removed from the breakdown.
function sumAnalysisExcluded(txs, excl) {
  const set = excl || analysisExcludedCatSet()
  if (set.size === 0) return 0
  let sum = 0
  for (const [key, total] of analysisExcludableTotals(txs)) if (set.has(key)) sum += total
  return sum
}

// ===== PERIOD PRESETS =====
function _ym(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}` }
// 'YYYY-MM' moved by whole months.
function shiftMonth(month, delta) {
  const [y, m] = String(month).split('-').map(Number)
  return y && m ? _ym(new Date(y, m - 1 + delta, 1)) : ''
}
function _iso(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }

// Whole CALENDAR days (local time) between a past timestamp and today — so an
// import from "yesterday evening" reads as 1 day ago, not 0 (a rolling-24h diff
// would call last night "today"). Uses the device's local timezone.
function _daysAgoLocal(ts) {
  const a = new Date(ts), b = new Date()
  const am = new Date(a.getFullYear(), a.getMonth(), a.getDate())
  const bm = new Date(b.getFullYear(), b.getMonth(), b.getDate())
  return Math.round((bm - am) / 86400000)
}

// ===== Native <input type=date> is locale-flaky and rejects typed input
// reliably only via the browser's native picker. We use a masked text input
// instead so users can type dd/mm/yyyy directly. Helpers here convert
// between the typed format and the ISO 'YYYY-MM-DD' we store internally.
function _isoToDmy(iso) {
  if (!iso) return ''
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return ''
  return `${m[3]}/${m[2]}/${m[1]}`
}

function _dmyToIso(s) {
  if (!s) return ''
  const m = String(s).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})$/)
  if (!m) return ''
  let [_, dd, mm, yy] = m
  if (yy.length === 2) yy = (parseInt(yy, 10) >= 70 ? '19' : '20') + yy
  dd = dd.padStart(2, '0'); mm = mm.padStart(2, '0')
  const mN = parseInt(mm, 10), dN = parseInt(dd, 10)
  if (mN < 1 || mN > 12 || dN < 1) return ''
  // Reject day overflow for the actual month (e.g. 31/02, 31/04).
  if (dN > new Date(parseInt(yy, 10), mN, 0).getDate()) return ''
  return `${yy}-${mm}-${dd}`
}

// Mask handler: keeps the input strictly as dd/mm/yyyy while typing. Auto-
// inserts "/" after day and month so the user types digits only.
function _onDateMaskInput(input) {
  const digits = input.value.replace(/\D/g, '').slice(0, 8)
  let out = digits.slice(0, 2)
  if (digits.length >= 3) out += '/' + digits.slice(2, 4)
  if (digits.length >= 5) out += '/' + digits.slice(4, 8)
  input.value = out
}

// Renders a masked dd/mm/yyyy text input. `cb` is the global function name
// to call on commit (with the ISO string). `extra` is appended HTML attrs
// (e.g., id, class, style). The change event fires only when the value
// parses to a valid ISO (or empty).
function dmyDateInput(value, cb, extra) {
  const dmy = _isoToDmy(value)
  const cls = (extra && /class=/.test(extra)) ? '' : ' class="form-input dmy-input"'
  return `<input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${dmy}"
    oninput="_onDateMaskInput(this)"
    onchange="${cb}(_dmyToIso(this.value), this)"${cls} ${extra||''}>`
}
// =====
function _startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1) }
function _endOfMonth(d) { return new Date(d.getFullYear(), d.getMonth()+1, 0) }

function periodPresets() {
  const now = new Date()
  const som = _startOfMonth(now)
  const lmS = new Date(now.getFullYear(), now.getMonth()-1, 1)
  const lmE = new Date(now.getFullYear(), now.getMonth(), 0)
  const nmS = new Date(now.getFullYear(), now.getMonth()+1, 1)
  const nmE = new Date(now.getFullYear(), now.getMonth()+2, 0)
  return [
    { key: 'next_month',  label: 'חודש הבא',           start: _iso(nmS),                                       end: _iso(nmE) },
    { key: 'this_month',  label: 'חודש נוכחי',        start: _iso(som),                                       end: _iso(now) },
    { key: 'last_month',  label: 'חודש קודם',          start: _iso(lmS),                                       end: _iso(lmE) },
    { key: 'last_3m',     label: '3 חודשים אחרונים', short: '3 חודשים', start: _iso(new Date(now.getFullYear(), now.getMonth()-2, 1)), end: _iso(now) },
    { key: 'last_6m',     label: '6 חודשים אחרונים',    start: _iso(new Date(now.getFullYear(), now.getMonth()-5, 1)), end: _iso(now) },
    { key: 'last_12m',    label: '12 חודשים אחרונים',   start: _iso(new Date(now.getFullYear(), now.getMonth()-11,1)), end: _iso(now) },
    { key: 'ytd',         label: 'מתחילת השנה',        start: _iso(new Date(now.getFullYear(), 0, 1)),          end: _iso(now) },
    { key: 'last_year',   label: 'שנה קודמת',           start: _iso(new Date(now.getFullYear()-1, 0, 1)),        end: _iso(new Date(now.getFullYear()-1, 11, 31)) },
  ]
}

function getActivePeriod() {
  try {
    const raw = localStorage.getItem('finActivePeriod')
    if (raw) {
      const p = JSON.parse(raw)
      // A preset is a question about today, so its dates are worked out now.
      // Keeping the ones from the day it was clicked left "this month" showing
      // September in December, under the same label.
      const preset = periodPresets().find(x => x.key === p?.key)
      if (preset) return preset
      if (p?.start && p?.end) return p
    }
  } catch {}
  const presets = periodPresets()
  return presets.find(p => p.key === 'this_month') || presets[0]  // default: current month
}
function setActivePeriod(p) { localStorage.setItem('finActivePeriod', JSON.stringify(p)) }

function filterByPeriod(txs, p) {
  return txs.filter(t => t.date && t.date >= p.start && t.date <= p.end)
}

// Returns the effective billing month (YYYY-MM) for a transaction.
// If tx.chargeDate is present (e.g. CC export with an explicit "תאריך חיוב"
// column), that wins outright — the issuer already told us which billing
// cycle this row belongs to, no need to guess from billingDay rollover.
// Otherwise: credit_card accounts use day-vs-billingDay rollover; everything
// else returns the calendar month of tx.date.
// Which bill cycle CONTAINS a given charge date.
//
// A charge date names the day the money moves, which is not the same as naming
// the bill. A cycle on a card billing on the 10th runs 11/07–10/08 and is called
// August, so a charge dated 30/07 belongs to August even though its calendar
// month is July — and an instalment charged on the purchase's day-of-month
// produces exactly that. Reading the calendar month off the charge date put
// every such row a cycle early.
//
// The cycle is half-open at the start and closed at the end — (billingDay,
// billingDay] — so the bill's own charge date, 10/08, still names August rather
// than rolling into September.
function billingMonthForChargeDate(chargeDate, billingDay) {
  const m = String(chargeDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return ''
  let y = Number(m[1]), mo = Number(m[2])
  const d = Number(m[3])
  if (!y || !mo) return ''
  if (d > (billingDay || 10)) { mo += 1; if (mo > 12) { mo = 1; y += 1 } }
  return `${y}-${String(mo).padStart(2, '0')}`
}

function getTxEffectiveMonth(tx) {
  if (!tx.date) return ''
  const info = _getAccountInfo(tx.accountId)
  const [y, m, d] = tx.date.split('-').map(Number)
  if (!y || !m) return ''
  // A manual month assignment beats every derivation, on any account type:
  // a salary paid early on the 30th still belongs to next month's budget.
  // `date` stays the day the money moved, so balances are untouched.
  if (/^\d{4}-\d{2}$/.test(String(tx.monthOverride || ''))) return tx.monthOverride
  // Non-CC accounts (checking / cash / savings / investment / unknown) are
  // ALWAYS bucketed by the calendar month of `date`. We ignore any stray
  // chargeDate / billingDay these accounts might carry — those fields are
  // CC-only concepts, and a checking account that picked one up (legacy
  // import, account-type change, manual edit) shouldn't have its tx pushed
  // into a different month.
  if (!info || info.type !== 'credit_card') return `${y}-${String(m).padStart(2,'0')}`
  // CC precedence: an explicit billingMonth beats everything. It is set when
  // the statement itself told us which bill it is (a charge-date column, or the
  // period printed in the statement preamble), which is strictly better than
  // any rollover arithmetic. `date` always stays the PURCHASE date, so the two
  // facts never have to fight over one field the way they used to.
  if (/^\d{4}-\d{2}$/.test(String(tx.billingMonth || ''))) return tx.billingMonth
  // Otherwise an explicit chargeDate from the issuer; else billing-day rollover.
  if (tx.chargeDate) {
    const cm = billingMonthForChargeDate(tx.chargeDate, info.billingDay)
    if (cm) return cm
  }
  const billingDay = info.billingDay || 10
  if (d < billingDay) return `${y}-${String(m).padStart(2,'0')}`
  const nm = m === 12 ? 1 : m + 1
  const ny = m === 12 ? y + 1 : y
  return `${ny}-${String(nm).padStart(2,'0')}`
}

// Like filterByPeriod but uses effective billing month instead of raw date.
// Matches transactions whose getTxEffectiveMonth falls within the months
// covered by the period. Used for dashboard/analysis/transactions views.
// Months go by the month each row is assigned to; days go by the row's own date.
function filterByEffectivePeriod(txs, p) {
  if (isDayRange(p)) return filterByPeriod(txs, p)
  const months = new Set(monthsInPeriod(p))
  return txs.filter(t => t.date && months.has(getTxEffectiveMonth(t)))
}

function _lastDayOf(month) {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m, 0).getDate()
}

// A custom range that cuts a month is a question about days. It used to be
// widened to whole months: 10/12 to 20/12 showed all of December.
function isDayRange(p) {
  return p.key === 'custom' && !(p.start.endsWith('-01') && Number(p.end.slice(8)) === _lastDayOf(p.end.slice(0, 7)))
}

function parseCustomPeriod(from, to) {
  const start = _dmyToIso(from), end = _dmyToIso(to)
  if (!start || !end) return { error: 'צריך שני תאריכים מלאים, למשל 01/12/2026' }
  if (start > end) return { error: 'תאריך ההתחלה מאוחר מתאריך הסיום' }
  const p = { key: 'custom', start, end }
  const show = isDayRange(p) ? formatDate : formatMonth
  p.label = show(start) === show(end) ? show(start) : `${show(start)} עד ${show(end)}`
  return { period: p }
}

// The period's rows split by month, for the charts and the monthly tables.
function txByMonth(all, p) {
  const monthOf = isDayRange(p) ? t => t.date.slice(0, 7) : getTxEffectiveMonth
  const rows = filterByEffectivePeriod(all, p)
  return monthsInPeriod(p).map(month => ({ month, txs: rows.filter(t => monthOf(t) === month) }))
}

// One or two months are not a trend, so a short period shows the last `n` months
// up to its end, without the empty ones before the data starts.
function chartMonths(all, p, { min = 2, n = 12 } = {}) {
  const last = p.end.slice(0, 7)
  const months = txByMonth(all, monthsInPeriod(p).length < min
    ? { key: 'chart', start: shiftMonth(last, 1 - n) + '-01', end: p.end } : p)
  const first = months.findIndex(m => m.txs.length)
  return first > 0 ? months.slice(Math.min(first, months.length - min)) : months
}

// The last day the bank accounts are known for.
function _dataThrough(all) {
  const today = _iso(new Date())
  const ids = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id))
  return all.reduce((max, t) => ids.has(t.accountId) && t.date && t.date <= today && t.date > max ? t.date : max, '')
}

// The same date `n` months earlier. The end of a month stays the end of a month.
function _monthsEarlier(date, n) {
  const month = shiftMonth(date.slice(0, 7), -n), day = Number(date.slice(8)), last = _lastDayOf(month)
  return `${month}-${String(day === _lastDayOf(date.slice(0, 7)) ? last : Math.min(day, last)).padStart(2, '0')}`
}

// The same period `monthsBack` months earlier. While the period is still running
// both sides stop on the same day: next to a whole month, spending looked low
// until the 31st. null when the period has nothing to compare yet.
function comparePeriods(all, p, monthsBack) {
  const byDay = isDayRange(p), rows = byDay ? filterByPeriod : filterByEffectivePeriod
  const start = p.start, lastMonth = p.end.slice(0, 7)
  const end = byDay ? p.end : `${lastMonth}-${_lastDayOf(lastMonth)}`
  const known = _dataThrough(all)
  if (known < start) return null
  const partial = known < end
  const prevPeriod = { key: p.key, start: _monthsEarlier(start, monthsBack), end: _monthsEarlier(partial ? known : end, monthsBack) }
  const upTo = (list, day) => partial ? list.filter(t => t.date <= day) : list
  return { cur: upTo(rows(all, p), known), prev: upTo(rows(all, prevPeriod), prevPeriod.end), prevPeriod, partial, byDay }
}

function comparisonLabel(c, monthsBack) {
  const { start, end } = c.prevPeriod
  if (c.partial) return `מול אותם ימים ${monthsBack === 1 ? 'בחודש הקודם' : monthsBack === 12 ? 'בשנה הקודמת' : 'בתקופה הקודמת'} (עד ${formatDate(end)})`
  if (c.byDay) return `מול ${formatDate(start)} עד ${formatDate(end)}`
  const [a, b] = [formatMonth(start), formatMonth(end)]
  return `מול ${a === b ? a : `${a} עד ${b}`}`
}

// Change in percent, or null when a percentage would say nothing: no figure to
// start from (it read "+100%"), or a move between plus and minus.
function pctChange(cur, prev) {
  return !prev || (cur < 0) !== (prev < 0) ? null : Math.round((cur - prev) / Math.abs(prev) * 100) || 0
}

function monthsInPeriod(p) {
  const out = []
  const [sy, sm] = p.start.split('-').map(Number)
  const [ey, em] = p.end.split('-').map(Number)
  let y = sy, m = sm
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2,'0')}`)
    m++; if (m > 12) { m = 1; y++ }
  }
  return out
}


// ===== BALANCES =====
// "Liquid" accounts are those whose balance represents immediate purchasing power
// (checking, cash, credit_card debt). Savings & investments are tracked separately.
const NON_LIQUID_ACCOUNT_TYPES = new Set(['savings', 'investment'])
function isLiquidAccount(a) { return !NON_LIQUID_ACCOUNT_TYPES.has(a.type) }

// Per-tx balance delta for one account — the single semantic used everywhere:
// own row adds the amount; the mirror side of a linked/transfer transaction
// (CC payment / savings deposit — independent of type) subtracts it.
function _accountTxDelta(t, accountId) {
  if (t.accountId === accountId) return t.amount
  if (t.transferAccountId === accountId || t.ccPaymentForAccountId === accountId) return -t.amount
  return 0
}

// All current balances in ONE pass over the transactions (the per-account
// scan made dashboards O(accounts × transactions)). Cached by data revision;
// falls back to per-call compute when DB.rev is unavailable (test stubs).
let _allBalancesCache = null
let _allBalancesCacheRev = null
function _getAllBalances() {
  const rev = (typeof DB.rev === 'function') ? `${DB.rev('finTransactions')}:${DB.rev('finAccounts')}` : null
  if (rev !== null && _allBalancesCache && _allBalancesCacheRev === rev) return _allBalancesCache
  const map = new Map()
  getAccounts().forEach(a => map.set(a.id, a.openingBalance || 0))
  for (const t of getTransactions()) {
    if (map.has(t.accountId)) map.set(t.accountId, map.get(t.accountId) + t.amount)
    // Mirror sides — matching the per-account else-if: a row never mirrors
    // into its own account, and an identical transfer/cc target counts once.
    const m1 = t.transferAccountId, m2 = t.ccPaymentForAccountId
    if (m1 && m1 !== t.accountId && map.has(m1)) map.set(m1, map.get(m1) - t.amount)
    if (m2 && m2 !== t.accountId && m2 !== m1 && map.has(m2)) map.set(m2, map.get(m2) - t.amount)
  }
  if (rev !== null) { _allBalancesCache = map; _allBalancesCacheRev = rev }
  return map
}

function getAccountBalance(accountId, uptoDateISO = null) {
  if (!uptoDateISO) {
    const map = _getAllBalances()
    return map.has(accountId) ? map.get(accountId) : 0
  }
  const acc = getAccounts().find(a => a.id === accountId)
  if (!acc) return 0
  let balance = acc.openingBalance || 0
  getTransactions().forEach(t => {
    if (uptoDateISO && t.date > uptoDateISO) return
    balance += _accountTxDelta(t, accountId)
  })
  return balance
}

// End-of-cutoff balances for a list of ISO cutoff dates (ascending), computed
// in one pass instead of dates × full-scan. Matches getAccountBalance's
// semantics exactly: a tx with a missing date is never "after" any cutoff,
// so it counts toward every cutoff (empty string sorts before any ISO date).
function getAccountBalanceSeries(accountId, cutoffsAsc) {
  const acc = getAccounts().find(a => a.id === accountId)
  if (!acc) return cutoffsAsc.map(() => 0)
  const deltas = []
  for (const t of getTransactions()) {
    const d = _accountTxDelta(t, accountId)
    if (d !== 0) deltas.push([t.date || '', d])
  }
  deltas.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const out = []
  let run = acc.openingBalance || 0
  let i = 0
  for (const cutoff of cutoffsAsc) {
    while (i < deltas.length && deltas[i][0] <= cutoff) { run += deltas[i][1]; i++ }
    out.push(run)
  }
  return out
}

// How the bank and cash accounts got from the opening balance to the closing one.
// Income and expenses follow the month a row is ASSIGNED to, the balances follow
// the day the money moved; `shifted` is the difference between the two (a salary
// paid on the 30th for the next month). closing = opening + net + the rest, always.
function cashFlow(all, period) {
  const ids = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id)
  const [y, m, d] = period.start.split('-').map(Number)
  const rows = filterByEffectivePeriod(all, period)
  const income = sumIncome(rows), expenses = sumExpenses(rows), refunds = sumRefunds(rows)
  const net = income - expenses + refunds
  let counted = 0, transfers = 0, adjustments = 0
  for (const t of filterByPeriod(all, period)) {
    const own = isPLTransaction(t) && t.type !== 'transfer' ? t.amount : 0
    const other = ids.reduce((s, id) => s + _accountTxDelta(t, id), 0) - own
    counted += own
    if (t.balanceAdjustment) adjustments += other
    else transfers += other
  }
  return {
    opening: getCheckingCashBalance(_iso(new Date(y, m - 1, d - 1))), closing: getCheckingCashBalance(period.end),
    income, expenses, refunds, net, transfers, adjustments, shifted: counted - net,
  }
}

function getLiquidBalance(uptoDateISO = null) {
  return getAccounts().filter(isLiquidAccount).reduce((s, a) => s + getAccountBalance(a.id, uptoDateISO), 0)
}

// Balance across P&L accounts only (checking + cash). Accurate because it
// mirrors the bank statements directly — unlike CC balances which depend on
// timing that the app can't observe.
function getCheckingCashBalance(uptoDateISO = null) {
  return getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).reduce((s, a) => s + getAccountBalance(a.id, uptoDateISO), 0)
}

function getLiquidBalanceTrend(months) {
  const cutoffs = months.map(mo => {
    const [y, m] = mo.split('-').map(Number)
    return _iso(new Date(y, m, 0))
  })
  const liquid = getAccounts().filter(isLiquidAccount)
  const totals = cutoffs.map(() => 0)
  for (const a of liquid) {
    const series = getAccountBalanceSeries(a.id, cutoffs)
    series.forEach((v, i) => { totals[i] += v })
  }
  return months.map((mo, i) => ({ month: mo, balance: totals[i] }))
}

// Flow to/from a specific account during a period.
// Deposited = positive balance deltas entering the account (including mirror side of transfers)
// Withdrawn = negative balance deltas leaving the account
function getAccountFlow(accountId, period) {
  const txs = filterByPeriod(getTransactions(), period)
  let deposited = 0, withdrawn = 0
  txs.forEach(t => {
    let delta = 0
    if (t.accountId === accountId) {
      delta = t.amount
    } else if (t.transferAccountId === accountId || t.ccPaymentForAccountId === accountId) {
      delta = -t.amount
    }
    if (delta > 0) deposited += delta
    else if (delta < 0) withdrawn += -delta
  })
  return { deposited, withdrawn, net: deposited - withdrawn }
}

// ===== PERIOD SELECTOR UI =====
function renderPeriodSelector(containerId, onChange) {
  const el = document.getElementById(containerId)
  if (!el) return
  const active = getActivePeriod()
  const presets = periodPresets()
  el.innerHTML = `
    <div class="period-selector">
      <div class="period-presets">
        ${presets.map(p => `<button class="period-btn ${active.key===p.key?'active':''}" data-key="${p.key}">${p.label}</button>`).join('')}
        <button class="period-btn ${active.key==='custom'?'active':''}" data-key="custom">טווח מותאם</button>
      </div>
      <div class="period-custom" style="display:${active.key==='custom'?'flex':'none'}">
        <label class="form-label" for="periodCustomStart">מתאריך</label>
        <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" id="periodCustomStart" value="${_isoToDmy(active.start||'')}" oninput="_onDateMaskInput(this)">
        <label class="form-label" for="periodCustomEnd">עד תאריך</label>
        <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" id="periodCustomEnd" value="${_isoToDmy(active.end||'')}" oninput="_onDateMaskInput(this)">
        <button class="btn-primary" id="periodCustomApply">הצגה</button>
        <span class="error-msg" id="periodCustomError" role="alert"></span>
        ${isDayRange(active) ? '<span class="period-note">לפי תאריך העסקה. חודש שלם מוצג לפי חודש החיוב.</span>' : ''}
      </div>
    </div>`
  el.querySelectorAll('.period-btn').forEach(b => b.addEventListener('click', () => {
    const key = b.dataset.key
    if (key === 'custom') {
      el.querySelector('.period-custom').style.display = 'flex'
      el.querySelectorAll('.period-btn').forEach(x => x.classList.remove('active'))
      b.classList.add('active')
      return
    }
    const p = presets.find(x => x.key === key)
    if (p) { setActivePeriod(p); renderPeriodSelector(containerId, onChange); onChange?.(p) }
  }))
  const apply = () => {
    const { period, error } = parseCustomPeriod(el.querySelector('#periodCustomStart').value, el.querySelector('#periodCustomEnd').value)
    el.querySelector('#periodCustomError').textContent = error || ''
    if (error) return
    setActivePeriod(period); renderPeriodSelector(containerId, onChange); onChange?.(period)
  }
  el.querySelector('#periodCustomApply').addEventListener('click', apply)
  el.querySelector('.period-custom').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply() } })
}

// ===== REFUND -> EXPENSE SUGGESTION =====
// Which expense is this refund most likely refunding? The order mirrors
// `_pdMatchPayment` for the same reason: the AMOUNT is the one fact both sides
// always agree on, the payee is usually — but not always — reprinted
// identically by the refunding merchant, and the date only narrows.
//
// This SUGGESTS, it never writes. `refundForTxId` stays documentation (see
// CLAUDE.md: no automatic netting of a refund against an expense), so the user
// confirms every link — which is also why every suggestion carries the reasons
// it was made. A recommendation the user cannot check is worse than none.
const REFUND_AMOUNT_EPSILON = 1       // ₪1 is rounding; ₪20 is a different purchase
const REFUND_SUGGEST_MIN_SCORE = 7    // below this we show nothing rather than a guess
const REFUND_SUGGEST_MAX = 3

function _refundVendorKey(t) {
  const v = resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || ''
  return String(v).toLowerCase().replace(/\s+/g, ' ').trim()
}

function _refundDayGap(expenseDate, refundDate) {
  const a = Date.parse(expenseDate), b = Date.parse(refundDate)
  if (isNaN(a) || isNaN(b)) return null
  return Math.round((b - a) / 86400000)
}

// One (refund, expense) pair. Returns { score, reasons }.
function scoreRefundCandidate(refund, expense) {
  const reasons = []
  let score = 0
  const refAbs = Math.abs(refund.amount || 0)
  const expAbs = Math.abs(expense.amount || 0)

  if (refAbs > 0 && Math.abs(refAbs - expAbs) <= REFUND_AMOUNT_EPSILON) {
    score += 6
    reasons.push('סכום זהה')
  } else if (refAbs > 0 && refAbs < expAbs) {
    score += 2
    reasons.push('החזר חלקי')
  } else {
    // Refunded more than was ever paid — not a refund OF this expense.
    score -= 4
  }

  const rk = _refundVendorKey(refund), ek = _refundVendorKey(expense)
  if (rk && ek && rk === ek) { score += 4; reasons.push('אותו ספק') }
  else if (rk && ek && (rk.includes(ek) || ek.includes(rk))) { score += 2; reasons.push('ספק דומה') }

  const gap = _refundDayGap(expense.date, refund.date)
  if (gap === null) {
    // no usable date on one side — judged on amount and vendor alone
  } else if (gap < 0) {
    score -= 5                        // the expense happened AFTER the refund
  } else if (gap <= 45) {
    score += 3
    reasons.push(gap === 0 ? 'אותו יום' : `${gap} ימים אחרי ההוצאה`)
  } else if (gap <= 120) {
    score += 2
    reasons.push(`${gap} ימים אחרי ההוצאה`)
  } else if (gap <= 400) {
    score += 1
    reasons.push(`${gap} ימים אחרי ההוצאה`)
  } else {
    score -= 2
  }

  if (refund.categoryId && refund.categoryId === expense.categoryId) {
    score += 1
    reasons.push('אותה קטגוריה')
  }

  return { score, reasons }
}

// The pool a refund is matched against: real outflows only — never the refund
// row itself, a transfer (money that never left), or another refund.
function refundCandidateExpenses(txs, refundId) {
  return (txs || []).filter(t =>
    t.id !== refundId && t.amount < 0 && t.type !== 'transfer' && t.type !== 'refund')
}

// Ranked suggestions, best first. Ties break on the later expense: of two
// equally plausible rows the recent one is the one the user still remembers.
function suggestRefundExpenses(refund, pool, limit = REFUND_SUGGEST_MAX) {
  const out = []
  for (const e of pool || []) {
    if (!e || e.id === refund.id) continue
    const { score, reasons } = scoreRefundCandidate(refund, e)
    if (score < REFUND_SUGGEST_MIN_SCORE) continue
    out.push({ tx: e, score, reasons })
  }
  out.sort((a, b) => b.score - a.score || (b.tx.date || '').localeCompare(a.tx.date || ''))
  return out.slice(0, limit)
}

// ===== TRANSFER AUTO-MATCHING =====
// Matches a bank transaction against accounts that define paymentVendorPatterns
// (credit_card, savings, or investment). Returns the matched account or null.
const PATTERN_MATCHABLE_TYPES = new Set(['credit_card', 'savings', 'investment'])
function findMatchingAccountByPattern(vendor, description) {
  const text = ((vendor || '') + ' ' + (description || '')).toLowerCase().trim()
  if (!text) return null
  const candidates = getAccounts().filter(a => PATTERN_MATCHABLE_TYPES.has(a.type))
  for (const acc of candidates) {
    const patterns = acc.paymentVendorPatterns || []
    for (const p of patterns) {
      if (!p) continue
      if (text.includes(p.toLowerCase().trim())) return acc
    }
  }
  return null
}

// Scan all transactions on liquid source accounts and LINK matching outflows
// to their destination (CC / savings / investment). CRITICAL: the bank line
// stays as type='expense' so it continues to count in P&L totals — linking
// only adds a cross-reference for balance mirroring and for excluding the
// row from the expense-by-category pie (where the details live on the other
// side). Returns count of updates.
//
// This runs at the END OF EVERY IMPORT (import.js), not only inside the
// one-shot migration that used to be its only caller. That was the bug: rows
// imported after the migration had already run reached the tx list unlinked,
// so a card's aggregate charge sat next to its own itemized rows — for exactly
// the months that were imported later, which is how it looked intermittent.
function autoLinkTransfersByPattern() {
  const txs = getTransactions()
  const accs = getAccounts()
  const srcAccIds = new Set(accs.filter(a => !PATTERN_MATCHABLE_TYPES.has(a.type)).map(a => a.id))
  const det = _getCcLumpDetect()
  let changed = 0
  txs.forEach(t => {
    if (!srcAccIds.has(t.accountId)) return
    if (t.amount >= 0) return
    if (t.ccPaymentForAccountId || t.transferAccountId) return
    if (t.ccLinkManual) return   // the user decided this row's link by hand
    // Cards first, through the same ladder the lump detector uses — so a card
    // identified by its learned digits or its own name links without the user
    // ever typing a pattern. _CC_LUMP_ANY is not a card and is never stored.
    const text = ((t.vendor || '') + ' ' + (t.description || '')).toLowerCase()
    if (det.hasCc && text.trim()) {
      const ccId = ccResolveCardFromText(text, det)
      if (ccId && ccId !== _CC_LUMP_ANY) {
        // Bank-level CC payment: keep as expense so it counts. Tag it so the
        // category pie can exclude it (details live in the CC account).
        t.ccPaymentForAccountId = ccId
        changed++
        return
      }
    }
    const match = findMatchingAccountByPattern(t.vendor, t.description)
    if (!match) return
    if (match.type === 'credit_card') {
      t.ccPaymentForAccountId = match.id
    } else {
      // Savings / investment deposit: keep as expense on bank (shows up in
      // "חסכונות והשקעות" category). Link for balance mirroring only.
      t.transferAccountId = match.id
      if (!t.categoryId) t.categoryId = 'cat_invest_out'
    }
    changed++
  })
  if (changed > 0) DB.set('finTransactions', txs)
  return changed
}

// ===== CC PURCHASES FIX =====
// Bug fix: prior migration marked negative bank tx with CC-keyword vendor as transfer.
// But if a CC statement was imported, its ACTUAL purchases might also carry CC-keyword
// descriptions and get wrongly marked as transfer.
// Fix: for transactions on credit_card accounts, force type='expense' (amount<0) or 'income' (amount>0)
function fixCcStatementTypes() {
  const ccIds = new Set(getAccounts().filter(a => a.type === 'credit_card').map(a => a.id))
  if (ccIds.size === 0) return 0
  const txs = getTransactions()
  let changed = 0
  txs.forEach(t => {
    if (!ccIds.has(t.accountId)) return
    if (t.type === 'transfer' && !t.ccPaymentForAccountId) {
      // CC account transaction mistakenly marked as transfer - fix
      t.type = t.amount > 0 ? 'income' : 'expense'
      changed++
    }
  })
  if (changed > 0) DB.set('finTransactions', txs)
  return changed
}

// ===== CATEGORY RULES =====
// Deterministic vendor→category matching. Priority:
//   1. User-defined rules (finCategoryRules)
//   2. Account-derived rules (savings/investment accounts auto-contribute)
//   3. Default seed rules for common Israeli merchants
//
// The user's own patterns match as plain substrings, first one wins — they typed
// them against text they were looking at. The built-in ones run on everybody's
// data unseen, so they match whole words only, and the longest match wins:
// "מס הכנסה החזר" must reach the tax-refund rule and not stop at "מס הכנסה".
//   word    a word of its own, with a glued prefix ("לשופרסל") if longer than 3
//   word*   may continue: "מקדונלד*" → "מקדונלדס"
//   =word   the payee is exactly this. For names that are also ordinary words
//           or people: "הראל" the insurer, but not "הראל כהן".
// Quotes are dropped and dashes read as spaces on both sides, so "חב' החשמל" and
// "הראל-ביטוח" match. Payments between people (ביט, פייבוקס) skip this list: what
// follows the app's name is a person, and "פז" there is not a petrol station.

const DEFAULT_CATEGORY_RULES = [
  { patterns: ['שופרסל','רמי לוי','ויקטורי','יוחננוף','יינות ביתן','מגה בעיר','=מגה','קרפור','אושר עד','טיב טעם','מחסני השוק','האחים דהן','shufersal*','rami levy'], categoryId: 'cat_food' },
  { patterns: ['סופרפארם','super pharm','סופר פארם','בי אנד לייף','ניובר','ליפמן פארם'], categoryId: 'cat_health' },
  { patterns: ['מכבי','כללית','מאוחדת','לאומית שירותי','לאומית שרותי','=לאומית','רופא*','קופת חולים','בית מרקחת','מרפא*','רנטגן'], categoryId: 'cat_health' },
  { patterns: ['פז','דור אלון','סונול','פנגו','טן','delek*','paz','דלק חברה'], categoryId: 'cat_fuel' },
  { patterns: ['רכבת ישראל','אגד','דן תחבורה','קווים','רב קו','סופרבוס','מוניות','egged','dan tnu*','moovit*','גט טקסי','יאנגו','gett'], categoryId: 'cat_transport' },
  { patterns: ['חברת החשמל','חב החשמל','חברת חשמל','בזק','הוט','סלקום','פרטנר','פלאפון','012 סמייל','012 מובייל','012 smile','012smile','=012','019 מובייל','019 mobile','019mobile','=019','=015'], categoryId: 'cat_bills' },
  { patterns: ['מי אביבים','הגיחון','מיתב','מי רעננה','מי שבע','תאגיד מים','מקורות'], categoryId: 'cat_bills' },
  { patterns: ['פז גז','סופרגז','דור גז','אמישראגז','גזטל'], categoryId: 'cat_bills' },
  { patterns: ['ארנונה','עיריית','מועצה מקומית'], categoryId: 'cat_bills' },
  { patterns: ['netflix*','נטפליקס','spotify*','ספוטיפיי','youtube*','disney*','apple.com*','icloud*','itunes*','hbo','paramount*'], categoryId: 'cat_leisure' },
  { patterns: ['קולנוע','יס פלאנט','סינמה סיטי','רב חן','היכל התרבות','פסטיבל','גלילאו','bookme','ticketim*','ticmate*'], categoryId: 'cat_leisure' },
  { patterns: ['aliexpress*','amazon*','amzn*','ebay*','shein*','asos*','terminal x','next direct','wish','lightinthebox*','temu*','zara','h&m'], categoryId: 'cat_online' },
  { patterns: ['מגדל ביטוח','מגדל לביטוח','מגדל חברה','מגדל חב','מגדל מקפת','מגדל גמל','מגדל פנסיה','=מגדל',
               'הראל ביטוח','הראל חברה','הראל חב','הראל פנסיה','הראל גמל','=הראל',
               'מנורה מבטחים','מנורה ביטוח','מנורה חברה','מנורה חב','=מנורה',
               'הפניקס','כלל ביטוח','כלל חברה','כלל חב','איילון ביטוח','איילון חברה','איילון חב',
               'ביטוח ישיר','חברה לביטוח','חב לביטוח','שומרה','clal'], categoryId: 'cat_insurance' },
  { patterns: ['ביטוח לאומי','מס הכנסה','רשות המסים','משרד התחבורה'], categoryId: 'cat_bills' },
  { patterns: ['ארומה','ארקפה','גרג','roladin*','רולדין','מקדונלד*','בורגר*','פיצה','דומינוס','kfc','wolt*','10bis*','tenbis*','ten bis','גולדה','starbucks*','bbb','japanika*','humus*'], categoryId: 'cat_rest' },
  { patterns: ['עמלה','עמלת','עמלות','ריבית חובה','ריבית זכות','ניהול חשבון','דמי ניהול','דמי כרטיס','שורות','התראות','דמי שורה'], categoryId: 'cat_bank' },
  { patterns: ['משכורת','שכר עבודה','תלוש שכר'], categoryId: 'cat_salary' },
  { patterns: ['החזר מס','החזר מס הכנסה','החזר ממס הכנסה','מס הכנסה החזר','מס הכנסה זיכוי','זיכוי מס'], categoryId: 'cat_taxback' },
]

// The built-in patterns as shown to the user, without the matching marks.
function defaultRulePatternLabels(rule) {
  return [...new Set(rule.patterns.map(p => p.replace(/^=|\*$/g, '')))]
}

function _ruleText(s) {
  return String(s || '').toLowerCase().replace(/['"׳״`´’”“]/g, '').replace(/[-–—_/\\]+/g, ' ').replace(/\s+/g, ' ').trim()
}
const _P2P_PAYEE = /^(?:ביט|bit|פייבוקס|פיי ?בוקס|paybox)(?![א-תa-z])/

function _defaultRulePatternHits(pattern, vendor, text) {
  if (pattern[0] === '=') return vendor === pattern.slice(1)
  const open = pattern.endsWith('*')
  const word = open ? pattern.slice(0, -1) : pattern
  return textHasWord(text, word, { open, glue: word.length > 3 })
}

function getCategoryRules() { return DB.get('finCategoryRules', []) }
function saveCategoryRules(list) { DB.set('finCategoryRules', list) }

function addCategoryRule(pattern, categoryId) {
  const rules = getCategoryRules()
  rules.push({ id: genId(), pattern: String(pattern).trim(), categoryId, createdAt: Date.now() })
  saveCategoryRules(rules)
}

function deleteCategoryRule(id) {
  saveCategoryRules(getCategoryRules().filter(r => r.id !== id))
}

// Rules derived from savings/investment accounts' paymentVendorPatterns:
// every pattern auto-categorizes matching bank transactions as "חסכונות והשקעות".
function _accountDerivedRules() {
  const rules = []
  getAccounts().forEach(a => {
    if (!['savings', 'investment'].includes(a.type)) return
    ;(a.paymentVendorPatterns || []).forEach(p => {
      if (p && String(p).trim()) rules.push({ patterns: [p], categoryId: 'cat_invest_out', source: 'account:' + a.id })
    })
  })
  return rules
}

function matchVendorToCategory(vendor, description) {
  const text = ((vendor || '') + ' ' + (description || '')).toLowerCase().trim()
  if (!text) return ''

  const own = [...getCategoryRules().map(r => ({ patterns: [r.pattern], categoryId: r.categoryId })), ..._accountDerivedRules()]
  for (const rule of own) {
    for (const p of rule.patterns) {
      const needle = String(p).toLowerCase().trim()
      if (needle && text.includes(needle)) return rule.categoryId
    }
  }

  const payee = _ruleText(vendor)
  if (_P2P_PAYEE.test(payee)) return ''
  const words = _ruleText(text)
  let best = '', bestLen = 0
  for (const rule of DEFAULT_CATEGORY_RULES) {
    for (const p of rule.patterns) {
      if (p.length > bestLen && _defaultRulePatternHits(p, payee, words)) { best = rule.categoryId; bestLen = p.length }
    }
  }
  return best
}

// ===== VENDOR ALIASES =====
// Unifies different raw vendor strings under a single user-facing display
// name. For example: "משיכת שיק 2500" + "שיק 2500 #4123" → "דמי שכירות".
// Applied at render time everywhere a vendor is shown; grouping logic
// (recurring detection, top vendors, etc.) also uses the resolved name so
// aliased transactions cluster together.
//
// Storage shape:
//   [{ id, patterns: ['p1','p2'], displayName,
//      amountMin?: number, amountMax?: number,
//      dayMin?:    number, dayMax?:    number, createdAt }]
// amountMin/amountMax: |amount| must fall in [amountMin, amountMax]. min===max
// means exact-amount match. Either bound may be omitted (open-ended range).
// dayMin/dayMax: day-of-month of the charge (chargeDate if present, else date)
// must fall in [dayMin, dayMax]. Same semantics — exact day, single-bound, or
// none. Day is 1..31. Lets users pin a recurring charge to its real billing
// window when vendor + amount alone aren't unique.
// Matching is case-insensitive substring. Aliases with an amount or day filter
// outrank ones without (more specific wins); within each tier, longer
// needle wins.

let _vendorAliasIdx = null
let _vendorAliasIdxTs = 0

function getVendorAliases() { return DB.get('finVendorAliases', []) }
function saveVendorAliases(list) {
  DB.set('finVendorAliases', list)
  _vendorAliasIdx = null
}
function invalidateVendorAliasCache() { _vendorAliasIdx = null }

function _aliasHasAmountFilter(a) {
  return typeof a.amountMin === 'number' || typeof a.amountMax === 'number'
}

function _aliasHasDayFilter(a) {
  return typeof a.dayMin === 'number' || typeof a.dayMax === 'number'
}

function _aliasAmountMatches(a, amount) {
  const hasMin = typeof a.amountMin === 'number'
  const hasMax = typeof a.amountMax === 'number'
  if (!hasMin && !hasMax) return true
  if (typeof amount !== 'number') return false
  const abs = Math.abs(amount)
  if (hasMin && abs < a.amountMin) return false
  if (hasMax && abs > a.amountMax) return false
  return true
}

function _aliasDayMatches(a, day) {
  const hasMin = typeof a.dayMin === 'number'
  const hasMax = typeof a.dayMax === 'number'
  if (!hasMin && !hasMax) return true
  if (typeof day !== 'number' || isNaN(day)) return false
  if (hasMin && day < a.dayMin) return false
  if (hasMax && day > a.dayMax) return false
  return true
}

// Day-of-month for an alias check. Prefers chargeDate (issuer-supplied billing
// day) over tx.date so CC bills with explicit charge dates align with the
// alias's day-range constraint, not the purchase day.
function getTxAliasDay(t) {
  if (!t) return null
  const s = t.chargeDate || t.date
  if (!s) return null
  const day = Number(String(s).split('-')[2])
  return isNaN(day) ? null : day
}

function _getVendorAliasIndex() {
  const now = Date.now()
  if (_vendorAliasIdx && now - _vendorAliasIdxTs < 500) return _vendorAliasIdx
  const aliases = getVendorAliases()
  const idx = []
  aliases.forEach(a => {
    const amountMin = typeof a.amountMin === 'number' ? a.amountMin : null
    const amountMax = typeof a.amountMax === 'number' ? a.amountMax : null
    const dayMin    = typeof a.dayMin    === 'number' ? a.dayMin    : null
    const dayMax    = typeof a.dayMax    === 'number' ? a.dayMax    : null
    ;(a.patterns || []).forEach(p => {
      const needle = String(p || '').trim().toLowerCase()
      if (needle) idx.push({ id: a.id, needle, displayName: a.displayName, amountMin, amountMax, dayMin, dayMax })
    })
  })
  // Aliases with any narrowing filter are more specific — try them first.
  // Within the "has-filter" tier, prefer entries with MORE filters set so
  // (vendor+amount+day) wins over (vendor+amount) for the same vendor needle.
  idx.sort((a, b) => {
    const aFilterCount = (a.amountMin !== null || a.amountMax !== null ? 1 : 0)
                       + (a.dayMin    !== null || a.dayMax    !== null ? 1 : 0)
    const bFilterCount = (b.amountMin !== null || b.amountMax !== null ? 1 : 0)
                       + (b.dayMin    !== null || b.dayMax    !== null ? 1 : 0)
    if (aFilterCount !== bFilterCount) return bFilterCount - aFilterCount
    return b.needle.length - a.needle.length
  })
  _vendorAliasIdx = idx
  _vendorAliasIdxTs = now
  return idx
}

// `amount` and `day` are optional. When an alias carries a filter on an axis
// the caller didn't pass, that alias is skipped — its condition can't be
// evaluated without the data, and matching anyway would be silently wrong.
function resolveVendor(rawVendor, amount, day) {
  if (!rawVendor) return rawVendor
  const lower = String(rawVendor).toLowerCase()
  for (const e of _getVendorAliasIndex()) {
    if (!lower.includes(e.needle)) continue
    if (e.amountMin !== null || e.amountMax !== null) {
      if (typeof amount !== 'number') continue
      const abs = Math.abs(amount)
      if (e.amountMin !== null && abs < e.amountMin) continue
      if (e.amountMax !== null && abs > e.amountMax) continue
    }
    if (e.dayMin !== null || e.dayMax !== null) {
      if (typeof day !== 'number' || isNaN(day)) continue
      if (e.dayMin !== null && day < e.dayMin) continue
      if (e.dayMax !== null && day > e.dayMax) continue
    }
    return e.displayName
  }
  return rawVendor
}

// A vendor's raw name changed on its transactions. Everything that finds it by
// that text has to follow, or the rename quietly undoes the user's work: united
// names, category rules, recurring settings. The old name keeps its entries —
// rows whose name could not be repaired still carry it.
function carryVendorRename(oldName, newName) {
  const was = String(oldName).toLowerCase(), now = String(newName).toLowerCase()
  if (!was || !now || was === now) return
  const hits = (p, text) => { const n = String(p || '').toLowerCase().trim(); return !!n && text.includes(n) }
  const shownBefore = resolveVendor(oldName) || oldName      // before the united names change below

  const aliases = getVendorAliases()
  const follow = aliases.filter(a => (a.patterns || []).some(p => hits(p, was)) && !a.patterns.some(p => hits(p, now)))
  if (follow.length) { follow.forEach(a => a.patterns.push(String(newName))); saveVendorAliases(aliases) }

  const rules = getCategoryRules()
  const rule = rules.find(r => hits(r.pattern, was))
  if (rule && !rules.some(r => hits(r.pattern, now))) {
    rules.splice(rules.indexOf(rule) + 1, 0, { ...rule, id: genId(), pattern: String(newName) })
    saveCategoryRules(rules)
  }

  // What is keyed by the name on screen. A united vendor still resolves to the
  // same name, so there nothing moves.
  carryShownName(shownBefore, resolveVendor(newName) || newName)
}

// Settings kept by the name on screen, after it changed: what is hidden, the
// cadence and amount of a recurring charge, the vendors of a merged group. The old
// name keeps its entries too, because some rows may still carry it.
function carryShownName(oldName, newName) {
  const oldKey = normalizeVendorForAutocat(oldName), newKey = normalizeVendorForAutocat(newName)
  if (!oldKey || !newKey || oldKey === newKey) return
  const pairs = ['', 'mflag:', 'installment:'].map(p => [p + oldKey, p + newKey])
  for (const store of ['finRecurringHidden', 'finRecurringIgnoreOutliers']) {
    const list = DB.get(store, [])
    const add = pairs.filter(([o, n]) => list.includes(o) && !list.includes(n)).map(([, n]) => n)
    if (add.length) DB.set(store, [...list, ...add])
  }
  for (const store of ['finRecurringAmountOverride', 'finRecurringCadenceOverride']) {
    const map = DB.get(store, {})
    const add = pairs.filter(([o, n]) => o in map && !(n in map))
    if (add.length) { add.forEach(([o, n]) => { map[n] = map[o] }); DB.set(store, map) }
  }
  const groups = DB.get('finManualRecurringGroups', [])
  const grown = groups.filter(g => (g.vendorKeys || []).includes(oldKey) && !g.vendorKeys.includes(newKey))
  if (grown.length) { grown.forEach(g => g.vendorKeys.push(newKey)); DB.set('finManualRecurringGroups', groups) }
  const hiddenTop = DB.get('finHiddenTopVendors', [])
  if (hiddenTop.includes(oldName) && !hiddenTop.includes(newName)) DB.set('finHiddenTopVendors', [...hiddenTop, newName])
}

// Robust numeric parse: accepts strings with whitespace, thousands separators
// (comma), or stray non-numeric chars. Returns null on empty / unparseable so
// callers can distinguish "user left blank" from "user typed 0".
function _normalizeAliasAmount(v) {
  if (v === null || v === undefined || v === '') return null
  const s = String(v).trim().replace(/,/g, '').replace(/[^\d.\-]/g, '')
  if (s === '' || s === '.' || s === '-') return null
  const n = parseFloat(s)
  return isNaN(n) ? null : n
}

// Day must round to an integer in [1, 31]. Anything outside that → null.
function _normalizeAliasDay(v) {
  const n = _normalizeAliasAmount(v)
  if (n == null) return null
  const d = Math.round(n)
  if (d < 1 || d > 31) return null
  return d
}

function addVendorAlias(patterns, displayName, amountMin, amountMax, dayMin, dayMax) {
  const list = getVendorAliases()
  const patternsArr = (Array.isArray(patterns) ? patterns : [patterns])
    .map(p => String(p || '').trim()).filter(Boolean)
  if (patternsArr.length === 0 || !displayName) return null
  const entry = {
    id: genId(),
    patterns: patternsArr,
    displayName: String(displayName).trim(),
    amountMin: _normalizeAliasAmount(amountMin),
    amountMax: _normalizeAliasAmount(amountMax),
    dayMin:    _normalizeAliasDay(dayMin),
    dayMax:    _normalizeAliasDay(dayMax),
    createdAt: Date.now(),
  }
  list.push(entry)
  saveVendorAliases(list)
  return entry
}

function updateVendorAlias(id, patterns, displayName, amountMin, amountMax, dayMin, dayMax) {
  const list = getVendorAliases()
  const idx = list.findIndex(a => a.id === id)
  if (idx < 0) return
  list[idx].patterns = (Array.isArray(patterns) ? patterns : [patterns])
    .map(p => String(p || '').trim()).filter(Boolean)
  list[idx].displayName = String(displayName || '').trim()
  list[idx].amountMin = _normalizeAliasAmount(amountMin)
  list[idx].amountMax = _normalizeAliasAmount(amountMax)
  list[idx].dayMin    = _normalizeAliasDay(dayMin)
  list[idx].dayMax    = _normalizeAliasDay(dayMax)
  saveVendorAliases(list)
}

function deleteVendorAlias(id) {
  saveVendorAliases(getVendorAliases().filter(a => a.id !== id))
}

