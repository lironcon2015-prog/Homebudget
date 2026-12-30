// ===== RECURRING CHARGES =====
// One list from four sources: charges that repeat by themselves (three or more
// of a similar amount at even distances), a transaction the user marked,
// several vendors the user merged into one, and installment plans still running.
//
// What was only detected is a suggestion. It becomes a recurring charge, and
// enters any sum, when the user approves it (finRecurringApproved) or sets its
// cadence or amount. Marking, merging and buying in installments are the user's
// own acts and need no approval.

// United names first: texts the user united are one vendor here too. The amount
// and the day go along because a united name may be limited to them.
function _txVendorKey(t) {
  return normalizeVendorForAutocat(resolveVendor(t.vendor, t.amount, getTxAliasDay(t)))
}
// The vendor whose recurring charge a row belongs to: a rule can tie rows of another name.
function _recurringKeyOf(t) { return t.recurringLink || _txVendorKey(t) }

const RECURRING_CADENCES = {
  weekly:    { days: 7,   label: 'כל שבוע' },
  biweekly:  { days: 14,  label: 'כל שבועיים' },
  monthly:   { days: 30,  months: 1,  label: 'כל חודש' },
  bimonthly: { days: 60,  months: 2,  label: 'כל חודשיים' },
  quarterly: { days: 90,  months: 3,  label: 'כל 3 חודשים' },
  annual:    { days: 365, months: 12, label: 'כל שנה' },
}
function recurringCadenceLabel(c) { return RECURRING_CADENCES[c]?.label || c }

function _addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number)
  return _iso(new Date(y, m - 1, d + days))
}

function _daysBetween(a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000)
}

// The n-th charge after `iso`. Whole months keep the day of the month: thirty
// days ahead drifts by a day every month.
function nextChargeDate(iso, cadence, n = 1) {
  const c = RECURRING_CADENCES[cadence]
  if (!c.months) return _addDays(iso, c.days * n)
  const month = shiftMonth(iso.slice(0, 7), c.months * n)
  return `${month}-${String(Math.min(Number(iso.slice(8, 10)), _lastDayOf(month))).padStart(2, '0')}`
}

// When the money went out. All the payments of an installment plan carry the
// date of the purchase; each belongs to its own bill.
function _chargedOn(t) {
  if (!t.installmentTotal) return t.date
  return t.chargeDate || `${getTxEffectiveMonth(t)}-${String(getAccounts().find(a => a.id === t.accountId)?.billingDay || 10).padStart(2, '0')}`
}

// The user's part of a charge by the vendor's rule of today, for old charges too: the
// list says what is paid from now on, and a rule that began last month is not a
// change of price.
function _mineNow(t) { return _shareOf(t.amount, shareRuleAt(t, _ym(new Date())) || SHARE_ALL) }

// Drops outliers whose |amount| exceeds 2 × mean(|amounts|). Returns the original
// array when fewer than 3 would remain (not enough signal to call one an outlier).
function _filterAmountOutliers(txs) {
  if (txs.length < 3) return txs
  const limit = txs.reduce((s, t) => s + Math.abs(t.amount), 0) / txs.length * 2
  const kept = txs.filter(t => Math.abs(t.amount) <= limit)
  return kept.length >= 3 ? kept : txs
}

// The amount of one charge: the average over the last 12 months (two years for a
// yearly one), by period. Two salaries in one month are one monthly income, so
// they add up; a period with no charge at all is not counted as zero.
//
// The user can move a charge to another month (recurringPeriodOverride), leave it
// out (recurringExcludeMode 'period'), or count it as zero ('amount').
function _avgPerCadencePeriod(txs, cadence, ignoreOutliers = false) {
  const since = _averageSince(cadence), months = RECURRING_CADENCES[cadence].months
  const sums = {}
  for (const t of txs) {
    if (t.recurringExcludeMode === 'period' || _chargedOn(t) < since) continue
    const day = t.recurringPeriodOverride || _chargedOn(t)
    const key = months ? `${day.slice(0, 4)}-${Math.floor((Number(day.slice(5, 7)) - 1) / months)}` : day
    sums[key] = (sums[key] || 0) + (t.recurringExcludeMode === 'amount' ? 0 : _mineNow(t))
  }
  let values = Object.values(sums)
  if (ignoreOutliers && values.length >= 3) {
    const total = values.reduce((s, v) => s + Math.abs(v), 0)
    const usual = values.filter(v => Math.abs(v) <= (total - Math.abs(v)) / (values.length - 1) * 2)
    if (usual.length) values = usual
  }
  return { avg: values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0, periods: values.length }
}
function _averageSince(cadence) { return shiftMonth(_ym(new Date()), cadence === 'annual' ? -23 : -11) + '-01' }

function _cadenceOf(txs) {
  const gaps = txs.slice(1).map((t, i) => _daysBetween(txs[i].date, t.date)).filter(g => g > 0 && g < 400).sort((a, b) => a - b)
  const median = gaps[Math.floor(gaps.length / 2)]
  const ranges = { monthly: [28, 31], biweekly: [13, 15], weekly: [6, 8], bimonthly: [55, 65], quarterly: [88, 95], annual: [360, 370] }
  return Object.keys(ranges).find(c => median >= ranges[c][0] && median <= ranges[c][1]) || ''
}

// ===== THE FOUR SOURCES =====
// The transactions of each vendor that can be a recurring charge, by date. Not
// transfers and deposits, and not the payment of a card's bill: the purchases on
// the card are the detail. recurringExcludeFromAuto: a one-off the user took out.
function _vendorRows() {
  const by = new Map()
  for (const t of getTransactions()) {
    if (!t.date || t.type === 'transfer' || t.ccPaymentForAccountId || t.transferAccountId || t.recurringGroupId || t.recurringExcludeFromAuto) continue
    const key = _recurringKeyOf(t)
    if (!key) continue
    if (!by.has(key)) by.set(key, [])
    by.get(key).push(t)
  }
  by.forEach(rows => rows.sort((a, b) => a.date.localeCompare(b.date)))
  return by
}

