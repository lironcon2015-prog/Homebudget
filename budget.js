// ===== BUDGETS (v1.12) =====
// Budget record: { id, categoryId, monthKey, amount, type, createdAt, updatedAt }
// monthKey ('YYYY-MM') added in v1.12 — every budget is per month. Legacy records
// (no monthKey) get migrated to the CURRENT month via migrateBudgetMonthly_v2,
// so the previous user's single-record-per-category still tracks this month.
//
// Virtual categories:
//   UNFORESEEN_ID     — expense residual (בלת״ם): auto-sum of un-budgeted expenses.
//   OTHER_INCOME_ID   — income  residual (הכנסות אחרות): auto-sum of un-budgeted income.
//   CARRYOVER_INCOME_ID  — manual planning row: surplus carried in from previous month,
//                          entered by the user on the income side of the budget.
//   CARRYOVER_EXPENSE_ID — manual planning row: deficit/debt from previous month,
//                          entered by the user on the expense side of the budget.
//
// Carryover rows only affect the PLANNING totals (incBudget / expBudget) — actual
// income/expense stay attributed to the month the transaction happened in, so P&L
// in the dashboard/analysis is never touched.

const UNFORESEEN_ID = '__unforeseen__'
const UNFORESEEN_NAME = 'בלת״ם'
const UNFORESEEN_ICON = 'ic:file'
const UNFORESEEN_COLOR = '#a78bfa'

const OTHER_INCOME_ID = '__other_income__'
const OTHER_INCOME_NAME = 'הכנסות אחרות'
const OTHER_INCOME_ICON = 'ic:banknote'
const OTHER_INCOME_COLOR = '#22d3ee'

const CARRYOVER_INCOME_ID  = '__carryover_income__'
const CARRYOVER_EXPENSE_ID = '__carryover_expense__'

// Refunds row on the budget screen. REFUND_BUCKET_ID comes from core.js so the
// dashboard bucket, the analysis bucket and this row are the same identity.
function _isRefundRow(catId)   { return catId === REFUND_BUCKET_ID }
function _isUnforeseen(catId)  { return catId === UNFORESEEN_ID }
function _isOtherIncome(catId) { return catId === OTHER_INCOME_ID }
function _isResidual(catId)    { return _isUnforeseen(catId) || _isOtherIncome(catId) }
function _isCarryover(catId)   { return catId === CARRYOVER_INCOME_ID || catId === CARRYOVER_EXPENSE_ID }

function getBudgets() { return DB.get('finBudgets', []) }
function saveBudgets(b) { DB.set('finBudgets', b) }

// A budget goes on until it is changed. A month without amounts of its own has
// those of the last month that has them. The balance carried in is a fact about
// one month and never goes on.
//   regular   on a record: the amount that goes on, when this month is an exception
//             (0: the exception adds or removes the category for this month only)
const _isMonthlyAmount = b => !_isCarryover(b.categoryId)
function budgetSourceMonth(monthKey, all = getBudgets()) {
  return all.reduce((best, b) => _isMonthlyAmount(b) && b.monthKey <= monthKey && b.monthKey > best ? b.monthKey : best, '')
}
function _continued(all, monthKey) {
  const from = budgetSourceMonth(monthKey, all)
  if (!from || from === monthKey) return []
  return all.filter(b => b.monthKey === from && _isMonthlyAmount(b) && (b.regular ?? b.amount) > 0)
    .map(({ regular, ...b }) => ({ ...b, amount: regular ?? b.amount, monthKey }))
}

function getBudgetsForMonth(monthKey) {
  const all = getBudgets()
  return all.filter(b => b.monthKey === monthKey && !('regular' in b && !b.amount)).concat(_continued(all, monthKey))
    .filter(b => _budgetCategoryProxy(b.categoryId))
}

// Before a change to a month that only continues another: the amounts become its own.
function _ownAmounts(all, monthKey) {
  return all.concat(_continued(all, monthKey).map(b => ({ ...b, id: genId(), createdAt: Date.now(), updatedAt: Date.now() })))
}

function migrateBudgetType_v1() {
  if (localStorage.getItem('migration_budget_type_v1') === '1') return
  const all = getBudgets()
  let changed = 0
  all.forEach(b => { if (!b.type) { b.type = 'expense'; changed++ } })
  if (changed > 0) saveBudgets(all)
  localStorage.setItem('migration_budget_type_v1', '1')
}

function migrateBudgetMonthly_v2() {
  if (localStorage.getItem('migration_budget_monthly_v2') === '1') return
  const all = getBudgets()
  const cm = _ym(new Date())
  let changed = 0
  all.forEach(b => { if (!b.monthKey) { b.monthKey = cm; changed++ } })
  if (changed > 0) saveBudgets(all)
  localStorage.setItem('migration_budget_monthly_v2', '1')
}

// Upsert by (categoryId, monthKey). If monthKey omitted, defaults to current month.
function setBudget(categoryId, monthKey, amount, type = 'expense') {
  if (!monthKey) monthKey = _ym(new Date())
  const all = _isCarryover(categoryId) ? getBudgets() : _ownAmounts(getBudgets(), monthKey)
  const idx = all.findIndex(b => b.categoryId === categoryId && b.monthKey === monthKey)
  // Agorot, never float dust. A balance summed out of hundreds of transaction
  // amounts lands on 8000.000000000002, and the number input then shows every
  // one of those digits.
  const amt = Math.round((parseFloat(amount) || 0) * 100) / 100
  const now = Date.now()
  if (idx >= 0) {
    all[idx] = { ...all[idx], amount: amt, type, updatedAt: now }
    delete all[idx].regular
  } else {
    all.push({ id: genId(), categoryId, monthKey, amount: amt, type, createdAt: now, updatedAt: now })
  }
  saveBudgets(all)
}

// Delete a specific (category, month) record. Omit monthKey to wipe every
// month for this category (used e.g. when a category itself is deleted).
function deleteBudget(categoryId, monthKey) {
  if (!monthKey) {
    saveBudgets(getBudgets().filter(b => b.categoryId !== categoryId))
    return
  }
  const all = _isCarryover(categoryId) ? getBudgets() : _ownAmounts(getBudgets(), monthKey)
  const kept = all.filter(b => !(b.categoryId === categoryId && b.monthKey === monthKey))
  // The last amount of the month: an empty month would go back to the one before it.
  if (kept.length < all.length && !_isCarryover(categoryId) && budgetSourceMonth(monthKey, kept) !== monthKey && budgetSourceMonth(monthKey, kept)) {
    kept.push({ ...all.find(b => b.categoryId === categoryId && b.monthKey === monthKey), amount: 0, regular: 0 })
  }
  saveBudgets(kept)
}

