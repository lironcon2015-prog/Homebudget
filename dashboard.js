// ===== DASHBOARD =====
// One month, looked at after it ended: its balance, whether that is good or bad, what
// made it so, and what needs the user. Data arrives by uploading statements, so there
// is no forecast here. The computer and the phone show the same cards. Whole shekels:
// the exact ones are a press away. docs/dev/calculations.md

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
const _dashRow = (label, value) => `<div class="dash-row"><span>${label}</span><span>${value}</span></div>`

// ----- which month -----
const DASH_MONTHS = 12, DASH_USUAL_MONTHS = 6
const DASH_QUIET_DAYS = 10       // the last charge of a month may come this long before its end
let _dashPick = null             // { month, from }: chosen with the arrows, until a newer month is full

// The day up to which every bank account in use is known. A cash purchase typed today
// says nothing about the bank's statement.
function _dashBankKnown(all) {
  const today = _iso(new Date()), accounts = getAccounts(), bank = accounts.filter(a => a.type === 'checking')
  const last = new Map((bank.length ? bank : accounts.filter(a => PL_ACCOUNT_TYPES.has(a.type))).map(a => [a.id, '']))
  for (const t of all) {
    if (!last.has(t.accountId) || !t.date || t.date > today) continue
    if (t.date > last.get(t.accountId)) last.set(t.accountId, t.date)
  }
  const days = [...last.values()].filter(Boolean).sort(), newest = days[days.length - 1]
  if (!newest) return { day: '', imported: '' }
  const day = days.find(x => _daysBetween(x, newest) <= 60)
  const imported = all.reduce((m, t) => last.has(t.accountId) && t.date?.slice(0, 7) === day.slice(0, 7) && t.importedAt > m ? t.importedAt : m, 0)
  return { day, imported: imported ? _iso(new Date(imported)) : '' }
}

// All of the month is here: the bank goes past it, or its statement was imported after
// it ended and reaches its last days.
function _dashIsFull(month, known) {
  const end = _monthEndISO(month)
  return known.day >= end || (known.day.slice(0, 7) === month && known.imported > end && _daysBetween(known.day, end) <= DASH_QUIET_DAYS)
}

// Near enough to the end to open on, though not to compare as a whole month.
const _dashNearEnd = (month, known) => known.day.slice(0, 7) === month && _daysBetween(known.day, _monthEndISO(month)) <= DASH_QUIET_DAYS

function _dashState(all) {
  const by = new Map(), pl = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id)), banked = new Map(), current = _ym(new Date())
  for (const t of all) {
    const m = getTxEffectiveMonth(t)
    if (!m) continue
    if (!by.has(m)) by.set(m, [])
    by.get(m).push(t)
    if (pl.has(t.accountId) && (!banked.has(m) || t.date < banked.get(m))) banked.set(m, t.date)
  }
  const months = [...by.keys()].filter(m => m <= current).sort(), known = _dashBankKnown(all)
  const full = months.filter(m => banked.has(m) && _dashIsFull(m, known))
  const open = months.filter(m => full.includes(m) || banked.has(m) && _dashNearEnd(m, known))
  const from = open[open.length - 1] || months[months.length - 1] || current
  if (_dashPick && _dashPick.from !== from) _dashPick = null
  const month = _dashPick?.month || from
  // The first month of the data usually starts in its middle, and is no measure of a month.
  const first = [...banked.keys()].sort()[0]
  const whole = full.filter(m => m !== first || Number(banked.get(m).slice(8, 10)) <= DASH_QUIET_DAYS)
  return { all, by, months, known, month, from, whole, hasBank: banked.has(month), isFull: full.includes(month) }
}
const _dashRows = (s, month) => s.by.get(month) || []

function dashGo(month) {
  const s = _dashState(getTransactions())
  _dashPick = month === s.from ? null : { month, from: s.from }
  refreshScreen()
}

function _dashNavHTML(s) {
  const step = (m, arrow, label) => `<button type="button" class="btn-ghost" id="dash${label === 'הבא' ? 'Next' : 'Prev'}" aria-label="החודש ${label}: ${_budgetFormatMonth(m)}" ${s.months.length && m >= s.months[0] && m <= s.months[s.months.length - 1] ? '' : 'disabled'} onclick="dashGo('${m}')">${arrow}</button>`
  return `<div class="dash-nav">${step(shiftMonth(s.month, -1), '→', 'הקודם')}<h2>${_budgetFormatMonth(s.month)}</h2>${step(shiftMonth(s.month, 1), '←', 'הבא')}
    ${s.month === s.from ? '' : `<button type="button" class="card-link" id="dashBack" onclick="dashGo('${s.from}')">חזרה ל${_budgetFormatMonth(s.from)}</button>`}</div>`
}

