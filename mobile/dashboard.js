// ===== MOBILE DASHBOARD (Dark Glass) =====
// Owns the #screen-dashboard markup on mobile. Reuses the desktop ENGINE only
// (sumIncome/sumExpenses/sumRefunds/getAccountBalance/analysisExpenseAmount/resolveVendor…)
// — no desktop presentational code is shared. Routed from renderDashboard()'s
// mobile guard, so every refresh caller lands here too.
function M_renderDashboard() {
  const host = document.getElementById('screen-dashboard')
  if (!host) return
  const period = getActivePeriod()
  const all = getTransactions()
  const periodTx = filterByEffectivePeriod(all, period)
  const f = dashFigures(periodTx)
  const last = lastImportInfo(all)
  const up = f.net >= 0

  host.innerHTML = `
    ${M_topbar(SCREEN_NAMES.dashboard, `
      <button class="m-iconbtn" onclick="UK_togglePrivacy()" aria-label="הסתרת סכומים">${uiIcon('eyeoff', 17)}</button>
      <button class="m-iconbtn" onclick="navigate('settings')" aria-label="הגדרות">${uiIcon('gear', 17)}</button>
    `)}
    <div id="mDashPeriod" class="m-period"></div>

    <section class="m-hero ${up ? 'pos' : 'neg'}">
      <div class="m-hero-ring"></div>
      <div class="m-hero-k">נטו בתקופה</div>
      <div class="m-hero-v">${formatCurrency(f.net)}</div>
      <div class="m-hero-trend">${up ? '▲ תזרים חיובי' : '▼ תזרים שלילי'}</div>
      ${last ? `<div class="m-hero-sub">${last.text}</div>` : ''}
    </section>

    <div class="m-stat-grid">${statTilesHTML(f.tiles)}</div>

    <div id="dashInsights"></div>
    <div id="mDashAnomalies"></div>

    ${M_sectionHead('הכנסות מול הוצאות')}
    <div class="m-card m-card-chart"><div class="m-chart-wrap"><canvas id="mMonthlyChart"></canvas></div></div>

    ${M_sectionHead('הוצאות לפי קטגוריה', `<button type="button" class="card-link" onclick="navigate('analysis')">ניתוח ›</button>`)}
    <div class="m-card">${dashCategoriesHTML(periodTx)}</div>

    ${M_sectionHead('תקציב החודש', `<button type="button" class="card-link" onclick="navigate('budget')">תקציב ›</button>`)}
    <div class="m-card" id="mDashBudget"></div>

    ${M_sectionHead('יתרות חשבונות')}
    <div class="m-card" id="mDashAccounts"></div>

    <div id="mDashNonLiquid"></div>

    ${M_sectionHead('עסקאות אחרונות', `<button type="button" class="card-link" onclick="navigate('transactions')">כל העסקאות ›</button>`)}
    <div class="m-card m-tx-card">${recentTransactions(all, 8).map(tx => M_txRow(tx)).join('') || dashEmptyHTML()}</div>
  `

  M_renderPeriodBar('mDashPeriod', () => M_renderDashboard())
  INS_renderDashboard()
  ANOM_renderInto('mDashAnomalies')
  const chart = drawFlowChart('mMonthlyChart', chartMonths(all, period, { n: 6 }), { small: true })
  // The canvas can measure its box before the box has its final width.
  requestAnimationFrame(() => chart?.resize())
  renderBudgetCard('mDashBudget', _ym(new Date()))
  M_dashAccounts()
  M_dashNonLiquid(period)
  M_repaintSync()
}

function M_dashAccounts() {
  const el = document.getElementById('mDashAccounts')
  if (!el) return
  const accs = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type))
  if (accs.length === 0) { el.innerHTML = '<p class="m-empty-line">אין חשבון עו״ש או מזומן</p>'; return }
  el.innerHTML = accs.map(a => {
    const bal = getAccountBalance(a.id)
    return `<div class="m-acct-row">
      <div><div class="m-acct-name">${escHtml(a.name)}</div><div class="m-muted">${escHtml(accountSubtitle(a))}</div></div>
      <span class="${bal >= 0 ? 'pos' : 'neg'} m-acct-bal">${formatCurrency(bal)}</span>
    </div>`
  }).join('')
}

function M_dashNonLiquid(period) {
  const el = document.getElementById('mDashNonLiquid')
  if (!el) return
  const accs = getAccounts().filter(a => !isLiquidAccount(a))
  if (accs.length === 0) { el.innerHTML = ''; return }
  const rows = accs.map(a => ({ acc: a, ...getAccountFlow(a.id, period) }))
  const totalNet = rows.reduce((s, r) => s + r.net, 0)
  el.innerHTML = M_sectionHead('תזרים חיסכון והשקעות', `<span class="${totalNet >= 0 ? 'pos' : 'neg'}">נטו ${formatCurrency(totalNet)}</span>`) + `
    <div class="m-card">${rows.map(r => `
      <div class="m-acct-row">
        <div><div class="m-acct-name">${escHtml(r.acc.name)}</div><div class="m-muted">${escHtml(accountSubtitle(r.acc))}</div></div>
        <div class="m-flow-nums">
          <span class="pos">${formatCurrency(r.deposited, { sign: true })}</span>
          <span class="neg">${formatCurrency(-r.withdrawn)}</span>
        </div>
      </div>`).join('')}</div>`
}

// Shared compact transaction row (used by dashboard recents + tx list).
function M_txRow(tx) {
  const cat = getCategoryById(tx.categoryId)
  const isNonCounted = tx.type === 'transfer'
  const cls = isNonCounted ? 'm-muted' : (tx.type === 'refund' && tx.amount > 0) ? 'ref' : (tx.amount > 0 ? 'pos' : 'neg')
  const name = escHtml(resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.description || '—')
  const avatar = (typeof UK_vendorAvatar === 'function') ? UK_vendorAvatar(tx, { size: 40 })
    : `<div class="tx-avatar">${catIconHTML(cat, 18) || uiIcon('file', 18)}</div>`
  return `<div class="m-tx-row" data-id="${tx.id}" onclick="openEditModal('${tx.id}')">
    ${avatar}
    <div class="m-tx-mid">
      <div class="m-tx-name"><button type="button" class="row-open">${name}</button></div>
      <div class="m-tx-sub">${formatDate(tx.date)} · ${cat ? escHtml(cat.name) : NO_CATEGORY}</div>
    </div>
    <div class="m-tx-amt ${cls}">${formatCurrency(tx.amount, { sign: true })}</div>
  </div>`
}
