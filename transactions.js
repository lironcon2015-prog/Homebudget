let _txPage = 0
const TX_PAGE_SIZE = 40

// formatCurrency with the ₪ and the agorot a size down.
function _richAmount(n) {
  const [, sign, whole, dec] = formatCurrencyPlain(n, { sign: true }).match(/([−+]?)₪(.*)(\.\d\d)/)
  return `<span class="cur" dir="ltr">${sign}<span class="amt-sym">₪</span><span class="amt-int">${whole}</span><span class="amt-dec">${dec}</span></span>`
}

// Bulk-select mode: when on, each row gets a checkbox and a toolbar lets
// the user merge them into a manual recurring group. Tx that belong to a
// manual group (`recurringGroupId`) STAY in the list (with a link chip) —
// they only appear merged on the recurring screen.
let _txSelectMode = false
let _txSelected   = new Set()

// When viewing from a specific account, mirror-side transactions
// (CC payments / transfers to savings) affect the account's balance
// with the opposite sign. These helpers flip the perspective.
function _txIsMirrorFor(t, accountId) {
  return !!accountId && t.accountId !== accountId &&
    (t.ccPaymentForAccountId === accountId || t.transferAccountId === accountId)
}
function _txViewAmount(t, accountId) {
  return _txIsMirrorFor(t, accountId) ? -t.amount : t.amount
}

// "Advanced" filter panel — amount range, installment, standing-order — is
// collapsed by default so the main filters-bar stays uncluttered. We persist
// the open/closed state per session via a module-level flag (not localStorage)
// so it resets on reload but survives screen navigation in a single session.
let _txAdvOpen = false

// Contextual "back" bar shown when the transactions screen was opened by drilling
// in from another screen (e.g. the suspicious-transactions card). `_txPendingBack`
// is set by the caller right before navigate('transactions'); the next full render
// consumes it into `_txBackContext` (so it survives in-screen redraws but clears
// when the user enters transactions normally via a tab).
let _txPendingBack = null
let _txBackContext = null
function txSetReturnContext(ctx) { _txPendingBack = ctx }
function _txConsumeBack() { _txBackContext = _txPendingBack; _txPendingBack = null }
function _txBackBarHTML() {
  if (!_txBackContext) return ''
  const lbl = _txBackContext.label ? ` · ${escHtml(_txBackContext.label)}` : ''
  return `<div class="tx-back-bar"><button class="tx-back-btn" onclick="txBack()">→ חזרה</button><span class="tx-back-lbl">${_txBackContext.fromLabel || 'חזרה'}${lbl}</span></div>`
}
function txBack() {
  const c = _txBackContext; _txBackContext = null
  const s = document.getElementById('txSearch'); if (s) s.value = ''
  if (c && typeof c.onBack === 'function') { c.onBack(); return }
  if (typeof navigate === 'function') navigate(c && c.screen ? c.screen : 'dashboard')
}

function renderTransactions() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_renderTransactions === 'function') return M_renderTransactions()
  _txConsumeBack()
  const bb = document.getElementById('txBackBar'); if (bb) bb.innerHTML = _txBackBarHTML()
  _txPage = 0
  renderPeriodSelector('txPeriodSelector', () => { _txPage = 0; _drawTxTable() })
  _buildTxAccountFilter()
  _buildTxCategoryFilter()
  _buildTxFlowFilter()
  _syncTxAdvPanelVisibility()
  _drawTxTable()
}

function _syncTxAdvPanelVisibility() {
  const panel = document.getElementById('txAdvPanel')
  const btn   = document.getElementById('txAdvToggleBtn')
  if (!panel || !btn) return
  panel.style.display = _txAdvOpen ? 'grid' : 'none'
  const activeCount = _countActiveAdvFilters()
  btn.textContent = `סינון נוסף${activeCount > 0 ? ` (${activeCount})` : ''} ${_txAdvOpen ? '▲' : '▼'}`
  btn.setAttribute('aria-expanded', String(_txAdvOpen))
  btn.classList.toggle('has-active', activeCount > 0)
}

function _countActiveAdvFilters() {
  const ids = ['txAmountMin', 'txAmountMax', 'txFlowFilter']
  let n = 0
  for (const id of ids) {
    const v = document.getElementById(id)?.value
    if (v !== undefined && v !== null && String(v).trim() !== '') n++
  }
  if (document.getElementById('txInstallmentFilter')?.checked) n++
  if (document.getElementById('txStandingOrderFilter')?.checked) n++
  return n
}

function toggleTxAdvFilters() {
  _txAdvOpen = !_txAdvOpen
  _syncTxAdvPanelVisibility()
}

function _onTxAdvChange() {
  _txPage = 0
  _syncTxAdvPanelVisibility()
  _drawTxTable()
}

// The fields have the same ids on the phone, so both layouts clear them here.
function _resetTxFields(ids) {
  ids.forEach(id => {
    const el = document.getElementById(id)
    if (!el) return
    if (el.type === 'checkbox') el.checked = false
    else el.value = id === 'txTypeFilter' ? 'all' : ''
  })
}
const TX_ADV_FIELDS = ['txFlowFilter', 'txAmountMin', 'txAmountMax', 'txInstallmentFilter', 'txStandingOrderFilter']
const TX_MAIN_FIELDS = ['txSearch', 'txTypeFilter', 'txAccountFilter', 'txCategoryFilter']

function clearTxAdvFilters() { _resetTxFields(TX_ADV_FIELDS); _onTxAdvChange() }

function clearTxFilters() {
  _resetTxFields([...TX_MAIN_FIELDS, ...TX_ADV_FIELDS])
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI) M_txReset()
  else _onTxAdvChange()
}

