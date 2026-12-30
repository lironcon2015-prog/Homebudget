const APP_VERSION = '1.64.0'

// ===== STORAGE =====
// Hot keys are cached as parsed objects: getTransactions() etc. used to
// JSON.parse the full array on EVERY call (~100 call sites per render).
// The cache is coherent because every write in the codebase goes through
// DB.set (mutate-in-place → DB.set with the same array reference), which
// refreshes the cache and bumps the key's revision counter. DB.rev(key)
// lets derived caches (balances, recurring) invalidate precisely.
const _DB_CACHED_KEYS = new Set(['finTransactions', 'finAccounts', 'finCategories'])
const _dbCache = new Map()   // key → parsed value
const _dbRev = {}            // key → monotonically increasing write counter
const DB = {
  get: (key, def = []) => {
    if (_dbCache.has(key)) return _dbCache.get(key)
    let val
    try { val = JSON.parse(localStorage.getItem(key)) ?? def } catch { val = def }
    if (_DB_CACHED_KEYS.has(key) && val !== def) _dbCache.set(key, val)
    return val
  },
  set: (key, val) => {
    let changed = true
    try {
      const next = JSON.stringify(val)
      // Screens re-save lists they merely re-derived. An identical write is not
      // a change the user made, so it must not mark the device "not synced".
      changed = localStorage.getItem(key) !== next
      if (changed) localStorage.setItem(key, next)
    } catch (e) {
      console.error('DB.set failed', key, e)
      // Storage now diverges from in-memory state — drop the cache so the
      // next read reflects what actually persisted.
      _dbCache.delete(key)
      _dbRev[key] = (_dbRev[key] || 0) + 1
      if (typeof toast === 'function') toast('השמירה נכשלה — ייתכן שנגמר מקום האחסון', { type: 'error', duration: 6000 })
      return false
    }
    if (_DB_CACHED_KEYS.has(key)) _dbCache.set(key, val)
    _dbRev[key] = (_dbRev[key] || 0) + 1
    if (changed) {
      if (typeof _onBackupKeyWrite === 'function') _onBackupKeyWrite(key)
      if (typeof _onLocalSnapshotKeyWrite === 'function') _onLocalSnapshotKeyWrite(key)
    }
    return true
  },
  getObj: (key, def = {}) => { try { return JSON.parse(localStorage.getItem(key)) ?? def } catch { return def } },
  rev: key => _dbRev[key] || 0,
}

// Runs `change`, which may write only `keys`, and returns the function that takes
// it back. If the same data was changed again since, it refuses: putting back the
// older copy would silently take that later change back as well.
function undoable(keys, change) {
  const read = () => keys.map(k => localStorage.getItem(k))
  const before = read()
  change()
  const after = read()
  return () => {
    if (read().some((v, i) => v !== after[i])) {
      toast('בוצע שינוי נוסף מאז, ולכן אי אפשר לבטל', { type: 'error' })
      return
    }
    keys.forEach((k, i) => {
      if (before[i] !== null) { DB.set(k, JSON.parse(before[i])); return }
      localStorage.removeItem(k)
      _dbCache.delete(k)
      _dbRev[k] = (_dbRev[k] || 0) + 1
    })
    invalidateAllCaches()
    UK_rerenderActiveScreen()
  }
}

// Everything derived from accounts, categories and vendor names, after a write
// that may have touched any of them.
function invalidateAllCaches() {
  invalidatePLCache()
  invalidateAccountCache()
  invalidateSavingsCache()
  invalidateCapitalIncomeCache()
  invalidateVendorAliasCache()
  invalidateCcLumpDetectCache()
}

