// ===== INSIGHTS — dashboard extras (Inbox, MoM chips, upcoming bills) =====
// Globals prefixed INS_. Loads after recurring.js (getAllRecurring) and
// dashboard.js. All read-only over the existing data layer; never touches P&L.

function _insEsc(s) { return escHtml(s) }

function INS_uncategorized() {
  const detail = ccDetailByBill()
  return getTransactions().filter(t => needsCategory(t, detail))
}

// The host is part of both layouts.
function INS_renderDashboard() {
  const host = document.getElementById('dashInsights')
  if (host) host.innerHTML = _insInboxCard() + _insChangeChips() + _insUpcomingCard()
}

// ===== Inbox card + quick-categorize flow =====
function _insInboxCard() {
  const n = INS_uncategorized().length
  if (!n) return ''
  return `<div class="card ins-inbox">
    <div class="ins-inbox-ic">${uiIcon('folder', 20)}</div>
    <div class="ins-inbox-txt"><strong>${countOf(n, 'עסקה אחת', 'עסקאות')} ללא קטגוריה</strong><span>הסיווג משפיע על הניתוח ועל התקציב</span></div>
    <button class="btn-primary" onclick="INS_openInbox()">סיווג מהיר</button>
  </div>`
}

let _insInboxQueue = []
let _insInboxSheet = null

function INS_openInbox() {
  _insInboxQueue = INS_uncategorized().map(t => t.id)
  if (!_insInboxQueue.length) { toast('כל העסקאות מסווגות', { type: 'success' }); return }
  if (typeof UK_sheet !== 'function') { navigate('transactions'); return }
  _insInboxSheet = UK_sheet({
    title: 'סיווג מהיר',
    content: '<div id="insInboxBody"></div>',
    onClose: () => { _insInboxSheet = null; if (typeof renderDashboard === 'function') renderDashboard() },
  })
  _insInboxStep()
}

function _insInboxStep() {
  const body = document.getElementById('insInboxBody')
  if (!body) return
  let id = null
  while (_insInboxQueue.length) {
    const c = _insInboxQueue[0]
    const t = getTransactions().find(x => x.id === c)
    if (t && !t.categoryId) { id = c; break }
    _insInboxQueue.shift()
  }
  if (!id) { body.innerHTML = '<div class="ins-inbox-done">סיימת! כל העסקאות סווגו.</div>'; return }
  const t = getTransactions().find(x => x.id === id)
  const vn = (typeof resolveVendor === 'function' ? resolveVendor(t.vendor, t.amount, (typeof getTxAliasDay === 'function' ? getTxAliasDay(t) : undefined)) : t.vendor) || t.vendor || '—'
  const cats = getCategoriesSorted()
  const grp = (arr, title) => arr.length
    ? `<div class="cat-pick-section">${title}</div>` + arr.map(c => `<button class="cat-pick-btn" style="--cc:${c.color}" onclick="INS_inboxPick('${id}','${c.id}')">${catIconHTML(c)} <span>${_insEsc(c.name)}</span></button>`).join('')
    : ''
  const av = (typeof UK_vendorAvatar === 'function') ? UK_vendorAvatar(t, { size: 42 }) : ''
  body.innerHTML = `
    <div class="ins-inbox-head">
      ${av}
      <div class="ins-inbox-headtxt">
        <div class="ins-inbox-vendor">${_insEsc(vn)}</div>
        <div class="ins-inbox-meta">${formatDate(t.date)} · ${formatCurrency(t.amount)}</div>
      </div>
      <span class="ins-inbox-count">${_insInboxQueue.length} נותרו</span>
    </div>
    <input class="cat-pick-search" placeholder="חיפוש קטגוריה…" oninput="_filterCatPick(this.value)">
    <div class="cat-pick-grid" id="catPickGrid">
      ${grp(cats.filter(c => c.type === 'expense'), 'הוצאות')}
      ${grp(cats.filter(c => c.type === 'income'), 'הכנסות')}
      <button class="cat-pick-btn cat-pick-none" onclick="INS_inboxSkip()">דלג ←</button>
    </div>`
}

function INS_inboxPick(id, catId) {
  const txs = getTransactions()
  const t = txs.find(x => x.id === id)
  if (!t) return
  t.categoryId = catId
  t.categorySource = 'manual'
  DB.set('finTransactions', txs)
  if (typeof UK_haptic === 'function') UK_haptic('tap')
  _insInboxQueue.shift()
  _insInboxStep()
}

function INS_inboxSkip() { _insInboxQueue.shift(); _insInboxStep() }

// ===== Change against the previous period =====
function _insChangeChips() {
  const p = getActivePeriod()
  const months = monthsInPeriod(p).length
  const c = comparePeriods(getTransactions(), p, months)
  if (!c || !c.prev.length) return ''
  const chip = (label, sum, goodUp) => {
    const pct = pctChange(sum(c.cur), sum(c.prev))
    if (pct === null) return ''
    const tone = pct === 0 ? '' : (pct > 0) === goodUp ? 'ins-chip-good' : 'ins-chip-bad'
    return `<div class="ins-chip ${tone}"><span class="ins-chip-label">${label}</span><span>${pct === 0 ? 'ללא שינוי' : `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}%`}</span></div>`
  }
  const chips = chip('הוצאות', sumExpenses, false) + chip('הכנסות', sumIncome, true)
  if (!chips) return ''
  return `<div class="ins-chips">${chips}<span class="ins-chips-note">${comparisonLabel(c, months)}</span></div>`
}

// ===== Recurring bills due this month and not charged yet =====
// By the effective month: a purchase on a card counts for the bill it is on.
let _insUpcoming = []        // keys hold vendor names, so the buttons get an index

function _insUpcomingCard() {
  const month = _ym(new Date()), today = _iso(new Date())
  _insUpcoming = activeRecurring()
    .filter(r => r.smoothedMonthly < 0 && r.nextExpected.slice(0, 7) <= month && !recurringCharges(r.key).some(t => getTxEffectiveMonth(t) === month))
    .sort((a, b) => a.nextExpected.localeCompare(b.nextExpected))
  if (!_insUpcoming.length) return ''
  return `<div class="card ins-upcoming">
    <div class="card-title ins-upcoming-title">
      <span>חיובים קבועים שעוד לא ירדו · ${formatCurrency(_insUpcoming.reduce((s, r) => s - r.avgAmount, 0))}</span>
      <button class="card-link" onclick="navigate('recurring')">כל הקבועות ›</button>
    </div>${_insUpcoming.map((r, i) => `<div class="ins-bill">
      ${UK_vendorAvatar(r.vendor, { size: 30 })}
      <div class="ins-bill-main"><div>${escHtml(r.vendor)}</div><div class="ins-bill-date">${r.nextExpected < today ? 'היה צפוי' : 'צפוי'} ב-${formatDate(r.nextExpected)}</div></div>
      <div class="ins-bill-amt">${formatCurrency(-r.avgAmount)}</div>
      <button type="button" class="ins-bill-hide" title="הסתרה מהקבועות" aria-label="הסתרת ${escAttr(r.vendor)} מהקבועות" onclick="toggleRecurringHidden(_insUpcoming[${i}].key)">✕</button>
    </div>`).join('')}</div>`
}
