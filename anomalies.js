// ===== SUSPICIOUS / ANOMALOUS TRANSACTIONS =====
// Globals prefixed ANOM_. Read-only over the existing data layer (never touches
// P&L). Loads after recurring.js + insights.js. Surfaced as a dashboard card
// (desktop via INS_renderDashboard, mobile via M_renderDashboard) with an
// expandable review sheet. Dismissed alerts are remembered in localStorage.

// Three rules and no more: a real double charge, a price rise of a charge the user
// approved, and an approved charge that did not come. Each is something to act on.
// Alerts that said "this is unusual" (a new shop, a big purchase, a category that
// grew) were ordinary life, and an alert that has to be dismissed teaches people to
// clear the list unread. A card payment without its card is a queue, not an alert.
const ANOM_CONFIG = {
  recentDays: 35,        // only what happened within this window
  warmupDays: 60,        // with less history nobody knows what this vendor usually does

  dupNearDays: 1,        // the same day, or the day after
  dupMinAmount: 60,      // below this a repeat is a habit (coffee)

  riseSteady: 0.03,      // a fixed price moved by this much
  riseVarying: 0.10,     // a bill that changes every time, over its highest
  riseMin: 2,
  riseMaxRatio: 2,       // beyond this it is another purchase at the same place

  missingGraceDays: 7,

  vendorMuteAfter: 2,    // dismissed this rule+vendor N times => stop asking
  cardPreview: 3,
  maxShow: 25,
}
const ANOM_RULES = ['dup', 'price-rise', 'missing-recurring']

// ===== dismiss state =====
function getDismissedAnomalies() { return new Set(DB.get('finDismissedAnomalies', [])) }
function setDismissedAnomalies(s) { DB.set('finDismissedAnomalies', [...s]) }

// Dismissing one row says "this row is fine". Dismissing the SAME rule for the
// SAME vendor twice says "this rule is wrong about this vendor" — so we stop
// re-asking every month with a fresh txId. Counted rather than immediate, so a
// single genuine duplicate at a vendor doesn't blind us to the next one.
function getAnomVendorMutes() { return DB.getObj('finAnomVendorMutes', {}) }
function setAnomVendorMutes(o) { DB.set('finAnomVendorMutes', o) }
// A price is accepted by itself (_anomDismiss), so the next rise is news again.
function _anomMuteKey(a) { return a && a.vendorKey && a.rule !== 'price-rise' ? `${a.rule}:${a.vendorKey}` : '' }
// Every answer to an alert can be taken back: it hides the row for good.
function _anomChange(text, change) {
  const undo = undoable(['finDismissedAnomalies', 'finAnomVendorMutes', 'finRecurringApproved'], change)
  if (ANOM_reviewSheet) ANOM_renderReviewBody()
  refreshScreen()
  toast(text, { type: 'success', action: { label: 'בטל', onClick: () => { undo(); if (ANOM_reviewSheet) ANOM_renderReviewBody() } } })
}
function ANOM_resetMutes() {
  _anomChange('כל ההתראות שסומנו כתקינות חזרו', () => {
    DB.set('finAnomVendorMutes', {})
    DB.set('finDismissedAnomalies', [])
  })
}
function ANOM_muteCount() {
  const mutes = getAnomVendorMutes()
  return Object.keys(mutes).filter(k => mutes[k] >= ANOM_CONFIG.vendorMuteAfter && ANOM_RULES.includes(k.split(':')[0])).length
}

let ANOM_reviewSheet = null
let ANOM_reviewKeys = []

function _anomDismiss(list) {
  const seen = getDismissedAnomalies(), mutes = getAnomVendorMutes(), approved = getApprovedRecurring()
  const alerts = new Map(ANOM_detect().map(a => [a.key, a]))
  list.forEach(({ key, muteKey }) => {
    seen.add(key)
    // "This is fine" about a price makes it the price.
    const a = alerts.get(key), r = a?.rule === 'price-rise' && getAllRecurring().find(x => x.key === a.recurringKey)
    if (r) approved[r.key] = { ..._approvalOf(r), min: r.band.min, max: Math.max(r.band.max, Math.abs(a.charged)) }
    if (muteKey) mutes[muteKey] = (mutes[muteKey] || 0) + 1
  })
  setAnomVendorMutes(mutes)
  setDismissedAnomalies(seen)
  DB.set('finRecurringApproved', approved)
}

