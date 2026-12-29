let _pieChart = null
let _trendChart = null
let _yoyChart = null

// The phone has its own shell (M_renderAnalysis) around the same blocks.
function renderAnalysis() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI) return M_renderAnalysis()
  renderPeriodSelector('analysisPeriodSelector', () => _drawAnalysis())
  _drawAnalysis()
}

// Shared entry point for the desktop and mobile analysis renderers: resolves
// the period once and hands back both the lensed sets (exclusions applied) and
// the raw ones. `rawPeriodTx` is what the exclusion picker and the banner
// measure against — they have to show what was removed, so they cannot look at
// a set it was already removed from.
function analysisTxSets() {
  const period = getActivePeriod()
  const excl = analysisExcludedCatSet()
  const allRaw = getTransactions()
  const rawPeriodTx = filterByEffectivePeriod(allRaw, period)
  _analysisRawPeriodTx = rawPeriodTx
  return {
    period, excl, allRaw, rawPeriodTx,
    all: applyAnalysisExclusions(allRaw, excl),
    periodTx: applyAnalysisExclusions(rawPeriodTx, excl),
  }
}

function _drawAnalysis() {
  const { period, excl, allRaw, rawPeriodTx, all, periodTx } = analysisTxSets()
  const label = document.getElementById('analysisPeriodLabel')
  if (label) label.textContent = period.label
  _renderAnalysisExcludeBanner('analysisExcludeBanner', rawPeriodTx, excl)
  _renderFigures(periodTx)
  _renderExpenseSplit(periodTx)
  _renderIncomeBreakdown(periodTx)
  _trendChart = drawFlowChart('trendChart', chartMonths(all, period, { min: 3 }), { small: !!document.querySelector('html.m-ui') })
  _renderYoY(all, period)
  // On the RAW set, on purpose. It ties opening balances to closing ones, both
  // real account data, so taking an outflow out here would leave a statement
  // whose middle no longer explains its ends. A note says so instead.
  _renderCashFlowStatement(allRaw, period, excl.size > 0)
  _renderNonLiquidFlows(period)
  _renderTopVendors(periodTx)
}

// Money put into savings and investments and taken out of them.
function _renderNonLiquidFlows(period) {
  const el = document.getElementById('nonLiquidFlows'), card = document.getElementById('nonLiquidFlowsCard')
  const accs = getAccounts().filter(a => !isLiquidAccount(a))
  if (accs.length === 0) { el.innerHTML = ''; card.style.display = 'none'; return }
  card.style.display = ''

  const rows = accs.map(a => ({ acc: a, ...getAccountFlow(a.id, period) }))
  const totalNet = rows.reduce((s, r) => s + r.net, 0)

  el.innerHTML = `
    <div class="gap-note" style="margin:0 0 .6rem">נטו: <strong class="${totalNet >= 0 ? 'income-color' : 'expense-color'}">${formatCurrency(totalNet, { sign: true })}</strong></div>
    <div class="nonliquid-flow-list">
      ${rows.map(r => `
        <div class="nonliquid-flow-row">
          <div>
            <div class="list-item-name">${escHtml(r.acc.name)}</div>
            <div class="list-item-sub">${escHtml(accountSubtitle(r.acc))}</div>
          </div>
          <div class="nonliquid-flow-nums">
            <span class="income-color">${formatCurrency(r.deposited, { sign: true })}</span>
            <span class="expense-color">${formatCurrency(-r.withdrawn)}</span>
            <span style="font-weight:700;color:${r.net>=0?'var(--income)':'var(--expense)'}">${formatCurrency(r.net, { sign: true })}</span>
          </div>
        </div>`).join('')}
    </div>`
}

