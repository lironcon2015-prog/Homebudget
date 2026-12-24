// ===== WHAT BOTH LAYOUTS SHOW =====
// The phone draws its own markup from these, so the numbers cannot drift apart.
function dashFigures(periodTx) {
  const f = periodFigures(periodTx), saved = f.hiddenSavings - f.capitalIncome
  const tile = (label, value, tone, icon, tip) => ({ label, text: formatCurrency(value), tone: tone || (value >= 0 ? 'income' : 'expense'), icon, tip })
  const tiles = [
    tile('הכנסות', f.income, 'income', 'trendingup'),
    tile('הוצאות', f.expenses, 'expense', 'trendingdown', 'מה שירד מהבנק ושולם במזומן'),
  ]
  if (f.refunds > 0) tiles.push(tile('החזרים', f.refunds, 'refund', 'undo', 'כסף שחזר בתקופה. הוא לא מנוכה מההוצאות'))
  if (f.hiddenSavings > 0 || f.capitalIncome > 0) tiles.push(tile('נשמר בחיסכון', saved, '', 'vault', 'הפקדות לחיסכון שנספרו כהוצאה, פחות כסף שנמשך ממנו ודיבידנדים'))
  const rec = recurringMonthlyTotals()
  if (rec.count > 0) tiles.push(tile('נשאר אחרי הקבועות', rec.net, '', 'refresh', `${countOf(rec.count, 'תנועה קבועה אחת', 'תנועות קבועות')}: ההכנסות פחות ההוצאות, בממוצע לחודש`))
  return { net: f.net, refunds: f.refunds, tiles }
}

function lastImportInfo(all) {
  const last = all.reduce((m, t) => (t.importedAt || 0) > (m?.importedAt || 0) ? t : m, null)
  if (!last) return null
  const days = _daysAgoLocal(last.importedAt)
  const rel = days <= 0 ? 'היום' : days === 1 ? 'אתמול' : `לפני ${days} ימים`
  return { text: `ייבוא אחרון: ${formatDate(_iso(new Date(last.importedAt)))} (${rel})`, title: last.sourceFile ? `קובץ: ${last.sourceFile}` : '' }
}

// Purchases by category, cards included — the same scope as the analysis screen.
function dashCategoriesHTML(periodTx, limit = 6) {
  const { rows, total } = expensesByCategory(periodTx)
  const refunds = refundBucketLineHTML(refundBreakdownByCategory(periodTx))
  if (!rows.length && !refunds) return '<p class="empty-line">אין הוצאות בתקופה הזו</p>'
  // One row more is shown rather than hidden behind "one more category".
  const shown = rows.length > limit + 1 ? rows.slice(0, limit) : rows
  const rest = rows.slice(shown.length)
  return shown.map(r => catBarHTML(r, total)).join('')
    + (rest.length ? `<button type="button" class="card-link" onclick="navigate('analysis')">עוד ${rest.length} קטגוריות, ${formatCurrency(rest.reduce((s, r) => s + r.total, 0))} ›</button>` : '')
    + refunds + spendingGapNote(periodTx, total)
}

// The kind of account, unless its name already says so.
function accountSubtitle(a) {
  const kind = ACCOUNT_TYPE_NAMES[a.type] || ''
  const plain = s => String(s || '').replace(/["״׳']/g, '')
  return [kind, a.institution].filter(s => s && !plain(a.name).includes(plain(s))).join(' · ')
}

function dashEmptyHTML() {
  return emptyStateHTML({
    icon: uiIcon('chart', 30, 'var(--text-muted)'),
    title: 'כאן יופיעו המספרים שלך',
    text: 'מתחילים בייבוא דוח מהבנק או מחברת האשראי, או בהוספת עסקה ידנית.',
    actions: [
      { label: 'ייבוא דוחות', onclick: "navigate('import')", primary: true },
      { label: 'עסקה חדשה', onclick: 'addManualTransaction()' },
    ],
  })
}

function recentTransactions(all, n) {
  return [...all].reverse().sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, n)
}

// ===== DESKTOP =====
function renderDashboard() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_renderDashboard === 'function') return M_renderDashboard()
  renderPeriodSelector('dashPeriodSelector', () => renderDashboard())
  const period = getActivePeriod()
  const all = getTransactions()
  const periodTx = filterByEffectivePeriod(all, period)

  document.getElementById('dashPeriodLabel').textContent = period.label
  const last = lastImportInfo(all), lastEl = document.getElementById('dashLastImport')
  lastEl.textContent = last ? last.text : ''
  lastEl.title = last ? last.title : ''

  const f = dashFigures(periodTx)
  const up = f.net >= 0
  document.getElementById('dashStats').innerHTML = `
    <div class="bento-outer">
      <div class="bento-hero">
        <div class="bento-hero-main">
          <div class="bento-hero-eyebrow">נטו בתקופה</div>
          <div class="bento-hero-amount ${up ? 'income-color' : 'expense-color'}">${formatCurrency(f.net)}</div>
        </div>
        <div class="bento-hero-mid">
          <div class="bento-hero-trend ${up ? 'tone-income' : 'tone-expense'}">${up ? '▲ תזרים חיובי' : '▼ תזרים שלילי'}</div>
          <div class="bento-hero-sub">${f.refunds > 0 ? 'הכנסות פחות הוצאות, בתוספת החזרים' : 'הכנסות פחות הוצאות'}</div>
        </div>
      </div>
      <div class="bento-rail">
        ${statTilesHTML(f.tiles)}
      </div>
    </div>`

  _renderAccountBalances()
  _renderNonLiquidFlows(period)
  const months = chartMonths(all, period)
  document.getElementById('monthlyChartTitle').textContent = `הכנסות מול הוצאות, ${countOf(months.length, 'חודש אחד', 'חודשים')}`
  drawFlowChart('monthlyChart', months)
  document.getElementById('catBreakdown').innerHTML = dashCategoriesHTML(periodTx)
  renderBudgetCard('dashBudget', _ym(new Date()))
  _renderRecentTx(all)
  INS_renderDashboard()
  ANOM_renderInto('dashAnomalies')
}