// Every jump from another screen into a filtered list. The fields are cleared
// first, or a filter left from last time hides rows the caller counted.
function openTransactions({ category = '', search = '', type = 'all', account = '', period = null, back = null } = {}) {
  if (period) setActivePeriod(period)
  if (_currentScreen && _currentScreen !== 'transactions') {
    txSetReturnContext({ screen: _currentScreen, fromLabel: 'חזרה', label: category ? getCategoryById(category)?.name : '', ...back })
  }
  _txBillFor = period || category ? _periodKey(getActivePeriod()) : ''
  navigate('transactions')
  _resetTxFields([...TX_MAIN_FIELDS, ...TX_ADV_FIELDS])
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v }
  set('txCategoryFilter', category); set('txSearch', search); set('txTypeFilter', type); set('txAccountFilter', account)
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI) M_txReset()
  else _onTxAdvChange()
}

function _txHasFilters() {
  return [...TX_MAIN_FIELDS, ...TX_ADV_FIELDS].some(id => {
    const el = document.getElementById(id)
    return el && (el.type === 'checkbox' ? el.checked : el.value && el.value !== 'all')
  })
}

function _txEmptyHTML() {
  return emptyStateHTML(_txHasFilters() ? {
    icon: uiIcon('search', 30, 'var(--text-muted)'),
    title: 'אין עסקאות שמתאימות לסינון',
    text: 'בתקופה שנבחרה.',
    actions: [{ label: 'ניקוי הסינון', onclick: 'clearTxFilters()', primary: true }],
  } : {
    icon: uiIcon('receipt', 30, 'var(--text-muted)'),
    title: 'אין עסקאות בתקופה הזו',
    text: 'אפשר לייבא דוח, להוסיף עסקה ידנית או לבחור תקופה אחרת.',
    actions: [
      { label: 'ייבוא דוחות', onclick: "navigate('import')", primary: true },
      { label: 'עסקה חדשה', onclick: 'addManualTransaction()' },
    ],
  })
}

function _buildTxCategoryFilter() {
  const sel = document.getElementById('txCategoryFilter')
  if (!sel) return
  const cur = sel.value
  const cats = getCategoriesSorted()
  const expCats = cats.filter(c => c.type === 'expense')
  const incCats = cats.filter(c => c.type === 'income')
  const opt = c => `<option value="${c.id}" ${c.id===cur?'selected':''}>${catIconText(c)} ${escHtml(c.name)}</option>`
  sel.innerHTML = `
    <option value="">כל הקטגוריות</option>
    <option value="__none__" ${cur==='__none__'?'selected':''}>— ללא קטגוריה —</option>
    <optgroup label="הוצאות">${expCats.map(opt).join('')}</optgroup>
    <optgroup label="הכנסות">${incCats.map(opt).join('')}</optgroup>`
}

function _buildTxAccountFilter() {
  const accs = getAccounts()
  const sel = document.getElementById('txAccountFilter')
  if (!sel) return
  const cur = sel.value
  sel.innerHTML = '<option value="">כל החשבונות</option>' +
    accs.map(a => `<option value="${a.id}" ${a.id===cur?'selected':''}>${escHtml(a.name)}</option>`).join('')
}

function _buildTxFlowFilter() {
  const sel = document.getElementById('txFlowFilter')
  if (!sel) return
  const nonLiquid = getAccounts().filter(a => !isLiquidAccount(a))
  const cur = sel.value
  sel.innerHTML = '<option value="">הכול</option>' +
    nonLiquid.map(a => `<option value="${a.id}" ${a.id===cur?'selected':''}>${escHtml(a.name)}</option>`).join('')
  const group = document.getElementById('txFlowGroup')
  if (group) group.style.display = nonLiquid.length === 0 ? 'none' : ''
}

// A month lists the bills of that month, so a purchase of 15/11 is under December.
// The user can list by the day of the purchase instead; the choice is kept on this
// device. Opened from a figure on another screen, the list is what the figure
// counted: by bill, until the period changes or the user leaves.
let _txBillFor = ''
const _periodKey = p => `${p.start}|${p.end}`
function _txIsByDate() {
  const p = getActivePeriod()
  return localStorage.getItem('txByPurchaseDate') === '1' && _txBillFor !== _periodKey(p) && !isDayRange(p)
}
function _txPeriodRows() {
  const p = getActivePeriod()
  return _txIsByDate() ? _txBoughtIn(p) : filterByEffectivePeriod(getTransactions(), p)
}
function _txBoughtIn(p) {
  const months = new Set(monthsInPeriod(p))
  return getTransactions().filter(t => months.has(String(t.date || '').slice(0, 7)))
}
function txShowByDate(on) {
  if (on) localStorage.setItem('txByPurchaseDate', '1')
  else localStorage.removeItem('txByPurchaseDate')
  _txBillFor = ''
  _txPage = 0
  _drawTxTable()
}
// A range that cuts a month is by date anyway, and without a card there is no difference.
function _drawTxBasis() {
  const el = document.getElementById('txBasis')
  if (!el) return
  const on = _txIsByDate(), btn = (label, byDate) => `<button type="button" class="${on === byDate ? 'active' : ''}" aria-pressed="${on === byDate}" onclick="txShowByDate(${byDate})">${label}</button>`
  const html = isDayRange(getActivePeriod()) || !getAccounts().some(a => a.type === 'credit_card') ? ''
    : `<span>קניות בכרטיס לפי</span><div class="seg-control" role="group" aria-label="קניות בכרטיס לפי">${btn('חודש חיוב', false)}${btn('תאריך קנייה', true)}</div>`
  keepFocus(el, () => { el.innerHTML = html })
}
function txSearchEverywhere() {
  const months = getTransactions().map(getTxEffectiveMonth).filter(Boolean).sort(), [a, b] = [months[0], months[months.length - 1]]
  setActivePeriod({ key: 'custom', label: 'כל התקופות', start: monthPeriod(a).start, end: monthPeriod(b).end })
  const text = document.getElementById('txSearch').value
  renderTransactions()
  document.getElementById('txSearch').value = text
  _drawTxTable()
}

