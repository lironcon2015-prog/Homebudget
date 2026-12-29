// ===== DASHBOARD =====
// Three questions, and nothing that does not answer one of them: how much is left
// this month, what needs the user, what changed. The computer and the phone show the
// same three cards. Whole shekels: the exact ones are a press away.

function lastImportInfo(all) {
  const last = all.reduce((m, t) => (t.importedAt || 0) > (m?.importedAt || 0) ? t : m, null)
  if (!last) return null
  const days = _daysAgoLocal(last.importedAt)
  const rel = days <= 0 ? 'היום' : days === 1 ? 'אתמול' : `לפני ${days} ימים`
  return { text: `ייבוא אחרון: ${formatDate(_iso(new Date(last.importedAt)))} (${rel})`, title: last.sourceFile ? `קובץ: ${last.sourceFile}` : '' }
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

const _dashMoney = (n, opts) => formatCurrency(n, { whole: true, ...opts })
const _dashRow = (label, value, cls = '') => `<div class="dash-row ${cls}"><span>${label}</span><span>${value}</span></div>`

function dashHTML() {
  const all = getTransactions()
  if (!all.length) return `<div class="card">${dashEmptyHTML()}</div>`
  return _dashLeftHTML() + _dashTodoHTML() + _dashChangedHTML(all)
}

// ----- 1. how much is left -----
function _dashLeftHTML() {
  const o = monthOutlook(), month = _ym(new Date())
  return `<section class="card dash-left"><h2 class="card-title">כמה נשאר החודש</h2>
    ${o ? _dashOutlookHTML(o) : _dashBalanceOnlyHTML()}
    ${_dashBudgetHTML(month)}
  </section>`
}

function _dashOutlookHTML(o) {
  const names = list => list.map(a => escHtml(a.name)).join(', ')
  const notes = []
  if (o.unknownCards.length) notes.push(`לא כולל את החיוב הבא של ${names(o.unknownCards)}, כי הדוח עוד לא יובא.`)
  if (o.rest > 0) notes.push(`אם שאר ההוצאות מהחשבון יימשכו בקצב הזה, ירדו עוד כ-${_dashMoney(o.rest)}.`)
  if (o.held > 0) notes.push(`${_dashMoney(o.held)} מהיתרה הם כסף של אחרים.`)
  const due = d => _dashRow(`${escHtml(d.r.vendor)} <small>${formatDate(d.date)}</small>`, _dashMoney(d.amount))
  const group = (label, total, rows) => total ? `<details class="dash-more"><summary>${_dashRow(label, _dashMoney(total))}</summary>${rows}</details>` : ''
  return `<div class="dash-big ${o.expected < 0 ? 'expense-color' : ''}">${_dashMoney(o.expected)}</div>
    <p class="dash-sub">היתרה הצפויה בעו״ש ובמזומן ב-${formatDate(_monthEndISO(o.month))}</p>
    <div class="dash-rows">
      ${_dashBalancesHTML(`היתרה ב-${formatDate(o.known)}`, o.balance)}
      ${group('חיובים קבועים שעוד לא ירדו', -o.billsTotal, o.bills.map(due).join(''))}
      ${group('כרטיסי אשראי שעוד לא חויבו', -o.cardsTotal, o.cards.map(c => _dashRow(`${escHtml(c.account.name)} <small>${formatDate(c.date)}</small>`, _dashMoney(-c.amount))).join(''))}
      ${group('הכנסות קבועות שעוד לא נכנסו', o.incomeTotal, o.income.map(due).join(''))}
    </div>
    ${notes.length ? `<p class="gap-note">${notes.join(' ')}</p>` : ''}`
}

function _dashBalanceOnlyHTML() {
  const known = bankKnownThrough()
  return `<div class="dash-rows">${_dashBalancesHTML(known ? `היתרה ב-${formatDate(known)}` : 'היתרה', getCheckingCashBalance())}</div>
    <p class="gap-note">${known ? 'הנתונים מהבנק ישנים מכדי לחשב צפי לסוף החודש.' : 'אין עדיין תנועות בנק, ולכן אין צפי לסוף החודש.'}
      <button type="button" class="card-link" onclick="navigate('import')">ייבוא דוח ›</button></p>`
}

// Checking and cash only: what the app knows of the others is not a balance.
function _dashBalancesHTML(label, total) {
  const accounts = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type))
  if (!accounts.length) return `<p class="empty-line">אין חשבון עו״ש או מזומן. <button type="button" class="card-link" onclick="openSettingsTab('accounts')">הוספת חשבון</button></p>`
  return `<details class="dash-more" id="dashAccounts"><summary>${_dashRow(label, _dashMoney(total))}</summary>
    ${accounts.map(a => _dashRow(escHtml(a.name), _dashMoney(getAccountBalance(a.id)))).join('')}</details>`
}