function _renderAccountBalances() {
  // Show ONLY checking + cash. Balances for CC / savings / investment are
  // unreliable here because we don't have real-time data (CC has unpaid-but-
  // not-yet-charged purchases; savings/investment usually lag or aren't imported).
  const accs = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type))
  const el = document.getElementById('dashAccounts')
  if (!el) return
  if (accs.length === 0) {
    el.innerHTML = `<p class="empty-line">אין חשבון עו"ש או מזומן. <button type="button" class="card-link" onclick="openSettingsTab('accounts')">הוספת חשבון</button></p>`
    return
  }
  el.innerHTML = accs.map(a => {
    const bal = getAccountBalance(a.id)
    const color = bal >= 0 ? 'var(--income)' : 'var(--expense)'
    return `
      <div class="account-balance-row">
        <div>
          <div class="list-item-name">${escHtml(a.name)}</div>
          <div class="list-item-sub">${escHtml(accountSubtitle(a))}</div>
        </div>
        <span class="bal-amt" style="font-weight:700;color:${color}">${formatCurrency(bal)}</span>
      </div>`
  }).join('')
}

function _renderNonLiquidFlows(period) {
  const el = document.getElementById('dashNonLiquidFlows')
  const card = document.getElementById('dashNonLiquidFlowsCard')
  if (!el) return
  const accs = getAccounts().filter(a => !isLiquidAccount(a))
  if (accs.length === 0) { el.innerHTML = ''; if (card) card.style.display = 'none'; return }
  if (card) card.style.display = ''

  const rows = accs.map(a => ({ acc: a, ...getAccountFlow(a.id, period) }))
  const totalNet = rows.reduce((s, r) => s + r.net, 0)

  el.innerHTML = `
    <div class="card-title" style="display:flex;justify-content:space-between;align-items:baseline">
      <span>תזרים חיסכון והשקעות</span>
      <span style="font-size:.85rem;font-weight:600;color:${totalNet>=0?'var(--income)':'var(--expense)'}">נטו: ${formatCurrency(totalNet, { sign: true })}</span>
    </div>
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

function _renderRecentTx(all) {
  const recent = recentTransactions(all, 10)
  document.getElementById('recentTx').innerHTML = !recent.length ? dashEmptyHTML() : recent.map(tx => {
    const cat = getCategoryById(tx.categoryId)
    const cls = tx.type === 'transfer' ? 'amount-muted' : tx.type === 'refund' && tx.amount > 0 ? 'amount-ref' : tx.amount > 0 ? 'amount-inc' : 'amount-exp'
    const badge = tx.type === 'transfer' || tx.type === 'refund' ? ` <span class="type-badge type-${tx.type}">${txTypeLabel(tx)}</span>` : ''
    return `
      <button type="button" class="recent-tx-item" onclick="openEditModal('${tx.id}')">
        <span class="recent-tx-icon">${catIconHTML(cat, 18) || uiIcon('file', 18)}</span>
        <span class="recent-tx-text">
          <span class="recent-tx-name">${escHtml(resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.description || '—')}${badge}</span>
          <span class="recent-tx-meta">${formatDate(tx.date)} · ${escHtml(cat?.name || NO_CATEGORY)}</span>
        </span>
        <span class="${cls}">${formatCurrency(tx.amount, { sign: true })}</span>
      </button>`
  }).join('')
}