// The change just made to an amount holds for this month alone; `was` goes on.
function keepBudgetRegular(categoryId, monthKey, was, type) {
  const all = getBudgets(), b = all.find(x => x.categoryId === categoryId && x.monthKey === monthKey)
  if (b) b.regular = was
  else all.push({ id: genId(), categoryId, monthKey, amount: 0, regular: was, type, createdAt: Date.now(), updatedAt: Date.now() })
  saveBudgets(all)
}

// Rename excludeFromUnforeseen → excludeFromBudget. Old field only dropped
// the tx from the בלת״ם sum (it counted in its own category anyway). New
// field drops the tx from every budget row, which is a superset — and for
// uncovered txs (the only ones the old flag affected) the behaviour is
// identical.
function migrateExcludeFromUnforeseen_v1() {
  if (localStorage.getItem('migration_exclude_from_budget_v1') === '1') return
  const txs = getTransactions()
  let changed = 0
  txs.forEach(t => {
    if (t.excludeFromUnforeseen && !t.excludeFromBudget) {
      t.excludeFromBudget = true
      changed++
    }
    if (t.excludeFromUnforeseen !== undefined) {
      delete t.excludeFromUnforeseen
      changed++
    }
  })
  if (changed > 0) DB.set('finTransactions', txs)
  localStorage.setItem('migration_exclude_from_budget_v1', '1')
}

// CC lump detection moved to core.js (ccLumpTargetForTx / ccDetailByBill
// / spentAmount) — shared by analysis & budget. Of a card payment, only what
// the purchases on its bill do not explain is counted.

// Pre-computed once per call so budgetExpenseAmount doesn't re-derive these for
// every tx.
function _budgetMonthContext() {
  return {
    savingsInvestIds: analysisExpenseSavingsInvestIds(),
    ccDetail: ccDetailByBill(),
  }
}

// GROSS: a refund does not shrink the category it carries. A budget answers
// "how much did I let this category cost me this month", and a refund usually
// pays back an expense from another month (or from an installment plan), so
// netting it here made one month read as a breach and another as exemplary
// discipline. Refunds get their own row instead (budgetRefundAmount).
function budgetExpenseAmount(t, ctx) {
  if (t.excludeFromBudget) return 0
  if (t.type === 'transfer') return 0
  if (ctx.savingsInvestIds.has(t.accountId)) return 0
  return t.amount < 0 ? spentAmount(t, ctx.ccDetail) : 0
}

function budgetRefundAmount(t, ctx) {
  if (t.excludeFromBudget) return 0
  if (t.type !== 'refund' || !(t.amount > 0)) return 0
  if (ctx.savingsInvestIds.has(t.accountId)) return 0
  if (shouldDropCcLump(t, ctx.ccDetail)) return 0
  return mineAmount(t)
}

// Month total for the budget screen's refunds row. Not part of
// computeBudgetStatus: those rows carry a budget and feed the expense totals,
// and a refund has neither a target nor a place inside gross spending.
function computeBudgetRefunds(monthKey) {
  const txs = getTransactions().filter(t => getTxEffectiveMonth(t) === monthKey)
  const ctx = _budgetMonthContext()
  let total = 0, count = 0
  for (const t of txs) {
    const r = budgetRefundAmount(t, ctx)
    if (r <= 0) continue
    total += r
    count++
  }
  return { total, count }
}

function budgetIncomeAmount(t) {
  if (t.excludeFromBudget) return 0
  return countedIncomeAmount(t)
}

// Synthesizes a "category" object for residual/virtual slots so UI code stays
// uniform. Real categories go through getCategoryById.
function _budgetCategoryProxy(catId) {
  if (_isUnforeseen(catId)) {
    return { id: UNFORESEEN_ID, name: UNFORESEEN_NAME, icon: UNFORESEEN_ICON, color: UNFORESEEN_COLOR, type: 'expense', _virtual: true }
  }
  if (_isOtherIncome(catId)) {
    return { id: OTHER_INCOME_ID, name: OTHER_INCOME_NAME, icon: OTHER_INCOME_ICON, color: OTHER_INCOME_COLOR, type: 'income', _virtual: true }
  }
  if (catId === CARRYOVER_INCOME_ID) {
    return { id: CARRYOVER_INCOME_ID, name: 'יתרה מחודש קודם', icon: 'ic:vault', color: '#22c55e', type: 'income', _virtual: true }
  }
  if (catId === CARRYOVER_EXPENSE_ID) {
    return { id: CARRYOVER_EXPENSE_ID, name: 'גירעון מחודש קודם', icon: 'ic:chart', color: '#f97316', type: 'expense', _virtual: true }
  }
  if (_isRefundRow(catId)) {
    return { id: REFUND_BUCKET_ID, name: REFUND_BUCKET_NAME, icon: 'ic:undo', color: REFUND_BUCKET_COLOR, type: 'refund', _virtual: true }
  }
  return getCategoryById(catId)
}

// Per-category status for a specific month.
//
// SCOPE: analysis-style (CC detail per category) via budgetExpenseAmount. Of a
// bank-side CC lump, only what the purchases on its bill do not explain counts:
// all of it when the card has no statement here, or that spend would vanish.
//
// The residual rows (UNFORESEEN_ID for expense, OTHER_INCOME_ID for income)
// aggregate every tx whose category isn't covered by another budget row in
// the same direction. Any tx with t.excludeFromBudget=true is dropped from
// the residual AND from its own-category sum (a global "ignore in budget").
function computeBudgetStatus(monthKey) {
  const budgets = getBudgetsForMonth(monthKey)
  const txs = getTransactions().filter(t => getTxEffectiveMonth(t) === monthKey)
  const ctx = _budgetMonthContext()
  const sets = _coveredCatSets(budgets)

  // Synthesize residual budget stubs if the user hasn't set one explicitly.
  // The residual actual must always surface — otherwise un-budgeted expenses
  // / incomes silently vanish from the screen and the totals.
  const allBudgets = budgets.slice()
  if (!allBudgets.some(b => _isUnforeseen(b.categoryId))) {
    allBudgets.push({ categoryId: UNFORESEEN_ID, monthKey, amount: 0, type: 'expense', _synthetic: true })
  }
  if (!allBudgets.some(b => _isOtherIncome(b.categoryId))) {
    allBudgets.push({ categoryId: OTHER_INCOME_ID, monthKey, amount: 0, type: 'income', _synthetic: true })
  }

  return allBudgets.map(b => {
    const cat = _budgetCategoryProxy(b.categoryId)
    const type = b.type || 'expense'
    let actual = 0
    if (_isCarryover(b.categoryId)) {
      // The carried balance is not a plan waiting to happen — it is money that
      // was counted in the bank on the last day of last month. Reporting it as
      // 'בפועל' too is what makes the budget screen's actual side add up to
      // what is really available; leaving it at 0 read as if the money never
      // arrived. No P&L screen consumes these rows, so nothing double-counts.
      actual = b.amount
    } else if (_isUnforeseen(b.categoryId)) {
      for (const t of txs) {
        if (t.categoryId && sets.expense.has(t.categoryId)) continue
        actual += budgetExpenseAmount(t, ctx)
      }
    } else if (_isOtherIncome(b.categoryId)) {
      for (const t of txs) {
        if (t.categoryId && sets.income.has(t.categoryId)) continue
        actual += budgetIncomeAmount(t)
      }
    } else {
      const catTxs = txs.filter(t => t.categoryId === b.categoryId)
      actual = type === 'income'
        ? catTxs.reduce((s,t)=>s+budgetIncomeAmount(t),0)
        : catTxs.reduce((s,t)=>s+budgetExpenseAmount(t, ctx),0)
    }
    const budget = b.amount
    const remaining = budget - actual
    const pct = budget > 0 ? (actual / budget) * 100 : 0
    return { ...b, type, cat, budget, actual, remaining, pct, isResidual: _isResidual(b.categoryId) }
  }).sort((a,b) => b.pct - a.pct)
}