function dashHTML() {
  const all = getTransactions()
  if (!all.length) return `<div class="card">${dashEmptyHTML()}</div>`
  const s = _dashState(all)
  return _dashNavHTML(s) + `<div class="side-layout">
    <div class="side-main">${_dashNetHTML(s)}<div class="dash-two">${_dashUnusualHTML(s)}${_dashBudgetHTML(s.month)}</div></div>
    <aside class="side-panel" aria-label="מה דורש טיפול ויתרה">${_dashTodoHTML(s)}${_dashBalancesHTML()}</aside>
  </div>`
}

// ----- 1. the balance -----
const _dashName = m => _HE_MONTHS[Number(m.slice(5, 7)) - 1]
// ▲ ▼ and the size of a change; green when it is for the better.
function _dashDiff(d, goodUp) {
  d = Math.round(d)
  return d === 0 ? 'ללא שינוי' : `<span class="${(d > 0) === goodUp ? 'income-color' : 'expense-color'}">${d > 0 ? '▲' : '▼'} ${_dashMoney(Math.abs(d))}</span>`
}

function _dashNetHTML(s) {
  const title = `<h2 class="card-title">המאזן של ${_dashName(s.month)}</h2>`
  if (!s.hasBank) return `<section class="card dash-net">${title}<p class="empty-line">אין תנועות בנק בחודש הזה, ולכן אין מאזן.
    <button type="button" class="card-link" onclick="navigate('import')">ייבוא דוח ›</button></p></section>`
  const f = periodFigures(_dashRows(s, s.month)), part = (label, n) => `<div><span>${label}</span><b>${_dashMoney(n)}</b></div>`
  return `<section class="card dash-net"><div>${title}
      <div class="dash-big ${f.net < 0 ? 'expense-color' : 'income-color'}">${_dashMoney(f.net, { sign: true })}</div>
      <div class="dash-parts">${part('הכנסות', f.income)}${part('הוצאות', f.expenses)}${f.refunds > 0 ? part('החזרים', f.refunds) : ''}</div>
      ${_dashKeptHTML(f)}
      ${s.isFull ? '' : `<p class="gap-note">${s.known.day.slice(0, 7) === s.month ? `הנתונים מהבנק הם עד ${formatDate(s.known.day)}, והחודש עוד לא מלא.` : 'הדוח של הבנק לחודש הזה עוד לא יובא במלואו.'}</p>`}
    </div><div>${_dashChartHTML(s, f)}</div></section>`
}

// Money put into savings left the bank, and is still the user's.
function _dashKeptHTML(f) {
  const saved = Math.round(f.hiddenSavings), drawn = Math.round(f.capitalIncome), kept = f.net + f.hiddenSavings - f.capitalIncome
  if (!saved && !drawn) return ''
  const lines = []
  if (saved) lines.push(`מתוך ההוצאות, <b>${_dashMoney(saved)}</b> עברו לחיסכון.`)
  if (drawn) lines.push(`מתוך ההכנסות, <b>${_dashMoney(drawn)}</b> הגיעו מחיסכון או מהשקעות.`)
  lines.push(`מאזן בנטרול תנועות חיסכון והשקעות: <b>${_dashMoney(kept)}</b>${Math.round(kept) > 0 && !drawn && f.income > 0 ? `, שהם ${Math.round(f.savingsRate * 100)}% מההכנסות` : ''}.`)
  return `<div class="dash-kept ${Math.round(kept) < 0 ? 'is-short' : ''}">${lines.join('<br>')}</div>`
}