// Without the balance carried in from last month: that money is in the figure above.
function _dashBudgetHTML(month) {
  const rows = computeBudgetStatus(month).filter(r => r.type !== 'income' && !_isCarryover(r.categoryId))
  const budget = rows.reduce((s, r) => s + r.budget, 0), actual = rows.reduce((s, r) => s + r.actual, 0)
  const link = `<button type="button" class="card-link" onclick="navigate('budget')">תקציב ›</button>`
  if (!(budget > 0)) return `<div class="dash-budget"><p class="gap-note">עוד לא הוגדר תקציב. ${link}</p></div>`
  const left = budget - actual, pace = budgetOutlook(month)
  return `<div class="dash-budget ${budgetLevel(actual, budget, false)}">
    <div class="dash-row"><strong>${left >= 0 ? `נשארו ${_dashMoney(left)} בתקציב` : `${_dashMoney(-left)} מעל התקציב`}</strong>${link}</div>
    <div class="budget-agg-bar-track"><div class="budget-agg-bar-fill" style="width:${Math.min(100, budgetPct(actual, budget))}%"></div></div>
    <p class="gap-note">יצאו ${_dashMoney(actual)} מתוך ${_dashMoney(budget)}. ${pace ? budgetPaceText(pace) : ''}</p>
  </div>`
}

// ----- 2. what needs the user -----
let _dashBare = []
function _dashTodoHTML() {
  const proposals = agentProposals(), todo = _dashQueuesHTML(proposals) + agentRowsHTML(proposals), alerts = ANOM_rowsHTML()
  return `<section class="card dash-todo"><h2 class="card-title">מה דורש טיפול</h2>${todo + alerts || '<p class="empty-line">אין כרגע מה לטפל</p>'}</section>`
}

// Transactions a proposal already covers are not counted a second time.
function _dashQueuesHTML(proposals) {
  const queue = (n, icon, title, detail, label, run) => !n ? '' : `<div class="todo-row">
    <span class="todo-ic">${uiIcon(icon, 18)}</span>
    <div class="todo-main"><strong>${title}</strong><span>${detail}</span></div>
    <div class="todo-btns"><button type="button" class="btn-primary btn-sm" onclick="${run}">${label}</button></div>
  </div>`
  const covered = new Set(proposals.flatMap(p => p.covers || []))
  _dashBare = INS_uncategorized().map(t => t.id).filter(id => !covered.has(id))
  const bare = _dashBare.length, charges = suggestedRecurring().length
  return queue(bare, 'folder', `${countOf(bare, 'עסקה אחת', 'עסקאות')} בלי קטגוריה`, 'הסיווג קובע את הניתוח ואת התקציב', 'סיווג מהיר', 'INS_openInbox(_dashBare)')
    + queue(charges, 'refresh', `${countOf(charges, 'חיוב קבוע אחד מחכה', 'חיובים קבועים מחכים')} לאישור`, 'רק מה שאושר נספר בצפי ובקבועות', 'לאישור', "navigate('recurring')")
}

// ----- 3. what changed -----
const DASH_CHANGE_MIN = 100, DASH_CHANGE_ROWS = 4
function _dashChangedHTML(all) {
  const known = _dataThrough(all) || all.reduce((m, t) => t.date > m ? t.date : m, '')
  const month = [known.slice(0, 7), _ym(new Date())].sort()[0], c = comparePeriods(all, monthPeriod(month), 1)
  const title = `<h2 class="card-title card-title-row">מה השתנה <button type="button" class="card-link" onclick="navigate('analysis')">ניתוח ›</button></h2>`
  if (!c || !c.prev.length) return `<section class="card dash-changed">${title}<p class="empty-line">אין עדיין חודש קודם להשוות אליו</p></section>`
  const change = (label, now, before, goodUp, run = '') => {
    const d = Math.round(now) - Math.round(before)
    const how = d === 0 ? 'ללא שינוי' : `<span class="${(d > 0) === goodUp ? 'income-color' : 'expense-color'}">${d > 0 ? '▲' : '▼'} ${_dashMoney(Math.abs(d))}</span>`
    const inner = `<span>${label}</span><span class="dash-now">${_dashMoney(now)}</span><span class="dash-diff">${how}</span>`
    return run ? `<button type="button" class="dash-change" onclick="${run}">${inner}</button>` : `<div class="dash-change dash-total">${inner}</div>`
  }
  // By purchases, like the categories under it: one total, and its parts.
  const cur = expensesByCategory(c.cur), prev = expensesByCategory(c.prev)
  const now = new Map(cur.rows.map(r => [r.catId, r])), before = new Map(prev.rows.map(r => [r.catId, r]))
  const moved = [...new Set([...now.keys(), ...before.keys()])].map(id => ({ id, name: (now.get(id) || before.get(id)).name, now: now.get(id)?.total || 0, before: before.get(id)?.total || 0 }))
    .filter(r => Math.abs(r.now - r.before) >= DASH_CHANGE_MIN).sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before)).slice(0, DASH_CHANGE_ROWS)
  return `<section class="card dash-changed">${title}
    <p class="dash-sub">${formatMonth(month)} ${comparisonLabel(c, 1)}</p>
    ${change('הכנסות', sumIncome(c.cur), sumIncome(c.prev), true)}
    ${change('הוצאות', cur.total, prev.total, false)}
    ${moved.length ? `<div class="dash-cats">איפה ההוצאות זזו</div>${moved.map(r => change(escHtml(r.name), r.now, r.before, false, `dashOpenCategory('${r.id}','${month}')`)).join('')}` : ''}
  </section>`
}

function dashOpenCategory(catId, month) {
  openTransactions({ category: catId, period: monthPeriod(month) })
}

// ===== DESKTOP =====
function renderDashboard() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_renderDashboard === 'function') return M_renderDashboard()
  const last = lastImportInfo(getTransactions()), lastEl = document.getElementById('dashLastImport')
  lastEl.textContent = last ? last.text : ''
  lastEl.title = last ? last.title : ''
  document.getElementById('dashBody').innerHTML = dashHTML()
}