// ===== UTILS =====
// Money is written one way on every screen: sign, ₪, number — "−₪398.43". The
// he-IL currency format puts the minus on the far side ("398.43-"). The isolate
// marks keep the sign where it is written, also without markup (chart tooltips,
// toasts), and keep the amount from trading places with a date beside it.
// `sign: true` adds a plus to positive amounts; never glue a sign on from
// outside, it lands on the wrong side.
const _moneyFmt = new Intl.NumberFormat('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
// `whole: true` drops the agorot, for a screen that answers and does not account.
const _wholeFmt = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 0 })
function formatCurrencyPlain(n, { sign = false, whole = false } = {}) {
  const num = Number(n) || 0
  const abs = (whole ? _wholeFmt : _moneyFmt).format(Math.abs(num))
  const mark = !/[1-9]/.test(abs) ? '' : num < 0 ? '−' : sign ? '+' : ''
  return mark ? `\u2066${mark}₪${abs}\u2069` : '₪' + abs
}
// HTML display variant — wraps the amount in .cur so privacy mode can blur every
// figure from one CSS rule. Use formatCurrencyPlain() for NON-HTML contexts
// (chart tooltips, title attributes, toasts, AI prompt strings, CSV).
function formatCurrency(n, opts) {
  return `<span class="cur">${formatCurrencyPlain(n, opts)}</span>`
}
// Plain text as HTML, with its amounts wrapped the same way. For a sentence that
// came from formatCurrencyPlain(): an alert's reason, the text of a question.
function moneyHTML(text) {
  return escHtml(text).replace(/\u2066?[−+]?₪[\d,]+(?:\.\d+)?\u2069?/g, m => `<span class="cur">${m}</span>`)
}
// A percent whose sign stays on its left, like the amounts above.
function signedPct(n, digits = 0, plus = '') {
  const abs = Math.abs(n).toFixed(digits)
  const mark = !/[1-9]/.test(abs) ? '' : n < 0 ? '−' : plus
  return mark ? `\u2066${mark}${abs}%\u2069` : abs + '%'
}
// Whole shekels for chart axes, where "₪0k" said nothing.
function formatAxisMoney(v) {
  const abs = '₪' + Math.round(Math.abs(v)).toLocaleString('he-IL')
  return v < 0 ? `\u2066−${abs}\u2069` : abs
}
// "עסקה אחת" / "3 עסקאות" — Hebrew has no "1 עסקאות".
function countOf(n, one, many) { return n === 1 ? one : `${Number(n).toLocaleString('he-IL')} ${many}` }
// '2026-12-24' → '24/12/2026', '2026-12' → '12/2026'.
function formatDate(str) {
  const [y, m, d] = String(str || '').split('-')
  return d ? `${d}/${m}/${y}` : m ? `${m}/${y}` : ''
}
function formatMonth(str) { return formatDate(String(str || '').slice(0, 7)) }
// '2026-12' → '12/26', for chart axes and chips.
function monthShort(m) { return `${m.slice(5, 7)}/${m.slice(2, 4)}` }
// A moment in time (backup, import) in the same dd/mm/yyyy as every date in the
// app — toLocaleString('he-IL') writes it with dots.
function formatDateTime(v) {
  const d = new Date(v)
  if (v == null || v === '' || isNaN(d)) return ''
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`
}
// An import creates hundreds of ids in the same millisecond: four random digits
// gave two transactions the same id in one import out of sixteen, and deleting
// one of them deleted both.
function genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 12).padEnd(10, '0') }

// Escape a string for use inside a double-quoted HTML attribute. Without this,
// vendors like 'חברה בע"מ' truncate the input value and corrupt data on save.
function escAttr(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

// Escape a string for HTML text content. Use for EVERY interpolation of
// input-controlled data (vendor, description, notes, file/template names,
// account/category names, AI answers) into innerHTML. Bank exports and AI
// output are untrusted input — a crafted vendor must render as text, never
// execute.
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}

// Human label for tx.categorySource — the provenance tag written by every
// classification path so "why is this categorized like this?" is answerable.
const CATEGORY_SOURCE_LABELS = {
  manual: 'ידני', propagated: 'הופץ מעסקה דומה', rule: 'כלל סיווג',
  autocat: 'למידה מסיווגים קודמים', ai: 'סיווג AI', import: 'מקובץ המקור',
}
function categorySourceLabel(src) { return CATEGORY_SOURCE_LABELS[src] || '' }

// What went wrong, for a person. The app's own messages are Hebrew already; the
// browser, a library or a service answers in English, so the kind is named instead.
function errorText(err, fallback = 'שגיאה לא צפויה. כדאי לנסות שוב') {
  const name = err?.name || '', msg = String(err?.message || err || '')
  if (/[א-ת]/.test(msg)) return msg
  if (/NotReadable|NotFound/.test(name)) return 'הקובץ השתנה או נעול. צריך לסגור אותו אם הוא פתוח בתוכנה אחרת, ולבחור אותו שוב'
  if (/password|encrypt/i.test(msg)) return 'הקובץ מוגן בסיסמה. צריך לשמור עותק שלו בלי סיסמה, ולבחור את העותק'
  if (/Quota/.test(name)) return 'נגמר מקום האחסון בדפדפן'
  if (name === 'TypeError' && /fetch|network|load failed/i.test(msg)) return 'אין חיבור לאינטרנט'
  return fallback
}

function _rawHash(str) {
  let h = 0
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

// ===== NAVIGATION =====
// One name for each screen: menu, page title, phone, quick search and reports.
const SCREEN_NAMES = {
  dashboard: 'לוח בקרה', transactions: 'עסקאות', import: 'ייבוא דוחות', analysis: 'ניתוח', recurring: 'קבועות',
  budget: 'תקציב', property: 'משכנתא ונכס', invest: 'השקעות ילדים', settings: 'הגדרות',
}
const SCREENS = Object.keys(SCREEN_NAMES)
let _currentScreen = null
let _currentPlace = ''   // what follows the slash in the address: the open settings panel

// `target` is a screen, or a place inside one ('settings/backup').
// `fromHash` is true when invoked by the hashchange listener — used to skip a
// redundant re-render when the URL hash merely echoes the screen we just set.
function navigate(target, fromHash = false) {
  let [screen, place = ''] = String(target).split('/')
  if (!SCREENS.includes(screen)) { screen = 'dashboard'; place = '' }
  // The portfolio deliberately has no mobile shell here — on phones it is a
  // separate installed app. Catches a bookmarked or shared #invest link, which
  // would otherwise land on a screen with no mobile renderer behind it.
  if (screen === 'invest' && document.documentElement.classList.contains('m-ui')) screen = 'dashboard'
  const moved = screen !== _currentScreen || place !== _currentPlace
  if (fromHash && !moved) return
  _currentScreen = screen
  if (screen !== 'transactions' && typeof _txBillFor !== 'undefined') _txBillFor = ''
  _currentPlace = place
  // Keep the address in sync for deep links and back/forward. First of all: the
  // browser keeps with the old address how far down that screen was.
  const hash = place ? `${screen}/${place}` : screen
  if (location.hash.slice(1) !== hash) location.hash = hash
  document.title = `${SCREEN_NAMES[screen]} · כספים`

  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'))
  document.querySelectorAll('.nav-link, .bnav-item').forEach(l => { l.classList.remove('active'); l.removeAttribute('aria-current') })
  const el = document.getElementById('screen-' + screen)
  if (el) el.classList.add('active')
  document.querySelectorAll(`[data-screen="${screen}"]`).forEach(l => { l.classList.add('active'); l.setAttribute('aria-current', 'page') })
  // On the phone, a screen without a tab of its own belongs to "עוד".
  if (!document.querySelector('.bnav-item.active')) document.querySelector('.m-more-tab')?.classList.add('active')
  closeMobileMenu()

  if (screen === 'dashboard') renderDashboard()
  if (screen === 'transactions') renderTransactions()
  if (screen === 'import') initImport()
  if (screen === 'analysis') renderAnalysis()
  if (screen === 'recurring') renderRecurring()
  if (screen === 'budget') renderBudgetScreen()
  if (screen === 'property') renderProperty()
  if (screen === 'invest') mountInvest()
  if (screen === 'settings') renderSettings()

  // A new screen starts at its top; it used to open wherever the last one was
  // scrolled to. After "back" the browser restores the position itself.
  if (moved && !fromHash) window.scrollTo(0, 0)
}

function refreshScreen() { navigate(_currentPlace ? `${_currentScreen}/${_currentPlace}` : _currentScreen) }

// The app can be open twice, in a tab and as the installed window. Each keeps
// parsed copies of the data, so a save here would put an old copy over what the
// other one has just saved.
let _otherWindowTimer = null
function _onOtherWindowSave(e) {
  const keys = e.key === null ? [..._DB_CACHED_KEYS] : [e.key]   // null: the storage was cleared
  keys.forEach(k => { _dbCache.delete(k); _dbRev[k] = (_dbRev[k] || 0) + 1 })
  invalidateAllCaches()
  if (e.key !== null && !_isBackupKey(e.key)) return
  _driveChangeSeq++                                               // an upload on its way does not hold it
  clearTimeout(_otherWindowTimer)
  _otherWindowTimer = setTimeout(_refreshWhenFree, 100)
}
function _refreshWhenFree() {
  if (_driveUiBusy()) _otherWindowTimer = setTimeout(_refreshWhenFree, 2000)
  else refreshScreen()
}

function _onHashChange() { navigate(location.hash.slice(1), true) }

function toggleMobileMenu() {
  document.getElementById('sidebar').classList.toggle('open')
  document.getElementById('sidebarOverlay').classList.toggle('open')
}
function closeMobileMenu() {
  document.getElementById('sidebar').classList.remove('open')
  document.getElementById('sidebarOverlay').classList.remove('open')
}

// ===== DEFAULT DATA =====
const DEFAULT_CATEGORIES = [
  { id: 'cat_food',      name: 'מזון וסופרמרקט',  type: 'expense', color: '#ef4444', icon: 'ic:cart', system: true },
  { id: 'cat_rest',      name: 'מסעדות ובתי קפה',  type: 'expense', color: '#f97316', icon: 'ic:utensils', system: true },
  { id: 'cat_transport', name: 'תחבורה',            type: 'expense', color: '#eab308', icon: 'ic:car', system: true },
  { id: 'cat_fuel',      name: 'דלק',               type: 'expense', color: '#84cc16', icon: 'ic:fuel', system: true },
  { id: 'cat_rent',      name: 'דיור ושכירות',      type: 'expense', color: '#06b6d4', icon: 'ic:home', system: true },
  { id: 'cat_bills',     name: 'חשבונות וחשמל',    type: 'expense', color: '#3b82f6', icon: 'ic:lightbulb', system: true },
  { id: 'cat_health',    name: 'בריאות ורפואה',     type: 'expense', color: '#a855f7', icon: 'ic:stethoscope', system: true },
  { id: 'cat_clothing',  name: 'ביגוד והנעלה',      type: 'expense', color: '#ec4899', icon: 'ic:shirt', system: true },
  { id: 'cat_leisure',   name: 'בידור ופנאי',       type: 'expense', color: '#14b8a6', icon: 'ic:gamepad', system: true },
  { id: 'cat_insurance', name: 'ביטוח',              type: 'expense', color: '#6366f1', icon: 'ic:shield', system: true },
  { id: 'cat_bank',      name: 'עמלות בנק',         type: 'expense', color: '#64748b', icon: 'ic:landmark', system: true },
  { id: 'cat_online',    name: 'קניות אונליין',     type: 'expense', color: '#0ea5e9', icon: 'ic:package', system: true },
  { id: 'cat_invest_out', name: 'חסכונות והשקעות',   type: 'expense', color: '#0ea5e9', icon: 'ic:vault', system: true, isSavings: true },
  { id: 'cat_other_exp', name: 'אחר – הוצאה',       type: 'expense', color: '#9ca3af', icon: 'ic:file', system: true },
  { id: 'cat_salary',    name: 'משכורת',             type: 'income',  color: '#22c55e', icon: 'ic:briefcase', system: true },
  { id: 'cat_extra',     name: 'הכנסה נוספת',       type: 'income',  color: '#10b981', icon: 'ic:banknote', system: true },
  { id: 'cat_taxback',   name: 'החזר מס',            type: 'income',  color: '#34d399', icon: 'ic:receipt', system: true },
  { id: 'cat_invest',    name: 'ריבית והשקעות',     type: 'income',  color: '#6ee7b7', icon: 'ic:trendingup', system: true },
  { id: 'cat_other_inc', name: 'אחר – הכנסה',       type: 'income',  color: '#a7f3d0', icon: 'ic:file', system: true },
  { id: 'cat_transfer',  name: 'העברה',              type: 'transfer',color: '#94a3b8', icon: 'ic:refresh', system: true },
]

function initDefaultData() {
  if (!localStorage.getItem('finCategories')) {
    DB.set('finCategories', DEFAULT_CATEGORIES)
  } else {
    // Seed newly-added system categories into existing installs
    const cats = getCategories()
    const byId = new Set(cats.map(c => c.id))
    let added = false
    DEFAULT_CATEGORIES.forEach(dc => {
      if (dc.system && !byId.has(dc.id)) { cats.push(dc); added = true }
    })
    if (added) DB.set('finCategories', cats)
  }
}

// ===== GETTERS =====
function getTransactions() { return DB.get('finTransactions', []) }
function getAccounts()    { return DB.get('finAccounts', []) }
function getCategories()  { return DB.get('finCategories', DEFAULT_CATEGORIES) }
function getCategoryById(id) { return getCategories().find(c => c.id === id) }
// Every screen that asks the user to PICK a category lists them alphabetically —
// a list you scan by name must be ordered by name, and storage order is just
// "whenever it happened to be added". Stored order itself is left alone:
// getCategories() stays the source of truth for identity and for the CRUD paths
// in settings, which write back by index.
function getCategoriesSorted() { return getCategories().slice().sort(catNameCompare) }
function catNameCompare(a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'he') }
function getApiKey()      { return localStorage.getItem('geminiApiKey') || '' }

const DEFAULT_PROMPT = `אתה מנתח דוחות בנק ישראלים. נתח את הקובץ והחזר JSON בלבד – ללא טקסט נוסף, ללא backticks.

אובייקט בפורמט:
{"billingMonth":"YYYY-MM","cardLast4":"1234","accountNumber":"123456","transactions":[{"date":"YYYY-MM-DD","amount":250.00,"vendor":"שם הספק","description":"תיאור מלא","type":"expense","category":"שם הקטגוריה","chargeDate":"YYYY-MM-DD"}]}

זיהוי הדוח (שדות ברמת הקובץ – מתוך הכותרת שמעל הטבלה):
- billingMonth: חודש החיוב שהדוח מתייחס אליו ("מועד חיוב 10/06/2026" → "2026-06"; "לחודש יוני 2026" → "2026-06"). אם לא כתוב במפורש – השמט לחלוטין, אל תנחש מהתאריכים בטבלה
- cardLast4: 4 הספרות האחרונות של הכרטיס אם מופיעות בדוח. אחרת השמט
- accountNumber: מספר חשבון הבנק אם מופיע בדוח. אחרת השמט

חוקים לעסקאות:
- date: תאריך העסקה (הרכישה) בפורמט YYYY-MM-DD – לא תאריך החיוב
- amount: חיובי להכנסה, שלילי להוצאה
- type: income | expense | transfer | refund
- vendor: שם נקי ללא מספרים מיותרים
- description: העתק את שדה "פירוט" / "תיאור" מהקובץ במלואו (כולל ציוני "תשלום X מתוך Y", "הוראת קבע", ושמות נמענים בעסקאות ביט/פייבוקס)
- chargeDate: אם בקובץ יש עמודה "תאריך חיוב" / "יום חיוב" / "מועד חיוב" – מלא אותה כאן בפורמט YYYY-MM-DD. אחרת – השמט את השדה לחלוטין
- אל תכלול יתרות חשבון כעסקאות
- חיובי כרטיס אשראי מרוכזים (ויזה, מסטרקארד, ישראכרט, כאל, אמקס, דיינרס, לאומי קארד, מקס) – סמן כ-expense בסכום שלילי, לעולם לא transfer
- זיכוי או ביטול עסקה בכרטיס אשראי – סמן כ-refund בסכום חיובי
- מיין לפי תאריך עולה

סיווג לקטגוריות (חובה לכל עסקה):
- מזון וסופרמרקט: רמי לוי, שופרסל, מגה, ויקטורי, יוחננוף, אושר עד, חצי חינם, פרש מרקט וכו׳
- מסעדות ובתי קפה: מסעדות, קפה, פיצה, סושי, מקדונלדס, ארומה, קפה קפה וכו׳
- תחבורה: רכבת, אגד, דן, מוניות, גט, אובר, יאנגו וכו׳
- דלק: סונול, פז, דלק, דור אלון, Ten וכו׳
- דיור ושכירות: שכירות, ועד בית, ארנונה, משכנתא
- חשבונות וחשמל: חשמל, מים, גז, אינטרנט, סלולר, פרטנר, סלקום, הוט וכו׳
- בריאות ורפואה: קופת חולים, מכבי, כללית, בית מרקחת, סופר-פארם וכו׳
- ביגוד והנעלה: H&M, זארה, קסטרו, פוקס, רנואר, גולף וכו׳
- בידור ופנאי: סרטים, הופעות, נטפליקס, ספוטיפיי, חוגים וכו׳
- ביטוח: ביטוח רכב, ביטוח בריאות, ביטוח דירה, ביטוח חיים
- עמלות בנק: עמלה, דמי ניהול, ריבית חובה
- קניות אונליין: אמזון, עלי אקספרס, איביי, SHEIN וכו׳
- משכורת: משכורת, שכר, העברה ממעסיק
- הכנסה נוספת: שכירות שהתקבלה, פרילנס, בונוס
- החזר מס: החזר מס, מס הכנסה, ביטוח לאומי (זיכוי)
- ריבית והשקעות: ריבית, דיבידנד, רווח הון
- העברה: העברה בין חשבונות, הפקדה, משיכה
- אחר: כל דבר שלא מתאים לקטגוריות למעלה`

function getPrompt() { return localStorage.getItem('geminiPrompt') || DEFAULT_PROMPT }

const DEFAULT_GEMINI_MODELS = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
function getGeminiModels() {
  try {
    const stored = JSON.parse(localStorage.getItem('geminiModels'))
    if (Array.isArray(stored) && stored.length) {
      const cleaned = stored.map(s => String(s || '').trim()).filter(Boolean)
      if (cleaned.length) return cleaned
    }
  } catch {}
  return DEFAULT_GEMINI_MODELS.slice()
}
function setGeminiModels(list) {
  localStorage.setItem('geminiModels', JSON.stringify(list))
  if (typeof _onBackupKeyWrite === 'function') _onBackupKeyWrite('geminiModels')
}

// What a request is for decides which model on the list is asked first, how much it
// thinks, and how long it is waited for. A model the user took off the list is not
// asked. Statements have a setting of their own: reading them is the one place where
// a different model means different data.
const GEMINI_STATEMENT_MODEL = 'gemini-3.8-flash'
function getStatementModel() { return localStorage.getItem('geminiStatementModel') || GEMINI_STATEMENT_MODEL }
const GEMINI_TASKS = {
  small:     { first: () => 'gemini-3.5-flash-lite', level: 'low',    minutes: 2 },    // one short, checked answer
  text:      { first: () => '',                      level: 'medium', minutes: 5 },
  statement: { first: getStatementModel,             level: 'medium', minutes: 15 },
  chat:      { first: () => '',                      level: 'high',   minutes: 5 },
}

// Cascade tuning. A freshly released model answers 503 "currently experiencing
// high demand" for its first weeks — the capacity is shared, so it hits every
// key regardless of tier and it comes and goes minute to minute. Google's own
// SDKs retry transient failures with backoff; a single attempt per model, which
// is what this used to do, turns a two-second blip into a demotion to the
// weakest model in the list (or a hard failure when the blip is wide).
const GEMINI_MAX_ATTEMPTS = 3        // per model, including the first try
const GEMINI_RETRY_BASE_MS = 700     // 700ms → 1.4s, plus jitter
const GEMINI_COOLDOWN_MS = 5 * 60 * 1000

// Model → epoch ms until which it is skipped while a healthy model is left in
// the list. In memory only: capacity comes back on its own, and a reload should
// give the preferred model another chance.
const _geminiCooldown = new Map()

function _geminiSleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// Transient = the request would plausibly succeed if repeated: overload,
// rate limit, gateway hiccup, dropped connection.
function _geminiIsTransient(httpStatus, apiStatus) {
  if (httpStatus === 429 || httpStatus === 500 || httpStatus === 502 ||
      httpStatus === 503 || httpStatus === 504 || httpStatus === 0) return true
  return apiStatus === 'RESOURCE_EXHAUSTED' || apiStatus === 'UNAVAILABLE' ||
         apiStatus === 'INTERNAL' || apiStatus === 'DEADLINE_EXCEEDED'
}

// Wrong/unavailable model name: this model can never serve the request, but
// the next one in the cascade can. Worth no retry and no cooldown — just move on.
function _geminiIsModelFault(httpStatus, apiStatus) {
  return httpStatus === 404 || apiStatus === 'NOT_FOUND'
}

// Models to try, in order, with cooled-down ones pushed to the back rather than
// dropped — a cooldown must never be able to empty the cascade.
function _geminiModelOrder(first = '') {
  const now = Date.now()
  const own = getGeminiModels()
  const all = own.includes(first) ? [first, ...own.filter(m => m !== first)] : own
  const hot = all.filter(m => (_geminiCooldown.get(m) || 0) <= now)
  return hot.length ? [...hot, ...all.filter(m => !hot.includes(m))] : all
}

// Google explains itself in English; the full text goes to the console.
function _geminiErrorText(httpStatus, apiStatus, msg = '') {
  console.warn(`Gemini ${httpStatus}:`, msg)
  if (_geminiIsModelFault(httpStatus, apiStatus)) return 'אין מודל בשם הזה'
  if (_geminiIsTransient(httpStatus, apiStatus)) return httpStatus === 429 ? 'עומס, או שהמכסה של המפתח נגמרה' : 'עומס אצל Google'
  if (httpStatus === 401 || httpStatus === 403 || /api[ _]key/i.test(msg)) return 'Gemini לא קיבל את המפתח. אפשר לבדוק אותו בהגדרות ← Gemini'
  if (/location/i.test(msg)) return 'Gemini לא זמין במדינה שממנה מתחברים'
  if (httpStatus === 413 || /payload|too large|exceeds|token count/i.test(msg)) return 'הקובץ או השאלה ארוכים מדי בשביל Gemini'
  if (/no pages|document|image|mime|process/i.test(msg)) return 'Gemini לא הצליח לקרוא את הקובץ. אם הוא מוגן בסיסמה, צריך לשמור עותק שלו בלי סיסמה'
  return `Gemini לא קיבל את הבקשה (קוד ${httpStatus})`
}

// The request as this model takes it. `plain` leaves out what an older model on the
// user's own list may not know.
function _geminiBody(body, model, level, plain) {
  if (plain) return body
  const out = { ...body, generationConfig: { maxOutputTokens: 65536, ...body.generationConfig, thinkingConfig: { thinkingLevel: level } } }
  // Helium looks at a PDF as pictures unless its text is asked for as well.
  if (model === 'gemini-helium') out.contents = body.contents?.map(c => ({ ...c, parts: c.parts?.map(p =>
    (p.inline_data?.mime_type || p.inlineData?.mimeType) === 'application/pdf' ? { ...p, documentMetadata: { contentLayers: ['PAGE_IMAGE', 'PAGE_TEXT'] } } : p) }))
  return out
}

async function _geminiFetch(apiKey, model, body, minutes) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), minutes * 60000)
  try {
    // API key travels in a header, not the query string — URLs get logged
    // by proxies/CDNs; headers don't.
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body), signal: stop.signal })
    let data = null
    // Non-JSON error bodies (proxy/HTML 5xx) must not abort the cascade.
    try { data = await res.json() } catch (e) { if (stop.signal.aborted) throw e }
    return { res, data }
  } catch (e) {
    // A thrown fetch (offline, DNS, connection reset) used to escape the
    // loop and kill the cascade before the next model was ever tried.
    console.warn('Gemini request failed:', e)
    return { res: null, data: null, late: stop.signal.aborted }
  } finally {
    clearTimeout(timer)
  }
}

// No `temperature` in any body: the current models ignore it or refuse the request.
async function callGemini(apiKey, body, { task = 'text' } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('אין חיבור לאינטרנט')
  const { first, level, minutes } = GEMINI_TASKS[task]
  const models = _geminiModelOrder(first())
  const failures = []
  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi]
    let plain = false
    for (let attempt = 1; attempt <= GEMINI_MAX_ATTEMPTS; attempt++) {
      const { res, data, late } = await _geminiFetch(apiKey, model, _geminiBody(body, model, level, plain), minutes)
      if (res && res.ok && data) {
        _geminiCooldown.delete(model)
        return data
      }
      const httpStatus = res ? res.status : 0
      const apiStatus = data?.error?.status || ''

      if (_geminiIsModelFault(httpStatus, apiStatus)) {
        failures.push(`${model}: לא זמין (${httpStatus})`)
        break
      }
      if (httpStatus === 400 && !plain && /think|document_?metadata|content_?layers|max_?output/i.test(data?.error?.message || '')) {
        plain = true; attempt--
        continue
      }
      if (!_geminiIsTransient(httpStatus, apiStatus)) {
        // Bad key, bad request: every model in the list would answer the same.
        throw new Error(_geminiErrorText(httpStatus, apiStatus, data?.error?.message))
      }
      // One that did not answer in all that time is not asked again.
      if (attempt < GEMINI_MAX_ATTEMPTS && !late) {
        await _geminiSleep(GEMINI_RETRY_BASE_MS * Math.pow(2, attempt - 1) + Math.random() * 300)
        continue
      }
      // Out of attempts on this model: bench it so the NEXT request doesn't
      // pay the same retries again, and fall through.
      _geminiCooldown.set(model, Date.now() + GEMINI_COOLDOWN_MS)
      failures.push(`${model}: ${httpStatus ? `עומס (${httpStatus})` : 'אין תגובה'}`)
      attempt = GEMINI_MAX_ATTEMPTS
      if (mi < models.length - 1 && typeof toast === 'function') {
        toast(`${model} ${httpStatus ? 'עמוס' : 'לא עונה'}, עובר ל-${models[mi + 1]}`, { type: 'info' })
      }
    }
  }
  throw new Error(`אף מודל של Gemini לא ענה: ${failures.join(' · ')}. כדאי לנסות שוב בעוד כמה דקות`)
}

async function testGeminiModels(apiKey, promptText, modelsList) {
  const models = (Array.isArray(modelsList) && modelsList.length) ? modelsList : getGeminiModels()
  const results = []
  for (const model of models) {
    const startedAt = performance.now()
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] }) }
      )
      const data = await res.json()
      const ms = Math.round(performance.now() - startedAt)
      if (res.ok) {
        // A model that answers a manual test is healthy — un-bench it so the
        // next real call goes back to the user's preferred order.
        _geminiCooldown.delete(model)
        const reply = data.candidates?.[0]?.content?.parts?.[0]?.text || ''
        results.push({ model, ok: true, ms, reply })
      } else {
        results.push({ model, ok: false, ms, error: _geminiErrorText(res.status, data.error?.status, data.error?.message) })
      }
    } catch (e) {
      results.push({ model, ok: false, ms: Math.round(performance.now() - startedAt), error: 'אין חיבור לשרת' })
    }
  }
  return results
}

// ===== EXPORT / IMPORT =====
// Single source of truth for the backup payload — used by the JSON export, the
// JSON import, the local snapshots AND the Google Drive sync (drive.js).
//
// One table for both directions and for "which writes need syncing": the three
// used to be separate lists, and a field present in one and missing from
// another was either lost on restore or never uploaded.
//   [field in the payload, storage key, value when never saved]
// Property docs are METADATA only — blobs live in IndexedDB + the Drive docs folder.
const BACKUP_FIELDS = [
  ['transactions',             'finTransactions',              []],
  ['accounts',                 'finAccounts',                  []],
  ['categories',               'finCategories',                DEFAULT_CATEGORIES],
  ['budgets',                  'finBudgets',                   []],
  ['rules',                    'finCategoryRules',             []],
  ['shareRules',               'finShareRules',                []],
  ['templates',                'finImportTemplates',           []],
  ['aliases',                  'finVendorAliases',             []],
  ['recurringGroups',          'finManualRecurringGroups',     []],
  ['recurringHidden',          'finRecurringHidden',           []],
  ['recurringIgnoreOut',       'finRecurringIgnoreOutliers',   []],
  ['recurringAmountOverride',  'finRecurringAmountOverride',   {}],
  ['recurringCadenceOverride', 'finRecurringCadenceOverride',  {}],
  ['recurringApproved',        'finRecurringApproved',         {}],
  ['hiddenTopVendors',         'finHiddenTopVendors',          []],
  ['checkedNames',             'finCheckedNames',              []],
  ['property',                 'finProperty',                  null],
  ['propertyPayments',         'finPropertyPayments',          []],
  ['propertyManualMortgage',   'finPropertyManualMortgage',    []],
  ['propertyDocs',             'finPropertyDocs',              []],
  ['propertyDocCats',          'finPropertyDocCats',           []],
  ['gmailDocSeen',             'finGmailDocSeen',              []],
  ['gmailDocDeleted',          'finGmailDocDeleted',           []],
  ['feedback',                 'finFeedback',                  []],
  ['reconciliation',           'finReconciliation',            {}],
  ['sourceDocs',               'finSourceDocs',                []],
  ['noStatementCards',         'finNoStatementCards',          []],
  ['agentDismissed',           'finAgentDismissed',            []],
  ['anomVendorMutes',          'finAnomVendorMutes',           {}],
  ['dismissedAnomalies',       'finDismissedAnomalies',        []],
]
// Stored raw rather than through DB: empty means "the app's default".
const BACKUP_RAW_FIELDS = [['geminiPrompt', 'geminiPrompt'], ['geminiModels', 'geminiModels'], ['geminiStatementModel', 'geminiStatementModel'],
  ['connections', 'connectionsBackup']]     // locked with a password: connections.js

function collectBackupData() {
  const data = {}
  BACKUP_FIELDS.forEach(([field, key, def]) => { data[field] = DB.get(key, def) })
  BACKUP_RAW_FIELDS.forEach(([field, key]) => { data[field] = localStorage.getItem(key) || '' })
  data.appVersion = APP_VERSION
  data.migrations = _migrationFlags()
  data.exportedAt = new Date().toISOString()
  return data
}

// ===== PORTFOLIO (/invest/) =====
// The portfolio app shares this origin and therefore this localStorage, but it
// does NOT ride along in this backup. It owns its juniorinvest:* keys end to
// end and syncs them to its own Drive file.
//
// That split is deliberate. Carrying them here as well would put two
// independent apps behind one document: every portfolio edit made while the
// budget app was open would race the portfolio's own upload, and whichever
// pushed last would quietly roll the other back. One writer per file instead.
const INVEST_KEY_PREFIX = 'juniorinvest:'

// Structural validation shared by EVERY restore path (JSON import, Drive
// restore/auto-pull, local snapshot). Restoring replaces the whole dataset —
// a malformed payload must be rejected before it wipes good data.
function validateBackupData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  // At least one core collection must be present and an array.
  if (!Array.isArray(data.transactions) && !Array.isArray(data.accounts) && !Array.isArray(data.categories)) return false
  // Whatever IS present must have the right shape.
  for (const k of ['transactions', 'accounts', 'categories', 'budgets', 'rules', 'templates', 'aliases']) {
    if (data[k] !== undefined && !Array.isArray(data[k])) return false
  }
  if (Array.isArray(data.transactions) && data.transactions.some(t => !t || typeof t !== 'object')) return false
  if (Array.isArray(data.accounts) && data.accounts.some(a => !a || typeof a !== 'object' || !a.id)) return false
  // Backups written while the portfolio briefly rode along in this payload
  // still carry an `invest` map. We no longer restore it, but such a file must
  // still validate — rejecting it would lock the user out of their own backup
  // over a field we chose to stop reading.
  if (data.invest !== undefined) {
    if (!data.invest || typeof data.invest !== 'object' || Array.isArray(data.invest)) return false
    if (Object.values(data.invest).some(v => typeof v !== 'string')) return false
  }
  return true
}

// Replaces this device's data with `data`. Returns false — with everything put
// back as it was — when the browser has no room for it: half of one dataset
// next to half of another is worse than either.
function applyBackupData(data) {
  if (!data || typeof data !== 'object') return false
  const keys = [...BACKUP_FIELDS, ...BACKUP_RAW_FIELDS].map(f => f[1])
  const before = keys.map(k => [k, localStorage.getItem(k)])
  const ok = BACKUP_FIELDS.every(([field, key]) => {
    if (!data[field]) return true
    // Dismissed anomalies are monotonic (once marked OK, stays OK) — UNION with
    // local instead of replacing, so a sync from a device that hadn't marked them
    // (dismissedAnomalies: []) can't wipe marks made here. Fixes "review items keep
    // coming back after refresh/sync".
    if (field === 'dismissedAnomalies') {
      return !Array.isArray(data[field]) || DB.set(key, [...new Set([...DB.get(key, []), ...data[field]])])
    }
    return DB.set(key, data[field])
  })
  if (!ok) {
    before.forEach(([k]) => localStorage.removeItem(k))
    before.forEach(([k, v]) => { if (v !== null) localStorage.setItem(k, v) })
    keys.forEach(k => { _dbCache.delete(k); _dbRev[k] = (_dbRev[k] || 0) + 1 })
  } else {
    BACKUP_RAW_FIELDS.forEach(([field, key]) => {
      if (typeof data[field] !== 'string') return    // backup from before the field existed
      if (data[field]) localStorage.setItem(key, data[field])
      else localStorage.removeItem(key)
    })
  }
  invalidateAllCaches()
  if (ok && _reopenMigrationsFor(data)) runMigrations()
  if (ok && typeof repairExcelDates === 'function') setTimeout(repairExcelDates, 0)
  return ok
}

function exportData() {
  const blob = new Blob([JSON.stringify(collectBackupData(), null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `כספים-גיבוי-${_iso(new Date())}.json`
  a.click()
}
function importData(input) {
  const file = input.files[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = async e => {
    try {
      const data = JSON.parse(e.target.result)
      if (!validateBackupData(data)) { toast('זה לא קובץ גיבוי של האפליקציה', { type: 'error' }); return }
      const from = data.exportedAt ? ` מ-${formatDateTime(data.exportedAt)}` : ''
      if (!await confirmDialog(`לשחזר את הגיבוי${from}? יש בו ${countOf((data.transactions || []).length, 'עסקה אחת', 'עסקאות')}. הוא יחליף את כל הנתונים במכשיר הזה, ולפני כן יישמר מהם עותק.`, { title: 'שחזור מקובץ', confirmText: 'שחזור', danger: true })) return
      if (typeof writeLocalSnapshot === 'function') await writeLocalSnapshot('pre-restore-local')
      if (!applyBackupData(data)) return   // DB.set already said why
      toast('הנתונים שוחזרו מהקובץ', { type: 'success' })
      refreshScreen()
    } catch { toast('לא ניתן לקרוא את הקובץ', { type: 'error' }) }
  }
  reader.readAsText(file)
  input.value = ''
}

// ===== EDIT MODAL =====
let _editId = null
let _editIsNew = false
function openEditModal(id) {
  const txs = getTransactions()
  let tx = txs.find(t => t.id === id)
  _editIsNew = !tx
  if (!tx) {
    const accs = getAccounts()
    tx = {
      id: genId(), accountId: accs[0]?.id || '', date: _iso(new Date()),
      amount: 0, vendor: '', description: '', type: 'expense', categoryId: '', notes: '', createdAt: Date.now(),
    }
  }
  _editId = tx.id
  _editRefundForTxId = tx.refundForTxId || null
  const cats = getCategoriesSorted()
  const accs = getAccounts()
  const catOptions = cats.map(c => `<option value="${c.id}" ${tx.categoryId === c.id ? 'selected' : ''}>${catIconText(c)} ${escHtml(c.name)}</option>`).join('')
  const accOptions = accs.map(a => `<option value="${a.id}" ${tx.accountId === a.id ? 'selected' : ''}>${escHtml(a.name)}</option>`).join('')
  // The type decides the sign, so what the form shows is what the totals count.
  // An "expense" stored with a plus was counted as income all along — the form
  // opens on what it really is, and says so.
  const type = _signedType(tx)
  const typeOptions = ['expense','income','transfer','refund'].map(tp => {
    return `<option value="${tp}" ${type===tp?'selected':''}>${txTypeLabel({ ...tx, type: tp })}</option>`
  }).join('')
  // destination account for transfers (excluding source)
  const destAccOptions = accs.filter(a => a.id !== tx.accountId).map(a =>
    `<option value="${a.id}" ${tx.transferAccountId === a.id ? 'selected' : ''}>${escHtml(a.name)}</option>`).join('')

  const showDest = type === 'transfer' ? 'block' : 'none'
  // Aggregate CC payment picker. The lump is type='expense' BY DESIGN (a real
  // transfer wouldn't count in P&L), so it cannot be expressed through the
  // transfer destination — it needs a field of its own, on the expense form.
  const ccAccs = accs.filter(a => a.type === 'credit_card' && a.id !== tx.accountId)
  const ccOptions = ccAccs.map(a =>
    `<option value="${a.id}" ${tx.ccPaymentForAccountId === a.id ? 'selected' : ''}>${escHtml(a.name)}</option>`).join('')
  const showCcLink = _showsCcLink(type, tx.accountId) ? 'block' : 'none'
  // V2 hero header: category tile · vendor + meta · big colored amount.
  const heroEl = document.getElementById('editModalHero')
  if (heroEl) {
    if (_editIsNew) heroEl.innerHTML = ''
    else {
      const hCat = tx.categoryId ? getCategoryById(tx.categoryId) : null
      const srcLbl = tx.categorySource && typeof categorySourceLabel === 'function' ? categorySourceLabel(tx.categorySource) : ''
      const metaBits = [formatDate(tx.date), accs.find(a => a.id === tx.accountId)?.name, srcLbl || '']
        .filter(Boolean).map(escHtml).join(' · ')
      heroEl.innerHTML = (typeof v2ModalHero === 'function') ? v2ModalHero({
        icon: catIconHTML(hCat, 20) || uiIcon('file', 20),
        tileBg: hCat ? hCat.color + '22' : 'var(--accent-dim)',
        name: escHtml(resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.vendor || '—'),
        meta: metaBits,
        amountHtml: formatCurrency(tx.amount),
        amountCls: tx.type === 'transfer' || tx.type === 'refund' ? '' : (tx.amount > 0 ? 'income-color' : 'expense-color'),
      }) : ''
    }
  }
  if (typeof _renderEditTxContext === 'function') _renderEditTxContext(tx, _editIsNew)
  document.getElementById('editModalTitle').textContent = _editIsNew ? 'עסקה חדשה' : 'עריכת עסקה'
  document.getElementById('editDeleteBtn').style.display = _editIsNew ? 'none' : 'inline-flex'
  const hint = txt => `<div class="form-hint">${txt}</div>`
  const grp = tx.recurringGroupId && typeof getManualRecurringGroups === 'function'
    ? getManualRecurringGroups().find(g => g.id === tx.recurringGroupId) : null
  const recurringRow = tx.recurringGroupId ? `
      <div class="modal-row editm-note">
        חלק מקבוצת קבועה: <strong>${escHtml(grp?.label || 'קבוצה ידנית')}</strong>
        ${hint('התדירות והאיחוד נקבעים בקבוצה. כדי להוציא ממנה את העסקה צריך לפרק את הקבוצה, במסך הקבועות.')}
        <input type="hidden" id="editRecurringFlag" value="${tx.recurringFlag || ''}">
      </div>` : `
      <div class="modal-row">
        <label class="form-label" for="editRecurringFlag">סימון כקבוע</label>
        <select id="editRecurringFlag">
          ${[['', 'לא'], ...Object.entries(RECURRING_CADENCES).map(([v, c]) => [v, c.label])]
            .map(([v, l]) => `<option value="${v}" ${(tx.recurringFlag || '') === v ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
        ${hint('מעלה את העסקה, ואת שאר העסקאות מאותו ספק, למסך הקבועות גם כשהזיהוי האוטומטי לא תופס אותן.')}
      </div>`
  // Open by itself when it holds something the user set.
  const moreOpen = tx.monthOverride || tx.oneOff || tx.recurringFlag || tx.recurringGroupId
  document.getElementById('editModalBody').innerHTML = `
    <div class="editm-row2">
      <div class="modal-row"><label class="form-label" for="editType">סוג</label><select id="editType" onchange="_onEditTypeChange()">${typeOptions}</select></div>
      <div class="modal-row"><label class="form-label" for="editAmount">סכום (₪)</label><input id="editAmount" class="money-input" type="text" inputmode="decimal" dir="ltr" autocomplete="off" value="${tx.amount ? Math.abs(tx.amount) : ''}" placeholder="0.00"></div>
    </div>
    ${type !== tx.type ? `<div class="modal-row editm-note">העסקה נשמרה בעבר כ"${TX_TYPE_LABELS[tx.type] || tx.type}" עם ${tx.amount > 0 ? 'פלוס' : 'מינוס'}, ולכן נספרה כ${TX_TYPE_LABELS[type]}. אם הסוג נכון, השמירה מתקנת את הסימן.</div>` : ''}
    <div id="editDestRow" class="editm-row2" style="display:${showDest === 'none' ? 'none' : ''}">
      <div class="modal-row"><label class="form-label" for="editTransferDir">כיוון</label><select id="editTransferDir">
        <option value="out" ${tx.amount > 0 ? '' : 'selected'}>יוצא מהחשבון</option>
        <option value="in" ${tx.amount > 0 ? 'selected' : ''}>נכנס לחשבון</option></select></div>
      <div class="modal-row"><label class="form-label" for="editDestAccount">החשבון בצד השני</label><select id="editDestAccount"><option value="">—</option>${destAccOptions}</select></div>
    </div>
    <div class="modal-row"><label class="form-label" for="editVendor">ספק</label><input id="editVendor" value="${escAttr(tx.vendor || '')}"></div>
    <div class="modal-row"><label class="form-label" for="editCategory">קטגוריה</label><select id="editCategory"><option value="">ללא קטגוריה</option>${catOptions}</select>
      <div class="editm-cat-foot">
        <span>${tx.categoryId && tx.categorySource ? `מקור הסיווג: ${escHtml(categorySourceLabel(tx.categorySource) || tx.categorySource)}` : ''}</span>
        <button type="button" class="link-btn" onclick="applyCategoryToAllSimilar()">לכל העסקאות של הספק</button>
      </div>
    </div>
    <div class="modal-row" id="editRefundRow" style="display:${type === 'refund' ? 'block' : 'none'}">
      <label class="form-label">החזר עבור הוצאה</label>
      <div id="editRefundLink">${_refundLinkRowHTML()}</div>
    </div>
    <div class="editm-row2">
      <div class="modal-row"><label class="form-label" for="editDate">תאריך</label><input id="editDate" type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${_isoToDmy(tx.date)}" oninput="_onDateMaskInput(this)"></div>
      <div class="modal-row"><label class="form-label" for="editAccount">חשבון</label><select id="editAccount" onchange="_onEditTypeChange()">${accOptions}</select></div>
    </div>
    ${ccAccs.length === 0 ? '' : `<div class="modal-row" id="editCcLinkRow" style="display:${showCcLink}">
      <label class="form-label" for="editCcLink">תשלום מרוכז לכרטיס</label>
      <select id="editCcLink"><option value="">— לא מקושר —</option><option value="${CC_NO_STATEMENT}" ${noStatementRule(tx) ? 'selected' : ''}>כרטיס שאין לו דוחות</option>${ccOptions}</select>
      ${hint('בפירוט הקטגוריות ובתקציב נספרות הקניות שבכרטיס, ומהתשלום הזה רק מה שהן לא מסבירות. כך אותו כסף לא נספר פעמיים.')}
    </div>`}
    ${_editIsNew ? '' : `<div class="modal-row" id="editShareRow" style="display:${type === 'transfer' ? 'none' : ''}">
      <span class="form-label">כמה מזה שלי</span>
      <div class="editm-cat-foot"><span id="editShareText">${shareSummary(tx)}</span><button type="button" class="link-btn" onclick="openShareForm('${tx.id}')">שינוי</button></div>
    </div>`}
    <div class="modal-row"><label class="form-label" for="editNotes">הערות</label><input id="editNotes" value="${escAttr(tx.notes || '')}"></div>
    <details class="editm-more" ${moreOpen ? 'open' : ''}><summary>עוד אפשרויות</summary>
      <div class="modal-row"><label class="form-label" for="editMonthOverride">שייך לחודש</label><input id="editMonthOverride" type="text" inputmode="numeric" maxlength="7" placeholder="mm/yyyy" value="${formatMonth(tx.monthOverride)}" oninput="_onMonthMaskInput(this)">
        ${hint('ריק = לפי התאריך. למשל משכורת שהוקדמה ל-30 בחודש: כאן קובעים את החודש שאליו היא שייכת. התאריך והיתרה בחשבון לא משתנים.')}
      </div>
      <div class="modal-row">
        <label class="editm-check"><input type="checkbox" id="editOneOff" ${tx.oneOff ? 'checked' : ''}><span>סיווג חד-פעמי, בלי להחיל על עסקאות דומות</span></label>
        ${hint('לתשלומים בביט ובפייבוקס, למשל: הקטגוריה חלה על העסקה הזו בלבד, והזיהוי האוטומטי לא לומד ממנה.')}
      </div>
      ${recurringRow}
    </details>
  `
  document.getElementById('editModal').classList.add('open')
}

// The type a stored row is COUNTED as (core.js goes by the sign).
function _signedType(tx) {
  if (tx.type === 'transfer' || !tx.amount) return tx.type
  if (tx.amount > 0) return tx.type === 'expense' ? 'income' : tx.type
  return 'expense'
}

// The amount as it will be stored: the form takes a plain number, and the type
// gives it its sign. null when there is no number in the field.
function _editFormAmount(type) {
  const typed = parseAmountValue(document.getElementById('editAmount')?.value)
  if (typed === null) return null
  const abs = Math.abs(typed)
  const out = type === 'expense' || (type === 'transfer' && document.getElementById('editTransferDir')?.value !== 'in')
  return out && abs ? -abs : abs
}

// A card's bill is paid from the bank, so only a bank or cash row can be one.
function _showsCcLink(type, accountId) {
  return type === 'expense' && PL_ACCOUNT_TYPES.has(getAccounts().find(a => a.id === accountId)?.type)
}

function _onEditTypeChange() {
  const tp = document.getElementById('editType').value
  document.getElementById('editDestRow').style.display = tp === 'transfer' ? '' : 'none'
  const sh = document.getElementById('editShareRow')
  if (sh) sh.style.display = tp === 'transfer' ? 'none' : ''
  const rr = document.getElementById('editRefundRow')
  if (rr) rr.style.display = tp === 'refund' ? 'block' : 'none'
  const cc = document.getElementById('editCcLinkRow')
  if (cc) cc.style.display = _showsCcLink(tp, document.getElementById('editAccount').value) ? 'block' : 'none'
  // Marking the row as a refund is the moment the suggestion is worth having.
  if (tp === 'refund') _refreshRefundLinkRow()
}

// ===== REFUND → EXPENSE LINK =====
let _editRefundForTxId = null

function _refundLinkRowHTML() {
  if (_editRefundForTxId) {
    const e = getTransactions().find(t => t.id === _editRefundForTxId)
    if (e) {
      const v = (typeof resolveVendor === 'function') ? (resolveVendor(e.vendor, e.amount, getTxAliasDay(e)) || e.vendor) : e.vendor
      return `<div style="display:flex;align-items:center;gap:.5rem;flex-wrap:wrap">
        <span style="background:var(--bg-elevated);padding:.35rem .6rem;border-radius:8px;font-size:.85rem">${uiIcon('undo', 13)} ${escHtml(v)} · ${formatCurrency(e.amount)} · ${formatDate(e.date)}</span>
        <button type="button" class="btn-ghost" style="font-size:.8rem;padding:.3rem .6rem" onclick="openRefundPicker()">שינוי</button>
        <button type="button" class="btn-ghost" style="font-size:.8rem;padding:.3rem .6rem;color:var(--expense)" onclick="unlinkRefund()">ביטול הקישור</button>
      </div>`
    }
  }
  // Nothing linked yet: lead with the most likely expense instead of sending the
  // user into a list to find it. One suggestion, not three — the rest of the
  // ranking lives in the picker, where there is room to compare them.
  const top = _topRefundSuggestion()
  const suggest = top ? `<div style="margin-bottom:.5rem">
      <div style="font-size:.72rem;color:var(--text-muted);margin-bottom:.25rem">ההתאמה הסבירה ביותר</div>
      <div style="display:flex;align-items:center;gap:.5rem;flex-wrap:wrap">
        <span style="background:var(--bg-elevated);padding:.35rem .6rem;border-radius:8px;font-size:.85rem;border:1px solid var(--accent)">${escHtml(resolveVendor(top.tx.vendor, top.tx.amount, getTxAliasDay(top.tx)) || top.tx.vendor || '—')} · ${formatCurrency(top.tx.amount)} · ${formatDate(top.tx.date)}</span>
        <button type="button" class="btn-ghost" style="font-size:.8rem;padding:.3rem .6rem" onclick="selectRefundExpense('${top.tx.id}')">קישור</button>
      </div>
      <div style="font-size:.72rem;color:var(--accent);margin-top:.25rem">${escHtml(top.reasons.join(' · '))}</div>
    </div>` : ''
  return suggest + `<button type="button" class="btn-ghost" style="font-size:.85rem;padding:.45rem .8rem" onclick="openRefundPicker()">${top ? 'הוצאה אחרת' : 'קישור להוצאה'}</button>`
}

function _topRefundSuggestion() {
  if (typeof suggestRefundExpenses !== 'function') return null
  // Only a refund row asks this question, and asking it scans every
  // transaction — so an ordinary expense edit must not pay for it. The form's
  // type wins while the modal is open; before it exists, the stored row does.
  const formType = document.getElementById('editType')?.value
  const storedType = getTransactions().find(t => t.id === _editId)?.type
  if ((formType || storedType) !== 'refund') return null
  const draft = _refundDraftTx()
  if (!draft.amount) return null
  const hits = suggestRefundExpenses(draft, refundCandidateExpenses(getTransactions(), _editId), 1)
  return hits[0] || null
}

function _refreshRefundLinkRow() {
  const el = document.getElementById('editRefundLink')
  if (el) el.innerHTML = _refundLinkRowHTML()
}

function unlinkRefund() { _editRefundForTxId = null; _refreshRefundLinkRow() }

// The refund being edited, read from the FORM and not from storage: the user is
// usually typing the amount and the payee at the moment they ask for a match,
// and a suggestion built from the stale stored row would rank on the wrong
// number. Falls back to the stored row for fields the form doesn't carry.
function _refundDraftTx() {
  const stored = getTransactions().find(t => t.id === _editId) || {}
  const typed = document.getElementById('editAmount') ? _editFormAmount('refund') : null
  const vendor = document.getElementById('editVendor')?.value
  const dateRaw = document.getElementById('editDate')?.value
  return {
    id: _editId,
    amount: typed === null ? (stored.amount || 0) : typed,
    vendor: vendor !== undefined && vendor !== null ? vendor : (stored.vendor || ''),
    date: (dateRaw ? _dmyToIso(dateRaw) : '') || stored.date || '',
    categoryId: document.getElementById('editCategory')?.value || stored.categoryId || '',
  }
}

// Suggestions are computed ONCE per opening, not per keystroke: they answer
// "what is this refund for", which the search box does not change. Filtering
// the recommendation by the same term would collapse it into the list below it.
let _refundSuggestions = []

function openRefundPicker() {
  const catSel = document.getElementById('refundPickCat')
  if (catSel) {
    catSel.innerHTML = '<option value="">כל הקטגוריות</option>' +
      getCategoriesSorted().filter(c => c.type === 'expense').map(c => `<option value="${c.id}">${catIconText(c)} ${escHtml(c.name)}</option>`).join('')
  }
  const s = document.getElementById('refundPickSearch'); if (s) s.value = ''
  const draft = _refundDraftTx()
  _refundSuggestions = (typeof suggestRefundExpenses === 'function')
    ? suggestRefundExpenses(draft, refundCandidateExpenses(getTransactions(), _editId))
    : []
  _renderRefundSuggestions()
  renderRefundPickerList()
  document.getElementById('refundPickerModal').classList.add('open')
}
function closeRefundPicker() { document.getElementById('refundPickerModal').classList.remove('open') }

function _refundRowHTML(t, { suggested = false, reasons = null } = {}) {
  const cat = getCategoryById(t.categoryId)
  const v = resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '—'
  const why = reasons && reasons.length
    ? `<small class="refund-pick-why">${escHtml(reasons.join(' · '))}</small>` : ''
  return `<button type="button" class="refund-pick-row${suggested ? ' refund-pick-suggested' : ''}" onclick="selectRefundExpense('${t.id}')">
      <span class="refund-pick-text"><b>${escHtml(v)}</b><small>${formatDate(t.date)}${cat ? ' · ' + escHtml(cat.name) : ''}</small>${why}</span>
      <span class="amount-exp">${formatCurrency(t.amount)}</span>
    </button>`
}

function _renderRefundSuggestions() {
  const el = document.getElementById('refundPickSuggest')
  if (!el) return
  if (_refundSuggestions.length === 0) { el.innerHTML = ''; return }
  // Only the top row is "the" recommendation — outlining the runners-up the
  // same way would make three answers where the user asked for one.
  const [best, ...rest] = _refundSuggestions
  el.innerHTML = `
    <div style="font-size:.78rem;color:var(--text-muted);margin-bottom:.35rem">ההתאמה הסבירה ביותר</div>
    ${_refundRowHTML(best.tx, { suggested: true, reasons: best.reasons })}
    ${rest.length ? `<div style="font-size:.78rem;color:var(--text-muted);margin:.6rem 0 .35rem">התאמות אפשריות נוספות</div>
    ${rest.map(s => _refundRowHTML(s.tx, { reasons: s.reasons })).join('')}` : ''}
    <div style="height:1px;background:var(--border);margin:.7rem 0 .6rem"></div>
    <div style="font-size:.78rem;color:var(--text-muted);margin-bottom:.35rem">כל ההוצאות</div>`
}

// Search matches on NAME and AMOUNT together: tokens split on whitespace, each
// token must hit somewhere (AND), so "שופרסל 250" narrows by two independent
// facts instead of failing as one literal substring. The amount is offered in
// several shapes because the user reads it formatted and types it plain.
function _refundHaystack(t) {
  const v = resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || ''
  const abs = Math.abs(t.amount || 0)
  const cat = getCategoryById(t.categoryId)
  return [
    v, t.vendor || '', t.description || '', cat ? cat.name : '',
    String(abs), abs.toFixed(2), String(Math.round(abs)), abs.toLocaleString('he-IL'),
    t.date || '', formatDate(t.date) || '',
  ].join(' ').toLowerCase()
}

function renderRefundPickerList() {
  const term = (document.getElementById('refundPickSearch')?.value || '').trim().toLowerCase()
  const tokens = term ? term.split(/\s+/).filter(Boolean) : []
  const catFilter = document.getElementById('refundPickCat')?.value || ''
  const days = parseInt(document.getElementById('refundPickPeriod')?.value || '90', 10)
  const cutoff = days > 0 ? _iso(new Date(Date.now() - days * 86400000)) : ''
  let cands = refundCandidateExpenses(getTransactions(), _editId)
  if (cutoff) cands = cands.filter(t => (t.date || '') >= cutoff)
  if (catFilter) cands = cands.filter(t => t.categoryId === catFilter)
  if (tokens.length) cands = cands.filter(t => {
    const hay = _refundHaystack(t)
    return tokens.every(tok => hay.includes(tok))
  })
  cands.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
  cands = cands.slice(0, 200)

  const el = document.getElementById('refundPickList')
  if (!el) return
  if (cands.length === 0) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:.85rem;text-align:center;padding:1.5rem">לא נמצאו הוצאות מתאימות</p>'
    return
  }
  el.innerHTML = cands.map(t => _refundRowHTML(t)).join('')
}

function selectRefundExpense(txId) {
  _editRefundForTxId = txId
  // Auto-fill the refund's category from the linked expense (manual override
  // still possible — the user can change the category select afterwards).
  const e = getTransactions().find(t => t.id === txId)
  const catSel = document.getElementById('editCategory')
  if (e && e.categoryId && catSel) catSel.value = e.categoryId
  _refreshRefundLinkRow()
  closeRefundPicker()
}
// The aggregate-CC link survives an edit: only an expense can carry it, and
// only the picker changes it. `fallback` keeps the stored link when the form
// didn't render the picker at all (no CC accounts defined).
const CC_NO_STATEMENT = '-'      // in the picker only, never stored as an account
function _editCcLinkValue(newType, fallback) {
  if (newType !== 'expense') return undefined
  const el = document.getElementById('editCcLink')
  if (!el) return fallback || undefined
  return el.value === CC_NO_STATEMENT ? undefined : el.value || undefined
}
function closeEditModal() { document.getElementById('editModal').classList.remove('open'); _editId = null; _editIsNew = false }
function saveEditModal() {
  if (!_editId) return
  const vendorEl = document.getElementById('editVendor')
  const amountEl = document.getElementById('editAmount')
  const dateEl = document.getElementById('editDate')
  const newType = document.getElementById('editType').value
  const newAmount = _editFormAmount(newType)
  const newDate = _dmyToIso(dateEl.value)
  const txs = getTransactions()
  let invalid = false
  if (!vendorEl.value.trim()) { markInvalid(vendorEl, 'צריך שם'); invalid = true }
  // Zero is only let through on a row that already was zero.
  if (newAmount === null || (newAmount === 0 && txs.find(t => t.id === _editId)?.amount !== 0)) { markInvalid(amountEl, 'צריך סכום'); invalid = true }
  if (!newDate) { markInvalid(dateEl, 'אין תאריך כזה'); invalid = true }
  const monthEl = document.getElementById('editMonthOverride')
  if (monthEl?.value.trim() && !_myToIso(monthEl.value)) { markInvalid(monthEl, 'אין חודש כזה'); invalid = true }
  if (invalid) { toast('חסרים פרטים בשדות המסומנים', { type: 'error' }); return }
  const destId = document.getElementById('editDestAccount').value
  const newRecurringFlag = document.getElementById('editRecurringFlag')?.value || ''
  let cardChosen = false, catChosen = false
  if (_editIsNew) {
    const fresh = {
      id: _editId,
      accountId: document.getElementById('editAccount').value,
      date: newDate,
      amount: newAmount,
      vendor: document.getElementById('editVendor').value,
      description: '',
      type: newType,
      categoryId: document.getElementById('editCategory').value,
      notes: document.getElementById('editNotes').value,
      transferAccountId: newType === 'transfer' ? destId : undefined,
      ccPaymentForAccountId: _editCcLinkValue(newType),
      ccNoStatement: (newType === 'expense' && document.getElementById('editCcLink')?.value === CC_NO_STATEMENT) || undefined,
      createdAt: Date.now(),
    }
    if (fresh.categoryId) fresh.categorySource = 'manual'
    if (newRecurringFlag) fresh.recurringFlag = newRecurringFlag
    txs.push(fresh)
  } else {
    const idx = txs.findIndex(t => t.id === _editId)
    if (idx < 0) { closeEditModal(); toast('העסקה הזו כבר נמחקה', { type: 'error' }); return }
    const _prevCatId = txs[idx].categoryId
    txs[idx].accountId  = document.getElementById('editAccount').value
    txs[idx].vendor     = document.getElementById('editVendor').value
    txs[idx].date       = newDate
    txs[idx].amount     = newAmount
    txs[idx].type       = newType
    txs[idx].categoryId = document.getElementById('editCategory').value
    if (txs[idx].categoryId !== _prevCatId) {
      if (txs[idx].categoryId) { txs[idx].categorySource = 'manual'; catChosen = true }
      else delete txs[idx].categorySource
    }
    txs[idx].notes      = document.getElementById('editNotes').value
    if (newRecurringFlag) txs[idx].recurringFlag = newRecurringFlag
    else delete txs[idx].recurringFlag
    // Made into anything else, or given a second account, it is no longer one.
    if (newType !== 'transfer' || destId) delete txs[idx].balanceAdjustment
    if (newType === 'transfer') {
      delete txs[idx].share
      txs[idx].transferAccountId = destId || undefined
      // ccPaymentForAccountId follows the destination: set when it's a CC,
      // cleared otherwise (including when no destination was chosen).
      if (destId && getAccounts().find(a => a.id === destId)?.type === 'credit_card') {
        txs[idx].ccPaymentForAccountId = destId
      } else {
        txs[idx].ccPaymentForAccountId = undefined
      }
    } else {
      txs[idx].transferAccountId = undefined
      // NOT cleared blindly any more. The CC lump is an expense by design, so
      // the old unconditional reset here unlinked the row on any unrelated
      // edit (a category change, a renamed payee) and the aggregate charge
      // reappeared in the tx list. The picker owns the field for expenses.
      const _ccPrev = txs[idx].ccPaymentForAccountId
      const _ccNext = _editCcLinkValue(newType, _ccPrev)
      // An explicit change through the picker is the user's decision: mark it
      // so the auto-linker never silently overwrites it later.
      if (_ccNext !== _ccPrev && document.getElementById('editCcLink')) { txs[idx].ccLinkManual = true; cardChosen = !!_ccNext }
      const picked = document.getElementById('editCcLink')?.value === CC_NO_STATEMENT
      if (newType === 'expense' && picked !== !!noStatementRule(txs[idx])) txs[idx].ccNoStatement = picked || undefined
      txs[idx].ccPaymentForAccountId = _ccNext
    }
  }
  // Auto-propagate: if a category was set on a non-transfer transaction, apply
  // it to all uncategorized transactions with the same normalized vendor (past
  // and future). User categorizes once — system learns. The "one-off" flag
  // (e.g. Bit/PayBox, where each payment is unrelated) opts out: no propagation
  // and autocat won't learn from it.
  const oneOff = !!document.getElementById('editOneOff')?.checked
  const editedIdx = txs.findIndex(t => t.id === _editId)
  const edited = editedIdx >= 0 ? txs[editedIdx] : null
  if (edited) { if (oneOff) edited.oneOff = true; else delete edited.oneOff }
  if (edited) {
    const mo = _myToIso(monthEl?.value)
    if (mo) edited.monthOverride = mo
    else delete edited.monthOverride
  }
  if (edited) {
    if (edited.type === 'refund' && _editRefundForTxId) edited.refundForTxId = _editRefundForTxId
    else delete edited.refundForTxId
  }
  let saved = false
  const isNew = _editIsNew
  const undoSave = undoable(['finTransactions'], () => { saved = DB.set('finTransactions', txs) })
  if (!saved) return

  // A separate step, so taking it back leaves the edit itself in place.
  let propagated = 0
  const undo = undoable(['finTransactions'], () => {
    if (!edited || oneOff || !edited.categoryId || edited.type === 'transfer' || !edited.vendor) return
    propagated = propagateCategoryToSimilar(txs, edited.vendor, edited.categoryId, edited.id)
    if (propagated) DB.set('finTransactions', txs)
  })
  const editedId = edited?.id
  closeEditModal()
  UK_rerenderActiveScreen()
  if (propagated > 0) showPropagateToast(propagated, undo)
  else toast(isNew ? 'העסקה נוספה' : 'העסקה נשמרה', { type: 'success', action: { label: 'בטל', onClick: undoSave } })
  if (cardChosen) offerRule(editedId, 'card')
  else if (catChosen && !propagated && !oneOff) offerRule(editedId, 'category')
}

function propagateCategoryToSimilar(txs, vendor, categoryId, skipId) {
  if (typeof normalizeVendorForAutocat !== 'function' || isNamelessPayment(vendor)) return 0
  const target = normalizeVendorForAutocat(vendor)
  if (!target) return 0
  let count = 0
  for (const t of txs) {
    if (t.id === skipId) continue
    if (t.categoryId) continue
    if (t.type === 'transfer') continue
    if (!t.vendor) continue
    if (normalizeVendorForAutocat(t.vendor) !== target) continue
    t.categoryId = categoryId
    t.categorySource = 'propagated'
    count++
  }
  return count
}

// Manual "apply to all" from edit modal: OVERRIDES existing categorizations
// on every transaction whose normalized vendor matches the one currently
// being edited. Confirms with the user first. Writes the current categoryId
// selected in the modal — even before saving — so user can preview.
async function applyCategoryToAllSimilar() {
  if (!_editId) return
  const vendor = document.getElementById('editVendor').value
  const catId  = document.getElementById('editCategory').value
  if (!vendor.trim()) { toast('צריך קודם שם ספק', { type: 'error' }); return }
  if (!catId)         { toast('צריך קודם לבחור קטגוריה', { type: 'error' }); return }
  if (typeof normalizeVendorForAutocat !== 'function') return
  const target = normalizeVendorForAutocat(vendor)
  if (!target) { toast('שם הספק לא תקין', { type: 'error' }); return }

  const txs = getTransactions()
  const matches = txs.filter(t =>
    t.vendor && t.type !== 'transfer' && normalizeVendorForAutocat(t.vendor) === target
  )
  if (matches.length === 0) { toast('אין עוד עסקאות מהספק הזה', { type: 'error' }); return }
  const cat = getCategoryById(catId)
  if (!await confirmDialog(`להעביר ל"${cat ? cat.name : catId}" את ${countOf(matches.length, 'העסקה היחידה', 'העסקאות')} של הספק, גם את אלה שכבר יש להן קטגוריה אחרת?`, { confirmText: 'העברה' })) return

  let changed = 0
  const undo = undoable(['finTransactions'], () => {
    matches.forEach(t => {
      if (t.categoryId !== catId) changed++
      t.categoryId = catId
      t.categorySource = 'manual'     // chosen for all of them, so all of them teach
    })
    DB.set('finTransactions', txs)
  })
  showPropagateToast(changed, undo)
}

function showPropagateToast(n, undo) {
  if (!n) { toast('לכל העסקאות של הספק כבר יש הקטגוריה הזו', { type: 'success' }); return }
  toast(countOf(n, 'עוד עסקה אחת של הספק קיבלה את הקטגוריה', 'עסקאות נוספות של הספק קיבלו את הקטגוריה'), { type: 'success', action: { label: 'בטל', onClick: undo } })
}

function addManualTransaction() {
  _editIsNew = true
  openEditModal(null)
  // On a phone this would cover half of the form with the keyboard.
  if (!document.documentElement.classList.contains('m-ui')) document.getElementById('editVendor').focus()
}
async function deleteFromModal() {
  if (_editId && await _deleteTxById(_editId)) closeEditModal()
}

// ===== MIGRATIONS =====
const CC_KEYWORDS = ['ויזה','visa','מסטרקארד','מסטרקרד','מאסטרקארד','מאסטרקרד','מסטר קארד','mastercard','ישראכרט','isracard','כאל','cal','כ.א.ל','כרטיסי אשראי לישראל','אמריקן אקספרס','american express','amex','דיינרס','diners','לאומי קארד','לאומי ויזה','מקס','max','כרטיס אשראי','credit card','חיוב כרטיס']

function migrateCreditCardTransfers() {
  if (localStorage.getItem('migration_cc_transfers')) return
  const ccAccIds = new Set(getAccounts().filter(a => a.type === 'credit_card').map(a => a.id))
  const txs = getTransactions()
  let changed = 0
  txs.forEach(t => {
    if (t.type !== 'expense' || t.amount > 0) return
    // Never auto-convert transactions that live inside a credit card account
    if (ccAccIds.has(t.accountId)) return
    const text = ((t.vendor || '') + ' ' + (t.description || '')).toLowerCase()
    if (CC_KEYWORDS.some(kw => ccBrandInText(text, kw))) {
      t.type = 'transfer'
      changed++
    }
  })
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_cc_transfers', '1')
}

function migrateTransferLinking_v2() {
  if (localStorage.getItem('migration_transfer_v2')) return
  // Link transfers to matching pattern-bearing accounts (CC / savings / investment).
  autoLinkTransfersByPattern()
  // Also fix CC-statement purchases that were mistakenly marked as transfer.
  fixCcStatementTypes()
  localStorage.setItem('migration_transfer_v2', '1')
}

// v1.8.1 migration — re-counts ALL auto-linked bank outflows in P&L.
// Before 1.8.1, `autoLinkTransfersByPattern` flipped bank→CC payments and
// bank→savings/investment deposits to type='transfer', silently removing them
// from income/expense totals. This reverts any lingering transfer rows on
// liquid accounts back to expense/income while PRESERVING the link fields
// (so balance mirrors and pie-exclusion continue to work).
function migrateRelinkAutoTransfers_v3() {
  if (localStorage.getItem('migration_relink_auto_transfers_v3') === '1') return
  const txs = getTransactions()
  const accs = getAccounts()
  const liquidIds = new Set(accs.filter(a => a.type === 'checking' || a.type === 'cash').map(a => a.id))
  let changed = 0
  txs.forEach(t => {
    if (t.type !== 'transfer') return
    if (!liquidIds.has(t.accountId)) return
    if (!t.ccPaymentForAccountId && !t.transferAccountId) return
    // Revert type so the row counts in P&L; keep link fields intact.
    t.type = t.amount > 0 ? 'income' : 'expense'
    // For savings/investment links that had no category, assign cat_invest_out
    if (t.transferAccountId && !t.ccPaymentForAccountId && !t.categoryId) {
      const dest = accs.find(a => a.id === t.transferAccountId)
      if (dest && (dest.type === 'savings' || dest.type === 'investment')) {
        t.categoryId = 'cat_invest_out'
      }
    }
    changed++
  })
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_relink_auto_transfers_v3', '1')
  if (changed > 0) console.log(`Migration v3: reverted ${changed} auto-linked transfers to P&L-counted expenses`)
}

// Reverts auto-linked CC transfers on bank accounts back to expense/income.
// Before 1.7.2, imported bank transactions matching a CC pattern were marked as
// type='transfer' with ccPaymentForAccountId. That choice excluded them from
// P&L — but the user wants the bank line to be the authoritative expense.
// This migration restores those to real expenses/incomes.
function migrateRevertAutoCc_v1() {
  if (localStorage.getItem('migration_revert_auto_cc_v1') === '1') return
  const txs = getTransactions()
  const accs = getAccounts()
  const plIds = new Set(accs.filter(a => a.type === 'checking' || a.type === 'cash').map(a => a.id))
  let changed = 0
  txs.forEach(t => {
    if (t.type !== 'transfer') return
    if (!plIds.has(t.accountId)) return
    if (!t.ccPaymentForAccountId) return  // only auto-linked rows had this flag
    t.type = t.amount > 0 ? 'income' : 'expense'
    delete t.transferAccountId
    delete t.ccPaymentForAccountId
    changed++
  })
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_revert_auto_cc_v1', '1')
  if (changed > 0) console.log(`Migration: reverted ${changed} auto-linked CC transfers to P&L expenses/income`)
}

// One-time rescue migration: before v1.9.0, migrateCreditCardTransfers()
// flipped bank rows matching CC keywords to type='transfer' WITHOUT
// setting ccPaymentForAccountId/transferAccountId. The three follow-up
// revert migrations all guard on those link fields, so these "orphaned
// transfers" slipped through every cleanup and vanished from P&L.
// This restores them to real income/expense (link fields remain absent,
// which is correct — they were never linked to anything).
function migrateOrphanedTransfers_v4() {
  if (localStorage.getItem('migration_orphaned_v4') === '1') return
  const txs = getTransactions()
  const accs = getAccounts()
  const liquidIds = new Set(
    accs.filter(a => a.type === 'checking' || a.type === 'cash').map(a => a.id)
  )
  let changed = 0
  txs.forEach(t => {
    if (t.type !== 'transfer') return
    if (!liquidIds.has(t.accountId)) return
    if (t.ccPaymentForAccountId || t.transferAccountId) return
    t.type = t.amount > 0 ? 'income' : 'expense'
    changed++
  })
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_orphaned_v4', '1')
  if (changed > 0) console.log(`Migration v4: restored ${changed} orphaned transfers to P&L`)
}

// One-shot enrichment of existing rows. The detectors in detect.js are pure
// — running them after the fact catches installments, standing orders and
// bit/paybox payees the user already imported before v1.21.42. Vendor rewrites
// only happen when the recipient can be extracted from the description, so
// untouched rows stay as-is. Auto-notes are only prepended when notes is
// empty, to avoid trampling on user-written notes.
function migrateDetectFields_v1() {
  if (localStorage.getItem('migration_detect_fields_v1') === '1') return
  if (typeof enrichDetectedFields !== 'function') return
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    const enriched = enrichDetectedFields(t)
    let touched = false
    if (enriched.installmentCurrent && enriched.installmentTotal &&
        (t.installmentCurrent !== enriched.installmentCurrent || t.installmentTotal !== enriched.installmentTotal)) {
      t.installmentCurrent = enriched.installmentCurrent
      t.installmentTotal   = enriched.installmentTotal
      touched = true
    }
    if (enriched.standingOrder && !t.standingOrder) {
      t.standingOrder = true
      touched = true
    }
    // Only rewrite the vendor on migration when the existing one is still the
    // bare provider name. If the user already typed a custom vendor we leave
    // it alone — they may have set a name we shouldn't override.
    if (enriched.detectedProvider && enriched.vendor !== t.vendor) {
      const cur = String(t.vendor || '').trim().toLowerCase()
      const looksBare = cur === 'bit' || cur === 'paybox' || cur === 'ביט' || cur === 'פייבוקס' || cur === 'פיי בוקס'
      if (looksBare) {
        t.vendor = enriched.vendor
        t.detectedProvider = enriched.detectedProvider
        t.detectedRecipient = enriched.detectedRecipient
        touched = true
      }
    }
    if (t.installmentCurrent && t.installmentTotal && !t.installmentFinalMonth) {
      const em = (typeof getTxEffectiveMonth === 'function') ? getTxEffectiveMonth(t) : ''
      const fm = (typeof computeInstallmentFinalMonth === 'function')
        ? computeInstallmentFinalMonth(em, t.installmentCurrent, t.installmentTotal) : ''
      if (fm) { t.installmentFinalMonth = fm; touched = true }
    }
    if (touched && (!t.notes || t.notes.trim() === '') && typeof buildAutoNotes === 'function') {
      const n = buildAutoNotes(t)
      if (n) t.notes = n
    }
    if (touched) changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_detect_fields_v1', '1')
  if (changed > 0) console.log(`Migration v1: enriched ${changed} transactions with installments / standing-order / bit-paybox detection`)
}

// Backfill the Bit/Paybox recipient note ("נמען: <name>") onto rows that were
// imported before recipient-notes existed. migrateDetectFields_v1 already
// rewrote their vendor to "ביט <name>" but never wrote the note, and a
// re-import would just be flagged as a duplicate — so existing rows would
// otherwise never get the note. rebuildAutoNotes preserves user-written notes
// and is idempotent (the "נמען:" segment is recognised as an auto-note).
function migrateRecipientNotes_v1() {
  if (localStorage.getItem('migration_recipient_notes_v1') === '1') return
  if (typeof enrichDetectedFields !== 'function' || typeof rebuildAutoNotes !== 'function') return
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    const enriched = enrichDetectedFields(t)
    if (!enriched.detectedRecipient) continue
    const newNotes = rebuildAutoNotes(t.notes, {
      installmentCurrent:    t.installmentCurrent,
      installmentTotal:      t.installmentTotal,
      installmentFinalMonth: t.installmentFinalMonth,
      originalDate:          t.originalTransactionDate,
      standingOrder:         t.standingOrder,
      detectedRecipient:     enriched.detectedRecipient,
    })
    if (newNotes !== (t.notes || '')) {
      t.notes = newNotes
      t.detectedProvider  = enriched.detectedProvider
      t.detectedRecipient = enriched.detectedRecipient
      changed++
    }
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_recipient_notes_v1', '1')
  if (changed > 0) console.log(`Migration recipient-notes v1: added recipient note to ${changed} bit/paybox transactions`)
}

// Historical CC bills sometimes printed the installment's ORIGINAL purchase
// date instead of the per-cycle charge date — so installment 7/12 of a Nov
// 2025 purchase ended up stored as date=2025-11-30, chargeDate=2026-06-10,
// which got effectiveMonth right but displayed the wrong date everywhere
// else. This migration walks installment tx whose chargeDate (not date) is
// driving the effective month and remaps date into the bill cycle, while
// preserving the original day-of-month and stashing the historical date in
// notes + originalTransactionDate.
function migrateInstallmentDates_v1() {
  if (localStorage.getItem('migration_installment_dates_v1') === '1') return
  if (typeof remapInstallmentDateToBillCycle !== 'function') return
  if (typeof getTxEffectiveMonth !== 'function') return
  const txs = getTransactions()
  const accs = getAccounts()
  const accById = Object.fromEntries(accs.map(a => [a.id, a]))
  let changed = 0
  for (const t of txs) {
    if (!t.installmentCurrent || !t.installmentTotal) continue
    if (!t.chargeDate) continue
    if (t.originalTransactionDate) continue
    const acc = accById[t.accountId]
    if (!acc || acc.type !== 'credit_card') continue
    // Only act when chargeDate is the thing routing this tx — i.e., the
    // date alone would land it in a different month.
    const dateOnly = getTxEffectiveMonth({ date: t.date, accountId: t.accountId })
    const effective = getTxEffectiveMonth(t)
    if (!dateOnly || !effective || dateOnly === effective) continue
    const billingMonth = effective
    const billingDay = acc.billingDay || 10
    const newDate = remapInstallmentDateToBillCycle(t.date, billingMonth, billingDay)
    if (!newDate || newDate === t.date) continue
    t.originalTransactionDate = t.date
    t.date = newDate
    delete t.chargeDate
    if (typeof buildAutoNotes === 'function') {
      const clause = (() => {
        const m = String(t.originalTransactionDate).match(/^(\d{4})-(\d{2})-(\d{2})$/)
        return m ? `תאריך עסקה מקורי: ${m[3]}/${m[2]}/${m[1]}` : ''
      })()
      if (clause && !(t.notes || '').includes(clause)) {
        t.notes = (t.notes && t.notes.trim()) ? `${t.notes} · ${clause}` : clause
      }
    }
    changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_installment_dates_v1', '1')
  if (changed > 0) console.log(`Migration v1: remapped ${changed} installment txs into their bill cycles`)
}

// Second-pass repair for installment txs after v1.21.43 shipped: the v1
// migration above only remapped txs that had a chargeDate AND whose chargeDate
// drove the effective month different from the date alone. Installments that
// were imported before the inferredChargeDate logic existed still had
// chargeDate=null and date=<original purchase>, so v1 silently skipped them.
// v1 also computed installmentFinalMonth as `effectiveMonth + (total-current)`,
// which was wrong whenever effectiveMonth came from the original purchase date.
//
// v2 rewrites BOTH the per-tx date AND installmentFinalMonth using the
// purchaseDate-driven formula (`first cycle = purchaseMonth + 1`,
// `final = purchaseMonth + total`). Notes are rebuilt segment-by-segment so
// user-added text in notes is preserved.
function migrateInstallmentDates_v2() {
  if (localStorage.getItem('migration_installment_dates_v2') === '1') return
  if (typeof installmentBillCycleMonth !== 'function') return
  if (typeof remapInstallmentDateToBillCycle !== 'function') return
  if (typeof computeInstallmentFinalMonth !== 'function') return
  if (typeof rebuildAutoNotes !== 'function') return
  const txs = getTransactions()
  const accs = getAccounts()
  const accById = Object.fromEntries(accs.map(a => [a.id, a]))
  let changed = 0
  for (const t of txs) {
    if (!t.installmentCurrent || !t.installmentTotal) continue
    const purchaseDate = t.originalTransactionDate || t.date
    if (!purchaseDate) continue
    const cycleMonth = installmentBillCycleMonth(purchaseDate, t.installmentCurrent)
    if (!cycleMonth) continue
    const acc = accById[t.accountId]
    const billingDay = (acc && acc.billingDay) || 10
    const expDate = remapInstallmentDateToBillCycle(purchaseDate, cycleMonth, billingDay)
    const expFinal = computeInstallmentFinalMonth(purchaseDate, t.installmentTotal)
    let touched = false
    if (expFinal && t.installmentFinalMonth !== expFinal) {
      t.installmentFinalMonth = expFinal
      touched = true
    }
    if (expDate && t.date !== expDate) {
      if (!t.originalTransactionDate) t.originalTransactionDate = purchaseDate
      t.date = expDate
      // The new date encodes the right cycle (with billingDay rollover) so
      // a stale chargeDate would only confuse things — drop it.
      delete t.chargeDate
      touched = true
    }
    if (touched) {
      t.notes = rebuildAutoNotes(t.notes, {
        installmentCurrent: t.installmentCurrent,
        installmentTotal: t.installmentTotal,
        installmentFinalMonth: t.installmentFinalMonth,
        originalDate: t.originalTransactionDate,
        standingOrder: t.standingOrder,
      })
      changed++
    }
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_installment_dates_v2', '1')
  if (changed > 0) console.log(`Migration v2: recomputed ${changed} installment txs (date + finalMonth + notes)`)
}

// Recompute installmentFinalMonth for existing rows using the charge-month
// formula (chargeMonth(current) + (total-current)) instead of the older
// purchaseMonth+total approach. The two agree when the "first installment =
// purchase month + 1" convention holds, but the charge-based one is correct
// even when the issuer charges the first installment in the purchase month, and
// it doesn't depend on a reconstructed purchase date. Notes are rebuilt so the
// "חודש חיוב אחרון" segment reflects the corrected month; user text is kept.
function migrateInstallmentFinalMonth_v3() {
  if (localStorage.getItem('migration_installment_final_month_v3') === '1') return
  if (typeof getTxEffectiveMonth !== 'function') return
  if (typeof installmentFinalMonthFromCharge !== 'function') return
  if (typeof rebuildAutoNotes !== 'function') return
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    if (!t.installmentCurrent || !t.installmentTotal) continue
    const chargeMonth = getTxEffectiveMonth(t)
    const expFinal = installmentFinalMonthFromCharge(chargeMonth, t.installmentCurrent, t.installmentTotal)
    if (!expFinal || expFinal === t.installmentFinalMonth) continue
    t.installmentFinalMonth = expFinal
    t.notes = rebuildAutoNotes(t.notes, {
      installmentCurrent: t.installmentCurrent,
      installmentTotal: t.installmentTotal,
      installmentFinalMonth: t.installmentFinalMonth,
      originalDate: t.originalTransactionDate,
      standingOrder: t.standingOrder,
      detectedRecipient: t.detectedRecipient,
    })
    changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_installment_final_month_v3', '1')
  if (changed > 0) console.log(`Migration v3: recomputed installmentFinalMonth (charge-based) for ${changed} txs`)
}

// One-shot migration: the v1.21 release moved the recurring narrowing config
// off its own localStorage key (finRecurringGroupCriteria, briefly used in
// 1.21.0) and into the existing vendor-alias schema, so the criteria editor
// in the recurring drill and the alias card in settings now share storage.
// This converts any criteria the user managed to set during 1.21.0 into a
// matching alias (creating one if needed), then drops the old key.
function migrateRecurringCriteriaToAliases_v1() {
  if (localStorage.getItem('migration_recurring_criteria_to_aliases_v1') === '1') return
  const old = DB.getObj('finRecurringGroupCriteria', {})
  const keys = Object.keys(old || {})
  if (keys.length === 0) {
    localStorage.setItem('migration_recurring_criteria_to_aliases_v1', '1')
    return
  }
  let migrated = 0
  for (const vendorKey of keys) {
    const c = old[vendorKey] || {}
    const txs = getTransactions().filter(t => _txVendorKey(t) === vendorKey)
    const counts = new Map()
    let label = vendorKey
    for (const t of txs) {
      const raw = String(t.vendor || '').trim().toLowerCase()
      if (raw) counts.set(raw, (counts.get(raw) || 0) + 1)
      const resolved = (typeof resolveVendor === 'function')
        ? resolveVendor(t.vendor, t.amount)
        : t.vendor
      if (resolved) label = resolved
    }
    const seedPattern = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || vendorKey
    const existing = (typeof findAliasForDrillKey === 'function')
      ? findAliasForDrillKey(vendorKey)
      : null
    if (existing) {
      updateVendorAlias(existing.id, existing.patterns, existing.displayName,
        c.amountMin, c.amountMax, null, null)
    } else {
      addVendorAlias([seedPattern], label, c.amountMin, c.amountMax, null, null)
    }
    migrated++
  }
  localStorage.removeItem('finRecurringGroupCriteria')
  localStorage.setItem('migration_recurring_criteria_to_aliases_v1', '1')
  if (migrated > 0) console.log(`Migration v1: moved ${migrated} recurring criteria into aliases`)
}

// One-shot per-boot maintenance: drop state keyed to entities that no longer
// exist, so localStorage doesn't accumulate dead entries forever.
//  - dismissed anomalies anchored to a deleted transaction
//  - recurring hidden/override/outlier entries for unmerged (deleted) groups
function cleanupOrphanedStateKeys() {
  try {
    const txIds = new Set(getTransactions().map(t => t.id))
    const TX_RULES = new Set(['dup', 'price-rise', 'dup-month', 'dup-near', 'large-expense', 'recurring-spike',
      'price-creep', 'vendor-spike', 'dormant', 'new-vendor'])
    const dismissed = DB.get('finDismissedAnomalies', [])
    const keptDismissed = dismissed.filter(k => {
      const i = String(k).indexOf(':')
      if (i < 0) return true
      const rule = k.slice(0, i), rest = k.slice(i + 1)
      return TX_RULES.has(rule) ? txIds.has(rest) : true
    })
    if (keptDismissed.length !== dismissed.length) DB.set('finDismissedAnomalies', keptDismissed)

    const groupIds = new Set(DB.get('finManualRecurringGroups', []).map(g => g.id))
    const liveGroupKey = k => !String(k).startsWith('mgroup:') || groupIds.has(String(k).slice(7))
    const hidden = DB.get('finRecurringHidden', [])
    const keptHidden = hidden.filter(liveGroupKey)
    if (keptHidden.length !== hidden.length) DB.set('finRecurringHidden', keptHidden)
    for (const key of ['finRecurringAmountOverride', 'finRecurringCadenceOverride', 'finRecurringApproved']) {
      const ov = DB.get(key, {})
      const dead = Object.keys(ov).filter(k => !liveGroupKey(k))
      if (dead.length) { dead.forEach(k => delete ov[k]); DB.set(key, ov) }
    }
    const ign = DB.get('finRecurringIgnoreOutliers', [])
    const keptIgn = ign.filter(liveGroupKey)
    if (keptIgn.length !== ign.length) DB.set('finRecurringIgnoreOutliers', keptIgn)
  } catch (e) { console.error('orphan cleanup failed:', e) }
}

// Converge the store on one date model, ahead of the rebuilt import pipeline.
//
// Two facts had been fighting over the single `date` field: when the purchase
// happened, and which bill it lands on. migrateInstallmentDates_v2 resolved
// that fight by overwriting `date` with the cycle date — which silently
// invalidated every stored sourceHash (they were never recomputed) and made the
// same source row parse to different values depending on what else was in the
// file. From here on the two facts live in two fields:
//
//   date          — always the purchase date
//   billingMonth  — the cycle, explicit, 'YYYY-MM'
//
// Order matters: the cycle is read off the CURRENT (possibly overwritten) date
// before the purchase date is restored, so no information is lost either way.
// A snapshot is written first because this rewrites rows in place.
function migrateBillingMonth_v1() {
  if (localStorage.getItem('migration_billing_month_v1') === '1') return
  if (typeof getTxEffectiveMonth !== 'function') return
  const txs = getTransactions()
  const ccIds = new Set(getAccounts().filter(a => a.type === 'credit_card').map(a => a.id))

  const planned = []
  for (const t of txs) {
    if (!t.date || !ccIds.has(t.accountId)) continue
    const cycle = getTxEffectiveMonth(t)
    if (!/^\d{4}-\d{2}$/.test(cycle || '')) continue
    const restore = t.originalTransactionDate
      && /^\d{4}-\d{2}-\d{2}$/.test(t.originalTransactionDate)
      && t.originalTransactionDate !== t.date
      ? t.originalTransactionDate : null
    if (t.billingMonth === cycle && !restore) continue
    planned.push({ t, cycle, restore })
  }
  if (!planned.length) { localStorage.setItem('migration_billing_month_v1', '1'); return }

  const finish = () => {
    for (const p of planned) {
      p.t.billingMonth = p.cycle
      if (p.restore) {
        p.t.date = p.restore
        // The cycle now lives in billingMonth, so a stale chargeDate would only
        // be a third opinion on the same question.
        delete p.t.chargeDate
      }
    }
    DB.set('finTransactions', txs)
    localStorage.setItem('migration_billing_month_v1', '1')
    console.log(`Migration billing_month_v1: ${planned.length} transactions converged`)
  }

  if (typeof writeLocalSnapshot === 'function') {
    Promise.resolve(writeLocalSnapshot('pre-billing-month-migration'))
      .catch(e => console.warn('snapshot before migration failed:', e?.message))
      .then(finish)
  } else {
    finish()
  }
}

// Repair cycles that were read as a charge date's calendar month.
//
// migrateBillingMonth_v1 derived each cycle through getTxEffectiveMonth, which
// took the calendar month of an explicit chargeDate. That is right for a bill's
// own charge date and wrong for any charge dated before the billing day — an
// instalment charged on the purchase's day-of-month, say 30/07 on a card billing
// on the 10th, belongs to the August cycle but was filed under July.
//
// Only rows still carrying that exact signature are touched: a stored cycle
// equal to the charge date's calendar month, where the containing cycle says
// otherwise. A month the user set by hand doesn't match that shape and is left
// alone.
function migrateBillingMonthCycle_v2() {
  if (localStorage.getItem('migration_billing_month_cycle_v2') === '1') return
  if (typeof billingMonthForChargeDate !== 'function') return
  const txs = getTransactions()
  const ccById = new Map(getAccounts().filter(a => a.type === 'credit_card').map(a => [a.id, a]))
  let changed = 0
  for (const t of txs) {
    const acc = ccById.get(t.accountId)
    if (!acc || !t.chargeDate) continue
    const correct = billingMonthForChargeDate(t.chargeDate, acc.billingDay)
    if (!correct || correct === t.billingMonth) continue
    if (t.billingMonth !== String(t.chargeDate).slice(0, 7)) continue  // not ours to fix
    t.billingMonth = correct
    changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_billing_month_cycle_v2', '1')
  if (changed > 0) console.log(`Migration billing_month_cycle_v2: ${changed} cycles corrected`)
}

// Heals the rows this bug already left behind. Until now `autoLinkTransfersByPattern`
// ran only inside `migrateTransferLinking_v2`, whose flag is set on first boot —
// so every statement imported afterwards arrived unlinked and its card's
// aggregate charge stayed in the tx list. This re-runs the linker once, with the
// widened resolution ladder (patterns → learned identifiers → the card's own
// name), so existing months are fixed without a re-import. New imports link
// themselves (import.js), so this is genuinely one-off.
//
// Rows the user linked or unlinked by hand carry `ccLinkManual` and are skipped
// by the linker — an explicit decision is never overwritten.
function migrateRelinkCcLumps_v1() {
  if (localStorage.getItem('migration_relink_cc_lumps_v1') === '1') return
  if (typeof autoLinkTransfersByPattern !== 'function') return
  if (typeof invalidateCcLumpDetectCache === 'function') invalidateCcLumpDetectCache()
  const n = autoLinkTransfersByPattern()
  localStorage.setItem('migration_relink_cc_lumps_v1', '1')
  if (n > 0) console.log(`Migration relink_cc_lumps_v1: ${n} rows linked to their destination account`)
}

// Undoes the links the substring matching wrote: "מיכאל" contains כאל, so a
// transfer to him was stored as a payment to that card, and stayed out of the
// list and the totals. Only links with exactly that signature are removed — the
// brand is in the text but not as a word, and nothing else ties the row to the
// card. A link the user set by hand is never touched.
function migrateFalseCardLinks_v1() {
  if (localStorage.getItem('migration_false_card_links_v1') === '1') return
  invalidateCcLumpDetectCache()
  const det = _getCcLumpDetect()
  const byId = new Map(det.ccAccPatterns.map(a => [a.id, a]))
  const names = new Map(getAccounts().map(a => [a.id, ((a.name || '') + ' ' + (a.institution || '')).toLowerCase()]))
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    const card = byId.get(t.ccPaymentForAccountId)
    if (!card || t.ccLinkManual || t.type === 'transfer') continue
    const text = ((t.vendor || '') + ' ' + (t.description || '')).toLowerCase()
    if (ccResolveCardFromText(text, det) !== null) continue
    if (!det.keywords.some(k => text.includes(k) && names.get(card.id).includes(k))) continue
    delete t.ccPaymentForAccountId
    changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_false_card_links_v1', '1')
}

// Two transactions with one id: the first keeps it, the others get their own.
function migrateDuplicateIds_v1() {
  if (localStorage.getItem('migration_duplicate_ids_v1') === '1') return
  const txs = getTransactions()
  const seen = new Set()
  let changed = 0
  for (const t of txs) {
    if (!t.id || seen.has(t.id)) { t.id = genId(); changed++ }
    seen.add(t.id)
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_duplicate_ids_v1', '1')
}

// Adjustments used to be posted as income or expense, and their notes held the
// HTML of the amount. One the user filed under a category by hand stays counted.
function migrateBalanceAdjustments_v1() {
  if (localStorage.getItem('migration_balance_adjustments_v1') === '1') return
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    if (!t.balanceAdjustment) continue
    if (t.notes) t.notes = t.notes.replace(/<[^>]*>/g, '')
    if (!t.categoryId || !['manual', 'propagated'].includes(t.categorySource)) {
      t.type = 'transfer'
      t.categoryId = ''
      delete t.categorySource
    }
    changed++
  }
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_balance_adjustments_v1', '1')
}

// Rows saved before importedTxType existed. Credits on a card were income, so no
// screen showed them; a card payment the AI read was a transfer, and left the
// expenses. A transfer in a file the AI did not read is the user's own choice.
function migrateCardRowTypes_v1() {
  if (localStorage.getItem('migration_card_row_types_v1') === '1') return
  invalidateCcLumpDetectCache()
  const accounts = new Map(getAccounts().map(a => [a.id, a])), incomeCats = new Set(getCategories().filter(c => c.type === 'income').map(c => c.id))
  const byAi = new Set(DB.get('finSourceDocs', []).filter(d => d.parser === 'ai').map(d => d.id))
  const txs = getTransactions()
  let changed = 0
  for (const t of txs) {
    const account = accounts.get(t.accountId)
    if (!account || t.balanceAdjustment) continue
    const credit = account.type === 'credit_card' && t.amount > 0 && t.type === 'income'
    const payment = account.type !== 'credit_card' && t.type === 'transfer' && t.amount < 0 && !t.transferAccountId && !t.ccPaymentForAccountId
      && (byAi.has(t.srcDoc) || /\.pdf$/i.test(t.sourceFile || ''))
    const type = credit || payment ? importedTxType(t, account) : t.type
    if (type === t.type) continue
    t.type = type
    if (type === 'refund' && incomeCats.has(t.categoryId) && t.categorySource !== 'manual') { t.categoryId = ''; delete t.categorySource }
    changed++
  }
  if (changed > 0) {
    DB.set('finTransactions', txs)
    autoLinkTransfersByPattern()
  }
  localStorage.setItem('migration_card_row_types_v1', '1')
}

// The models Google retired leave a saved list, and the current ones join its end.
function migrateGeminiModels_v1() {
  if (localStorage.getItem('migration_gemini_models_v1') === '1') return
  if (localStorage.getItem('geminiModels')) {
    const own = getGeminiModels().filter(m => !['gemini-2.5-flash', 'gemini-2.5-flash-lite'].includes(m))
    setGeminiModels([...new Set([...own, ...DEFAULT_GEMINI_MODELS])])
  }
  localStorage.setItem('migration_gemini_models_v1', '1')
}

// Gemini Helium joined and 3.6 left. A list that only repeats an old default follows
// the current one from now on; names the user typed stay first.
function migrateGeminiModels_v2() {
  if (localStorage.getItem('migration_gemini_models_v2') === '1') return
  if (localStorage.getItem('geminiModels')) {
    const known = new Set(['gemini-3.6-flash', 'gemini-3.7-flash', ...DEFAULT_GEMINI_MODELS]), own = getGeminiModels().filter(m => !known.has(m))
    if (own.length) setGeminiModels([...own, ...DEFAULT_GEMINI_MODELS])
    else { localStorage.removeItem('geminiModels'); if (typeof _onBackupKeyWrite === 'function') _onBackupKeyWrite('geminiModels') }
  }
  localStorage.setItem('migration_gemini_models_v2', '1')
}

// Reads again the bit/paybox names the old detector damaged ("מיכ כהן" for
// מיכאל כהן). The original text is still in `description`, so most of them come
// back; what has no description is listed in the settings for the user to fix
// (renderNamesToCheck). A row is touched only when its stored name really is
// what was left of the one read now, and a vendor the user typed stays.
function migrateBitNames_v1() {
  if (localStorage.getItem('migration_bit_names_v1') === '1') return
  const txs = getTransactions()
  const renamed = new Map()
  let changed = 0
  for (const t of txs) {
    const old = t.detectedRecipient
    if (!t.detectedProvider || !old || !t.description) continue
    const name = bitPayeeName(t.description)
    if (name === old || !isCutFrom(old, name)) continue
    setBitPayee(t, name, renamed)
    changed++
  }
  if (changed > 0) {
    DB.set('finTransactions', txs)
    renamed.forEach((to, from) => to.forEach(name => carryVendorRename(from, name)))
  }
  localStorage.setItem('migration_bit_names_v1', '1')
}

// Gives a bit/paybox row its payee's real name, in every field that shows it.
// `renamed` collects vendor → new names, for carryVendorRename.
function setBitPayee(t, name, renamed) {
  const from = `${t.detectedProvider} ${t.detectedRecipient}`, to = `${t.detectedProvider} ${name}`
  if (t.vendor === from) {
    t.vendor = to
    if (!renamed.has(from)) renamed.set(from, new Set())
    renamed.get(from).add(to)
  }
  if (t.notes) t.notes = t.notes.split(' · ').map(s => s === `נמען: ${t.detectedRecipient}` ? `נמען: ${name}` : s).join(' · ')
  t.detectedRecipient = name
}

// ===== MIGRATION ORDER =====
// Every one-time migration, in the order it runs. A flag says this device's data
// has been through it, and since 1.55.0 a backup carries the flags of its data.
// The date is for backups older than that: the day the migration was released.
// The ones without a date came with 1.55.0 or later, so a backup that carries no
// flags never had them, whatever its date: another device may still be running an
// older version and save to the cloud next week.
const MIGRATIONS = [
  ['migration_cc_transfers',                      '2026-04-13', () => migrateCreditCardTransfers()],
  ['migration_transfer_v2',                       '2026-04-17', () => migrateTransferLinking_v2()],
  ['migration_revert_auto_cc_v1',                 '2026-04-17', () => migrateRevertAutoCc_v1()],
  ['migration_relink_auto_transfers_v3',          '2026-04-18', () => migrateRelinkAutoTransfers_v3()],
  ['migration_orphaned_v4',                       '2026-04-18', () => migrateOrphanedTransfers_v4()],
  ['migration_recurring_criteria_to_aliases_v1',  '2026-05-02', () => migrateRecurringCriteriaToAliases_v1()],
  ['migration_detect_fields_v1',                  '2026-05-28', () => migrateDetectFields_v1()],
  ['migration_recipient_notes_v1',                '2026-06-07', () => migrateRecipientNotes_v1()],
  ['migration_installment_dates_v1',              '2026-05-28', () => migrateInstallmentDates_v1()],
  ['migration_installment_dates_v2',              '2026-05-28', () => migrateInstallmentDates_v2()],
  ['migration_installment_final_month_v3',        '2026-06-07', () => migrateInstallmentFinalMonth_v3()],
  ['migration_billing_month_v1',                  '2026-07-27', () => migrateBillingMonth_v1()],
  ['migration_billing_month_cycle_v2',            '2026-07-27', () => migrateBillingMonthCycle_v2()],
  ['migration_budget_type_v1',                    '2026-04-19', () => migrateBudgetType_v1()],
  ['migration_budget_monthly_v2',                 '2026-04-21', () => migrateBudgetMonthly_v2()],
  ['migration_exclude_from_budget_v1',            '2026-05-18', () => migrateExcludeFromUnforeseen_v1()],
  ['migration_manual_group_vendor_keys_v1',       '2026-04-27', () => migrateManualGroupVendorKeys_v1()],
  ['migration_cat_icons_svg_v1',                  '2026-05-25', () => migrateCategoryIconsToSvg_v1()],
  ['migration_cat_icon_rename_v1',                '2026-07-28', () => migrateRenamedCatIcons_v1()],
  ['migration_relink_cc_lumps_v1',                '2026-09-14', () => migrateRelinkCcLumps_v1()],
  ['migration_false_card_links_v1',               '',           () => migrateFalseCardLinks_v1()],
  ['migration_bit_names_v1',                      '',           () => migrateBitNames_v1()],
  ['migration_deleted_cat_refs_v1',               '',           () => migrateDeletedCategoryRefs_v1()],
  ['migration_duplicate_ids_v1',                  '',           () => migrateDuplicateIds_v1()],
  ['migration_balance_adjustments_v1',            '',           () => migrateBalanceAdjustments_v1()],
  ['migration_gemini_models_v1',                  '',           () => migrateGeminiModels_v1()],
  ['migration_card_row_types_v1',                 '',           () => migrateCardRowTypes_v1()],
  ['migration_gemini_models_v2',                  '',           () => migrateGeminiModels_v2()],
  ['migration_learned_categories_v1',             '',           () => migrateLearnedCategories_v1()],
]

// The first start of a new version rewrites stored data. How it was goes into the
// copies on this device first. A real copy: the migrations change the objects in
// memory, and the write to IndexedDB happens after them.
function _copyBeforeMigrations() {
  if (typeof writeLocalSnapshot !== 'function' || MIGRATIONS.every(([key]) => localStorage.getItem(key) !== null)) return
  writeLocalSnapshot('pre-update', JSON.parse(JSON.stringify(collectBackupData())))
}

function runMigrations() {
  MIGRATIONS.forEach(([, , run]) => run())
  cleanupOrphanedStateKeys()
}

function _migrationFlags() {
  const flags = {}
  MIGRATIONS.forEach(([key]) => { const v = localStorage.getItem(key); if (v !== null) flags[key] = v })
  return flags
}

// Clears the flag of every migration the restored data has not been through.
// Returns whether there is anything to run.
function _reopenMigrationsFor(data) {
  let reopened = false
  MIGRATIONS.forEach(([key, released]) => {
    const done = data.migrations
      ? data.migrations[key] !== undefined
      : released && (!data.exportedAt || String(data.exportedAt).slice(0, 10) > released)
    if (done || localStorage.getItem(key) === null) return
    localStorage.removeItem(key)
    reopened = true
  })
  return reopened
}

// ===== INIT =====
document.addEventListener('DOMContentLoaded', () => {
  // Every device seeds and migrates for itself, so none of this is a change
  // that has to reach the other ones.
  const boot = () => { _copyBeforeMigrations(); initDefaultData(); runMigrations() }
  if (typeof driveUntracked === 'function') driveUntracked(boot)
  else boot()
  window.addEventListener('hashchange', _onHashChange)
  window.addEventListener('storage', _onOtherWindowSave)
  navigate(location.hash.slice(1), true)
  // The installed app's shortcut to a new transaction (manifest.json).
  if (new URLSearchParams(location.search).get('new') === 'tx') {
    history.replaceState(null, '', location.pathname + location.hash)
    addManualTransaction()
  }

  initImportDrop()
  setTimeout(repairExcelDates, 1200)
})
