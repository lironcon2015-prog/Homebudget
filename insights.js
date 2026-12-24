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

// ===== Upcoming recurring bills (due this billing cycle, not yet charged) =====
// "Not yet charged" is decided by the EFFECTIVE billing month, not the calendar
// day: getTxEffectiveMonth() already maps both bank charges and credit-card
// purchases to the month they actually hit (CC billing-day rollover / chargeDate).
// So an entry is still pending iff it has NO transaction whose effective month is
// the current month — i.e. it didn't appear in this month's bank cycle or in the
// CC charge billed this month. We also require it to be due (nextExpected ≤ now)
// so non-monthly items that aren't due yet don't show.
function _insUpcomingCard() {
  if (typeof getAllRecurring !== 'function') return ''
  let items
  try { items = getAllRecurring() } catch (e) { return '' }
  const hidden = (typeof getHiddenRecurring === 'function') ? getHiddenRecurring() : new Set()
  const now = new Date()
  const curYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const allTx = (typeof getTransactions === 'function') ? getTransactions() : []
  const entryTxs = r => {
    if (typeof r.key === 'string' && r.key.startsWith('mgroup:')) return allTx.filter(t => t.recurringGroupId === r.groupId)
    const vk = (typeof r.key === 'string' && r.key.startsWith('mflag:')) ? r.key.slice(6) : (r.sourceKey || r.key)
    return allTx.filter(t => !t.recurringGroupId && typeof _txVendorKey === 'function' && _txVendorKey(t) === vk)
  }
  const up = items
    .filter(r => {
      if (hidden.has(r.key) || r.smoothedMonthly >= 0) return false           // expenses only
      if (!r.nextExpected || r.nextExpected.slice(0, 7) > curYm) return false  // not due yet
      const charged = entryTxs(r).some(t => getTxEffectiveMonth(t) === curYm)  // already in this billing cycle?
      return !charged
    })
    .map(r => ({ key: r.key, vendor: r.vendor, date: r.nextExpected, amount: Math.abs(r.avgAmount || r.smoothedMonthly) }))
    .sort((a, b) => a.date.localeCompare(b.date))
  if (!up.length) return ''
  const total = up.reduce((s, u) => s + u.amount, 0)
  _insUpKeyMap = {}
  const rows = up.map((u, i) => {
    _insUpKeyMap['u' + i] = u.key
    return `<div class="ins-bill">
      ${(typeof UK_vendorAvatar === 'function') ? UK_vendorAvatar(u.vendor, { size: 30 }) : ''}
      <div class="ins-bill-main"><div>${_insEsc(u.vendor)}</div><div class="ins-bill-date">${formatDate(u.date)}</div></div>
      <div class="ins-bill-amt">${formatCurrency(u.amount)}</div>
      <button class="ins-bill-hide" title="הסתר מהקבועות" onclick="_insHideUpcoming('u${i}')">✕</button>
    </div>`
  }).join('')
  return `<div class="card ins-upcoming">
    <div class="card-title" style="display:flex;justify-content:space-between;align-items:center;gap:.5rem">
      <span>חיובים קבועים שטרם ירדו · ${formatCurrency(total)}</span>
      <button class="card-link" onclick="navigate('recurring')">כל הקבועות ›</button>
    </div>${rows}</div>`
}

// idx→recurring-key map for the hide buttons (keys hold Hebrew/punctuation that
// would break an inline onclick string).
let _insUpKeyMap = {}
function _insHideUpcoming(idx) {
  const k = _insUpKeyMap[idx]
  if (!k || typeof getHiddenRecurring !== 'function') return
  const s = getHiddenRecurring(); s.add(k); setHiddenRecurring(s)
  if (typeof UK_haptic === 'function') UK_haptic('tap')
  if (typeof renderDashboard === 'function') renderDashboard()
}