function _dashChartHTML(s, f) {
  const upTo = end => Array.from({ length: DASH_MONTHS }, (_, i) => shiftMonth(end, i - DASH_MONTHS + 1))
  // The bars stay where they are when one of them is pressed: only the marked one changes.
  const own = upTo(s.month), last = upTo(s.from), months = last.includes(s.month) ? last : own
  const net = new Map([...new Set([...months, ...own])].filter(m => m === s.month || s.whole.includes(m)).map(m => [m, m === s.month ? f.net : periodFigures(_dashRows(s, m)).net]))
  const before = own.slice(0, -1).filter(m => net.has(m)), avg = before.reduce((sum, m) => sum + net.get(m), 0) / before.length
  const prev = shiftMonth(s.month, -1), notes = []
  if (s.isFull) {
    if (net.has(prev)) notes.push(`מול ${_dashName(prev)}: ${_dashDiff(f.net - net.get(prev), true)}`)
    if (before.length > 1) notes.push(`מול הממוצע (${_dashMoney(avg)}): ${_dashDiff(f.net - avg, true)}`)
  } else {
    const c = comparePeriods(s.all, monthPeriod(s.month), 1)
    if (c && c.prev.length) notes.push(`${comparisonLabel(c, 1)}: ${_dashDiff(periodFigures(c.cur).net - periodFigures(c.prev).net, true)}`)
  }
  if (!before.length) return '<p class="empty-line">אין עדיין חודש מלא קודם להשוות אליו</p>'
  const drawn = months.filter(m => net.has(m)).map(m => net.get(m)), top = Math.max(0, ...drawn), span = top - Math.min(0, ...drawn) || 1, pct = n => `${(n / span * 100).toFixed(2)}%`
  const bar = m => {
    if (!net.has(m)) return `<span class="dash-bar"><span class="dash-bar-area"></span><small>${monthShort(m).replace('/', '<span>/')}</span></small></span>`
    const v = net.get(m)
    return `<button type="button" class="dash-bar ${m === s.month ? 'is-on' : ''}" data-key="${m}" aria-label="${_budgetFormatMonth(m)}: ${escAttr(formatCurrencyPlain(Math.round(v), { sign: true }))}" ${m === s.month ? 'aria-current="true"' : ''} onclick="dashGo('${m}')">
      <span class="dash-bar-area"><i class="${v < 0 ? 'is-neg' : ''}" style="top:${pct(top - Math.max(v, 0))};height:${pct(Math.abs(v))}"></i></span><small>${monthShort(m).replace('/', '<span>/')}</span></small></button>`
  }
  return `<h3 class="card-title">מאזן ב-12 חודשים</h3>
    <div class="dash-bars"><div class="dash-lines"><i style="top:${pct(top)}"></i>${before.length > 1 ? `<i class="is-avg" style="top:${pct(top - avg)}"></i>` : ''}</div>${months.map(bar).join('')}</div>
    <div class="dash-cmp">${notes.map(x => `<span>${x}</span>`).join('')}</div>`
}

// ----- 2. what made it so -----
const DASH_CHANGE_MIN = 100, DASH_LIST_ROWS = 5
const _dashHead = (...names) => `<div class="dash-line dash-head">${names.map(n => `<span>${n}</span>`).join('')}</div>`

function _dashUnusualHTML(s) {
  const title = `<h2 class="card-title card-title-row">מה היה שונה מהרגיל <button type="button" class="card-link" onclick="navigate('analysis')">ניתוח ›</button></h2>`
  const card = body => `<section class="card">${title}${body}</section>`
  if (!s.isFull) return card('<p class="empty-line">החודש עוד לא מלא, ולכן אין עדיין מה להשוות לרגיל</p>')
  const before = Array.from({ length: DASH_USUAL_MONTHS }, (_, i) => shiftMonth(s.month, -i - 1)).filter(m => s.whole.includes(m))
  if (before.length < 2) return card('<p class="empty-line">אין עדיין מספיק חודשים כדי לדעת מה רגיל</p>')
  const cur = expensesByCategory(_dashRows(s, s.month)), rows = new Map(cur.rows.map(r => [r.catId, { id: r.catId, name: r.name, now: r.total, usual: 0 }]))
  for (const m of before) for (const r of expensesByCategory(_dashRows(s, m)).rows) {
    if (!rows.has(r.catId)) rows.set(r.catId, { id: r.catId, name: r.name, now: 0, usual: 0 })
    rows.get(r.catId).usual += r.total / before.length
  }
  const moved = [...rows.values()].filter(r => Math.abs(r.now - r.usual) >= DASH_CHANGE_MIN).sort((a, b) => Math.abs(b.now - b.usual) - Math.abs(a.now - a.usual)).slice(0, DASH_LIST_ROWS)
  if (!moved.length) return card('<p class="empty-line">כל הקטגוריות היו כרגיל</p>')
  return card(`<div class="dash-list">${_dashHead('קטגוריה', _dashName(s.month), before.length === 6 ? 'מול ממוצע חצי שנה' : `מול ממוצע ${before.length} חודשים`)}
    ${moved.map(r => `<button type="button" class="dash-line" onclick="dashOpenCategory('${r.id}','${s.month}')"><span>${escHtml(r.name)}</span><b>${_dashMoney(r.now)}</b><span>${_dashDiff(r.now - r.usual, false)}</span></button>`).join('')}</div>
    ${spendingGapNote(_dashRows(s, s.month), cur.total)}`)
}