// What fits the filters and is not in the list, and where it is. Without it a
// purchase that went to another month's bill looks as if it was never imported.
function _txElsewhereHTML(listed) {
  const p = getActivePeriod(), here = new Set(listed.map(t => t.id)), missing = rows => _getFiltered(rows).filter(t => !here.has(t.id))
  const note = (text, label, run) => `<p class="gap-note tx-elsewhere">${text} <button type="button" class="link-btn" onclick="${run}">${label}</button></p>`
  if (document.getElementById('txSearch')?.value.trim()) {
    const n = missing(getTransactions()).length
    return n ? note(`${countOf(n, 'תוצאה אחת נוספת נמצאת', 'תוצאות נוספות נמצאות')} בתקופות אחרות.`, 'חיפוש בכל התקופות', 'txSearchEverywhere()') : ''
  }
  if (isDayRange(p)) return ''
  if (_txIsByDate()) return '<p class="gap-note tx-elsewhere">הסכומים כאן לפי תאריך הקנייה, ולכן הם שונים משאר המסכים.</p>'
  const rows = missing(_txBoughtIn(p)), months = [...new Set(rows.map(getTxEffectiveMonth))].sort()
  if (!rows.length) return ''
  const one = rows.length === 1
  return `<p class="gap-note tx-elsewhere">${countOf(rows.length, 'עסקה אחת', 'עסקאות')} מהתאריכים האלה ${one ? 'שייכת' : 'שייכות'} ל${months.length > 1 ? 'חודשים אחרים' : `חודש ${formatMonth(months[0])}`}, לפי מועד החיוב.</p>`
}

function _getFiltered(from = _txPeriodRows()) {
  const search = (document.getElementById('txSearch')?.value || '').trim().toLowerCase()
  const type   = document.getElementById('txTypeFilter')?.value || 'all'
  const account = document.getElementById('txAccountFilter')?.value || ''
  const category = document.getElementById('txCategoryFilter')?.value || ''
  const flowAcc = document.getElementById('txFlowFilter')?.value || ''
  // As typed, so "1,250" is not 1. Empty or not a number: no limit.
  const amount = id => { const n = parseAmountValue(document.getElementById(id)?.value); return n === null ? null : Math.abs(n) }
  const amtMin = amount('txAmountMin'), amtMax = amount('txAmountMax')
  const onlyInstallments  = !!document.getElementById('txInstallmentFilter')?.checked
  const onlyStandingOrder = !!document.getElementById('txStandingOrderFilter')?.checked
  // Treat a tx as uncategorized if it has no categoryId, or if its
  // categoryId points at a category that was deleted.
  const validCatIds = new Set(getCategories().map(c => c.id))
  const isUncat = t => !t.categoryId || !validCatIds.has(t.categoryId)
  // Hide the bank-side aggregate CC payment when the card's own rows for that
  // bill are here (shouldDropCcLump) — otherwise the same money is listed twice.
  // Not when looking at the bank account itself: there it is simply a line of
  // the statement, and the running balance jumped with nothing to explain it.
  const _ccDetail = ccDetailByBill()
  // One that could not be tied to its card stays listed, with a mark, and counts as nothing.
  const _dropCcLump = t => t.accountId !== account && shouldDropCcLump(t, _ccDetail) && !ccLumpNeedsLink(t, _ccDetail)
  return from
    .filter(t => {
      if (_dropCcLump(t)) return false
      // Tx that belong to a manual recurring group STAY in the tx list (the
      // user's bank still reflects them as separate operations) — they only
      // appear merged on the recurring screen. The row gets a link chip so it's
      // visually obvious which entries are linked.
      if (type !== 'all') {
        if (type === 'uncategorized') { if (!needsCategory(t, _ccDetail)) return false }
        else if (t.type !== type) return false
      }
      if (account) {
        const touchesAcc = t.accountId === account
          || t.ccPaymentForAccountId === account
          || t.transferAccountId === account
        if (!touchesAcc) return false
      }
      if (category) {
        if (category === '__none__') { if (!isUncat(t)) return false }
        else if (t.categoryId !== category) return false
      }
      if (flowAcc) {
        // Match either side of a flow involving the selected non-liquid account.
        // Linked rows keep type='expense' (autoLinkTransfersByPattern), so the
        // link fields must match regardless of type.
        const touches = t.accountId === flowAcc
          || t.transferAccountId === flowAcc
          || t.ccPaymentForAccountId === flowAcc
        if (!touches) return false
      }
      if (search) {
        const abs = Math.abs(t.amount || 0)
        const hay = [t.vendor, t.description, t.notes, resolveVendor(t.vendor, t.amount, getTxAliasDay(t)), abs, abs.toFixed(2)].join('\n').toLowerCase()
        if (!hay.includes(search.replace(/(\d),(?=\d{3})/g, '$1'))) return false
      }
      // Amount range compares against the absolute value so the user types
      // "100..200" once and gets both a 150₪ expense and a 150₪ refund.
      if (amtMin !== null) {
        if (Math.abs(t.amount || 0) < amtMin) return false
      }
      if (amtMax !== null) {
        if (Math.abs(t.amount || 0) > amtMax) return false
      }
      if (onlyInstallments && !(t.installmentCurrent && t.installmentTotal)) return false
      if (onlyStandingOrder && !t.standingOrder) return false
      return true
    })
    // Newest first within a day too, or the running balance jumps up and down.
    .reverse()
    .sort((a,b) => (b.date||'').localeCompare(a.date||''))
}