function _renderFigures(periodTx) {
  const f = periodFigures(periodTx)
  // Purchases on a card and nothing from the bank: zeros would say there was no income.
  const accounts = new Map(getAccounts().map(a => [a.id, a.type]))
  if (periodTx.length && !periodTx.some(t => PL_ACCOUNT_TYPES.has(accounts.get(t.accountId)))) {
    document.getElementById('pnlStats').innerHTML = `<div class="card no-bank"><strong>אין עדיין תנועות בנק בתקופה הזו</strong><span>ההכנסות, ההוצאות והנטו מחושבים מהעו״ש. הקניות בכרטיס מופיעות למטה.</span>
      <button type="button" class="card-link" onclick="navigate('import')">ייבוא דוח ›</button></div>`
    return
  }
  const kept = f.hiddenSavings > 0 || f.capitalIncome > 0
  const sign = v => v >= 0 ? 'income' : 'expense'
  const pct = v => signedPct(v * 100, 1)
  const ofIncome = f.income > 0 ? f.net / f.income : 0
  const cards = [
    { label: 'הכנסות', text: formatCurrency(f.income), tone: 'income', icon: 'trendingup' },
    { label: 'הוצאות', text: formatCurrency(f.expenses), tone: 'expense', icon: 'trendingdown', tip: 'מה שירד מהבנק ושולם במזומן' },
  ]
  if (f.refunds > 0) cards.push({ label: 'החזרים', text: formatCurrency(f.refunds), tone: 'refund', icon: 'undo', tip: 'כסף שחזר בתקופה. הוא לא מנוכה מההוצאות' })
  cards.push({ label: 'נטו', text: formatCurrency(f.net), tone: sign(f.net), icon: 'chart', tip: 'הכנסות פחות הוצאות, בתוספת החזרים' })
  if (kept) cards.push({ label: 'נטו מתוך ההכנסות', text: pct(ofIncome), tone: sign(ofIncome), icon: 'percent', tip: 'הנטו חלקי ההכנסות' })
  cards.push({ label: 'אחוז חיסכון', text: pct(f.savingsRate), tone: sign(f.savingsRate), icon: kept ? 'vault' : 'percent',
    tip: kept ? 'הפקדות לחיסכון נחשבות כסף שנשמר, והכנסות הוניות לא נספרות' : 'הנטו חלקי ההכנסות' })
  const rec = recurringMonthlyTotals()
  if (rec.count > 0) cards.push({ label: 'נשאר אחרי הקבועות', text: formatCurrency(rec.net), tone: sign(rec.net), icon: 'refresh', tip: `${countOf(rec.count, 'תנועה קבועה אחת', 'תנועות קבועות')}: ההכנסות פחות ההוצאות, בממוצע לחודש` })
  document.getElementById('pnlStats').innerHTML = statTilesHTML(cards)
}

// ===== EXCLUSION LENS UI =====
// Raw (un-lensed) period transactions from the last draw. The picker and the
// banner must measure what the lens removed, so they read this rather than the
// filtered set every other renderer gets.
let _analysisRawPeriodTx = []

function _analysisExclLabel(id) {
  if (id === ANALYSIS_EXCL_UNCATEGORIZED) return NO_CATEGORY
  const c = getCategoryById(id)
  return c ? c.name : 'קטגוריה שנמחקה'
}

// An active lens must never be silent: the totals above this banner are not
// the user's real totals, and a filter left on from last week would otherwise
// read as a genuinely cheaper month.
function _renderAnalysisExcludeBanner(elId, rawPeriodTx, excl) {
  const el = document.getElementById(elId)
  if (!el) return
  if (!excl || excl.size === 0) { el.innerHTML = ''; return }
  const removed = sumAnalysisExcluded(rawPeriodTx, excl)
  const chips = [...excl].map(id => `<span class="excl-chip">${escHtml(_analysisExclLabel(id))}</span>`).join('')
  el.innerHTML = `
    <div class="excl-banner">
      <span class="excl-banner-title">${uiIcon('eyeoff', 14)} מנוטרל מהניתוח</span>
      <span class="excl-banner-cats">${chips}</span>
      <span class="excl-banner-amt">${formatCurrency(removed)}</span>
      <button class="excl-banner-clear" onclick="clearAnalysisExclusions()">ביטול הנטרול</button>
    </div>`
}

function clearAnalysisExclusions() {
  saveAnalysisExcludedCats([])
  _drawAnalysis()
}

// Category id → checkbox id, so ids carrying Hebrew or punctuation never have
// to survive an inline onclick .
let _exclRowMap = {}

function openAnalysisExcludeModal() {
  const modal = document.getElementById('analysisExcludeModal')
  const body = document.getElementById('analysisExcludeModalBody')
  if (!modal || !body) return
  const excl = analysisExcludedCatSet()
  const totals = analysisExcludableTotals(_analysisRawPeriodTx)

  // Alphabetical by name (getCategoriesSorted) — this is a picker the user
  // scans by name. The period amount rides along so the choice is informed.
  const rows = getCategoriesSorted()
    .filter(c => c.type === 'expense')
    .map(c => ({ key: c.id, name: c.name, total: totals.get(c.id) || 0 }))
  if (totals.has(ANALYSIS_EXCL_UNCATEGORIZED) || excl.has(ANALYSIS_EXCL_UNCATEGORIZED)) {
    rows.push({ key: ANALYSIS_EXCL_UNCATEGORIZED, name: NO_CATEGORY, total: totals.get(ANALYSIS_EXCL_UNCATEGORIZED) || 0 })
  }
  // A category deleted while still excluded would otherwise be un-uncheckable.
  for (const id of excl) {
    if (!rows.some(r => r.key === id)) rows.push({ key: id, name: _analysisExclLabel(id), total: totals.get(id) || 0 })
  }

  _exclRowMap = {}
  const rowHtml = (r, i) => {
    const cid = 'exclRow' + i
    _exclRowMap[cid] = r.key
    return `
      <label class="excl-row" for="${cid}">
        <input type="checkbox" id="${cid}" ${excl.has(r.key) ? 'checked' : ''}>
        <span class="excl-row-name">${escHtml(r.name)}</span>
        <span class="excl-row-amt">${r.total ? formatCurrency(r.total) : '—'}</span>
      </label>`
  }
  // Two groups, each alphabetical by name: a category with no spend this
  // period is not what the user came here to neutralize, but it still has to
  // be listed — a category left checked from another period must always have a
  // row to uncheck.
  const spent = rows.filter(r => r.total !== 0)
  const idle  = rows.filter(r => r.total === 0)
  let n = 0
  const section = (title, list) => list.length === 0 ? ''
    : `<div class="excl-group-title">${title}</div>${list.map(r => rowHtml(r, n++)).join('')}`
  const html = section('הוצאות בתקופה', spent) + section('ללא הוצאה בתקופה', idle)

  body.innerHTML = `
    <p class="excl-help">קטגוריות מסומנות יוצאו מכל חישובי הניתוח — כרטיסי הסיכום, הגרפים, הפירוט והמגמה — כאילו הכסף לא יצא. הנתונים עצמם לא משתנים, וגם לא לוח הבקרה.</p>
    <div class="excl-presets">
      <button class="btn-ghost" onclick="_exclSelectSavings()">סימון חסכונות והשקעות</button>
      <button class="btn-ghost" onclick="_exclSelectNone()">ניקוי הסימון</button>
    </div>
    <div class="excl-list">${html || '<p style="color:var(--text-muted);font-size:.85rem;text-align:center;padding:1.5rem">אין קטגוריות הוצאה</p>'}</div>`
  modal.classList.add('open')
}