// Fuel, groceries and cafés are habits: they repeat, but nobody is owed them. They
// are never suggested; marking one by hand still works. A row without a category
// goes by what the built-in list says about its vendor.
const _HABIT_CATS = new Set(['cat_food', 'cat_fuel', 'cat_rest'])
const _HABIT_NAME = /(?:^|\s)ו?(?:סופר(?:מרקט)?|מכולת|מזון|אוכל|דלק|תדלוק|קפה|בתי קפה|מסעדות?|מסעדה)(?:\s|$|,)/
function _isHabit(rows, cadence) {
  const last = rows[rows.length - 1]
  if (last.amount > 0) return false
  const id = last.categoryId || matchVendorToCategory(last.vendor, last.description)
  if (_HABIT_CATS.has(id) || _HABIT_NAME.test(getCategoryById(id)?.name || '')) return true
  // Every week, and never the same amount: shopping, not a bill.
  return (cadence === 'weekly' || cadence === 'biweekly') && !_sameAmount(rows)
}
const _sameAmount = rows => rows.every(t => Math.abs(t.amount - rows[0].amount) <= Math.abs(rows[0].amount) * 0.02)

function _recurringEntry(key, sourceKey, source, cadence, rows, last = rows[rows.length - 1]) {
  const { avg, periods } = _avgPerCadencePeriod(rows, cadence, getIgnoreOutliersSet().has(key))
  const named = rows.filter(t => !t.recurringLink).pop() || last      // not the name of a row a rule tied here
  return {
    key, sourceKey, source, cadence, avgAmount: avg, periods, occurrences: rows.length,
    vendor: resolveVendor(named.vendor, named.amount, getTxAliasDay(named)) || named.vendor || sourceKey,
    lastSeen: _chargedOn(last), accountId: last.accountId, categoryId: last.categoryId,
    // The exact rows this entry was built from — for a detected one, after the
    // outliers were dropped. Whoever reasons about "this charge over time"
    // (anomalies.js) must use these and not re-derive the vendor's rows.
    memberIds: rows.map(t => t.id),
  }
}

// Two subscriptions at one vendor, 12 and 40 a month, are two charges and not one
// with outliers. A line is three or more charges of one fixed amount at even
// distances. Lines that follow each other are one charge whose price changed;
// lines that run side by side are separate.
function _fixedLines(list) {
  const near = []
  for (const t of [...list].sort((a, b) => a.amount - b.amount)) {
    const g = near[near.length - 1]
    if (g && Math.abs(t.amount - g[0].amount) <= Math.abs(g[0].amount) * 0.02) g.push(t)
    else near.push([t])
  }
  const steady = near.map(rows => rows.sort((a, b) => a.date.localeCompare(b.date))).filter(rows => rows.length >= 3 && _cadenceOf(rows))
    .sort((a, b) => a[0].date.localeCompare(b[0].date))
  const lines = []
  for (const rows of steady) {
    const before = lines.find(l => {
      const end = l[l.length - 1], ratio = rows[0].amount / end.amount
      return end.date < rows[0].date && ratio >= 0.5 && ratio <= 2
    })
    if (before) before.push(...rows)
    else lines.push(rows)
  }
  return lines
}

function _detectedEntries(byVendor) {
  const out = [], approved = getApprovedRecurring()
  for (const [key, all] of byVendor) {
    // A plan has an end and its own entry; it says nothing about a subscription.
    const own = all.filter(t => !t.installmentTotal), lines = _fixedLines(own)
    const found = lines.length > 1
      // The first line keeps the vendor's own key, so what was set for it stays.
      ? lines.map((rows, i) => _detectedEntry(i ? `${key}#${Math.round(Math.abs(rows[0].amount))}` : key, key, rows, true)).filter(Boolean)
      : [_detectedEntry(key, key, own)].filter(Boolean)
    // An approved charge does not vanish because the dates or the amounts moved.
    for (const [k, a] of Object.entries(approved)) {
      if ((k !== key && !k.startsWith(key + '#')) || found.some(r => r.key === k) || !RECURRING_CADENCES[a.cadence]) continue
      const rows = own.filter(t => _inBand(t, a, 2) && (a.sign || -1) * t.amount > 0 && !found.some(r => r.memberIds.includes(t.id)))
      if (rows.length) found.push(_recurringEntry(k, key, 'auto', a.cadence, rows))
    }
    out.push(...found)
  }
  return out
}

function _detectedEntry(key, sourceKey, all, isLine = false) {
  const list = isLine ? all : _filterAmountOutliers(all)
  if (list.length < 3) return null
  const median = list.map(t => t.amount).sort((a, b) => a - b)[Math.floor(list.length / 2)], usual = Math.abs(median)
  const members = list.filter(t => Math.abs(t.amount - median) <= (usual * 0.2 || 5))
  const cadence = members.length >= 3 && _cadenceOf(members)
  if (!cadence) return null
  // After a price rise the new charges are not members yet, but they are
  // charges: without them the subscription would look as if it had stopped.
  const charges = list.filter(t => t.amount * median > 0 && Math.abs(t.amount) >= usual / 2 && Math.abs(t.amount) <= usual * 2)
  const entry = _recurringEntry(key, sourceKey, 'auto', cadence, members, charges[charges.length - 1])
  // A price that never moved, and then two charges at another one: that is the
  // price now. A bill that changes every time keeps its average.
  const newest = charges.slice(-2)
  if (_sameAmount(members) && _sameAmount(newest) && !newest.some(t => members.includes(t))) {
    const now = _mineNow(newest[1])
    if (now !== entry.avgAmount) entry.oldPrice = entry.avgAmount
    entry.avgAmount = now
    entry.newPriceIds = newest.map(t => t.id)
  }
  entry.isLine = isLine
  entry.chargeIds = charges.map(t => t.id)
  entry.habit = _isHabit(members, cadence)
  return entry
}

// One marked transaction speaks for its vendor; the latest mark sets the cadence.
function _markedEntries(byVendor) {
  const out = []
  for (const [key, rows] of byVendor) {
    const mark = rows.filter(t => RECURRING_CADENCES[t.recurringFlag]).pop()
    if (mark) out.push(_withPlan(_recurringEntry('mflag:' + key, key, 'manual-flag', mark.recurringFlag, rows), rows))
  }
  return out
}

