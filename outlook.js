// ===== OUTLOOK =====
// Where the month is heading: the money expected in the bank at its end, and whether
// spending at this rate goes over the budget. Two separate answers, never one sum:
// the first is about the bank, the second about purchases. Read only. Only the chat
// asks, when it is asked: no screen shows a forecast (docs/dev/calculations.md).

const OUTLOOK_MAX_GAP = 45        // days without bank data after which nothing is foretold
const OUTLOOK_GRACE = 7           // a charge this late, in an account known since, is not on its way
const PACE_MIN_SHARE = 0.25       // of the month, before a rate means anything

// The last day the bank and cash accounts are known for.
function bankKnownThrough() {
  const pl = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id)), today = _iso(new Date())
  return getTransactions().reduce((m, t) => pl.has(t.accountId) && t.date && t.date <= today && t.date > m ? t.date : m, '')
}

// What a charge takes from the bank. The list counts the user's own part, but the
// bank takes all of it.
function _wholeCharge(r) {
  if (r.fixedAmount) return r.avgAmount
  const last = getTransactions().find(t => t.id === r.memberIds[r.memberIds.length - 1])
  return last && _shareOf(last.amount, shareRuleAt(last, _ym(new Date())) || SHARE_ALL) !== last.amount ? last.amount : r.avgAmount
}

// The approved charges that should still come this month, each with its dates.
function dueThisMonth(month = _ym(new Date())) {
  const end = `${month}-${_lastDayOf(month)}`, hidden = getHiddenRecurring(), through = _accountsThrough()
  return getAllRecurring().filter(r => r.approved && !r.stopped && !hidden.has(r.key)).flatMap(r => {
    const known = through(r.accountId), dates = []
    if (RECURRING_CADENCES[r.cadence].months) {
      const came = recurringCharges(r.key).some(t => getTxEffectiveMonth(t) === month && Math.sign(t.amount) === Math.sign(r.avgAmount || t.amount))
      if (!came && r.nextExpected.slice(0, 7) === month) dates.push(r.nextExpected)
    } else {
      for (let n = 1, d; (d = nextChargeDate(r.lastSeen, r.cadence, n)) <= end; n++) if (d.slice(0, 7) === month) dates.push(d)
    }
    return dates.filter(d => _addDays(d, OUTLOOK_GRACE) >= known).map(date => ({ r, date, amount: _wholeCharge(r) }))
  }).sort((a, b) => a.date.localeCompare(b.date))
}

// Bills of this month that did not leave the bank yet, and cards whose bill is not
// known because its statement is not here.
function _cardsDue(month, known) {
  const detail = ccDetailByBill(), due = [], unknown = []
  const recent = shiftMonth(month, -2)
  for (const a of getAccounts().filter(x => x.type === 'credit_card')) {
    const date = `${month}-${String(Math.min(a.billingDay || 10, _lastDayOf(month))).padStart(2, '0')}`
    if (date <= known) continue
    const amount = detail.settled?.left?.get(`${a.id}|${month}`) ?? detail.get(`${a.id}|${month}`) ?? 0
    if (amount > CC_FEE_TOLERANCE) due.push({ account: a, date, amount })
    else if (!detail.has(`${a.id}|${month}`) && getTransactions().some(t => t.accountId === a.id && getTxEffectiveMonth(t) >= recent)) unknown.push(a)
  }
  return { due, unknown }
}

// The expected bank balance on the last day of this month, or null when the bank
// is not known well enough.
function monthOutlook() {
  const month = _ym(new Date()), known = bankKnownThrough()
  if (!known || _daysBetween(known, _iso(new Date())) > OUTLOOK_MAX_GAP) return null
  const pl = new Set(getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type)).map(a => a.id))
  const due = dueThisMonth(month).filter(d => pl.has(d.r.accountId))
  const bills = due.filter(d => d.amount < 0), income = due.filter(d => d.amount > 0), cards = _cardsDue(month, known)
  const sum = list => list.reduce((s, d) => s + d.amount, 0), balance = getCheckingCashBalance()
  const expected = balance + sum(due) - sum(cards.due)
  const rest = _otherBankSpending(month, known, pl)
  return {
    month, known, balance, bills, income, cards: cards.due, unknownCards: cards.unknown, expected,
    billsTotal: 0 - sum(bills), incomeTotal: sum(income), cardsTotal: sum(cards.due),
    rest, held: othersMoneyHeld(known),
  }
}