function closeAnalysisExcludeModal() {
  const modal = document.getElementById('analysisExcludeModal')
  if (modal) modal.classList.remove('open')
}

function _exclSetChecked(keys) {
  const want = new Set(keys)
  Object.entries(_exclRowMap).forEach(([cid, key]) => {
    const el = document.getElementById(cid)
    if (el) el.checked = want.has(key)
  })
}

// The isSavings flag is already the app's definition of "money I kept, not
// money I consumed" — reuse it instead of matching on category names.
function _exclSelectSavings() {
  _exclSetChecked(getCategories().filter(c => c.type === 'expense' && c.isSavings).map(c => c.id))
}
function _exclSelectNone() { _exclSetChecked([]) }

function applyAnalysisExcludeModal() {
  const picked = Object.entries(_exclRowMap)
    .filter(([cid]) => { const el = document.getElementById(cid); return el && el.checked })
    .map(([, key]) => key)
  saveAnalysisExcludedCats(picked)
  closeAnalysisExcludeModal()
  _drawAnalysis()
}

// The bars are the legend of the ring beside them.
const SPLIT_ROWS = 8
function _renderExpenseSplit(periodTx) {
  const { rows, total } = expensesByCategory(periodTx)
  const refunds = refundBucketLineHTML(refundBreakdownByCategory(periodTx))
  const ring = document.getElementById('expenseRing')
  ring.style.display = rows.length ? '' : 'none'
  // One row more is shown rather than hidden behind "one more category".
  const shown = rows.length > SPLIT_ROWS + 1 ? rows.slice(0, SPLIT_ROWS) : rows
  const rest = rows.slice(shown.length)
  document.getElementById('expenseBreakdown').innerHTML = spendingGapNote(periodTx, total) + (rows.length ? '' : '<p class="empty-line">אין הוצאות בתקופה הזו</p>')
    + shown.map(r => catBarHTML(r, total)).join('')
    + (rest.length ? `<details class="cat-more"><summary>עוד ${rest.length} קטגוריות, ${formatCurrency(rest.reduce((s, r) => s + r.total, 0))}</summary>${rest.map(r => catBarHTML(r, total)).join('')}</details>` : '')
    + refunds
  if (!rows.length) { _pieChart = null; return }
  document.getElementById('expenseRingTotal').innerHTML = formatCurrency(total)
  _pieChart = drawChart('expensePieChart', {
    type: 'doughnut',
    data: {
      labels: rows.map(r => r.name),
      datasets: [{ data: rows.map(r => r.total), backgroundColor: rows.map(r => r.color), borderWidth: 2, borderColor: CHART_COLORS.surface }],
    },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '70%',
      onClick: (_e, items) => { if (items.length) goToTransactionsByCategory(rows[items[0].index].catId) },
      onHover: (e, items) => { e.native.target.style.cursor = items.length ? 'pointer' : 'default' },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ` ${c.label}: ${formatCurrencyPlain(c.raw)}` } } },
    },
  })
}

// Transactions of one category. '__none__' is the ones without any.
function goToTransactionsByCategory(catId) {
  openTransactions({ category: catId })
}

function _renderIncomeBreakdown(periodTx) {
  const { rows, total } = incomeByCategory(periodTx)
  const capital = getCapitalIncomeCategoryIds()
  const tag = r => capital.has(r.catId) ? ` <span class="cat-capital-badge" title="הכנסה הונית: לא נספרת באחוז החיסכון">הונית</span>` : ''
  document.getElementById('incomeBreakdown').innerHTML = rows.map(r => catBarHTML(r, total, tag(r))).join('')
    || '<p class="empty-line">אין הכנסות בתקופה הזו</p>'
}