function _groupEntries() {
  const all = getTransactions()
  return getManualRecurringGroups().flatMap(g => {
    const rows = all.filter(t => t.recurringGroupId === g.id && t.date).sort((a, b) => a.date.localeCompare(b.date))
    if (!rows.length) return []
    const cadence = RECURRING_CADENCES[g.cadence] ? g.cadence : 'monthly'
    return [_withPlan({ ..._recurringEntry('mgroup:' + g.id, '', 'manual-group', cadence, rows), groupId: g.id, vendor: g.label }, rows)]
  })
}

// ----- installments -----
const _isPlanRow = t => !!(t.installmentCurrent && t.installmentTotal)
function _planEnd(t) { return t.installmentFinalMonth || shiftMonth(getTxEffectiveMonth(t), t.installmentTotal - t.installmentCurrent) }

function _withPlan(entry, rows) {
  const last = rows.filter(_isPlanRow).sort((a, b) => getTxEffectiveMonth(a).localeCompare(getTxEffectiveMonth(b))).pop()
  if (last) entry.plan = { current: last.installmentCurrent, total: last.installmentTotal, end: _planEnd(last), count: 1 }
  return entry
}

// What a vendor's running plans take every month: the latest payment of each. An
// average over the year would count the months before a plan began.
function _planEntries(byVendor) {
  const now = _ym(new Date()), out = []
  for (const [key, all] of byVendor) {
    const rows = all.filter(t => _isPlanRow(t) && _planEnd(t) >= now).sort((a, b) => _chargedOn(a).localeCompare(_chargedOn(b)))
    if (!rows.length) continue
    const plans = new Map()
    for (const t of rows) {
      const id = shiftMonth(getTxEffectiveMonth(t), 1 - t.installmentCurrent) + '|' + t.installmentTotal, plan = plans.get(id)
      if (plan && plan.current === t.installmentCurrent) plan.amount += _mineNow(t)
      else plans.set(id, { current: t.installmentCurrent, amount: _mineNow(t) })
    }
    const entry = _recurringEntry('installment:' + key, key, 'installment', 'monthly', rows), last = rows[rows.length - 1]
    entry.avgAmount = [...plans.values()].reduce((s, p) => s + p.amount, 0)
    entry.plan = { current: last.installmentCurrent, total: last.installmentTotal, end: rows.map(_planEnd).sort().pop(), count: plans.size }
    out.push(entry)
  }
  return out
}

// ===== MERGED GROUPS =====
// The chosen transactions name the group's vendors. Any other transaction of
// those vendors, older or still to come, joins by itself.
function getManualRecurringGroups() { return DB.get('finManualRecurringGroups', []) }
function saveManualRecurringGroups(list) { DB.set('finManualRecurringGroups', list) }

// Returns how many transactions the group holds.
function createManualRecurringGroup({ label, cadence, txIds }) {
  const txs = getTransactions(), chosen = new Set(txIds)
  const mine = txs.filter(t => chosen.has(t.id) && !t.recurringGroupId)
  const id = genId()
  saveManualRecurringGroups([...getManualRecurringGroups(),
    { id, label, cadence, vendorKeys: [...new Set(mine.map(_txVendorKey).filter(Boolean))], createdAt: Date.now() }])
  mine.forEach(t => { t.recurringGroupId = id; delete t.recurringFlag })
  DB.set('finTransactions', txs)
  _reconcileManualGroups()
  return getTransactions().filter(t => t.recurringGroupId === id).length
}

function _reconcileManualGroups() {
  const groupOf = {}
  for (const g of getManualRecurringGroups()) for (const k of g.vendorKeys || []) groupOf[k] = g.id
  if (!Object.keys(groupOf).length) return
  const txs = getTransactions()
  let changed = false
  for (const t of txs) {
    const id = !t.recurringGroupId && groupOf[_txVendorKey(t)]
    if (!id) continue
    t.recurringGroupId = id
    delete t.recurringFlag
    changed = true
  }
  if (changed) DB.set('finTransactions', txs)
}

// One-time backfill for groups created before v1.16.0 (no vendorKeys field), so
// new transactions join them without the user having to merge again.
function migrateManualGroupVendorKeys_v1() {
  if (localStorage.getItem('migration_manual_group_vendor_keys_v1') === '1') return
  const groups = getManualRecurringGroups()
  const old = groups.filter(g => !g.vendorKeys?.length)
  if (old.length) {
    const txs = getTransactions()
    old.forEach(g => { g.vendorKeys = [...new Set(txs.filter(t => t.recurringGroupId === g.id).map(_txVendorKey).filter(Boolean))] })
    saveManualRecurringGroups(groups)
  }
  localStorage.setItem('migration_manual_group_vendor_keys_v1', '1')
}

// What a group leaves behind goes with it: its hidden mark and its own settings.
const RECURRING_ENTRY_KEYS = ['finRecurringHidden', 'finRecurringIgnoreOutliers', 'finRecurringAmountOverride', 'finRecurringCadenceOverride', 'finRecurringApproved']
function unmergeManualRecurringGroup(groupId) {
  saveManualRecurringGroups(getManualRecurringGroups().filter(g => g.id !== groupId))
  const txs = getTransactions(), key = 'mgroup:' + groupId
  txs.forEach(t => { if (t.recurringGroupId === groupId) delete t.recurringGroupId })
  DB.set('finTransactions', txs)
  for (const store of RECURRING_ENTRY_KEYS) {
    const v = DB.get(store, null)
    if (Array.isArray(v)) { if (v.includes(key)) DB.set(store, v.filter(k => k !== key)) }
    else if (v && key in v) { delete v[key]; DB.set(store, v) }
  }
}

function clearRecurringFlagForVendorKey(vendorKey) {
  const txs = getTransactions()
  txs.forEach(t => { if (t.recurringFlag && _txVendorKey(t) === vendorKey) delete t.recurringFlag })
  DB.set('finTransactions', txs)
}