function _coveredCatSets(budgets) {
  const expense = new Set()
  const income = new Set()
  budgets.forEach(b => {
    if (_isResidual(b.categoryId) || _isCarryover(b.categoryId)) return
    const t = b.type || 'expense'
    if (t === 'expense') expense.add(b.categoryId)
    else if (t === 'income') income.add(b.categoryId)
  })
  return { expense, income }
}

// Transactions that would feed a specific budget row, used by the editor
// modal. Works whether or not a budget record exists yet — `catId` may be a
// real category or one of the virtual residual ids.
//   { includeExcluded: true } → also lists txs the user has set
//   excludeFromBudget on (rendered greyed-out so they can be re-included).
function computeBudgetRowTxs(catId, monthKey, type, { includeExcluded = false } = {}) {
  const budgets = getBudgetsForMonth(monthKey)
  const txs = getTransactions().filter(t => getTxEffectiveMonth(t) === monthKey)
  const ctx = _budgetMonthContext()
  const sets = _coveredCatSets(budgets)
  const effType = type || (_isRefundRow(catId) ? 'refund' : _isOtherIncome(catId) ? 'income' : 'expense')

  // All three branches ignore excludeFromBudget so the modal can list excluded
  // rows greyed-out; the caller filters them unless includeExcluded is set.
  const amountFor = effType === 'income'
    ? countedIncomeAmount
    : effType === 'refund'
    ? ((t) => {
        if (t.type !== 'refund' || !(t.amount > 0)) return 0
        if (ctx.savingsInvestIds.has(t.accountId)) return 0
        if (shouldDropCcLump(t, ctx.ccDetail)) return 0
        return mineAmount(t)
      })
    : ((t) => {
        if (t.type === 'transfer') return 0
        if (ctx.savingsInvestIds.has(t.accountId)) return 0
        return t.amount < 0 ? spentAmount(t, ctx.ccDetail) : 0
      })

  const matchesRow = (t) => {
    // The refunds row spans every category — that is the point of it.
    if (_isRefundRow(catId)) return true
    if (_isUnforeseen(catId)) return !(t.categoryId && sets.expense.has(t.categoryId))
    if (_isOtherIncome(catId)) return !(t.categoryId && sets.income.has(t.categoryId))
    return t.categoryId === catId
  }

  const out = []
  for (const t of txs) {
    if (!matchesRow(t)) continue
    const amt = amountFor(t)
    if (amt === 0) continue
    if (!includeExcluded && t.excludeFromBudget) continue
    out.push({ tx: t, amount: amt })
  }
  out.sort((a, b) => b.amount - a.amount)
  return out
}

function setTxExcludeFromBudget(txId, exclude) {
  const txs = getTransactions()
  const idx = txs.findIndex(t => t.id === txId)
  if (idx < 0) return
  if (exclude) txs[idx].excludeFromBudget = true
  else delete txs[idx].excludeFromBudget
  DB.set('finTransactions', txs)
}

function computeBudgetTotals(monthKey) {
  const rows = computeBudgetStatus(monthKey)
  const exp = rows.filter(r => r.type !== 'income')
  const inc = rows.filter(r => r.type === 'income')
  return {
    rows, exp, inc,
    expBudget: exp.reduce((s,r)=>s+r.budget,0),
    expActual: exp.reduce((s,r)=>s+r.actual,0),
    incBudget: inc.reduce((s,r)=>s+r.budget,0),
    incActual: inc.reduce((s,r)=>s+r.actual,0),
  }
}

// ===== ONE WAY TO SAY HOW A MONTH STANDS =====
// The class that colours a row. Exactly on the plan is not a breach: a fixed
// bill lands on its budget to the agora every month.
function budgetLevel(actual, budget, isIncome) {
  if (!(budget > 0) || !(actual > 0)) return ''
  const left = Math.round((budget - actual) * 100)
  if (isIncome) return left <= 0 ? 'budget-ok' : actual >= budget * .7 ? 'budget-warn' : 'budget-danger'
  if (left < 0) return 'budget-over'
  return left === 0 || actual < budget * .7 ? 'budget-ok' : actual < budget * .9 ? 'budget-warn' : 'budget-danger'
}

// 100% only when it is exactly that: 99.8% of a target is not the target.
function budgetPct(actual, budget) {
  const pct = budget > 0 ? Math.round(actual / budget * 10000) / 100 : 0
  return pct < 100 ? Math.floor(pct) : Math.ceil(pct)
}

function budgetStatusText(actual, budget, isIncome) {
  if (!(budget > 0)) return isIncome ? 'לא הוגדר יעד' : 'לא הוגדר תקציב'
  const left = Math.round((budget - actual) * 100) / 100
  if (left === 0) return isIncome ? 'היעד הושג' : 'נוצל במלואו'
  if (isIncome) return left > 0 ? `חסרים ${formatCurrency(left)}` : `${formatCurrency(-left)} מעל היעד`
  return left > 0 ? `נותרו ${formatCurrency(left)}` : `חריגה של ${formatCurrency(-left)}`
}

// Where the month's spending is heading, from budgetOutlook().
function budgetPaceText(o) {
  const over = Math.round(o.over)
  return `לפי הקצב עד עכשיו, החודש ייגמר בהוצאות של ${formatCurrency(Math.round(o.expected), { whole: true })}: ${over > 0
    ? `<b class="expense-color">${formatCurrency(over, { whole: true })} מעל התקציב</b>` : `${formatCurrency(-over, { whole: true })} מתחת לתקציב`}.`
}