function _renderYoY(all, period) {
  const el = document.getElementById('yoyTable'), box = document.getElementById('yoyChartBox')
  const c = comparePeriods(all, period, 12)
  const has = !!c && c.prev.length > 0
  if (box) box.style.display = has ? '' : 'none'
  if (!has) {
    el.innerHTML = `<p class="empty-line">${c ? `אין נתונים להשוואה: לא נמצאו עסקאות ${comparisonLabel({ ...c, partial: false }, 12).replace('מול ', 'מ-')}` : 'אין עדיין נתונים לתקופה הזו'}</p>`
    return
  }
  const cur = periodFigures(c.cur), prev = periodFigures(c.prev)
  const rows = [['הכנסות', 'income', true], ['הוצאות', 'expenses', false], ['החזרים', 'refunds', true], ['נטו', 'net', true]]
    .filter(([, key]) => key !== 'refunds' || cur.refunds > 0 || prev.refunds > 0)
  const change = (key, goodUp) => {
    const pct = pctChange(cur[key], prev[key])
    if (pct === null) return '<div class="yoy-muted">—</div>'
    return `<div class="${pct === 0 ? 'yoy-muted' : (pct > 0) === goodUp ? 'income-color' : 'expense-color'}">${pct === 0 ? 'ללא שינוי' : `<bdi dir="ltr">${pct > 0 ? '+' : '−'}${Math.abs(pct)}%</bdi>`}</div>`
  }
  el.innerHTML = `
    <div class="yoy-grid">
      <div></div><div class="yoy-head">עכשיו</div><div class="yoy-head">שנה קודם</div><div class="yoy-head">שינוי</div>
      ${rows.map(([label, key, goodUp]) => `
        <div class="yoy-label">${label}</div><div>${formatCurrency(cur[key])}</div><div class="yoy-muted">${formatCurrency(prev[key])}</div>${change(key, goodUp)}`).join('')}
    </div>
    <p class="gap-note">${comparisonLabel(c, 12)}</p>`
  if (!box) return
  const font = { family: CHART_COLORS.font, size: 11 }
  const set = (label, f, color) => ({ label, data: rows.map(([, key]) => f[key]), backgroundColor: color, borderRadius: 6, borderSkipped: false })
  _yoyChart = drawChart('yoyChart', {
    type: 'bar',
    data: { labels: rows.map(r => r[0]), datasets: [set('שנה קודם', prev, CHART_COLORS.mutedBg), set('עכשיו', cur, CHART_COLORS.accentBg)] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: CHART_COLORS.ticks, font, boxWidth: 12, padding: 16 } },
        tooltip: { callbacks: { label: x => ` ${x.dataset.label}: ${formatCurrencyPlain(x.raw)}` } },
      },
      scales: {
        x: { ticks: { color: CHART_COLORS.ticks, font }, grid: { display: false }, border: { display: false } },
        y: { ticks: { color: CHART_COLORS.ticks, font, callback: formatAxisMoney }, grid: { color: CHART_COLORS.grid }, border: { display: false } },
      },
    },
  })
}

function _renderCashFlowStatement(all, period, exclActive) {
  // Checking + cash only: those balances mirror imported bank data. Refunds have
  // a line of their own — both sides are real cash movements.
  const f = cashFlow(all, period)
  const line = (label, amount, cls = '') => Math.abs(amount) < .005 ? ''
    : `<div class="cf-row ${cls}"><span>${label}</span><span>${formatCurrency(amount, { sign: true })}</span></div>`
  document.getElementById('cashFlowStatement').innerHTML = `
    <div class="cf-row"><span>יתרת עו"ש ומזומן בתחילת התקופה, ${formatDate(period.start)}</span><span style="font-weight:700">${formatCurrency(f.opening)}</span></div>
    <div class="cf-row cf-income"><span>הכנסות</span><span>${formatCurrency(f.income, { sign: true })}</span></div>
    <div class="cf-row cf-expense"><span>הוצאות</span><span>${formatCurrency(-f.expenses)}</span></div>
    ${line('החזרים', f.refunds, 'cf-refund')}
    <div class="cf-row cf-net"><span>הכנסות פחות הוצאות</span><span>${formatCurrency(f.net, { sign: true })}</span></div>
    ${line('העברות בין חשבונות', f.transfers)}
    ${line('כסף של אחרים', f.others)}
    ${line('התאמות יתרה', f.adjustments)}
    ${line('עסקאות ששויכו לחודש אחר', f.shifted)}
    <div class="cf-row cf-total"><span>יתרת עו"ש ומזומן בסוף התקופה, ${formatDate(period.end)}</span><span>${formatCurrency(f.closing)}</span></div>
    ${exclActive ? '<p class="cf-note">הקטגוריות שהוצאת מהניתוח נספרות כאן, כי היתרות הן כסף שיצא ונכנס בפועל.</p>' : ''}
  `
}