// The sums over the list, on the desktop and on the phone. They add up what is
// listed, the purchases of a card included, so they are not the dashboard's
// figures. Seen from one account, money that came into it is income.
function _txListSums(list, accountId) {
  const detail = ccDetailByBill()
  // Next to the purchases, a card payment adds only what they do not explain.
  const amount = t => !accountId && t.amount < 0 ? -spentAmount(t, detail) : accountId ? _txViewAmount(t, accountId) : mineAmount(t)
  const rows = list.filter(t => t.type !== 'transfer').map(t => ({ t, amount: amount(t) }))
  const sum = pick => rows.reduce((s, r) => s + (pick(r.amount) ? r.amount : 0), 0)
  const income = sum(a => a > 0), expenses = -sum(a => a < 0)
  // From inside one account every line counts as it is on its statement.
  const others = side => accountId ? 0 : rows.reduce((s, r) => s + (r.t.amount * side > 0 ? (r.t.amount - _shareOf(r.t.amount, txShare(r.t))) * side : 0), 0)
  const left = [[others(1), 'שנכנסו'], [others(-1), 'שיצאו']].filter(([sum]) => sum >= 1).map(([sum, how]) => `${formatCurrency(sum)} ${how}`)
  return {
    income, expenses, net: income - expenses,
    incomeLabel: rows.some(r => r.t.type === 'refund' && r.amount > 0) ? 'הכנסות והחזרים' : 'הכנסות',
    note: (left.length ? `<p class="gap-note">כסף של אחרים, לא נספר כאן: ${left.join(', ')}.</p>` : '') + (_txHasFilters() || _txIsByDate() ? '' : spendingGapNote(filterByEffectivePeriod(getTransactions(), getActivePeriod()), expenses)),
  }
}