// ===== DASHBOARD CARD (aggregated totals only) =====
// Deliberately does NOT list per-category rows — the budget screen owns that,
// and the card's title links to it.
function renderBudgetCard(containerId, monthKey) {
  const el = document.getElementById(containerId)
  if (!el) return
  const { expBudget, expActual, incBudget, incActual } = computeBudgetTotals(monthKey)
  if (!(expBudget > 0) && !(incBudget > 0)) {
    el.innerHTML = emptyStateHTML({
      title: `עוד לא הוגדר תקציב ל${_budgetFormatMonth(monthKey)}`,
      text: `${expActual > 0 ? `הוצאות עד עכשיו: ${formatCurrency(expActual)}. ` : ''}אפשר להתחיל מהצעה לפי שלושת החודשים האחרונים.`,
      actions: [{ label: 'הצעת תקציב', onclick: `openBudgetScreenAtMonth('${monthKey}');openBudgetGenModal('${monthKey}')` }],
    })
    return
  }
  const row = (title, actual, budget, isIncome) => {
    const pct = budgetPct(actual, budget)
    return `<div class="budget-agg-row ${budgetLevel(actual, budget, isIncome)}">
      <div class="budget-agg-head"><span>${title}</span><span class="budget-agg-nums">${formatCurrency(actual)}${budget > 0 ? ` מתוך ${formatCurrency(budget)}` : ''}</span></div>
      ${budget > 0 ? `<div class="budget-agg-bar-track"><div class="budget-agg-bar-fill" style="width:${Math.min(100, pct)}%"></div></div>` : ''}
      <div class="budget-agg-foot"><span>${budgetStatusText(actual, budget, isIncome)}</span><span>${budget > 0 ? pct + '%' : ''}</span></div>
    </div>`
  }
  // Refunds are stated, never subtracted from the bar: the bar tracks gross
  // spending against the plan, so folding a credit into it would understate
  // what the month actually cost.
  const refunds = computeBudgetRefunds(monthKey)
  el.innerHTML = `
    <div class="budget-agg-grid">
      ${row('הוצאות', expActual, expBudget, false)}
      ${incBudget > 0 || incActual > 0 ? row('הכנסות', incActual, incBudget, true) : ''}
    </div>
    ${refunds.total > 0 ? `<p class="gap-note">החזרים בחודש הזה: <span class="refund-color">${formatCurrency(refunds.total)}</span>. הם לא מנוכים מההוצאות.</p>` : ''}`
}

// ===== BUDGET SCREEN (top-level) =====
let _budgetScreenMonth = null

function getBudgetScreenMonth() {
  if (!_budgetScreenMonth) _budgetScreenMonth = _ym(new Date())
  return _budgetScreenMonth
}

function shiftBudgetScreenMonth(delta) {
  _budgetScreenMonth = shiftMonth(getBudgetScreenMonth(), delta)
  renderBudgetScreen()
}

function openBudgetScreenAtMonth(monthKey) {
  if (monthKey) _budgetScreenMonth = monthKey
  navigate('budget')
}

const _HE_MONTHS = ['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר']
function _budgetFormatMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number)
  return `${_HE_MONTHS[m-1]} ${y}`
}

function renderBudgetScreen() {
  const container = document.getElementById('budgetScreenBody')
  if (!container) return
  const monthKey = getBudgetScreenMonth()
  const currentKey = _ym(new Date())
  const isPast = monthKey < currentKey
  const monthName = _budgetFormatMonth(monthKey)
  const { expBudget, expActual, incBudget, incActual } = computeBudgetTotals(monthKey)
  const hasBudget = getBudgetsForMonth(monthKey).some(b => b.amount > 0)
  const netBudget = incBudget - expBudget
  const netActual = incActual - expActual
  // Signed carry-in from the carryover rows. It is already inside netActual —
  // stated here only so the reader can see how much of the net was inherited.
  const carryIn = budgetCarryIn(monthKey)
  const sign = v => v >= 0 ? 'income-color' : 'expense-color'

  const [tag, tagCls] = monthKey === currentKey ? ['החודש', ''] : isPast ? ['היסטוריה', 'budget-month-tag-past'] : ['עתיד', 'budget-month-tag-future']
  const step = (delta, id, arrow) => {
    const name = _budgetFormatMonth(shiftMonth(monthKey, delta))
    return `<button type="button" class="btn-ghost" id="${id}" aria-label="${name}" onclick="shiftBudgetScreenMonth(${delta})">${delta < 0 ? arrow : ''}<span class="budget-step-name">${name}</span>${delta > 0 ? arrow : ''}</button>`
  }
  const monthNav = `
    <div class="budget-month-nav">
      ${step(-1, 'budgetPrevMonth', '→')}
      <div class="budget-month-label">${monthName} <span class="budget-month-tag ${tagCls}">${tag}</span></div>
      ${step(1, 'budgetNextMonth', '←')}
    </div>`

  const card = (label, actual, budget, isIncome) => `
      <div class="budget-summary-card">
        <div class="budget-label">${label}</div>
        <div class="budget-val"><span class="${isIncome ? 'income' : 'expense'}-color">${formatCurrency(actual)}</span>${budget > 0 ? ` מתוך ${formatCurrency(budget)}` : ''}</div>
        <div class="budget-sub">${budgetStatusText(actual, budget, isIncome)}</div>
      </div>`
  const pace = monthKey === currentKey ? budgetOutlook(monthKey) : null
  const paceNote = !pace ? '' : `<p class="gap-note">${budgetPaceText(pace)}</p>`
  const summary = `
    <div class="budget-summary-grid">
      ${card('הוצאות', expActual, expBudget, false)}
      ${card('הכנסות', incActual, incBudget, true)}
      <div class="budget-summary-card">
        <div class="budget-label">נטו</div>
        <div class="budget-val ${sign(netActual)}">${formatCurrency(netActual)}</div>
        ${hasBudget ? `<div class="budget-sub">לפי התקציב: <span class="${sign(netBudget)}">${formatCurrency(netBudget)}</span></div>` : ''}
        ${carryIn ? `<div class="budget-sub" title="הנטו כבר כולל את היתרה שהועברה מסוף החודש הקודם">מזה יתרה מחודש קודם: <span class="${sign(carryIn)}">${formatCurrency(carryIn)}</span></div>` : ''}
      </div>
    </div>`

  const btn = (label, onclick, cls = 'btn-ghost', tip = '') => `<button type="button" class="${cls}" onclick="${onclick}" title="${tip}">${label}</button>`
  const source = budgetSourceMonth(monthKey), earlier = budgetSourceMonth(shiftMonth(monthKey, -1))
  const filters = hasBudget ? btn(`חריגות (${_budgetFilterRows(monthKey, 'over').length})`, "openBudgetFilter('over')") + btn(`נוצלו מתחת לחצי (${_budgetFilterRows(monthKey, 'under').length})`, "openBudgetFilter('under')") : ''
  const edits = isPast ? '' : btn('הצעת תקציב', `openBudgetGenModal('${monthKey}')`, hasBudget ? 'btn-ghost' : 'btn-primary')
    + btn('הוספת יתרה מחודש קודם', 'importCarryoverFromPrevMonth()', 'btn-ghost', 'קריאת היתרה שהייתה בחשבונות העו״ש והמזומן בסוף החודש הקודם, והוספתה כשורה בתקציב')
    + (source !== monthKey ? '' : earlier ? btn(`חזרה לתקציב של ${_budgetFormatMonth(earlier)}`, 'clearBudgetForMonth()') : btn('מחיקת תקציב החודש', 'clearBudgetForMonth()'))
  const goesOn = source && source !== monthKey && hasBudget
    ? `<p class="gap-note">זה התקציב של ${_budgetFormatMonth(source)}, שממשיך.${isPast ? '' : ' סכום שמשנים כאן חל מהחודש הזה והלאה.'}</p>` : ''
  const actions = hasBudget ? `<div class="btn-row budget-actions">${filters}${edits}</div>${goesOn}`
    : isPast ? `<p class="gap-note">לא הוגדר תקציב ל${monthName}.</p>`
    : `<div class="card">
        <p class="budget-invite"><strong>עוד לא הוגדר תקציב ל${monthName}.</strong> אפשר להתחיל מהצעה לפי שלושת החודשים האחרונים, או למלא סכומים בטבלה. התקציב ממשיך מחודש לחודש עד שמשנים אותו.</p>
        <div class="btn-row budget-actions">${edits}</div>
      </div>`

  keepFocus(container, () => {
    container.innerHTML = monthNav + summary + paceNote + _budgetGapNote(monthKey, expActual) + actions + _renderBudgetScreenTable(monthKey, isPast, hasBudget)
  })
}