function dashOpenCategory(catId, month) {
  openTransactions({ category: catId, period: monthPeriod(month) })
}

// Without the balance carried in from the month before: it is not this month's.
function _dashBudgetHTML(month) {
  const rows = computeBudgetStatus(month).filter(r => r.type !== 'income' && !_isCarryover(r.categoryId))
  const title = `<h2 class="card-title card-title-row">תקציב מול ביצוע <button type="button" class="card-link" onclick="openBudgetScreenAtMonth('${month}')">תקציב ›</button></h2>`
  if (!rows.some(r => r.budget > 0)) return `<section class="card">${title}<p class="empty-line">לא הוגדר תקציב לחודש הזה</p></section>`
  const line = (name, spent, of) => {
    const left = Math.round(of) - Math.round(spent)
    return `<div class="dash-line"><span>${name}</span><span><b>${_dashMoney(spent)}</b> <small>/ ${_dashMoney(of)}</small></span>
      <span class="${left < 0 ? 'expense-color' : 'income-color'}">${left < 0 ? `חריגה ${_dashMoney(-left)}` : left ? `נשארו ${_dashMoney(left)}` : 'נוצל במלואו'}</span></div>`
  }
  const mine = rows.filter(r => r.budget > 0).sort((a, b) => b.actual / b.budget - a.actual / a.budget), more = mine.length - DASH_LIST_ROWS
  return `<section class="card">${title}<div class="dash-list">${_dashHead('קטגוריה', 'יצא מתוך', 'הפרש')}
    ${mine.slice(0, DASH_LIST_ROWS).map(r => line(escHtml(_budgetCategoryProxy(r.categoryId)?.name || NO_CATEGORY), r.actual, r.budget)).join('')}</div>
    ${more > 0 ? `<p class="gap-note">ועוד ${countOf(more, 'קטגוריה אחת', 'קטגוריות')} במסך התקציב.</p>` : ''}</section>`
}

// ----- 3. what needs the user -----
let _dashBare = []
function _dashTodoHTML(s) {
  const proposals = [...missingStatements(s.month, s.isFull), ...agentProposals()], todo = _dashQueuesHTML(proposals) + agentRowsHTML(proposals), alerts = ANOM_rowsHTML()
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
    + queue(charges, 'refresh', `${countOf(charges, 'חיוב קבוע אחד מחכה', 'חיובים קבועים מחכים')} לאישור`, 'רק מה שאושר נספר בקבועות', 'לאישור', "navigate('recurring')")
}

// ----- the money in the bank -----
// Checking and cash only: what the app knows of the others is not a balance. Always
// the latest one, whichever month is open, so the day it is true for is beside it.
function _dashBalancesHTML() {
  const accounts = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)), known = bankKnownThrough()
  if (!accounts.length) return `<p class="empty-line">אין חשבון עו״ש או מזומן. <button type="button" class="card-link" onclick="openSettingsTab('accounts')">הוספת חשבון</button></p>`
  const held = othersMoneyHeld(_iso(new Date()))
  return `<details class="dash-more" id="dashAccounts"><summary><span>יתרה בעו״ש ובמזומן${known ? `, נכון ל-${formatDate(known)}` : ''}: <b>${_dashMoney(getCheckingCashBalance())}</b></span></summary>
    ${accounts.map(a => _dashRow(escHtml(a.name), _dashMoney(getAccountBalance(a.id)))).join('')}
    ${held > 0 ? `<p class="gap-note">${_dashMoney(held)} מהיתרה הם כסף של אחרים.</p>` : ''}</details>`
}

// ===== DESKTOP =====
function renderDashboard() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_renderDashboard === 'function') return M_renderDashboard()
  const last = lastImportInfo(getTransactions()), lastEl = document.getElementById('dashLastImport')
  lastEl.textContent = last ? last.text : ''
  lastEl.title = last ? last.title : ''
  document.getElementById('dashBody').innerHTML = dashHTML()
}