function _drawTxTable() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_drawTxList === 'function') return M_drawTxList()
  const filtered = _getFiltered()
  _drawTxBasis()
  const accountId = document.getElementById('txAccountFilter')?.value || ''
  const acc = accountId ? getAccounts().find(a => a.id === accountId) : null
  // Running balance only for checking/cash — CC and savings/investment balances
  // aren't real-time accurate, so showing them is misleading.
  const showRunningBalance = !!(acc && PL_ACCOUNT_TYPES.has(acc.type))
  const viewAmt = t => _txViewAmount(t, accountId)
  // Same set the filter used — rows that look like a CC payment but couldn't be
  // tied to a card are flagged rather than silently listed.
  const _ccDetailAccs = ccDetailByBill()
  const sums = _txListSums(filtered, accountId)
  const item = (label, html, cls = '') => `<div class="tx-sum ${cls}"><span>${label}</span>${html}</div>`
  const colored = n => `<b class="${n >= 0 ? 'net-pos' : 'net-neg'}">${formatCurrency(n)}</b>`
  const fixed = recurringMonthlyTotals()
  document.getElementById('txSummary').innerHTML = `
    <b class="tx-count">${countOf(filtered.length, 'עסקה אחת', 'עסקאות')}</b>
    ${item(sums.incomeLabel, `<b class="income">${formatCurrency(sums.income, { sign: true })}</b>`)}
    ${item('הוצאות', `<b class="expense">${formatCurrency(-sums.expenses)}</b>`)}
    ${item('נטו', colored(sums.net), 'tx-sum-net')}
    ${showRunningBalance ? item('יתרה', colored(getAccountBalance(accountId))) : ''}
    ${fixed.count ? `<div class="tx-fixed"><span>קבועות בחודש, בממוצע</span>${item('הכנסות', `<b class="income">${formatCurrency(fixed.income, { sign: true })}</b>`)}${item('הוצאות', `<b class="expense">${formatCurrency(-fixed.expense)}</b>`)}</div>` : ''}`
  // What a search found elsewhere is said over the list; the rest is about the totals.
  const elsewhere = _txElsewhereHTML(filtered), searching = !!document.getElementById('txSearch')?.value.trim()
  document.getElementById('txNotes').innerHTML = (searching ? '' : elsewhere) + sums.note
  document.getElementById('txSearchNote').innerHTML = searching ? elsewhere : ''

  // Select-mode toolbar — toggling enables checkbox column + merge action.
  _renderTxSelectToolbar(filtered.length)

  const totalPages = Math.ceil(filtered.length / TX_PAGE_SIZE)
  _txPage = Math.max(0, Math.min(_txPage, totalPages - 1))     // deleting can empty the last page
  const page = filtered.slice(_txPage * TX_PAGE_SIZE, (_txPage+1) * TX_PAGE_SIZE)
  const hasNotes = filtered.some(t => t.notes)

  const TYPE_CLS = { income:'type-income', expense:'type-expense', transfer:'type-transfer', refund:'type-refund' }

  // Refund ↔ expense links: map expenseId → total refunded, and refundId → expense.
  const _allTx = getTransactions()
  const _refundedByExpense = {}
  const _txById = {}
  _allTx.forEach(t => { _txById[t.id] = t })
  _allTx.forEach(t => { if (t.refundForTxId) _refundedByExpense[t.refundForTxId] = (_refundedByExpense[t.refundForTxId] || 0) + Math.abs(t.amount) })

  // Compute running balance (only when single account filtered)
  // We need to compute balance at each row. Since table is date desc, we:
  // - get balance up to & including each row's date (but only for transactions on/before that row)
  let rowBalances = {}
  if (showRunningBalance) {
    // Include mirror-side txs (CC payments from bank / deposits to savings)
    // so the running balance reconciles with getAccountBalance.
    const accTxs = getTransactions().filter(t =>
      t.accountId === accountId
      || t.ccPaymentForAccountId === accountId
      || t.transferAccountId === accountId
    ).sort((a,b) => (a.date||'').localeCompare(b.date||''))
    let run = acc?.openingBalance || 0
    for (const t of accTxs) {
      run += _txViewAmount(t, accountId)
      rowBalances[t.id] = run
    }
  }

  const selectColHead = _txSelectMode ? '<th style="width:32px"><input type="checkbox" id="txSelectAll" aria-label="בחירת כל השורות" onclick="toggleTxSelectAll(this.checked)"></th>' : ''

  document.getElementById('txTable').innerHTML = `
    <table class="data-table tx-table">
      <thead><tr>
        ${selectColHead}
        <th>ספק / קטגוריה</th>
        <th>תאריך</th><th>חודש חיוב</th>
        <th>סכום</th>
        ${showRunningBalance ? '<th>יתרה</th>' : ''}
        ${hasNotes ? '<th>הערות</th>' : ''}<th><span class="sr-only">עריכה</span></th>
      </tr></thead>
      <tbody>
      ${page.length === 0 ? `<tr><td colspan="8">${_txEmptyHTML()}</td></tr>` :
        page.map(tx => {
          const cat = getCategoryById(tx.categoryId)
          const isMirror = _txIsMirrorFor(tx, accountId)
          const dispAmt = isMirror ? -tx.amount : tx.amount
          // A refund is counted (as its own flow), so it keeps a live colour —
          // only transfers and mirror sides are dimmed as "not counted".
          const isRefundRow = tx.type === 'refund' && tx.amount > 0
          const isNonCounted = tx.type === 'transfer'
          const amountCls = isNonCounted ? 'amount-muted' : isRefundRow ? 'amount-ref' : (dispAmt>0?'amount-inc':'amount-exp')
          const balCell = showRunningBalance ? `<td class="tx-cell-sec" style="font-weight:500">${formatCurrency(rowBalances[tx.id] ?? 0)}</td>` : ''
          const mirrorLabel = isMirror
            ? (tx.ccPaymentForAccountId === accountId ? 'תשלום לכרטיס' : 'הפקדה')
            : null
          // The sign and the colour already say expense or income.
          const isPlain = !mirrorLabel && (tx.type === 'expense' ? tx.amount <= 0 : tx.type === 'income' && tx.amount >= 0)
          const typeBadge = mirrorLabel
            ? `<span class="type-badge type-transfer" title="עסקה מחשבון אחר שמשפיעה על היתרה">${mirrorLabel}</span>`
            : isPlain ? '' : `<span class="type-badge ${TYPE_CLS[tx.type]||'type-expense'}">${txTypeLabel(tx)}</span>`
          const effMonth = getTxEffectiveMonth(tx)
          const effMonthDisplay = effMonth ? effMonth.slice(5) + '/' + effMonth.slice(0,4) : '—'
          const effMonthMismatch = effMonth && tx.date && effMonth !== tx.date.slice(0,7)
          const effCell = `<td class="tx-cell-sec" style="font-size:.8rem;color:${effMonthMismatch?'var(--accent)':'var(--text-muted)'}"${tx.monthOverride ? ' title="שויך ידנית לחודש"' : ''}>${effMonthDisplay}${tx.monthOverride ? ' (ידני)' : ''}</td>`
          // An instalment is charged on the purchase's day-of-month, in whichever
          // month places that day inside this bill's cycle — so the date column
          // shows both: when it was bought, and when this instalment was charged.
          const chargeDateLine = (tx.chargeDate && tx.chargeDate !== tx.date)
            ? `<div style="font-size:.72rem;color:var(--text-muted)" title="תאריך החיוב בפועל">חיוב: ${formatDate(tx.chargeDate)}</div>`
            : ''
          const recurringFlagBadge = tx.recurringFlag
            ? `<span class="type-badge type-refund" title="מסומן כקבוע (${recurringCadenceLabel(tx.recurringFlag)})">${uiIcon('refresh', 12)} ${recurringCadenceLabel(tx.recurringFlag)}</span>`
            : ''
          const installmentBadge = (tx.installmentCurrent && tx.installmentTotal)
            ? (() => {
                const fm = tx.installmentFinalMonth || ''
                const fmDisp = fm ? (fm.slice(5) + '/' + fm.slice(0,4)) : ''
                const title = `תשלום ${tx.installmentCurrent} מתוך ${tx.installmentTotal}${fmDisp?` · חודש חיוב אחרון ${fmDisp}`:''}`
                return `<span class="type-badge type-transfer" title="${title}">${uiIcon('card', 12)} ${tx.installmentCurrent}/${tx.installmentTotal}</span>`
              })()
            : ''
          const ccLinkBadge = (typeof ccLumpNeedsLink === 'function' && ccLumpNeedsLink(tx, _ccDetailAccs))
            ? `<button type="button" class="type-badge type-expense" title="נראית כתשלום מרוכז לכרטיס אשראי, אבל לא זוהה לאיזה כרטיס. בסיכומים נספר ממנה רק מה שהקניות בכרטיסים לא מסבירות. לחיצה פותחת את הקישור לכרטיס." onclick="openEditModal('${tx.id}')">${uiIcon('link', 11)} לא מקושר לכרטיס</button>`
            : ''
          const standingOrderBadge = tx.standingOrder
            ? `<span class="type-badge type-transfer">${uiIcon('pin', 12)} הוראת קבע</span>`
            : ''
          const groupBadge = tx.recurringGroupId && typeof getManualRecurringGroups === 'function'
            ? (() => {
                const grp = getManualRecurringGroups().find(g => g.id === tx.recurringGroupId)
                if (!grp) return ''
                return `<button type="button" class="type-badge type-transfer" title="חלק מקבוצה קבועה: ${escAttr(grp.label)}" onclick="openRecurringDrill('mgroup:${grp.id}')">${uiIcon('link', 11)} ${escHtml(grp.label)}</button>`
              })()
            : ''
          const selectCell = _txSelectMode
            ? `<td><input type="checkbox" aria-label="בחירה" ${_txSelected.has(tx.id)?'checked':''} onclick="toggleTxSelected('${tx.id}')"></td>`
            : ''
          const avatarBg = cat ? cat.color + '22' : 'rgba(100,116,139,.15)'
          const avatarIcon = catIconHTML(cat, 18) || uiIcon('file', 18)
          const srcLabel = tx.categorySource && typeof categorySourceLabel === 'function' ? categorySourceLabel(tx.categorySource) : ''
          const catLabel = cat
            ? `<button type="button" class="tx-vendor-cat" onclick="openTxCategoryPicker('${tx.id}')" title="שינוי קטגוריה${srcLabel ? ' · מקור: ' + srcLabel : ''}">${escHtml(cat.name)} ▾</button>`
            : `<button type="button" class="tx-vendor-cat cat-badge-add" onclick="openTxCategoryPicker('${tx.id}')">+ בחירת קטגוריה</button>`
          const vendorName = escHtml(resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || '—')
          const descLine = tx.description && tx.description !== tx.vendor
            ? `<div style="font-size:.72rem;color:var(--text-muted);margin-top:.1rem">${escHtml(tx.description)}</div>` : ''
          // Refund ↔ expense traceability.
          let refundLine = ''
          if (tx.refundForTxId && _txById[tx.refundForTxId]) {
            const e = _txById[tx.refundForTxId]
            const ev = resolveVendor(e.vendor, e.amount, getTxAliasDay(e)) || e.vendor || '—'
            refundLine = `<div style="font-size:.72rem;color:var(--accent);margin-top:.1rem">${uiIcon('undo', 12)} החזר עבור: ${escHtml(ev)}</div>`
          } else if (_refundedByExpense[tx.id]) {
            refundLine = `<div style="font-size:.72rem;color:var(--income);margin-top:.1rem">${uiIcon('undo', 12)} הוחזר ${formatCurrency(_refundedByExpense[tx.id])}</div>`
          }
          return `<tr ${isNonCounted||isMirror?'class="tx-noncounted"':''}>
            ${selectCell}
            <td class="tx-cell-main">
              <div class="tx-vendor-cell" data-id="${tx.id}">
                <div class="tx-avatar" style="background:${avatarBg}">${avatarIcon}</div>
                <div>
                  <div class="tx-vendor-name">${vendorName} ${typeBadge}${recurringFlagBadge}${installmentBadge}${standingOrderBadge}${groupBadge}${ccLinkBadge}${shareTagHTML(tx)}</div>
                  ${catLabel}${descLine}${refundLine}
                  <div class="tx-meta-mobile">${formatDate(tx.date)}</div>
                </div>
              </div>
            </td>
            <td class="tx-cell-sec" style="font-size:.85rem;color:var(--text-secondary)">${formatDate(tx.date)}${chargeDateLine}</td>
            ${effCell}
            <td class="${amountCls} tx-cell-amount">${_richAmount(dispAmt)}</td>
            ${balCell}
            ${hasNotes ? `<td class="tx-cell-sec" style="color:var(--text-muted);font-size:.8rem">${escHtml(tx.notes||'')}</td>` : ''}
            <td class="tx-cell-edit"><button class="edit-btn" data-key="tx-${tx.id}" onclick="openEditModal('${tx.id}')" title="עריכה" aria-label="עריכת ${escAttr(tx.vendor || 'עסקה')}">${uiIcon('pencil', 15)}</button></td>
          </tr>`
        }).join('')}
      </tbody>
    </table>`

  _wireTxSwipe()

  // Pagination
  const pag = document.getElementById('txPagination')
  if (totalPages <= 1) { pag.innerHTML = ''; return }
  pag.innerHTML = `
    <button class="btn-ghost" onclick="_txPage=Math.max(0,_txPage-1);_drawTxTable()" ${_txPage===0?'disabled':''}>הקודם</button>
    <span class="page-info">${_txPage+1} / ${totalPages}</span>
    <button class="btn-ghost" onclick="_txPage=Math.min(${totalPages-1},_txPage+1);_drawTxTable()" ${_txPage===totalPages-1?'disabled':''}>הבא</button>`
}