// Why this month's spending is not the dashboard's figure: purchases instead of
// the card's bill, and rows the user took out of the budget.
function _budgetGapNote(monthKey, expActual) {
  const txs = getTransactions().filter(t => getTxEffectiveMonth(t) === monthKey)
  const ctx = _budgetMonthContext()
  const removed = txs.reduce((s, t) => s + (t.excludeFromBudget ? budgetExpenseAmount({ ...t, excludeFromBudget: false }, ctx) : 0), 0)
  const income = txs.reduce((s, t) => s + (t.excludeFromBudget ? countedIncomeAmount(t) : 0), 0)
  const deficit = getBudgetsForMonth(monthKey).find(b => b.categoryId === CARRYOVER_EXPENSE_ID)?.amount || 0
  return spendingGapNote(txs, expActual - deficit + removed)
    + (removed > 0 || income > 0 ? `<p class="gap-note">הוצאו ידנית מהתקציב ולא נספרים כאן: ${[removed > 0 ? `${formatCurrency(removed)} מההוצאות` : '', income > 0 ? `${formatCurrency(income)} מההכנסות` : ''].filter(Boolean).join(', ')}.</p>` : '')
}

// Two short lists: overruns (more than 30% above the budget and at least ₪300),
// and rows that used less than half of theirs. For income the first is above the
// target and the second is short of it.
const BUDGET_UNDER_PCT = 0.5
const BUDGET_OVER_PCT = 1.3
const BUDGET_OVER_MIN_DELTA = 300
let _budgetFilterSheet = null

function _budgetFilterRows(monthKey, mode) {
  const rows = computeBudgetStatus(monthKey).filter(r => !r.isResidual && !_isCarryover(r.categoryId) && r.budget > 0 && (
    mode === 'under'
      ? r.actual < r.budget * BUDGET_UNDER_PCT
      : r.actual > r.budget * BUDGET_OVER_PCT && r.actual - r.budget >= BUDGET_OVER_MIN_DELTA))
  return rows.sort((a, b) => mode === 'under' ? a.pct - b.pct : (b.actual - b.budget) - (a.actual - a.budget))
}

function openBudgetFilter(mode) {
  const monthKey = getBudgetScreenMonth(), rows = _budgetFilterRows(monthKey, mode)
  const body = rows.map(r => {
    const isInc = r.type === 'income'
    // green = the "good" direction (expense under / income over), red otherwise
    const cls = (mode === 'under') !== isInc ? 'income-color' : 'expense-color'
    return `<button type="button" class="bf-row" onclick="_budgetFilterGo('${r.categoryId}','${monthKey}')">
      <span class="bf-cat">${catIconHTML(r.cat) || uiIcon('file', 16)} ${escHtml(r.cat.name)}${isInc ? ' <span class="bf-badge">הכנסה</span>' : ''}</span>
      <span class="bf-side">
        <span class="bf-nums"><span class="${cls}">${formatCurrency(r.actual)}</span> מתוך ${formatCurrency(r.budget)}</span>
        <span class="bf-sub ${cls}">${budgetPct(r.actual, r.budget)}% · ${budgetStatusText(r.actual, r.budget, isInc)}</span>
      </span>
    </button>`
  }).join('') || `<p class="empty-line">${mode === 'under' ? 'כל הסעיפים נוצלו ביותר מחצי.' : 'אין חריגות של יותר מ-30% ולפחות ₪300.'}</p>`
  _budgetFilterSheet = UK_sheet({
    title: `${mode === 'under' ? 'סעיפים שנוצלו מתחת לחצי' : 'חריגות מהתקציב'}, ${_budgetFormatMonth(monthKey)}`,
    content: `<div class="bf-list">${body}</div>`,
  })
}

function _budgetFilterGo(catId, monthKey) {
  _budgetFilterSheet?.close()
  _budgetFilterSheet = null
  navigateBudgetCatToTx(catId, monthKey)
}

// Enter moves to the next amount, like in a spreadsheet. Tab also stops at names.
function _budgetEnterKey(e) {
  if (e.key !== 'Enter' || !e.target.matches('.budget-input')) return
  e.preventDefault()
  const inputs = [...e.currentTarget.querySelectorAll('.budget-input')]
  ;(inputs[inputs.indexOf(e.target) + (e.shiftKey ? -1 : 1)] || e.target).focus()
}