// ===== THE USER'S OWN SETTINGS, BY ENTRY KEY =====
function getHiddenRecurring() { return new Set(DB.get('finRecurringHidden', [])) }
function setHiddenRecurring(set) { DB.set('finRecurringHidden', [...set]) }
function getIgnoreOutliersSet() { return new Set(DB.get('finRecurringIgnoreOutliers', [])) }
// { mode, amount }: the amount of one charge, signed, in place of the average —
// for a payment that keeps growing, like a mortgage that is still being drawn.
function getRecurringAmountOverrides() { return DB.get('finRecurringAmountOverride', {}) }
function getRecurringCadenceOverrides() { return DB.get('finRecurringCadenceOverride', {}) }

// ===== APPROVAL AND THE RANGE OF THE AMOUNT =====
// finRecurringApproved: entry key → { cadence, sign, min, max, at }. The range is of
// the amounts as charged, before "what is mine", so it can be compared with a row.
function getApprovedRecurring() { return DB.getObj('finRecurringApproved', {}) }
function _inBand(t, band, slack = 1) { const abs = Math.abs(t.amount); return abs >= band.min / slack && abs <= band.max * slack }

// From the lowest to the highest charge of the last year.
function _bandOf(rows) {
  const since = _averageSince('monthly'), recent = rows.filter(t => _chargedOn(t) >= since)
  const sums = (recent.length ? recent : rows).map(t => Math.abs(t.amount))
  return { min: Math.min(...sums), max: Math.max(...sums) }
}

function _approvalOf(r) {
  const ids = new Set([...r.memberIds, ...(r.newPriceIds || [])]), rows = getTransactions().filter(t => ids.has(t.id))
  const now = r.newPriceIds ? rows.filter(t => r.newPriceIds.includes(t.id)) : rows
  return { cadence: r.cadence, sign: r.avgAmount > 0 ? 1 : -1, ..._bandOf(now.length ? now : rows), at: Date.now() }
}

// Approving is also taking back an earlier "not recurring".
function approveRecurring(keys) {
  const list = getAllRecurring().filter(r => keys.includes(r.key)), approved = getApprovedRecurring(), hidden = getHiddenRecurring()
  list.forEach(r => { approved[r.key] = _approvalOf(r); hidden.delete(r.key) })
  DB.set('finRecurringApproved', approved)
  setHiddenRecurring(hidden)
}

// A vendor that was hidden and then merged into a group stays hidden as the group.
function _migrateHiddenRecurringKeys() {
  const hidden = getHiddenRecurring(), size = hidden.size
  if (!size) return
  let changed = false
  for (const g of getManualRecurringGroups()) for (const k of g.vendorKeys || []) for (const old of [k, 'mflag:' + k]) {
    if (hidden.has('mgroup:' + g.id) || !hidden.delete(old)) continue
    hidden.add('mgroup:' + g.id)
    changed = true
  }
  if (changed) setHiddenRecurring(hidden)
}

// The united name behind a vendor key, if there is one.
function findAliasForDrillKey(vendorKey) {
  return getVendorAliases().find(a => normalizeVendorForAutocat(a.displayName) === vendorKey) || null
}

// ===== THE LIST =====
// The last day an account is known for. An account with nothing for three months
// was closed rather than waiting for a statement, so the others speak for it.
function _accountsThrough() {
  const today = _iso(new Date()), last = {}
  let newest = ''
  for (const t of getTransactions()) {
    if (!t.date || t.date > today) continue
    if (t.date > (last[t.accountId] || '')) last[t.accountId] = t.date
    if (t.date > newest) newest = t.date
  }
  return id => last[id] && _daysBetween(last[id], newest) <= 90 ? last[id] : newest
}

// Two cycles with no charge, and never more than three months past the date it
// was due. Counted up to the last day known for the account, not up to today: a
// statement that was not imported yet does not stop a subscription.
function _hasStopped(r, through) {
  if (r.plan && r.plan.end >= _ym(new Date())) return false
  const days = RECURRING_CADENCES[r.cadence].days
  return _daysBetween(r.lastSeen, through(r.accountId)) > Math.min(days * 2, days + 90) + 7
}

// The cadence and the amount the user set come first; the rest follows from them.
function _completeEntries(items) {
  const amounts = getRecurringAmountOverrides(), cadences = getRecurringCadenceOverrides(), through = _accountsThrough()
  const monthEnd = _ym(new Date()) + '-31', approved = getApprovedRecurring()
  const byId = new Map(getTransactions().map(t => [t.id, t]))
  for (const r of items) {
    r.foundCadence = r.cadence
    r.approved = r.source !== 'auto' || r.key in approved || r.key in cadences || r.key in amounts
    r.band = approved[r.key]?.max ? { min: approved[r.key].min, max: approved[r.key].max } : _bandOf(r.memberIds.map(id => byId.get(id)))
    if (RECURRING_CADENCES[cadences[r.key]]) r.cadence = cadences[r.key]
    const c = RECURRING_CADENCES[r.cadence]
    r.cadenceLabel = c.label
    r.cadenceDays = c.days
    if (typeof amounts[r.key]?.amount === 'number') { r.avgAmount = amounts[r.key].amount; r.fixedAmount = true; r.oldPrice = null }
    // What it comes to in a month, so that different cadences add up.
    r.smoothedMonthly = r.avgAmount / (c.months || c.days / (365 / 12))
    // The first charge after the last one, or the latest one due this month: a
    // charge that was skipped should not be expected on a day long gone.
    let n = 1
    while (nextChargeDate(r.lastSeen, r.cadence, n + 1) <= monthEnd) n++
    r.nextExpected = nextChargeDate(r.lastSeen, r.cadence, n)
    r.stopped = _hasStopped(r, through)
  }
  return items
}

// Kept until something it is built from changes, or the day does ("today" sets the
// average's window and what has stopped). The entries are shared: read only.
const _RECURRING_REV_KEYS = ['finTransactions', 'finAccounts', 'finVendorAliases', 'finShareRules', 'finManualRecurringGroups', ...RECURRING_ENTRY_KEYS]
let _recurringCache = null, _recurringCacheRev = null
function _recurringRev() {
  return typeof DB.rev === 'function' ? new Date().toDateString() + '|' + _RECURRING_REV_KEYS.map(k => DB.rev(k)).join(':') : null
}