// ===== V2 EDIT-MODAL CONTEXT PANE =====
// Answers "how much do I spend there anyway?" while editing: 6-month history
// bars for the vendor, monthly average, and the latest similar transactions.
function _renderEditTxContext(tx, isNew) {
  const ctx = document.getElementById('editModalCtx')
  const grid = document.getElementById('editModalGrid')
  if (!ctx || !grid) return
  const vendorKey = resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.vendor
  const solo = () => { ctx.style.display = 'none'; ctx.innerHTML = ''; grid.classList.add('editm-solo') }
  if (isNew || !vendorKey) { solo(); return }

  const all = getTransactions().filter(t =>
    t.id !== tx.id && t.type !== 'transfer' &&
    (resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor) === vendorKey)
  if (!all.length) { solo(); return }

  const now = new Date()
  const months = []
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  const inMonth = m => t => (t.date || '').startsWith(m)
  const sums = months.map(m => all.filter(inMonth(m)).reduce((s, t) => s + Math.abs(t.amount), 0)
    + ((tx.date || '').startsWith(m) ? Math.abs(tx.amount) : 0))
  const maxSum = Math.max(...sums, 1)
  const activeMonths = sums.filter(s => s > 0).length
  const avg = activeMonths ? sums.reduce((a, b) => a + b, 0) / activeMonths : 0
  const bars = sums.map((s, i) =>
    `<i style="height:${Math.max(4, (s / maxSum) * 100)}%" class="${i === sums.length - 1 ? 'hot' : ''}" title="${months[i].slice(5)}/${months[i].slice(0, 4)} · ${formatCurrencyPlain(s)}"></i>`).join('')
  const similar = all.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 4)
    .map(t => `<div class="editm-sim"><b>${escHtml(resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '—')}</b><span>${formatDate(t.date)} · ${formatCurrency(t.amount)}</span></div>`).join('')

  ctx.style.display = ''
  grid.classList.remove('editm-solo')
  ctx.innerHTML = `
    <h5>${escHtml(vendorKey)}, חצי שנה אחרונה</h5>
    <div class="editm-spark">${bars}</div>
    <div class="editm-sim"><b>ממוצע לחודש עם חיוב</b><span>${formatCurrency(avg)}</span></div>
    <div class="editm-sim"><b>מספר העסקאות</b><span>${all.length + 1}</span></div>
    <h5 style="margin-top:1rem">עסקאות אחרונות</h5>
    ${similar}`
}