function ANOM_dismiss(key, muteKey) {
  UK_haptic('tap')
  _anomChange('סומן כתקין', () => _anomDismiss([{ key, muteKey }]))
}

function ANOM_dismissAllReview() {
  const list = ANOM_reviewKeys
  UK_haptic('success')
  if (ANOM_reviewSheet) { ANOM_reviewSheet.close(); ANOM_reviewSheet = null }
  _anomChange(countOf(list.length, 'התראה אחת סומנה כתקינה', 'התראות סומנו כתקינות'), () => _anomDismiss(list))
}

// ===== helpers =====
function _anomDays(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000) }
function _anomMedian(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((x, y) => x - y)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
function _anomSev(conf) { return conf >= 0.8 ? 'high' : conf >= 0.62 ? 'med' : 'low' }

// ===== detection =====
// What can be charged twice by mistake: a purchase, and the user's own money. Not a
// transfer, a card's bill, a refund, or money moved between the user's accounts
// (a deposit into savings is an expense, but not a merchant).
function _anomCandidates(all) {
  const detail = ccDetailByBill()
  return all.filter(t => t.date && t.amount < 0 && t.type !== 'transfer' && t.type !== 'refund' && !t.installmentTotal && !t.installmentCurrent
    && !t.transferAccountId && !ccLumpTargetForTx(t) && !shouldDropCcLump(t, detail) && txShare(t).mode !== 'none')
}

// Things that happen twice on one day and are right: cash, payments to people, and
// a class or a kindergarten with two children in it.
const _TWICE_BY_NATURE = /מזומן|כספומט|בנקט|\batm\b|(?:^|[\s])(?:חוג|חוגי|צהרון|קייטנה|קייטנת|מתנס|גן ילדים|מעון|בית ספר)(?:$|[\s])/i
function _repeatsByNature(t) {
  const text = `${t.vendor || ''} ${t.description || ''} ${getCategoryById(t.categoryId)?.name || ''}`.replace(/["׳״']/g, '')
  return !!t.detectedProvider || isNamelessPayment(t.vendor) || _P2P_PAYEE.test(_ruleText(t.vendor)) || _TWICE_BY_NATURE.test(text)
}

const _vendorShown = t => resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '—'

// The same vendor, account and amount to the agora, on one day or two in a row,
// on the same bill. Once this has happened before at the vendor, it is its way.
function _anomDuplicates(all, since) {
  const groups = new Map(), out = []
  for (const t of _anomCandidates(all)) {
    const key = `${t.accountId}|${_txVendorKey(t)}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(t)
  }
  const near = (a, b) => _anomDays(a.date, b.date) <= ANOM_CONFIG.dupNearDays && Math.round(a.amount * 100) === Math.round(b.amount * 100)
    && getTxEffectiveMonth(a) === getTxEffectiveMonth(b)
  for (const [key, rows] of groups) {
    rows.sort((a, b) => a.date.localeCompare(b.date))
    const twice = rows.filter((t, i) => rows.slice(0, i).some(p => near(p, t)))
    if (twice.length !== 1) continue
    const t = twice[0], first = rows.find(p => p !== t && near(p, t))
    if (t.date < since || Math.abs(t.amount) < ANOM_CONFIG.dupMinAmount || _repeatsByNature(t)) continue
    out.push({
      key: `dup:${t.id}`, rule: 'dup', txId: t.id, vendorKey: key.slice(key.indexOf('|') + 1), confidence: first.date === t.date ? 0.9 : 0.85,
      vendor: _vendorShown(t), amount: t.amount, date: t.date, title: 'ייתכן חיוב כפול',
      detail: first.date === t.date ? 'אותו סכום בדיוק פעמיים באותו יום' : 'אותו סכום בדיוק יומיים ברצף',
    })
  }
  return out
}

// The charges of an approved entry that are really it, oldest first: another purchase
// at the same place is much smaller or much bigger.
function _anomCharges(r) {
  return recurringCharges(r.key).filter(t => t.amount < 0 && !t.recurringExcludeFromAuto && !t.installmentTotal
    && _inBand(t, r.band, ANOM_CONFIG.riseMaxRatio)).reverse()
}

function _anomPriceRises(approved, since) {
  const out = []
  for (const r of approved) {
    const rows = _anomCharges(r), last = rows[rows.length - 1], before = rows.slice(0, -1)
    if (!last || last.date < since || before.length < 2) continue
    // Set by the approval, or what was usual before this charge.
    const band = getApprovedRecurring()[r.key]?.max ? r.band : _bandOf(before)
    const now = Math.abs(last.amount), steady = band.max - band.min <= band.max * 0.02
    if (now - band.max < Math.max(ANOM_CONFIG.riseMin, band.max * (steady ? ANOM_CONFIG.riseSteady : ANOM_CONFIG.riseVarying))) continue
    // The usual amount came too, so this one was something else.
    if (before.some(t => getTxEffectiveMonth(t) === getTxEffectiveMonth(last) && _inBand(t, band))) continue
    out.push({
      key: `price-rise:${last.id}`, rule: 'price-rise', txId: last.id, vendorKey: r.sourceKey || r.key, recurringKey: r.key, charged: last.amount,
      confidence: 0.8, vendor: r.vendor, amount: last.amount, date: _chargedOn(last), title: 'התייקרות',
      detail: steady ? `עד עכשיו ${formatCurrencyPlain(band.max)}` : `עד עכשיו לא יותר מ-${formatCurrencyPlain(band.max)}`,
    })
  }
  return out
}

// Speaks only for days the account is known for, and only for one cycle: after two
// the charge has stopped, and the recurring screen says so.
function _anomMissing(approved) {
  const through = _accountsThrough(), out = []
  for (const r of approved) {
    const rows = _anomCharges(r), last = rows[rows.length - 1]
    if (!last || r.plan || r.stopped || !RECURRING_CADENCES[r.cadence].months) continue
    const due = nextChargeDate(_chargedOn(last), r.cadence)
    if (_anomDays(due, through(r.accountId)) < ANOM_CONFIG.missingGraceDays) continue
    out.push({
      key: `missing-recurring:${r.key}:${due.slice(0, 7)}`, rule: 'missing-recurring', nav: 'recurring', recurringKey: r.key, vendorKey: r.sourceKey || r.key,
      confidence: 0.7, vendor: r.vendor, amount: r.avgAmount, date: due, title: 'חיוב קבוע שחסר', detail: 'היה אמור לרדת ולא ירד',
    })
  }
  return out
}

function ANOM_detect() {
  const all = getTransactions(), now = new Date(), today = _iso(now)
  const since = _addDays(today, -ANOM_CONFIG.recentDays)
  const first = all.reduce((m, t) => t.date && (!m || t.date < m) ? t.date : m, '')
  if (!first || _anomDays(first, today) < ANOM_CONFIG.warmupDays) return []
  const approved = activeRecurring().filter(r => r.avgAmount < 0 && r.source !== 'installment')
  const dismissed = getDismissedAnomalies(), mutes = getAnomVendorMutes(), seen = new Set()
  return [..._anomDuplicates(all, since), ..._anomPriceRises(approved, since), ..._anomMissing(approved)]
    .filter(a => !dismissed.has(a.key) && (mutes[_anomMuteKey(a)] || 0) < ANOM_CONFIG.vendorMuteAfter)
    .sort((a, b) => b.confidence - a.confidence || b.date.localeCompare(a.date))
    .filter(a => !a.txId || (!seen.has(a.txId) && seen.add(a.txId)))        // one alert for one transaction
    .map(a => ({ ...a, severity: _anomSev(a.confidence) }))
    .slice(0, ANOM_CONFIG.maxShow)
}

// ===== AI double-check =====
async function ANOM_askAI() {
  const apiKey = getApiKey()
  if (!apiKey) { toast('לבדיקה עם AI צריך מפתח Gemini', { type: 'error', action: { label: 'להגדרות', onClick: () => { ANOM_reviewSheet?.close(); openSettingsTab('api') } } }); return }
  const resultEl = document.getElementById('anomAIResult')
  if (resultEl) resultEl.innerHTML = `<div class="anom-ai-loading">${uiIcon('clock', 14)} הבדיקה עם AI נמשכת…</div>`
  const list = ANOM_detect()
  if (!list.length) { if (resultEl) resultEl.innerHTML = ''; return }
  const allTx = getTransactions()
  // The vendor's real history, matched on the SAME normalized key the detector
  // grouped by. Matching on the first word of the display name (what this did
  // before) is near-useless in Hebrew, where that word is usually generic:
  // "מסעדת הדג הכחול" pulled in four unrelated restaurants and handed them to
  // the model as this vendor's past. The model then reasoned confidently about
  // history that never happened — which is what read as hallucination.
  const lines = list.slice(0, 20).map(a => {
    const peers = a.vendorKey
      ? allTx.filter(t => t.date < a.date && t.id !== a.txId && _txVendorKey(t) === a.vendorKey)
      : []
    const amts = peers.filter(t => t.amount < 0).map(t => Math.abs(t.amount))
    const history = peers
      .sort((x, y) => y.date.localeCompare(x.date))
      .slice(0, 6)
      .map(t => `    ${t.date}: ${t.amount > 0 ? '+' : ''}${t.amount} ₪`)
      .join('\n')
    const stat = amts.length
      ? `\n  אצל הספק הזה: ${amts.length} חיובים קודמים, חציון ${Math.round(_anomMedian(amts))} ₪`
      : '\n  אין ולו חיוב קודם אחד מהספק הזה'
    return `• ${a.vendor} | ${a.date} | ${a.amount > 0 ? '+' : ''}${a.amount} ₪`
      + `\n  הכלל שהופעל: ${a.title} — ${a.detail}${stat}`
      + (history ? '\n  היסטוריה מלאה שיש לנו:\n' + history : '')
  }).join('\n\n')
  const prompt = `אתה מומחה לאבטחה פיננסית. להלן ${list.length > 20 ? 20 : list.length} עסקאות שמערכת כללים סימנה כחשודות.

חוקי עבודה מחייבים:
- הסתמך אך ורק על הנתונים שלמטה. אין לך שום מידע אחר על הספקים האלה.
- אל תשער מה הספק מוכר, מה גובה החיוב הרגיל שלו בשוק, או מה קרה בחיובים שלא מופיעים כאן.
- כשאין מספיק נתונים כדי להכריע — כתוב "ייתכן" ואמור מפורשות איזה מידע חסר.

פתח כל שורה באחת המילים בדיוק: "מוצדק" / "ייתכן" / "לא מוצדק" — ואז פסקה קצרה מדוע.
אל תשתמש באימוג'ים. ענה בעברית, תמציתי.

${lines}`
  try {
    const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 8192 } }
    const data = await callGemini(apiKey, body)
    const allParts = data.candidates?.[0]?.content?.parts || []
    let text = ''
    for (const p of allParts) { if (!p.thought && p.text) { text = p.text; break } }
    if (!text) text = allParts.filter(p => !p.thought).map(p => p.text || '').join('')
    if (resultEl) resultEl.innerHTML = `<div class="anom-ai-result">${escHtml(text).replace(/\n/g, '<br>').replace(/(^|<br>)\s*(לא מוצדק|מוצדק|ייתכן)/g, '$1<b>$2</b>')}</div>`
  } catch (err) {
    if (resultEl) resultEl.innerHTML = `<div class="anom-ai-error">הבדיקה עם AI לא הצליחה. ${escHtml(errorText(err))}</div>`
  }
}

// ===== rendering =====
// Anomaly keys/vendors can contain Hebrew/quotes that break inline onclick
// strings, so render-time we map a safe idx ('r0','r1'…) → anomaly and the
// handlers look it up.
const _ANOM_SEV = { high: ['sev-high', 'חשוב לבדוק'], med: ['sev-med', 'כדאי לבדוק'], low: ['sev-low', 'לידיעה'] }
let ANOM_rowMap = {}

function ANOM_actIdx(idx) {
  const a = ANOM_rowMap[idx]; if (!a) return
  if (ANOM_reviewSheet) { ANOM_reviewSheet.close(); ANOM_reviewSheet = null }
  if (a.nav === 'recurring') { navigate('recurring'); openRecurringDrill(a.recurringKey); return }
  // vendor-based rules → show that vendor's transactions in the relevant month
  // (so duplicates / the flagged charge appear together in context).
  ANOM_goToTxVendor(a.vendor, a.date)
}
function ANOM_dismissIdx(idx) { const a = ANOM_rowMap[idx]; if (a) ANOM_dismiss(a.key, _anomMuteKey(a)) }

const _anomBack = label => ({ fromLabel: 'עסקאות לבדיקה', label, onBack: () => { navigate('dashboard'); ANOM_openReview() } })
const _anomMonth = dateIso => dateIso ? monthPeriod(dateIso.slice(0, 7)) : null

function ANOM_goToTxVendor(vendor, dateIso) {
  openTransactions({ search: vendor || '', period: _anomMonth(dateIso), back: _anomBack(vendor || '') })
}

function _anomRowHTML(a, idx) {
  const [cls, meaning] = _ANOM_SEV[a.severity] || _ANOM_SEV.low
  return `<div class="ins-anom-row">
    <button type="button" class="ins-anom-open" onclick="ANOM_actIdx('${idx}')">
      <i class="sev-dot ${cls}" role="img" aria-label="${meaning}" title="${meaning}"></i>
      <span class="ins-anom-main">
        <span class="ins-anom-vendor">${escHtml(a.vendor)} <span class="ins-anom-tag">${escHtml(a.title)}</span></span>
        <span class="ins-anom-detail">${moneyHTML(a.detail)} · ${formatDate(a.date)}</span>
      </span>
      <span class="ins-anom-amt expense-color">${formatCurrency(Math.abs(a.amount))}</span>
    </button>
    <button type="button" class="ins-anom-ok" aria-label="תקין: ${escAttr(a.vendor)}" onclick="ANOM_dismissIdx('${idx}')">תקין</button>
  </div>`
}

function ANOM_cardHTML() {
  let list
  try { list = ANOM_detect() } catch (e) { return '' }
  if (!list.length) return ''
  list.forEach((a, i) => { ANOM_rowMap['c' + i] = a })   // 'c' prefix so it won't clobber the review map
  const n = list.length
  return `<div class="card ins-anomalies">
    <div class="card-title ins-anom-titlerow">
      <span>${uiIcon('siren', 14)} עסקאות לבדיקה · ${n}</span>
      ${n > ANOM_CONFIG.cardPreview ? `<button type="button" class="card-link" onclick="ANOM_openReview()">כל ה-${n} ›</button>` : ''}
    </div>
    ${list.slice(0, ANOM_CONFIG.cardPreview).map((a, i) => _anomRowHTML(a, 'c' + i)).join('')}
  </div>`
}

function ANOM_renderInto(id) {
  const el = document.getElementById(id)
  if (el) el.innerHTML = ANOM_cardHTML()
}

// ===== review sheet (full list + bulk dismiss) =====
function ANOM_openReview() {
  ANOM_reviewSheet = UK_sheet({
    title: 'עסקאות לבדיקה',
    content: '<div id="anomReviewBody"></div>',
    onClose: () => { ANOM_reviewSheet = null; refreshScreen() },
  })
  ANOM_renderReviewBody()
}

function ANOM_renderReviewBody() {
  const body = document.getElementById('anomReviewBody')
  if (!body) return
  const list = ANOM_detect()
  if (!list.length) { body.innerHTML = '<div class="ins-inbox-done">אין עסקאות חשודות</div>'; return }
  ANOM_reviewKeys = list.map(a => ({ key: a.key, muteKey: _anomMuteKey(a) }))
  list.forEach((a, i) => { ANOM_rowMap['v' + i] = a })   // 'v' prefix — separate from the card map
  const muted = ANOM_muteCount()
  body.innerHTML = `
    <div class="ins-anom-reviewtop">
      <span>${countOf(list.length, 'התראה אחת', 'התראות')}</span>
      <div style="display:flex;gap:.5rem">
        <button type="button" class="btn-ghost" onclick="ANOM_askAI()">בדיקה עם AI</button>
        <button type="button" class="btn-ghost" onclick="ANOM_dismissAllReview()">הכול תקין</button>
      </div>
    </div>
    ${muted ? `<div class="ins-anom-muted-note"><span>${countOf(muted, 'סוג אחד של התראות', 'סוגי התראות')} לא מוצגים עוד, אחרי שסומנו כתקינים כמה פעמים.</span> <button type="button" class="btn-ghost" onclick="ANOM_resetMutes()">להציג שוב</button></div>` : ''}
    <div id="anomAIResult"></div>
    ${list.map((a, i) => _anomRowHTML(a, 'v' + i)).join('')}`
}