function getAllRecurring() {
  if (_recurringCache && _recurringCacheRev !== null && _recurringCacheRev === _recurringRev()) return _recurringCache
  _reconcileManualGroups()
  _migrateHiddenRecurringKeys()
  const byVendor = _vendorRows(), marked = _markedEntries(byVendor)
  marked.forEach(r => byVendor.delete(r.sourceKey))        // the user's mark wins over detection
  const now = _ym(new Date())
  _recurringCache = _completeEntries([...marked, ..._groupEntries(), ..._detectedEntries(byVendor), ..._planEntries(byVendor)])
    // A marked plan that has ended is over, unless the vendor kept charging after it.
    .filter(r => !r.plan || r.plan.end >= now || r.lastSeen.slice(0, 7) > r.plan.end)
    .sort((a, b) => Math.abs(b.smoothedMonthly) - Math.abs(a.smoothedMonthly))
  _recurringCacheRev = _recurringRev()      // after the writes the two calls above may have made
  return _recurringCache
}

// Those that count: approved, not hidden, still being charged, and the user's own.
function activeRecurring() {
  const hidden = getHiddenRecurring()
  return getAllRecurring().filter(r => r.approved && !r.stopped && r.smoothedMonthly && !hidden.has(r.key))
}

// Detected and waiting for the user's word.
function suggestedRecurring() {
  const hidden = getHiddenRecurring()
  return getAllRecurring().filter(r => !r.approved && !r.habit && !r.stopped && r.smoothedMonthly && !hidden.has(r.key))
}

function recurringMonthlyTotals() {
  let income = 0, expense = 0
  const active = activeRecurring()
  for (const r of active) r.smoothedMonthly > 0 ? income += r.smoothedMonthly : expense -= r.smoothedMonthly
  return { income, expense, net: income - expense, count: active.length }
}

// Every row by the charge it can belong to: one pass for the whole list.
let _rowsByCharge = null, _rowsByChargeRev = null
function _chargeRows() {
  const rev = _recurringRev()
  if (_rowsByCharge && rev !== null && rev === _rowsByChargeRev) return _rowsByCharge
  _rowsByCharge = new Map()
  for (const t of getTransactions()) {
    if (!t.date || (!t.recurringGroupId && t.type === 'transfer')) continue
    const key = t.recurringGroupId ? 'mgroup:' + t.recurringGroupId : _recurringKeyOf(t)
    if (!_rowsByCharge.has(key)) _rowsByCharge.set(key, [])
    _rowsByCharge.get(key).push(t)
  }
  _rowsByChargeRev = rev
  return _rowsByCharge
}