// Grouped by the name on screen, so names the user joined count as one. The
// amounts are the ones the category split counts: a card payment whose purchases
// are listed is not a vendor.
let _topVendorMap = {}   // v0, v1… → display name: Hebrew does not survive inside onclick

function expensesByVendor(txs) {
  const accs = analysisExpenseSavingsInvestIds(), detail = ccDetailByBill(), by = new Map()
  for (const t of txs) {
    const spent = analysisExpenseAmount(t, accs, detail)
    if (spent <= 0) continue
    const raw = (t.vendor || '').trim(), name = resolveVendor(raw, t.amount, getTxAliasDay(t)) || raw || '—'
    if (!by.has(name)) by.set(name, { name, total: 0, count: 0, raw: new Set() })
    const row = by.get(name)
    row.total += spent; row.count++; row.raw.add(raw)
  }
  return [...by.values()].sort((a, b) => b.total - a.total)
}

function getHiddenTopVendors() { return DB.get('finHiddenTopVendors', []) }

function toggleTopVendor(idx) {
  const name = _topVendorMap[idx], hidden = getHiddenTopVendors()
  DB.set('finHiddenTopVendors', hidden.includes(name) ? hidden.filter(n => n !== name) : [...hidden, name])
  _drawAnalysis()
}

function _renderTopVendors(periodTx) {
  const hiddenNames = getHiddenTopVendors()
  const all = expensesByVendor(periodTx)
  const rows = all.filter(r => !hiddenNames.includes(r.name)).slice(0, 10)
  // Hidden ones with nothing in this period are listed too, or they could not be brought back.
  const hidden = hiddenNames.map(name => all.find(r => r.name === name) || { name, total: 0, count: 0, raw: new Set() })
  _topVendorMap = {}
  const row = (r, i, isHidden) => {
    const id = `v${i}`
    _topVendorMap[id] = r.name
    const joined = r.raw.size > 1 ? ` · ${r.raw.size} שמות שאוחדו` : ''
    return `<div class="vendor-row">
      <button type="button" class="vendor-open" onclick="openVendorDrillByIdx('${id}')">
        ${UK_vendorAvatar(r.name, { size: 34 })}
        <span class="vendor-text"><span class="vendor-name">${escHtml(r.name)}</span><span class="vendor-sub">${r.count ? countOf(r.count, 'עסקה אחת', 'עסקאות') + joined : 'אין עסקאות בתקופה הזו'}</span></span>
        ${r.total ? `<span class="vendor-sum">${formatCurrency(r.total)}</span>` : ''}
      </button>
      ${isHidden
        ? `<button type="button" class="card-link" onclick="toggleTopVendor('${id}')">החזרה לרשימה</button>`
        : `<button type="button" class="vendor-hide-btn" onclick="toggleTopVendor('${id}')" title="הסתרה מהרשימה" aria-label="הסתרת ${escAttr(r.name)} מהרשימה">✕</button>`}
    </div>`
  }
  document.getElementById('topVendors').innerHTML = (rows.map((r, i) => row(r, i, false)).join('') || '<p class="empty-line">אין הוצאות בתקופה הזו</p>')
    + (hidden.length ? `<details class="cat-more"><summary>${countOf(hidden.length, 'ספק מוסתר אחד', 'ספקים מוסתרים')}</summary>${hidden.map((r, i) => row(r, rows.length + i, true)).join('')}</details>` : '')
}

// ===== ONE VENDOR =====
// By the name on screen, so everything the user counts as the same vendor is
// here, from every account and of every type.
let _vendorDrill = null   // { name, range, from, to }: from/to are what was typed
const VENDOR_RANGES = [['3m', '3 חודשים'], ['6m', '6 חודשים'], ['12m', '12 חודשים'], ['all', 'הכול'], ['custom', 'טווח מותאם']]

function openVendorDrillByIdx(idx) {
  if (_topVendorMap[idx]) openVendorDrill(_topVendorMap[idx])
}

function openVendorDrill(name) {
  _vendorDrill = { name, range: '12m', from: '', to: '' }
  _renderVendorDrill()
  document.getElementById('vendorDrillModal').classList.add('open')
}

function closeVendorDrill() {
  document.getElementById('vendorDrillModal').classList.remove('open')
  _vendorDrill = null
}

function setVendorDrillRange(range) {
  _vendorDrill.range = range
  _renderVendorDrill()
}

function applyVendorDrillCustom() {
  _vendorDrill.from = document.getElementById('vendorDrillFrom').value
  _vendorDrill.to = document.getElementById('vendorDrillTo').value
  _renderVendorDrill()
}

function _vendorDrillPeriod() {
  const { range, from, to } = _vendorDrill, today = _iso(new Date())
  const months = { '3m': 3, '6m': 6, '12m': 12 }[range]
  if (months) return { start: _monthsEarlier(today, months), end: today }
  if (range === 'all' || (!from && !to)) return { start: '0000-01-01', end: '9999-12-31' }
  const { period, error } = parseCustomPeriod(from, to)
  return period || { start: '9999-12-31', end: '0000-01-01', error }
}