// ===== BULK-SELECT + MERGE-TO-RECURRING =====
function toggleTxSelectMode() {
  _txSelectMode = !_txSelectMode
  if (!_txSelectMode) _txSelected.clear()
  _drawTxTable()
}

function toggleTxSelected(id) {
  if (_txSelected.has(id)) _txSelected.delete(id)
  else _txSelected.add(id)
  _renderTxSelectToolbar()
}

function toggleTxSelectAll(checked) {
  const filtered = _getFiltered()
  const page = filtered.slice(_txPage * TX_PAGE_SIZE, (_txPage+1) * TX_PAGE_SIZE)
  page.forEach(t => { if (checked) _txSelected.add(t.id); else _txSelected.delete(t.id) })
  _drawTxTable()
}

function _renderTxSelectToolbar(_filteredCount) {
  const el = document.getElementById('txSelectToolbar')
  if (!el) return
  if (!_txSelectMode) {
    el.innerHTML = `
      <button class="btn-ghost" onclick="toggleTxSelectMode()" title="סיווג, ייצוא או מחיקה של כמה עסקאות יחד, או איחוד שלהן להוצאה קבועה">בחירת עסקאות</button>`
    return
  }
  const n = _txSelected.size
  el.innerHTML = `
    <span style="color:var(--text-muted)">${n === 0 ? 'לא נבחרו עסקאות' : countOf(n, 'נבחרה עסקה אחת', 'נבחרו')}</span>
    <button class="btn-ghost" ${n<1?'disabled':''} onclick="bulkRecategorize()">סיווג</button>
    <button class="btn-ghost" ${n<1?'disabled':''} onclick="bulkExportCsv()">ייצוא לקובץ</button>
    <button class="btn-ghost" ${n<2?'disabled':''} onclick="openMergeRecurringModal()" title="העסקאות יופיעו כשורה אחת במסך הקבועות">איחוד לקבועה</button>
    <button class="btn-danger" ${n<1?'disabled':''} onclick="bulkDelete()">מחיקה</button>
    <button class="btn-ghost" onclick="toggleTxSelectMode()">סיום</button>`
}

// ===== INLINE CATEGORIZE =====
// Quick category change straight from the list (no edit modal). On select,
// offers an undoable "apply to similar uncategorized" toast via propagateCategoryToSimilar.
let _txCatPickHandler = null
let _txCatPickSheet = null

function openTxCategoryPicker(txId, onPick) {
  const cats = getCategoriesSorted()
  const expCats = cats.filter(c => c.type === 'expense')
  const incCats = cats.filter(c => c.type === 'income')
  const btn = c => `<button class="cat-pick-btn" onclick="_txPickCat('${c.id}')" style="--cc:${c.color}">${catIconHTML(c)} <span>${escHtml(c.name)}</span></button>`
  const html = `
    <input id="catPickSearch" class="cat-pick-search" placeholder="חיפוש קטגוריה…" aria-label="חיפוש קטגוריה" oninput="_filterCatPick(this.value)">
    <div class="cat-pick-grid" id="catPickGrid">
      <div class="cat-pick-section">הוצאות</div>${expCats.map(btn).join('')}
      <div class="cat-pick-section">הכנסות</div>${incCats.map(btn).join('')}
      <button class="cat-pick-btn cat-pick-none" onclick="_txPickCat('')">ללא קטגוריה</button>
    </div>`
  _txCatPickHandler = onPick || (catId => setTxCategory(txId, catId))
  _txCatPickSheet = (typeof UK_sheet === 'function') ? UK_sheet({ title: 'קטגוריה', content: html }) : null
}

function _txPickCat(catId) {
  const h = _txCatPickHandler, s = _txCatPickSheet
  _txCatPickHandler = null; _txCatPickSheet = null
  if (s) s.close()
  if (h) h(catId)
}

function _filterCatPick(term) {
  term = (term || '').trim().toLowerCase()
  document.querySelectorAll('#catPickGrid .cat-pick-btn').forEach(b => {
    if (b.classList.contains('cat-pick-none')) return
    b.style.display = (!term || b.textContent.toLowerCase().includes(term)) ? '' : 'none'
  })
}

function setTxCategory(txId, catId) {
  const txs = getTransactions()
  const tx = txs.find(t => t.id === txId)
  if (!tx) return
  const undo = undoable(['finTransactions'], () => {
    tx.categoryId = catId || ''
    if (catId) tx.categorySource = 'manual'
    else delete tx.categorySource
    DB.set('finTransactions', txs)
  })
  UK_haptic('tap')
  refreshScreen()
  const cat = catId ? getCategoryById(catId) : null
  const target = cat && tx.vendor ? normalizeVendorForAutocat(tx.vendor) : ''
  const similar = !target ? 0 : txs.filter(t => t.id !== txId && !t.categoryId && t.type !== 'transfer' && t.vendor && normalizeVendorForAutocat(t.vendor) === target).length
  toast(cat ? `הקטגוריה: ${cat.name}` : 'הקטגוריה הוסרה', { type: 'success', action: !similar ? { label: 'בטל', onClick: undo } : {
    label: similar === 1 ? 'גם לעסקה הדומה' : `גם ל-${similar} הדומות`,
    onClick: () => {
      const all = getTransactions()
      let n = 0
      const back = undoable(['finTransactions'], () => { n = propagateCategoryToSimilar(all, tx.vendor, catId, txId); DB.set('finTransactions', all) })
      refreshScreen()
      showPropagateToast(n, back)
    },
  } })
  if (cat && !similar) offerRule(txId, 'category')
}