const _budgetEmptyOpen = new Set()     // the redraw after each amount must not close the list
function _renderBudgetScreenTable(monthKey, readOnly, hasBudget) {
  const cats = getCategoriesSorted()
  const rowByKey = new Map(computeBudgetStatus(monthKey).map(r => [r.categoryId + '|' + r.type, r]))
  // What each category cost or brought in, with or without a budget of its own.
  const txs = getTransactions().filter(t => getTxEffectiveMonth(t) === monthKey)
  const ctx = _budgetMonthContext()
  const sums = amountOf => new Map(_byCategory(txs, amountOf).rows.map(r => [r.catId, r.total]))
  const own = { expense: sums(t => budgetExpenseAmount(t, ctx)), income: sums(budgetIncomeAmount) }

  const row = (c, type, { tag = '', tagTip = '', rowCls = '', opens = true } = {}) => {
    const isIncome = type === 'income'
    const status = rowByKey.get(c.id + '|' + type)
    const budget = status?.budget || 0
    const actual = status ? status.actual : own[type].get(c.id) || 0
    const pct = budgetPct(actual, budget)
    const name = `${catIconHTML(c) || uiIcon('file', 16)} <span>${escHtml(c.name)}</span>${tag ? ` <span class="budget-unforeseen-tag" title="${tagTip}">${tag}</span>` : ''}`
    const note = !status && actual > 0 && hasBudget
      ? `<span class="budget-row-note">${isIncome ? `בלי יעד, נספר ב"${OTHER_INCOME_NAME}"` : `בלי תקציב, נספר ב${UNFORESEEN_NAME}`}</span>` : ''
    return `
      <div class="budget-screen-row ${rowCls} ${budgetLevel(actual, budget, isIncome)}">
        <div class="budget-screen-cat">${opens
          ? `<button type="button" data-key="name|${c.id}|${type}" title="${tagTip || 'העסקאות שנספרו בשורה הזו'}" onclick="openBudgetRowModal('${c.id}','${monthKey}','${type}')">${name}</button>`
          : `<span class="budget-screen-name">${name}</span>`}${note}</div>
        <span class="budget-screen-actual ${actual > 0 ? (isIncome ? 'income-color' : 'expense-color') : 'budget-none'}">${actual > 0 || budget > 0 ? formatCurrency(actual) : '—'}</span>
        ${readOnly
          ? `<span class="budget-screen-budget ${budget > 0 ? '' : 'budget-none'}">${budget > 0 ? formatCurrency(budget) : '—'}</span>`
          : `<div class="budget-input-wrap">
              <span class="budget-currency">₪</span>
              <input type="text" inputmode="decimal" autocomplete="off" class="budget-input" value="${budget > 0 ? budget.toLocaleString('en-US') : ''}" placeholder="0"
                aria-label="${isIncome ? 'יעד' : 'תקציב'}, ${escAttr(c.name)}" data-key="${c.id}|${type}" onfocus="this.select()" onchange="onBudgetScreenChange(this)">
            </div>`}
        <div class="budget-screen-bar">${budget > 0 ? `<div class="budget-screen-bar-track"><div class="budget-screen-bar-fill" style="width:${Math.min(100, pct)}%"></div></div><span class="budget-screen-pct">${pct}%</span>` : ''}</div>
      </div>`
  }

  // Without any budget these two would only repeat the totals above.
  const unforeseen = !hasBudget ? '' : row(_budgetCategoryProxy(UNFORESEEN_ID), 'expense', {
    tag: 'אוטומטי', rowCls: 'budget-unforeseen-row',
    tagTip: 'סך ההוצאות בקטגוריות שאין להן תקציב. לחיצה מציגה אותן ומאפשרת להוציא עסקאות מהחישוב',
  })
  const otherIncome = !hasBudget ? '' : row(_budgetCategoryProxy(OTHER_INCOME_ID), 'income', {
    tag: 'אוטומטי', rowCls: 'budget-other-income-row',
    tagTip: 'סך ההכנסות בקטגוריות שאין להן יעד. לחיצה מציגה אותן ומאפשרת להוציא הכנסות מהחישוב',
  })
  // No transaction stands behind these two: the money moved last month.
  const carriedIn = row(_budgetCategoryProxy(CARRYOVER_INCOME_ID), 'income', {
    tag: 'ידני', rowCls: 'budget-carryover-row budget-carryover-income-row', opens: false,
    tagTip: 'הכסף שהיה בחשבונות העו״ש והמזומן בסוף החודש הקודם. הוא נספר גם בתקציב וגם בפועל, כי הסכום כבר בחשבון',
  })
  const carriedOut = row(_budgetCategoryProxy(CARRYOVER_EXPENSE_ID), 'expense', {
    tag: 'ידני', rowCls: 'budget-carryover-row budget-carryover-expense-row', opens: false,
    tagTip: 'מינוס שהיה בחשבונות בסוף החודש הקודם. הוא נספר גם בתקציב וגם בפועל, כי הוא כבר בחשבון',
  })

  // Refunds row: read-only, no budget input, and outside the category list —
  // gross spending is what the categories above measure, and this is the credit
  // that came back against spending that may not even live in this month.
  const refunds = computeBudgetRefunds(monthKey)
  const refundRow = refunds.total <= 0 ? '' : `
      <div class="budget-screen-row budget-refund-row">
        <div class="budget-screen-cat"><button type="button" data-key="name|refunds" onclick="openBudgetRowModal('${REFUND_BUCKET_ID}','${monthKey}','refund')" title="החזרים שהתקבלו בחודש הזה. הם לא מנוכים מההוצאות של הקטגוריות">
          ${uiIcon('undo', 16)} <span>${REFUND_BUCKET_NAME}</span> <span class="budget-unforeseen-tag">אוטומטי</span></button></div>
        <span class="budget-screen-actual refund-color">${formatCurrency(refunds.total)}</span>
        <span class="budget-screen-budget budget-none">—</span>
        <div class="budget-screen-bar"></div>
      </div>`

  // A row for what is planned or happened. The empty ones wait under one line.
  const group = type => {
    const all = cats.filter(c => c.type === type), used = c => rowByKey.has(c.id + '|' + type) || own[type].get(c.id) > 0
    const empty = all.filter(c => !used(c))
    return all.filter(used).map(c => row(c, type)).join('') + (readOnly || !empty.length ? '' : `
      <details class="budget-empty" data-key="empty|${type}" ${_budgetEmptyOpen.has(type) ? 'open' : ''} ontoggle="_budgetEmptyOpen[this.open ? 'add' : 'delete']('${type}')">
        <summary>${countOf(empty.length, 'קטגוריה אחת', 'קטגוריות')} בלי ${type === 'income' ? 'יעד' : 'תקציב'} ובלי תנועה החודש</summary>
        ${empty.map(c => row(c, type)).join('')}
      </details>`)
  }
  const section = (title, target, rows) => `
    <div class="card">
      <div class="card-title">${title}</div>
      <div class="budget-screen-list-head"><span>קטגוריה</span><span>בפועל</span><span>${target}</span><span></span></div>
      <div class="budget-screen-table" onkeydown="_budgetEnterKey(event)">${rows}</div>
    </div>`
  return section('הוצאות', 'תקציב', group('expense') + carriedOut + unforeseen + refundRow)
    + section('הכנסות צפויות', 'יעד', group('income') + carriedIn + otherIncome)
}