function _renderVendorDrill() {
  if (!_vendorDrill) return
  const { name, range, from, to } = _vendorDrill
  document.getElementById('vendorDrillTitle').textContent = name
  const mine = getTransactions().filter(t => (resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '').trim() === name)
  const raw = [...new Set(mine.map(t => (t.vendor || '').trim()).filter(Boolean))]
  const { start, end, error } = _vendorDrillPeriod()
  const rows = mine.filter(t => t.date && t.date >= start && t.date <= end).sort((a, b) => b.date.localeCompare(a.date))
  const total = rows.reduce((s, t) => s + mineAmount(t), 0)
  const accounts = new Map(getAccounts().map(a => [a.id, a.name]))
  const alias = getVendorAliases().find(a => a.displayName === name)
  const stat = (label, value) => `<div><span class="drill-stat-label">${label}</span><span class="drill-stat-val">${value}</span></div>`
  document.getElementById('vendorDrillBody').innerHTML = `
    <div class="period-presets">${VENDOR_RANGES.map(([key, label]) => `<button class="period-btn ${range === key ? 'active' : ''}" onclick="setVendorDrillRange('${key}')">${label}</button>`).join('')}</div>
    ${range === 'custom' ? `<div class="period-custom open">
      <label class="form-label" for="vendorDrillFrom">מתאריך</label>
      <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" id="vendorDrillFrom" value="${from}" oninput="_onDateMaskInput(this)">
      <label class="form-label" for="vendorDrillTo">עד תאריך</label>
      <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" id="vendorDrillTo" value="${to}" oninput="_onDateMaskInput(this)">
      <button class="btn-primary" onclick="applyVendorDrillCustom()">הצגה</button>
      <span class="error-msg" role="alert">${error || ''}</span>
    </div>` : ''}
    <div class="drill-stats">
      ${stat('עסקאות', rows.length)}${stat('סך הכול', formatCurrency(total))}${rows.length ? stat('ממוצע לעסקה', formatCurrency(total / rows.length)) : ''}
      ${rows.length ? stat('תאריכים', rows.length > 1 ? `${formatDate(rows[rows.length - 1].date)} עד ${formatDate(rows[0].date)}` : formatDate(rows[0].date)) : ''}
    </div>
    <div class="drill-names">
      ${raw.length > 1 ? `<div>${raw.length} שמות שמוצגים כספק אחד: ${raw.map(r => `<span class="vendor-raw-chip">${escHtml(r)}</span>`).join(' ')}</div>` : ''}
      <button class="btn-ghost btn-sm" onclick="editDrillAlias()">${alias ? 'עריכת האיחוד' : 'שינוי השם או איחוד עם ספק אחר'}</button>
    </div>
    ${!rows.length ? '<p class="empty-line">אין עסקאות בטווח הזה</p>' : `<div class="table-scroll"><table class="data-table">
      <thead><tr><th>תאריך</th><th>השם בדוח</th><th>חשבון</th><th>קטגוריה</th><th class="num">סכום</th></tr></thead>
      <tbody>${rows.map(t => {
        const cat = getCategoryById(t.categoryId)
        return `<tr>
          <td>${formatDate(t.date)}</td><td class="drill-raw">${escHtml(t.vendor || '—')}</td><td class="drill-acc">${escHtml(accounts.get(t.accountId) || '—')}</td>
          <td class="drill-cat">${cat ? `${catIconHTML(cat)} ${escHtml(cat.name)}` : NO_CATEGORY}</td>
          <td class="num ${t.amount > 0 ? 'amount-inc' : 'amount-exp'}">${formatCurrency(t.amount, { sign: true })}${shareTagHTML(t)}</td>
        </tr>`
      }).join('')}</tbody>
    </table></div>`}`
}

async function editDrillAlias() {
  const { name } = _vendorDrill
  const alias = getVendorAliases().find(a => a.displayName === name)
  const raw = [...new Set(getTransactions().filter(t => resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) === name).map(t => (t.vendor || '').trim()).filter(Boolean))]
  const saved = await openAliasForm(alias?.id, { displayName: name, patterns: raw })
  if (saved && _vendorDrill) _vendorDrill.name = saved
  _renderVendorDrill()
  _drawAnalysis()
}

// ===== CHAT =====
let _chatTurns = []        // { q, a, failed }: a turn without `a` is still being answered
const CHAT_MEMORY = 6      // earlier questions sent along, so "and last month?" is understood
// Off by default: every question sends data, and the deep mode sends four times as much.
let _chatDeepMode = false
function toggleChatDeep(el) { _chatDeepMode = !!el.checked }