// What else will leave the bank by the end of the month, at the rate so far: not a
// recurring charge, not a card's bill, not money put into savings.
function _otherBankSpending(month, known, pl) {
  if (known.slice(0, 7) !== month) return 0
  const day = Number(known.slice(8, 10)), last = _lastDayOf(month)
  if (day / last < PACE_MIN_SHARE) return 0
  const fixed = _recurringRowIds(), limit = _paceLimits(month)
  const spent = getTransactions().reduce((s, t) => s + (pl.has(t.accountId) && t.date?.slice(0, 7) === month && t.date <= known && t.amount < 0 && t.type !== 'transfer'
    && !t.transferAccountId && !ccLumpTargetForTx(t) && !isHiddenSavings(t) && !fixed.has(t.id) && -t.amount <= limit(t.accountId) ? -t.amount : 0), 0)
  return spent / day * (last - day)
}

// The size from which one row says nothing about a rate: a sofa, or a mortgage that
// was not approved as a recurring charge. Next to what usually leaves that account.
const PACE_ROW_TIMES = 4, PACE_ROW_MIN = 500
function _paceLimits(month) {
  const from = `${shiftMonth(month, -3)}-01`, by = {}
  for (const t of getTransactions()) if (t.amount < 0 && t.date >= from && t.type !== 'transfer') (by[t.accountId] ||= []).push(-t.amount)
  return id => {
    const list = by[id]
    if (!list) return PACE_ROW_MIN
    if (Array.isArray(list)) by[id] = Math.max(PACE_ROW_MIN, PACE_ROW_TIMES * list.sort((a, b) => a - b)[list.length >> 1])
    return by[id]
  }
}

// Every row that belongs to a charge that counts.
function _recurringRowIds() {
  return new Set(activeRecurring().flatMap(r => recurringCharges(r.key).map(t => t.id)))
}

// Spending against the budget at this month's rate, or null when there is no budget
// or too little of the month is known. A card's month runs from bill to bill, so
// each account goes on for what is left of its own month.
function budgetOutlook(month = _ym(new Date())) {
  const rows = computeBudgetStatus(month).filter(r => r.type !== 'income' && !_isCarryover(r.categoryId))
  const budget = rows.reduce((s, r) => s + r.budget, 0), actual = rows.reduce((s, r) => s + r.actual, 0)
  if (!(budget > 0)) return null
  const fixed = _recurringRowIds(), ctx = _budgetMonthContext(), through = _accountsThrough(), limit = _paceLimits(month), loose = {}
  for (const t of getTransactions()) {
    if (getTxEffectiveMonth(t) !== month || fixed.has(t.id) || t.installmentTotal || -t.amount > limit(t.accountId) || ccLumpTargetForTx(t)) continue
    loose[t.accountId] = (loose[t.accountId] || 0) + budgetExpenseAmount(t, ctx)
  }
  let more = 0
  for (const [id, spent] of Object.entries(loose)) {
    const a = getAccounts().find(x => x.id === id)
    if (!spent || !a) continue
    const day = m => `${m}-${String(Math.min(a.billingDay || 10, _lastDayOf(m))).padStart(2, '0')}`
    const [from, to] = a.type === 'credit_card' ? [day(shiftMonth(month, -1)), day(month)] : [`${month}-01`, `${month}-${_lastDayOf(month)}`]
    const whole = _daysBetween(from, to), gone = Math.min(whole, _daysBetween(from, through(id)))
    if (gone / whole < PACE_MIN_SHARE) return null
    more += spent / gone * (whole - gone)
  }
  const due = dueThisMonth(month).reduce((s, d) => s + (d.amount < 0 && !_outOfBudget(d.r) ? Math.abs(d.r.avgAmount) : 0), 0)
  const expected = actual + due + more
  return { budget, actual, expected, over: expected - budget }
}
// A charge whose last payment the user took out of the budget.
function _outOfBudget(r) {
  const id = r.memberIds[r.memberIds.length - 1]
  return !!getTransactions().find(t => t.id === id)?.excludeFromBudget
}