// The transactions behind an entry, newest first.
function recurringCharges(key) {
  const r = getAllRecurring().find(x => x.key === key), line = r?.isLine ? new Set([...r.memberIds, ...r.chargeIds]) : null
  const rows = _chargeRows().get(key.startsWith('mgroup:') ? key : _vendorKeyOf(key)) || []
  return rows.filter(t => !line || line.has(t.id)).sort((a, b) => _chargedOn(b).localeCompare(_chargedOn(a)))
}
function _vendorKeyOf(key) { return key.replace(/^(mflag|installment):/, '').replace(/#\d+$/, '') }

// ===== SCREEN =====
let _recTab = 'expense'      // 'expense' | 'income' | 'plans'
let _recList = []            // keys hold vendor names, so the handlers get an index

function setRecurringTab(tab) { _recTab = tab; renderRecurring() }

function renderRecurring() {
  const el = document.getElementById('recurringList')
  const hidden = getHiddenRecurring(), all = getAllRecurring().filter(r => r.smoothedMonthly)
  _recList = all
  if (!all.length) {
    el.innerHTML = `<div class="card">${emptyStateHTML({
      icon: uiIcon('refresh', 30, 'var(--text-muted)'), title: 'עוד לא זוהו הוצאות והכנסות קבועות',
      text: 'אחרי שלוש עסקאות דומות מאותו ספק, במרווחים קבועים, תופיע כאן הצעה לאישור. אפשר גם לסמן עסקה כקבועה בחלון העריכה שלה.',
      actions: [{ label: 'לעסקאות', onclick: "navigate('transactions')", primary: true }],
    })}</div>`
    return
  }
  const known = all.filter(r => r.approved), waiting = suggestedRecurring(), habits = all.filter(r => !r.approved && r.habit && !r.stopped && !hidden.has(r.key))
  const inTab = tab => known.filter(r => tab === 'plans' ? r.plan : (r.smoothedMonthly > 0) === (tab === 'income'))
  const isActive = r => !r.stopped && !hidden.has(r.key)
  const tabs = [['expense', 'הוצאות'], ['income', 'הכנסות'], ['plans', 'תשלומים']].filter(([tab]) => tab !== 'plans' || inTab(tab).length)
  if (!tabs.some(([tab]) => tab === _recTab)) _recTab = 'expense'
  const mine = inTab(_recTab), rows = list => list.map(r => _recurringRowHTML(r, all.indexOf(r), hidden.has(r.key))).join('')
  const active = mine.filter(isActive), stopped = mine.filter(r => r.stopped && !hidden.has(r.key)), away = all.filter(r => hidden.has(r.key))
  const totals = recurringMonthlyTotals(), awayOpen = el.querySelector('.rc-away')?.open
  const sum = (label, value, cls) => `<div><span class="drill-stat-label">${label}</span><span class="drill-stat-val ${cls}">${value}</span></div>`
  el.innerHTML = `<div class="card rc-layout">
    ${waiting.length ? `<div class="card rc-wait">
      <div class="card-title card-title-row"><span>${countOf(waiting.length, 'חיוב אחד מחכה לאישור', 'חיובים מחכים לאישור')}</span>
        ${waiting.length > 1 ? '<button type="button" class="btn-ghost btn-sm" onclick="approveAllRecurring()">אישור כולם</button>' : ''}</div>
      <p class="card-note">הם חוזרים בסכום ובמרווחים קבועים. רק מה שמאושר נספר בסכומים.</p>
      <div class="rc-list">${rows(waiting)}</div>
    </div>` : ''}
    <aside class="side-panel" aria-label="סיכום לחודש"><div class="drill-stats rc-sums">
      ${sum('הוצאות בחודש', formatCurrency(-totals.expense), 'expense-color')}
      ${sum('הכנסות בחודש', formatCurrency(totals.income, { sign: true }), 'income-color')}
      ${sum('נשאר בחודש', formatCurrency(totals.net, { sign: true }), totals.net < 0 ? 'expense-color' : 'income-color')}
    </div></aside>
    <div class="rc-main">
    <div class="period-presets rc-tabs">${tabs.map(([tab, name]) =>
      `<button type="button" class="period-btn ${_recTab === tab ? 'active' : ''}" aria-pressed="${_recTab === tab}" onclick="setRecurringTab('${tab}')">${name} (${inTab(tab).filter(isActive).length})</button>`).join('')}</div>
    <div class="rc-list">${rows(active) || `<p class="empty-line">${_recTab === 'income' ? 'אין הכנסות קבועות שאושרו' : 'אין הוצאות קבועות שאושרו'}</p>`}</div>
    ${stopped.length ? `<h3 class="rc-head">כנראה הופסקו</h3>
      <p class="card-note">לא היה חיוב כבר שני מחזורים, ולכן הם לא נספרים בסכומים שלמעלה.</p>
      <div class="rc-list rc-dim">${rows(stopped)}</div>` : ''}
    ${away.length ? `<details class="cat-more rc-away" ${awayOpen ? 'open' : ''}><summary>מוסתרים (${away.length})</summary><div class="rc-list rc-dim">${rows(away)}</div></details>` : ''}
    ${habits.length ? `<details class="cat-more"><summary>הרגלים, לא נספרים כקבועות (${habits.length})</summary>
      <p class="card-note">קניות שחוזרות, כמו סופר, דלק ובית קפה. אפשר לאשר גם אותן כחיוב קבוע.</p><div class="rc-list rc-dim">${rows(habits)}</div></details>` : ''}
    </div></div>`
  if (IS_MOBILE_UI) el.querySelectorAll('.rc-row').forEach(row => UK_onSwipe(row, { onEnd: () => toggleRecurringHidden(all[row.dataset.i].key) }))
}

function _planText(plan) {
  return plan.count > 1 ? `${plan.count} עסקאות בתשלומים, עד ${formatMonth(plan.end)}` : `תשלום ${plan.current} מתוך ${plan.total}, עד ${formatMonth(plan.end)}`
}

// When it was, or when it will be. Fits a salary as well as a bill.
function _recurringWhen(r) {
  if (r.stopped) return `${r.cadenceLabel} · אחרון ב-${formatDate(r.lastSeen)}`
  return `${r.cadenceLabel} · ${r.nextExpected < _iso(new Date()) ? 'היה צפוי' : 'הבא'} ב-${formatDate(r.nextExpected)}`
}

function _recurringRowHTML(r, i, isHidden) {
  const notes = [r.plan ? _planText(r.plan) : '', r.fixedAmount ? 'סכום קבוע' : '', r.cadence !== 'monthly' ? `${formatCurrency(Math.abs(r.avgAmount))} ${r.cadenceLabel}` : ''].filter(Boolean)
  return `<div class="rc-row" data-i="${i}">
    <button type="button" class="rc-open" onclick="openRecurringDrill(_recList[${i}].key)">
      ${UK_vendorAvatar(r.vendor, { size: 38 })}
      <span class="rc-text"><span class="rc-name">${escHtml(r.vendor)}</span><span class="rc-sub">${_recurringWhen(r)}</span></span>
      <span class="rc-amt ${r.smoothedMonthly > 0 ? 'income-color' : 'expense-color'}">${formatCurrency(r.smoothedMonthly, { sign: true })}${notes.length ? `<span class="rc-sub">${notes.join(' · ')}</span>` : ''}</span>
    </button>
    ${r.approved || isHidden ? '' : `<button type="button" class="btn-primary btn-sm rc-hide" aria-label="אישור: ${escAttr(r.vendor)}" onclick="approveRecurringRow([_recList[${i}].key])">אישור</button>`}
    ${r.habit && !r.approved && !isHidden ? '' : `<button type="button" class="btn-ghost btn-sm rc-hide" aria-label="${isHidden ? 'החזרה' : r.approved ? 'הסתרה' : 'לא קבוע'}: ${escAttr(r.vendor)}" onclick="toggleRecurringHidden(_recList[${i}].key)">${isHidden ? 'החזרה' : r.approved ? 'הסתרה' : 'לא קבוע'}</button>`}
  </div>`
}

function approveRecurringRow(keys) {
  _changeRecurring(['finRecurringApproved', 'finRecurringHidden'], () => approveRecurring(keys), countOf(keys.length, 'החיוב אושר כקבוע', 'חיובים אושרו כקבועים'))
}
function approveAllRecurring() { approveRecurringRow(suggestedRecurring().map(r => r.key)) }

function toggleRecurringHidden(key) {
  const hide = !getHiddenRecurring().has(key)
  const undo = undoable(['finRecurringHidden'], () => {
    const s = getHiddenRecurring()
    hide ? s.add(key) : s.delete(key)
    setHiddenRecurring(s)
  })
  toast(hide ? 'הוסתר מהקבועות' : 'חזר לקבועות', { type: 'success', action: { label: 'בטל', onClick: undo } })
  refreshScreen()
  _renderDrillModal()
}

// ===== ONE RECURRING CHARGE =====
let _drillKey = null

function openRecurringDrill(key) {
  _drillKey = key
  _renderDrillModal()
  document.getElementById('recurringDrillModal').classList.add('open')
}

function closeRecurringDrill() {
  document.getElementById('recurringDrillModal').classList.remove('open')
  _drillKey = null
}

function _renderDrillModal() {
  if (!_drillKey) return
  const r = getAllRecurring().find(x => x.key === _drillKey), rows = recurringCharges(_drillKey)
  const isGroup = _drillKey.startsWith('mgroup:'), hidden = getHiddenRecurring().has(_drillKey)
  const cat = getCategoryById(r?.categoryId)
  document.getElementById('drillTitle').textContent = r?.vendor || (rows[0] && resolveVendor(rows[0].vendor, rows[0].amount, getTxAliasDay(rows[0]))) || 'חיוב קבוע'

  const since = _averageSince(r?.cadence || 'monthly'), recent = rows.filter(t => _chargedOn(t) >= since), older = rows.filter(t => _chargedOn(t) < since)
  const members = new Set(r?.memberIds)
  const counted = t => t.recurringExcludeFromAuto ? 'לא שייך לחיוב הזה'
    : t.recurringExcludeMode === 'period' ? 'לא נספר' : t.recurringExcludeMode === 'amount' ? 'נספר כאפס'
    : r?.oldPrice && r.newPriceIds.includes(t.id) ? 'המחיר החדש'
    : !members.has(t.id) ? 'סכום שונה, לא נספר'
    : t.recurringPeriodOverride ? `נספר ב-${formatMonth(t.recurringPeriodOverride)}` : 'נספר'
  const table = (list, editable) => `<div class="table-scroll"><table class="data-table">
    <thead><tr><th>תאריך</th><th class="num">סכום</th>${editable ? '<th>בממוצע</th><th><span class="sr-only">עריכה</span></th>' : ''}</tr></thead>
    <tbody>${list.map(t => `<tr>
      <td>${formatDate(_chargedOn(t))}${_isPlanRow(t) ? `<div class="rc-sub">תשלום ${t.installmentCurrent} מתוך ${t.installmentTotal}</div>` : ''}</td>
      <td class="num ${t.amount > 0 ? 'amount-inc' : 'amount-exp'}">${formatCurrency(t.amount, { sign: true })}</td>
      ${editable ? `<td class="${counted(t) === 'נספר' ? '' : 'rc-note'}">${counted(t)}</td>
      <td class="num"><button type="button" class="btn-ghost btn-sm" aria-label="שינוי הספירה של ${formatDate(_chargedOn(t))}" onclick="editRecurringCharge('${escAttr(t.id)}')">שינוי</button></td>` : ''}
    </tr>`).join('')}</tbody></table></div>`

  const basis = !r ? 'אחרי השינויים כבר אין מספיק חיובים דומים כדי לזהות אותו כקבוע.'
    : r.stopped ? `לא היה חיוב מאז ${formatDate(r.lastSeen)}, ולכן הוא לא נספר בסכום החודשי.`
    : r.fixedAmount ? `סכום קבוע שנקבע ידנית: ${formatCurrency(Math.abs(r.avgAmount))} ${r.cadenceLabel}.`
    : r.source === 'installment' ? `${_planText(r.plan)}.`
    : r.oldPrice ? `המחיר השתנה: ${formatCurrency(Math.abs(r.avgAmount))} בשני החיובים האחרונים, ${formatCurrency(Math.abs(r.oldPrice))} לפניהם.`
    : `הסכום הוא ממוצע של ${countOf(r.periods, 'חיוב אחד', 'חיובים')}${r.cadence === 'monthly' ? '' : `, ${formatCurrency(Math.abs(r.avgAmount))} ${r.cadenceLabel}`}.`
  document.getElementById('drillBody').innerHTML = `
    ${r ? v2ModalHero({
      icon: cat ? catIconHTML(cat, 20) : uiIcon('refresh', 20), tileBg: cat ? cat.color + '22' : undefined,
      name: escHtml(cat?.name || NO_CATEGORY), meta: _recurringWhen(r),
      amountHtml: `${formatCurrency(r.smoothedMonthly, { sign: true })}<small> בחודש</small>`, amountCls: r.smoothedMonthly > 0 ? 'income-color' : 'expense-color',
    }) : ''}
    <p class="card-note">${basis}${r && r.approved && !r.plan && r.band.min !== r.band.max ? ` הטווח הרגיל: ${formatCurrency(r.band.min)} עד ${formatCurrency(r.band.max)}.` : ''}</p>
    <div class="rc-actions">
      ${r && !r.approved ? '<button type="button" class="btn-primary btn-sm" onclick="approveRecurringRow([_drillKey])">אישור כקבוע</button>' : ''}
      ${r ? '<button type="button" class="btn-ghost btn-sm" onclick="editRecurring()">תדירות וסכום</button>' : ''}
      ${isGroup ? '' : `<button type="button" class="btn-ghost btn-sm" onclick="editRecurringVendor()">${findAliasForDrillKey(_vendorKeyOf(_drillKey)) ? 'עריכת האיחוד' : 'שינוי השם או איחוד עם ספק אחר'}</button>`}
      ${r || hidden ? `<button type="button" class="btn-ghost btn-sm" onclick="toggleRecurringHidden(_drillKey)">${hidden ? 'החזרה לרשימה' : 'הסתרה מהרשימה'}</button>` : ''}
    </div>
    ${recent.length ? table(recent, r?.source !== 'installment') : ''}
    ${older.length ? `<details class="cat-more"><summary>חיובים ישנים יותר, שלא נספרים בממוצע (${older.length})</summary>${table(older, false)}</details>` : ''}`
}

// Several stores, one change, one way back.
function _changeRecurring(keys, change, message) {
  const undo = undoable(keys, change)
  toast(message, { type: 'success', action: { label: 'בטל', onClick: () => { undo(); _renderDrillModal() } } })
  refreshScreen()
  _renderDrillModal()
}

async function editRecurring() {
  const key = _drillKey, r = getAllRecurring().find(x => x.key === key)
  const group = getManualRecurringGroups().find(g => g.id === r.groupId), marked = r.source === 'manual-flag', plan = r.source === 'installment'
  const v = await formDialog({
    title: 'תדירות וסכום',
    fields: [
      ...(group ? [{ key: 'label', label: 'שם', value: group.label }] : []),
      { key: 'cadence', label: 'תדירות', type: 'select', value: r.cadence === r.foundCadence ? '' : r.cadence,
        options: [['', recurringCadenceLabel(r.foundCadence) + (group || plan ? '' : marked ? ' (לפי הסימון בעסקה)' : ' (לפי התאריכים)')],
          ...Object.entries(RECURRING_CADENCES).filter(([c]) => c !== r.foundCadence).map(([c, x]) => [c, x.label])] },
      { key: 'mode', label: 'הסכום שנספר', type: 'select', value: r.fixedAmount ? 'fixed' : getIgnoreOutliersSet().has(key) ? 'usual' : 'avg',
        options: [['avg', plan ? 'התשלום האחרון' : 'ממוצע החיובים בשנה האחרונה'], ...(plan ? [] : [['usual', 'ממוצע, בלי חיובים חריגים']]), ['fixed', 'סכום קבוע']] },
      { key: 'sum', label: 'סכום של חיוב אחד', type: 'number', money: true, value: r.fixedAmount ? Math.abs(r.avgAmount) : '', show: x => x.mode === 'fixed',
        hint: 'מתאים לחיוב שהולך וגדל, כמו משכנתא, כי הממוצע נמוך ממה שיורד היום.' },
      ...(plan ? [] : [
        { key: 'min', label: 'הסכום הנמוך הרגיל', type: 'number', money: true, half: true, value: r.band.min },
        { key: 'max', label: 'הסכום הגבוה הרגיל', type: 'number', money: true, half: true, value: r.band.max, hint: 'חיוב מעל הסכום הזה יופיע כהתייקרות.' },
      ]),
    ],
    remove: group ? 'פירוק הקבוצה' : marked ? 'ביטול הסימון' : '',
    check: x => group && !x.label ? 'צריך שם' : x.mode === 'fixed' && !x.sum ? 'צריך סכום' : !plan && !(x.min >= 0 && x.max > 0 && x.min <= x.max) ? 'צריך טווח: מהסכום הנמוך אל הגבוה' : '',
  })
  if (!v) return
  if (v.remove) {
    _changeRecurring(['finManualRecurringGroups', 'finTransactions', ...RECURRING_ENTRY_KEYS],
      () => group ? unmergeManualRecurringGroup(group.id) : clearRecurringFlagForVendorKey(r.sourceKey),
      group ? 'הקבוצה פורקה, והעסקאות נשארו' : 'הסימון בוטל')
    closeRecurringDrill()
    return
  }
  _changeRecurring(['finManualRecurringGroups', ...RECURRING_ENTRY_KEYS], () => {
    const cadences = getRecurringCadenceOverrides(), amounts = getRecurringAmountOverrides(), usual = getIgnoreOutliersSet()
    delete cadences[key]
    if (v.cadence) cadences[key] = v.cadence
    delete amounts[key]
    if (v.mode === 'fixed') amounts[key] = { mode: 'manual', amount: Math.abs(v.sum) * (r.avgAmount > 0 ? 1 : -1) }
    v.mode === 'usual' ? usual.add(key) : usual.delete(key)
    if (!plan) DB.set('finRecurringApproved', { ...getApprovedRecurring(), [key]: { ..._approvalOf(r), cadence: v.cadence || r.foundCadence, min: Math.abs(v.min), max: Math.abs(v.max) } })
    DB.set('finRecurringCadenceOverride', cadences)
    DB.set('finRecurringAmountOverride', amounts)
    DB.set('finRecurringIgnoreOutliers', [...usual])
    if (group) saveManualRecurringGroups(getManualRecurringGroups().map(g => g.id === group.id ? { ...g, label: v.label } : g))
  }, 'נשמר')
}

async function editRecurringCharge(id) {
  const t = getTransactions().find(x => x.id === id)
  const own = _chargedOn(t).slice(0, 7), moved = (t.recurringPeriodOverride || '').slice(0, 7)
  const months = [...new Set([-2, -1, 1, 2].map(n => shiftMonth(own, n)).concat(moved || []))].filter(m => m !== own).sort()
  const v = await formDialog({
    title: `${formatDate(_chargedOn(t))}, ${formatCurrencyPlain(Math.abs(t.amount))}`,
    fields: [
      { key: 'count', label: 'בחישוב הממוצע', type: 'select', value: t.recurringExcludeFromAuto ? 'out' : t.recurringExcludeMode || '',
        options: [['', 'נספר'], ['period', 'לא נספר'], ['amount', 'נספר כאפס'], ...(_drillKey.startsWith('mgroup:') ? [] : [['out', 'לא שייך לחיוב הקבוע הזה']])] },
      { key: 'month', label: 'נספר בחודש', type: 'select', value: moved === own ? '' : moved, show: x => !x.count || x.count === 'amount',
        options: [['', `${formatMonth(own)}, לפי התאריך`], ...months.map(m => [m, formatMonth(m)])], hint: 'למשל משכורת שנכנסה ב-31 ושייכת לחודש הבא.' },
    ],
  })
  if (!v) return
  _changeRecurring(['finTransactions'], () => {
    const txs = getTransactions(), x = txs.find(y => y.id === id)
    delete x.recurringExcludeFromAuto; delete x.recurringExcludeMode; delete x.recurringPeriodOverride
    if (v.count === 'out') x.recurringExcludeFromAuto = true
    else if (v.count) x.recurringExcludeMode = v.count
    if (v.month) x.recurringPeriodOverride = v.month + '-01'
    DB.set('finTransactions', txs)
  }, 'נשמר')
}

// The name and what is united under it are the vendor's, the same everywhere, so
// this is the form of the settings screen.
async function editRecurringVendor() {
  const was = _vendorKeyOf(_drillKey), prefix = _drillKey.slice(0, _drillKey.length - was.length)
  const raw = [...new Set(recurringCharges(_drillKey).map(t => (t.vendor || '').trim()).filter(Boolean))]
  const saved = await openAliasForm(findAliasForDrillKey(was)?.id, { displayName: document.getElementById('drillTitle').textContent, patterns: raw })
  if (saved && _drillKey) _drillKey = prefix + normalizeVendorForAutocat(saved)
  refreshScreen()
  _renderDrillModal()
}