async function sendChat() {
  const input = document.getElementById('chatInput')
  const q = input.value.trim()
  if (!q || _chatTurns.some(t => t.a === undefined)) return
  const apiKey = getApiKey()
  if (!apiKey) { toast('כדי לשאול צריך מפתח Gemini', { type: 'error', action: { label: 'להגדרות', onClick: () => openSettingsTab('api') } }); return }

  const said = (role, text) => ({ role, parts: [{ text }] })
  const before = _chatTurns.filter(t => !t.failed).slice(-CHAT_MEMORY).flatMap(t => [said('user', t.q), said('model', t.a)])
  const turn = { q }
  _chatTurns.push(turn)
  input.value = ''
  _renderChat()
  try {
    const data = await callGemini(apiKey, { contents: [...before, said('user', _buildChatContext(q))], generationConfig: { temperature: 0.3 } })
    turn.a = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('')
    if (!turn.a) throw new Error('לא התקבלה תשובה')
  } catch (e) {
    turn.failed = true
    turn.a = errorText(e)
  }
  _renderChat()
}

// The model answers in Markdown. These are the parts it uses; everything else
// stays text. Escaped first, so an answer can never carry markup of its own.
function chatHTML(text) {
  const inline = s => escHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*\*/g, '')
  const out = []
  let open = ''
  const close = () => { if (open) out.push(`</${open}>`); open = '' }
  for (const line of String(text).split('\n')) {
    const s = line.trim()
    const item = s.match(/^(?:[-*•]|(\d+)[.)])\s+(.+)$/), cells = s.match(/^\|(.+)\|$/)
    if (!s) continue
    if (item) {
      const tag = item[1] ? 'ol' : 'ul'
      if (open !== tag) { close(); out.push(item[1] ? `<ol start="${item[1]}">` : '<ul>'); open = tag }
      out.push(`<li>${inline(item[2])}</li>`)
    } else if (cells) {
      if (/^[\s|:-]+$/.test(s)) continue
      const cell = open === 'table' ? 'td' : 'th'
      if (open !== 'table') { close(); out.push('<table>'); open = 'table' }
      out.push(`<tr>${cells[1].split('|').map(c => `<${cell}>${inline(c.trim())}</${cell}>`).join('')}</tr>`)
    } else {
      close()
      const head = s.match(/^#{1,6}\s+(.+)$/)
      out.push(head ? `<h4>${inline(head[1])}</h4>` : /^([-*_])\1{2,}$/.test(s) ? '' : `<p>${inline(s)}</p>`)
    }
  }
  close()
  return out.join('')
}

function _renderChat() {
  const el = document.getElementById('chatMessages')
  if (!el) return   // the answer came after the user moved to another screen
  el.innerHTML = _chatTurns.map(t => `
    <div class="chat-msg user">${escHtml(t.q)}</div>
    <div class="chat-msg ai ${t.failed ? 'chat-failed' : ''}">${t.a === undefined ? '<span class="spinner spinner-sm" role="status" aria-label="ממתין לתשובה"></span>' : t.failed ? `לא הצלחתי לענות: ${escHtml(t.a)}` : chatHTML(t.a)}</div>`).join('')
    || '<p class="empty-line">למשל: על מה הוצאתי יותר מהרגיל החודש?</p>'
  el.scrollTop = el.scrollHeight
}