// Click-through from budget category → transactions view, scoped to that
// month + category. The transactions screen filters via filterByEffectivePeriod
// over a single calendar month, which lines up with computeBudgetStatus's
// getTxEffectiveMonth grouping — same set of rows the "בפועל" cell counted.
function navigateBudgetCatToTx(catId, monthKey) {
  openTransactions({ category: catId, period: monthPeriod(monthKey), back: { label: _budgetCategoryProxy(catId)?.name || '' } })
}

// The field reports its change before the browser moves to the next one, so the
// redraw waits for the move: drawn at once, Tab had nowhere left to land.
function onBudgetScreenChange(input) {
  const [catId, type] = input.dataset.key.split('|'), monthKey = getBudgetScreenMonth()
  const text = input.value.trim(), val = text ? parseAmountValue(text) : 0
  if (!Number.isFinite(val) || val < 0) toast('צריך סכום במספרים', { type: 'error' })
  else {
    const was = getBudgetsForMonth(monthKey).find(b => b.categoryId === catId && (b.type || 'expense') === type)?.amount || 0
    if (val === 0) deleteBudget(catId, monthKey)
    else setBudget(catId, monthKey, val, type)
    if (!_isCarryover(catId) && val !== was && budgetSourceMonth(shiftMonth(monthKey, 1)) === monthKey) {
      toast(`${_budgetCategoryProxy(catId).name}: ${val ? formatCurrencyPlain(val) : 'בלי תקציב'} מ-${formatMonth(monthKey)} והלאה`, {
        type: 'success', duration: 6000,
        action: { label: 'רק בחודש הזה', onClick: () => { keepBudgetRegular(catId, monthKey, was, type); renderBudgetScreen() } },
      })
    }
  }
  setTimeout(renderBudgetScreen)
}

// The balance a month carries IN — the carryover planning rows the user (or a
// previous import) put on that month. Signed: surplus positive, deficit negative.
function budgetCarryIn(monthKey) {
  const rows = getBudgetsForMonth(monthKey)
  const inc = rows.find(b => b.categoryId === CARRYOVER_INCOME_ID)?.amount || 0
  const exp = rows.find(b => b.categoryId === CARRYOVER_EXPENSE_ID)?.amount || 0
  return inc - exp
}

// Last calendar day of a month, ISO. The carryover is measured on the 30th/31st
// because that is the line the bank statement itself draws.
function _monthEndISO(monthKey) {
  const [y, m] = monthKey.split('-').map(Number)
  return _iso(new Date(y, m, 0))
}

// What a month really hands over: the MONEY IN THE ACCOUNTS on its last day —
// the closing balance of the checking + cash accounts, the number the bank
// statement prints.
//
// Deliberately NOT the budget screen's own surplus/deficit. That figure only
// describes the flow inside one month; it knows nothing about opening balances,
// about anything that happened before the budget was ever set up, or about
// money that P&L doesn't model. The balance in the account is the source of
// everything that can be spent next month, so it is the thing to carry.
//
// One exception: a row whose month was set by hand (`monthOverride`). A salary
// that landed on 30/09 but was assigned to October sits in the September
// balance AND in October's income — carried as-is it would be counted twice.
// The same goes for other people's money that waits in the account (othersMoneyHeld).
// So the carry hands over the balance as if each such row had landed in the
// month it was assigned to.
function budgetPhysicalBalance(monthKey) {
  return Math.round((getCheckingCashBalance(_monthEndISO(monthKey)) - othersMoneyHeld(_monthEndISO(monthKey)) + _monthOverrideCarryShift(monthKey)) * 100) / 100
}

function _monthOverrideCarryShift(monthKey) {
  const end = _monthEndISO(monthKey)
  const pl = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id))
  let shift = 0
  for (const t of getTransactions()) {
    if (!t.monthOverride || !t.date || !pl.has(t.accountId)) continue
    const inBank = t.date <= end, inBudget = t.monthOverride <= monthKey
    if (inBank && !inBudget) shift -= mineAmount(t)
    else if (!inBank && inBudget) shift += mineAmount(t)
  }
  return shift
}

// Reads the previous month's closing bank balance and offers to fill it in as
// the carryover planning row for the current budget month. Manual on purpose —
// nothing writes a carryover row on its own, because the row is a plan, and a
// month that is still running has no final balance to hand over yet.
async function importCarryoverFromPrevMonth() {
  const monthKey = getBudgetScreenMonth()
  const prev = shiftMonth(monthKey, -1)
  const accts = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type))
  if (accts.length === 0) {
    toast('אין חשבון עו"ש או מזומן שאפשר לקרוא ממנו יתרה', { type: 'error' })
    return
  }
  const asOf = _monthEndISO(prev)
  const net = budgetPhysicalBalance(prev)
  if (Math.abs(net) < 1) { toast(`יתרת החשבונות ב-${_isoToDmy(asOf)} היא אפס`, { type: 'info' }); return }
  // Per-account breakdown, so the number is traceable to the statements it came from.
  const shift = _monthOverrideCarryShift(prev), held = othersMoneyHeld(asOf)
  const parts = accts
    .map(a => `${a.name}: ${formatCurrencyPlain(getAccountBalance(a.id, asOf))}`)
    .concat(held > 0 ? [`כסף של אחרים, לא נכלל: ${formatCurrencyPlain(held)}`] : [])
    .concat(Math.abs(shift) >= 0.01 ? [`שויך ידנית לחודש אחר: ${formatCurrencyPlain(shift)}`] : [])
    .join(' · ')
  const desc = net > 0
    ? `ב-${_isoToDmy(asOf)} היו בחשבונות ${formatCurrencyPlain(net)}. הסכום יתווסף להכנסות של ${_budgetFormatMonth(monthKey)}.`
    : `ב-${_isoToDmy(asOf)} היה בחשבונות מינוס של ${formatCurrencyPlain(Math.abs(net))}. הסכום יתווסף להוצאות של ${_budgetFormatMonth(monthKey)}.`
  // confirmDialog renders via textContent — first line is the title, the rest
  // is the body. No markup here.
  if (!await confirmDialog(`להוסיף את היתרה מחודש קודם?\n${desc}\n${parts}`, { confirmText: 'הוספה' })) return
  if (net > 0) {
    setBudget(CARRYOVER_INCOME_ID,  monthKey, net,          'income')
    deleteBudget(CARRYOVER_EXPENSE_ID, monthKey)
  } else {
    setBudget(CARRYOVER_EXPENSE_ID, monthKey, Math.abs(net), 'expense')
    deleteBudget(CARRYOVER_INCOME_ID, monthKey)
  }
  renderBudgetScreen()
}