// ===== BULK ACTIONS =====
async function bulkDelete() {
  const ids = [..._txSelected]
  if (!ids.length) return
  if (!await confirmDialog(`למחוק ${countOf(ids.length, 'עסקה אחת', 'עסקאות')}?`, { danger: true, confirmText: 'מחיקה' })) return
  const undo = undoable(['finTransactions'], () => DB.set('finTransactions', getTransactions().filter(t => !_txSelected.has(t.id))))
  _txSelected.clear(); _txSelectMode = false
  _drawTxTable(); _renderTxSelectToolbar()
  if (typeof renderDashboard === 'function') renderDashboard()
  toast(countOf(ids.length, 'עסקה אחת נמחקה', 'עסקאות נמחקו'), { type: 'success', action: { label: 'בטל', onClick: undo } })
}

function bulkRecategorize() {
  if (!_txSelected.size) return
  openTxCategoryPicker(null, catId => {
    const txs = getTransactions()
    let n = 0
    const undo = undoable(['finTransactions'], () => {
      txs.forEach(t => {
        if (!_txSelected.has(t.id) || t.categoryId === (catId || '')) return
        t.categoryId = catId || ''
        if (catId) t.categorySource = 'manual'; else delete t.categorySource
        n++
      })
      DB.set('finTransactions', txs)
    })
    _txSelected.clear(); _txSelectMode = false
    refreshScreen()
    const cat = catId ? getCategoryById(catId) : null
    toast(cat ? `${countOf(n, 'עסקה אחת עברה', 'עסקאות עברו')} לקטגוריה ${cat.name}` : `${countOf(n, 'עסקה אחת נשארה', 'עסקאות נשארו')} ללא קטגוריה`,
      { type: 'success', action: { label: 'בטל', onClick: undo } })
  })
}

function bulkExportCsv() {
  const rows = getTransactions().filter(t => _txSelected.has(t.id))
  if (!rows.length) return
  _exportTxToCsv(rows, 'transactions_selected.csv')
}

// Lightweight CSV (BOM for Excel Hebrew) — distinct from reports.js exportExcel()
// which dumps the full dataset; this exports an arbitrary row subset.
function _exportTxToCsv(rows, filename) {
  const headers = ['תאריך', 'ספק', 'קטגוריה', 'סכום', 'סוג', 'הערות']
  const esc = v => { v = String(v == null ? '' : v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v }
  const lines = [headers.join(',')]
  rows.forEach(t => {
    const cat = getCategoryById(t.categoryId)
    lines.push([
      formatDate(t.date),
      resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '',
      cat ? cat.name : '',
      t.amount,
      t.type || '',
      t.notes || '',
    ].map(esc).join(','))
  })
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast(`יוצאו ${rows.length} עסקאות ל-CSV`, { type: 'success' })
}

// ===== MOBILE SWIPE ACTIONS =====
// Attach RTL-aware swipe to each row's vendor cell (touch only). Swipe toward the
// inline-end → actions sheet (edit/categorize/delete); toward start → quick categorize.
function _wireTxSwipe() {
  if (typeof UK_onSwipe !== 'function') return
  if (!matchMedia('(max-width:768px)').matches) return
  document.querySelectorAll('#txTable .tx-vendor-cell[data-id]').forEach(cell => {
    const id = cell.dataset.id
    UK_onSwipe(cell, {
      onEnd: () => _openTxSwipeActions(id),
      onStart: () => openTxCategoryPicker(id),
    })
  })
}

function _openTxSwipeActions(id) {
  if (typeof UK_sheet !== 'function') { openEditModal(id); return }
  UK_sheet({
    title: 'מה לעשות עם העסקה?',
    actions: [
      { label: 'עריכה', onClick: () => { openEditModal(id) } },
      { label: 'קטגוריה', onClick: () => { openTxCategoryPicker(id) } },
      { label: 'מחיקה', className: 'btn-danger', onClick: () => { _deleteTxById(id) } },
    ],
  })
}

async function _deleteTxById(id) {
  if (!await confirmDialog('למחוק את העסקה?', { danger: true, confirmText: 'מחיקה' })) return false
  const undo = undoable(['finTransactions'], () => DB.set('finTransactions', getTransactions().filter(t => t.id !== id)))
  refreshScreen()
  toast('העסקה נמחקה', { type: 'success', action: { label: 'בטל', onClick: undo } })
  return true
}

async function openMergeRecurringModal() {
  const txs = getTransactions().filter(t => _txSelected.has(t.id))
  if (txs.length < 2) { toast('צריך לבחור לפחות שתי עסקאות', { type: 'error' }); return }
  const v = await formDialog({
    title: 'איחוד לחיוב קבוע אחד',
    fields: [
      { key: 'label', label: 'שם', value: resolveVendor(txs[0].vendor, txs[0].amount, getTxAliasDay(txs[0])) || txs[0].vendor,
        hint: `${txs.length} עסקאות, סך הכול ${formatCurrency(txs.reduce((s, t) => s + t.amount, 0))}.` },
      { key: 'cadence', label: 'תדירות', type: 'select', value: 'monthly', options: Object.entries(RECURRING_CADENCES).map(([c, x]) => [c, x.label]),
        hint: 'במסך הקבועות הן יופיעו כשורה אחת. עסקאות נוספות מאותם ספקים, גם עתידיות, יצטרפו לבד.' },
    ],
    confirmText: 'איחוד',
    check: x => x.label ? '' : 'צריך שם',
  })
  if (!v) return
  let n = 0
  const undo = undoable(['finManualRecurringGroups', 'finTransactions'], () => { n = createManualRecurringGroup({ ...v, txIds: txs.map(t => t.id) }) })
  _txSelected.clear()
  _txSelectMode = false
  _drawTxTable()
  toast(`"${v.label}" נוסף לקבועות, עם ${countOf(n, 'עסקה אחת', 'עסקאות')}`, { type: 'success', action: { label: 'בטל', onClick: undo } })
}