function _buildChatContext(question) {
  const today = new Date()
  const todayIso = _iso(today)
  const period = getActivePeriod()
  const all = getTransactions()
  const cats = getCategories()
  const accs = getAccounts()
  const catName = id => (cats.find(c => c.id === id)?.name) || NO_CATEGORY
  const accInfo = id => accs.find(a => a.id === id)

  const byMonth = {}
  for (const t of all) {
    const em = getTxEffectiveMonth(t)
    if (!em) continue
    if (!byMonth[em]) byMonth[em] = { income: 0, expense: 0, refund: 0, count: 0 }
    byMonth[em].income += countedIncomeAmount(t)
    byMonth[em].expense += countedExpenseAmount(t)
    byMonth[em].refund += countedRefundAmount(t)
    byMonth[em].count++
  }
  // Deep mode widens both the monthly horizon and the raw-transaction window.
  const deep = _chatDeepMode
  const monthsBack = deep ? 24 : 12
  const windowDays = deep ? 540 : 120
  const rowCap = deep ? 1500 : 400
  const months = Object.keys(byMonth).sort().slice(-monthsBack)
  const monthlyLines = months.map(m => {
    const b = byMonth[m]
    const net = b.income - b.expense + b.refund
    const ref = b.refund > 0 ? `, החזרים ${Math.round(b.refund)}` : ''
    return `${m}: הכנסות ${Math.round(b.income)}, הוצאות ${Math.round(b.expense)}${ref}, נטו ${net >= 0 ? '+' : ''}${Math.round(net)} (${b.count} עסקאות)`
  })

  // Deep mode only: a month × category expense table over the whole horizon.
  // Unlike the raw-transaction list (which is row-capped), this is aggregated,
  // so it gives complete, gap-free coverage of every month at category
  // resolution for a tiny token cost. Uses analysisExpenseAmount so CC lump
  // payments aren't double-counted against their itemized detail rows.
  let catLines = []
  if (deep) {
    const monthSet = new Set(months)
    const windowTx = all.filter(t => monthSet.has(getTxEffectiveMonth(t)))
    const savingsInvestIds = (typeof analysisExpenseSavingsInvestIds === 'function') ? analysisExpenseSavingsInvestIds() : new Set()
    const ccDetailWin = ccDetailByBill()
    const catByMonth = {}
    for (const t of windowTx) {
      const amt = analysisExpenseAmount(t, savingsInvestIds, ccDetailWin)
      if (!amt) continue
      const em = getTxEffectiveMonth(t)
      const cn = catName(t.categoryId)
      if (!catByMonth[em]) catByMonth[em] = {}
      catByMonth[em][cn] = (catByMonth[em][cn] || 0) + amt
    }
    catLines = months.map(m => {
      const row = catByMonth[m]
      if (!row) return `${m}: —`
      const parts = Object.entries(row).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${Math.round(v)}`)
      return `${m}: ${parts.join(' · ')}`
    })
  }

  const accBalances = accs.map(a => {
    const bal = (typeof getAccountBalance === 'function') ? Math.round(getAccountBalance(a.id)) : 0
    return `${a.name} [${a.type}]: ${bal} ₪`
  })

  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - windowDays)
  const cutoffIso = _iso(cutoff)
  const recentRaw = all.filter(t => t.date && t.date >= cutoffIso && t.type !== 'transfer')
  const recent = recentRaw
    .filter(t => !shouldDropCcLump(t) && txShare(t).mode !== 'none')
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
    .slice(0, rowCap)
    .map(t => {
      const acc = accInfo(t.accountId)
      const aliasDay = (typeof getTxAliasDay === 'function') ? getTxAliasDay(t) : null
      const vendor = (typeof resolveVendor === 'function')
        ? (resolveVendor(t.vendor, t.amount, aliasDay) || t.vendor || '')
        : (t.vendor || '')
      return {
        date: t.date,
        effMonth: getTxEffectiveMonth(t),
        amount: Math.round(t.amount < 0 ? -spentAmount(t) : mineAmount(t)),
        vendor: vendor,
        category: catName(t.categoryId),
        account: acc ? `${acc.name}/${acc.type}` : '—',
        type: t.type || 'normal',
      }
    })

  const periodTx = filterByEffectivePeriod(all, period)
  const periodInc = sumIncome(periodTx)
  const periodExp = sumExpenses(periodTx)
  const periodRef = sumRefunds(periodTx)
  const checkingBalance = (typeof getCheckingCashBalance === 'function') ? getCheckingCashBalance() : 0

  return `אתה יועץ פיננסי אישי דובר עברית. ענה בעברית, תמציתי ומקצועי. השתמש בכל הנתונים שמצורפים. אם המשתמש שואל על חודש או טווח שלא תואמים לתקופת הצפייה הפעילה, הסתמך על "סיכום חודשי" ו"עסקאות אחרונות" — אל תגביל את עצמך לתקופה הפעילה.

תאריך היום: ${todayIso}
תקופת הצפייה בממשק כעת: ${period.label || ''} (${period.start} → ${period.end})
סיכום התקופה הפעילה (לפי P&L, חודש חיוב אפקטיבי): הכנסות ${Math.round(periodInc)} ₪, הוצאות ${Math.round(periodExp)} ₪, החזרים ${Math.round(periodRef)} ₪, נטו ${Math.round(periodInc - periodExp + periodRef)} ₪
החזרים הם זרם שלישי: אינם הכנסה ואינם מקטינים את ההוצאות המוצגות (ההוצאות ברוטו), אבל נספרים בנטו ובתזרים. נטו = הכנסות − הוצאות + החזרים.
יתרת עו"ש+מזומן כיום: ${Math.round(checkingBalance)} ₪

יתרות חשבונות (כל סוגי החשבונות):
${accBalances.join('\n')}

סיכום חודשי — עד ${monthsBack} חודשים אחרונים שיש בהם נתונים (effMonth = חודש חיוב אפקטיבי; חיובי אשראי משויכים לחודש שבו ירדו בעו"ש):
${monthlyLines.join('\n')}
${deep ? `\nפירוט חודשי לפי קטגוריה (הוצאות, ${monthsBack} חודשים, כיסוי מלא ללא חיתוך; analysisExpenseAmount — בלי כפל-ספירה של חיובי אשראי מרוכזים):\n${catLines.join('\n')}\n` : ''}
${deep ? 'מצב ניתוח מעמיק מופעל — נתח לעומק, כולל מגמות ארוכות טווח.\n' : ''}עסקאות ${windowDays} הימים האחרונים, ללא העברות (${recent.length} שורות; amount חיובי = הכנסה, שלילי = הוצאה, type=refund עם amount חיובי = החזר — זרם נפרד, לא הכנסה ולא הקטנת הוצאה):
${JSON.stringify(recent)}

שאלת המשתמש: ${question}`
}