// The month's own amounts go. When an earlier month has some, they go on here again.
function clearBudgetForMonth() {
  const monthKey = getBudgetScreenMonth(), earlier = budgetSourceMonth(shiftMonth(monthKey, -1))
  const undo = undoable(['finBudgets'], () => saveBudgets(getBudgets().filter(b => b.monthKey !== monthKey || (earlier && _isCarryover(b.categoryId)))))
  renderBudgetScreen()
  toast(earlier ? `חזר התקציב של ${_budgetFormatMonth(earlier)}` : `התקציב של ${_budgetFormatMonth(monthKey)} נמחק`, { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// ===== BUDGET ROW EDITOR =====
// Lists every tx that currently feeds (or could feed) the selected budget
// row for the given month, with a per-tx checkbox controlling
// t.excludeFromBudget. Works for normal categories (income/expense) and for
// the two residual rows (UNFORESEEN_ID, OTHER_INCOME_ID).
let _budgetRowModalState = null

function openBudgetRowModal(catId, monthKey, type) {
  const effType = type || (_isRefundRow(catId) ? 'refund' : _isOtherIncome(catId) ? 'income' : 'expense')
  _budgetRowModalState = { catId, monthKey, type: effType }
  _renderBudgetRowModal()
  document.getElementById('budgetRowModal')?.classList.add('open')
}

function closeBudgetRowModal() {
  document.getElementById('budgetRowModal')?.classList.remove('open')
}

function _renderBudgetRowModal() {
  const state = _budgetRowModalState
  const body = document.getElementById('budgetRowBody')
  if (!body || !state) return
  const { catId, monthKey, type } = state
  const cat = _budgetCategoryProxy(catId)
  const rows = computeBudgetRowTxs(catId, monthKey, type, { includeExcluded: true })
  const isRefund = type === 'refund', isResidual = _isResidual(catId)
  const amtCls = type === 'income' ? 'income-color' : isRefund ? 'refund-color' : 'expense-color'
  const uncheck = 'הסרת סימון מוציאה עסקה מהחישוב.'
  const intro = isRefund
    ? 'כל ההחזרים שהתקבלו בחודש הזה, מכל הקטגוריות. הם לא מקטינים את ההוצאות של אף קטגוריה, כי ההוצאה המקורית יכולה להיות מחודש אחר או מתשלומים.'
    : isResidual
      ? `${type === 'income' ? 'כל הכנסה בקטגוריה שאין לה יעד' : 'כל הוצאה בקטגוריה שאין לה תקציב'} נספרת כאן. ${uncheck}`
      : `העסקאות של הקטגוריה בחודש הזה. ${uncheck}`

  const included = rows.filter(r => !r.tx.excludeFromBudget)
  const total = included.reduce((s, r) => s + r.amount, 0), out = rows.length - included.length
  const budget = getBudgetsForMonth(monthKey).find(b => b.categoryId === catId && (b.type || 'expense') === type)?.amount || 0
  const lines = rows.map(({ tx, amount }) => {
    const c = tx.categoryId ? getCategoryById(tx.categoryId) : null
    return `
      <label class="unforeseen-row ${tx.excludeFromBudget ? 'unforeseen-row-excluded' : ''}">
        <input type="checkbox" data-key="${tx.id}" ${tx.excludeFromBudget ? '' : 'checked'} onchange="_toggleBudgetRowTx('${tx.id}', this.checked)">
        <span class="unforeseen-row-date">${formatDate(tx.date)}</span>
        <span class="unforeseen-row-vendor">${escHtml(resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.vendor || '')}</span>
        <span class="unforeseen-row-cat">${isResidual || isRefund ? (c ? `${catIconHTML(c)} ${escHtml(c.name)}` : NO_CATEGORY) : ''}</span>
        <span class="unforeseen-row-amt ${amtCls}">${formatCurrency(amount)}</span>
      </label>`
  }).join('')

  keepFocus(body, () => {
    body.innerHTML = `
      ${v2ModalHero({
        icon: catIconHTML(cat, 20) || uiIcon('file', 20),
        tileBg: cat?.color ? cat.color + '22' : 'var(--accent-dim)',
        name: escHtml(cat ? cat.name : 'קטגוריה'),
        meta: [_budgetFormatMonth(monthKey), countOf(rows.length, 'עסקה אחת', 'עסקאות'), out ? countOf(out, 'אחת לא נספרת', 'לא נספרות') : ''].filter(Boolean).join(' · '),
        amountHtml: `${formatCurrency(total)}${budget > 0 ? `<small>מתוך ${formatCurrency(budget)}</small>` : ''}`,
        amountCls: amtCls,
      })}
      <p class="form-hint">${intro}</p>
      ${lines ? `<div class="unforeseen-list">${lines}</div>` : '<p class="empty-line">אין עסקאות מתאימות בחודש הזה.</p>'}
      ${isResidual || isRefund || !lines ? '' : `<button type="button" class="card-link" onclick="closeBudgetRowModal();navigateBudgetCatToTx('${catId}','${monthKey}')">פתיחה במסך העסקאות ›</button>`}`
  })
}

function _toggleBudgetRowTx(txId, included) {
  setTxExcludeFromBudget(txId, !included)
  _renderBudgetRowModal()
  renderBudgetScreen()
  // The third time by hand is a rule the app was not told about.
  const all = getTransactions(), tx = all.find(t => t.id === txId), key = tx && !isNamelessPayment(tx.vendor) && shareVendorKey(tx)
  if (included || !key || txShare(tx).mode !== 'all') return
  const times = all.filter(t => t.excludeFromBudget && shareSide(t) === shareSide(tx) && shareVendorKey(t) === key).length
  if (times >= 3) toast(`${resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx))} הוצא מהתקציב כבר ${times} פעמים. אפשר לקבוע פעם אחת כמה מזה שלך.`,
    { type: 'info', duration: 9000, action: { label: 'קביעה', onClick: () => openShareForm(txId) } })
}
