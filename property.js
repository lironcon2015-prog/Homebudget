// ===== PROPERTY / MORTGAGE TRACKER =====
// Single property for now (קוד מבנה תומך בהרחבה עתידית). הנתונים הם פרטיים
// ולכן לא מאוכלסים בקוד — המשתמש מזין דרך ה-UI; ה-storage הוא localStorage
// ולכן עובר אוטומטית עם הגיבוי ל-Drive (drive.js).

const PROPERTY_TRACKS = {
  '':         { label: '—',           color: 'var(--text-muted)' },
  'fixed':    { label: 'קבוע',        color: '#3b82f6' },
  'prime':    { label: 'פריים',       color: '#22c55e' },
  'variable': { label: 'משתנה',       color: '#f59e0b' },
  'mixed':    { label: 'מעורב',       color: '#a855f7' },
}

const PROPERTY_TYPES = {
  signing: { label: 'חתימה',     icon: 'ic:signature' },
  payment: { label: 'תשלום',     icon: '' },
  tax:     { label: 'מס רכישה',  icon: 'ic:institution' },
  other:   { label: 'אחר',       icon: '' },
}
// Text-only — for anything rendered through textContent (sheet titles).
function _propTypeLabel(row) {
  const type = PROPERTY_TYPES[row.type] || PROPERTY_TYPES.other
  const num = row.type === 'payment' && row.paymentNumber ? ` #${row.paymentNumber}` : ''
  return `${type.label}${num}`
}
// icon-or-nothing — several types render without an icon on purpose. HTML only.
function _propTypeText(row) {
  const type = PROPERTY_TYPES[row.type] || PROPERTY_TYPES.other
  const ic = type.icon ? uiIcon(type.icon.slice(3), 13) + ' ' : ''
  return `${ic}${_propTypeLabel(row)}`
}

function getProperty() {
  return DB.get('finProperty', { name: 'הנכס שלי', signedAt: '', basePrice: 0, mortgageCategoryId: '', additionalCosts: [] })
}
function saveProperty(p) { DB.set('finProperty', p) }

function getPropertyPayments() { return DB.get('finPropertyPayments', []) }
function savePropertyPayments(list) { DB.set('finPropertyPayments', list) }

function _propEmptyPayment() {
  return {
    id: genId(),
    dueDate: '', paidDate: '',
    type: 'payment', paymentNumber: null,
    amount: 0, paidAmount: 0, equity: 0, mortgage: 0,
    track: '', notes: '',
  }
}

// ===== TOTALS / DERIVED STATE =====
function _propertyTotals() {
  const p = getProperty()
  const pays = getPropertyPayments()
  
  // סך העלויות הנוספות
  const addCosts = (p.additionalCosts || []).reduce((s, c) => s + (Number(c.amount) || 0), 0)
  const basePrice = Number(p.basePrice) || 0
  
  // מחיר כולל = חוזה + עלויות נוספות (ללא סכימה אוטומטית של מס רכישה מהטבלה)
  const totalDue = basePrice + addCosts

  const totalPaid       = pays.reduce((s, x) => s + (Number(x.paidAmount) || 0), 0)
  const totalEquity     = pays.reduce((s, x) => s + (Number(x.equity) || 0), 0)
  const totalMortgage   = pays.reduce((s, x) => s + (Number(x.mortgage) || 0), 0)
  const denominator     = totalEquity + totalMortgage
  const equityRatio     = denominator > 0 ? totalEquity / denominator : 0
  const remaining       = totalDue - totalPaid
  
  // Oldest first: a payment that is late comes before the one that is next.
  const today = _iso(new Date())
  const open = pays.filter(x => !_propIsPaid(x) && x.dueDate && (Number(x.amount) || 0) > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  const overdue = open.filter(x => x.dueDate < today)
  const nextPayment = open.find(x => x.dueDate >= today) || null

  return { p, pays, totalDue, totalPaid, totalEquity, totalMortgage, equityRatio, remaining, nextPayment, overdue }
}

// Either an amount or a date says that a row was paid; people fill in only one.
function _propIsPaid(row) { return (Number(row.paidAmount) || 0) > 0 || !!row.paidDate }

function _propertyStatus(row) {
  const today = _iso(new Date())
  if (_propIsPaid(row)) return { key: 'paid', label: 'שולם', cls: 'prop-st-paid' }
  if (!row.dueDate) return { key: 'tba', label: 'ללא מועד', cls: 'prop-st-tba' }
  if (row.dueDate < today) return { key: 'overdue', label: 'מאחר', cls: 'prop-st-overdue' }
  // 30-day window for "upcoming"
  const dueT = new Date(row.dueDate).getTime()
  const todT = new Date(today).getTime()
  const diffDays = Math.round((dueT - todT) / 86400000)
  if (diffDays <= 30) return { key: 'upcoming', label: 'קרוב', cls: 'prop-st-upcoming' }
  return { key: 'future', label: 'עתידי', cls: 'prop-st-future' }
}

// ===== MORTGAGE PAYMENTS (pulled from existing tx) =====
function getPropertyManualMortgage() { return DB.get('finPropertyManualMortgage', []) }
function savePropertyManualMortgage(list) { DB.set('finPropertyManualMortgage', list) }

function _mortgagePaymentList(catId) {
  const today = _iso(new Date())
  const auto = !catId ? [] : getTransactions().filter(t =>
    t.categoryId === catId &&
    t.date && t.date <= today &&
    (Number(t.amount) || 0) < 0
  ).map(t => ({
    id: t.id, date: t.date, amount: Math.abs(t.amount),
    vendor: t.vendor || '', notes: '', source: 'auto',
  }))
  const manual = getPropertyManualMortgage().map(m => ({
    id: m.id, date: m.date, amount: Number(m.amount) || 0,
    vendor: '', notes: m.notes || '', source: 'manual',
  }))
  return [...auto, ...manual].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
}

function _mortgagePaid(catId) {
  const list = _mortgagePaymentList(catId)
  const total = list.reduce((s, x) => s + (Number(x.amount) || 0), 0)
  const count = list.length
  // The average of the last three whole months, or of fewer when the payments
  // began later. This month is counted only when there is nothing before it.
  const now = _iso(new Date()).slice(0, 7)
  const before = list.filter(x => x.date.slice(0, 7) < now && x.date.slice(0, 7) >= shiftMonth(now, -3))
  const recent = before.length ? before : list.filter(x => x.date.slice(0, 7) === now)
  let avgMonths = 1
  if (before.length) while (avgMonths < 3 && list.some(x => x.date.slice(0, 7) < shiftMonth(now, -avgMonths))) avgMonths++
  const monthlyAvg = recent.reduce((s, x) => s + x.amount, 0) / avgMonths
  const recurringMonthly = !catId ? 0 : (typeof getRecurring === 'function' ? getRecurring() : [])
    .filter(r => r.categoryId === catId && r.smoothedMonthly < 0)
    .reduce((s, r) => s + Math.abs(r.smoothedMonthly), 0)
  const monthlyNote = recurringMonthly > 0 ? 'מזיהוי הוצאה קבועה'
    : !recent.length ? '' : avgMonths === 1 ? 'לפי חודש אחד' : `ממוצע ${avgMonths} חודשים`
  return { total, count, monthly: recurringMonthly || monthlyAvg, monthlyNote, list }
}

// What is still owed to the bank, and for how many more months. With the
// interest rate: every draw and every payment on its own day, and the interest
// between them. Without it only the payments can be deducted, which is less than
// what is owed, because part of each payment was interest.
function _mortgageBalance(t, mort) {
  const rate = (Number(t.p.mortgageRate) || 0) / 100
  if (!rate) {
    const left = Math.max(0, t.totalMortgage - mort.total)
    return { left, rate, months: mort.monthly > 0 ? Math.ceil(left / mort.monthly) : null }
  }
  const today = _iso(new Date())
  const events = t.pays.filter(x => Number(x.mortgage) > 0).map(x => ({ date: x.paidDate || x.dueDate || '', amount: Number(x.mortgage) }))
    .concat(mort.list.map(x => ({ date: x.date, amount: -x.amount })))
    .filter(e => e.date <= today).sort((a, b) => a.date.localeCompare(b.date))
  let left = 0, at = events.find(e => e.date)?.date || today
  for (const e of [...events, { date: today, amount: 0 }]) {
    if (e.date) {
      left += left * rate * (new Date(e.date) - new Date(at)) / (365 * 86400000)
      at = e.date
    }
    left += e.amount
  }
  left = Math.max(0, left)
  const interest = left * rate / 12
  const months = mort.monthly > interest ? Math.ceil(-Math.log(1 - interest / mort.monthly) / Math.log(1 + rate / 12)) : null
  return { left, rate, months }
}

// ===== RENDER =====
function renderProperty() {
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI && typeof M_renderProperty === 'function') return M_renderProperty()
  const container = document.getElementById('propertyBody')
  if (!container) return
  const t = _propertyTotals()
  const p = t.p
  const cats = (typeof getCategoriesSorted === 'function' ? getCategoriesSorted() : []).filter(c => c.type === 'expense')
  const mort = _mortgagePaid(p.mortgageCategoryId)

  // Hero cards first — the numbers are what the screen is for. The setup card
  // is a set-once form, so it sits folded near the bottom (above documents).
  container.innerHTML = `
    ${_propIsEmpty(t) ? _propEmptyCard() : _propSummaryCards(t) + _propPaymentsTable(t)}
    ${_propIsEmpty(t) && !mort.count ? '' : _propMortgageCard(t, mort, p)}
    ${_propExtraCostsCard(p, cats)}
    ${_propSetupCard(p, cats)}
    ${_propDocsCard()}
  `
  _syncPropDrawer()
}

function addPropCost() {
  const p = getProperty()
  if (!p.additionalCosts) p.additionalCosts = []
  p.additionalCosts.push({ id: genId(), name: '', amount: 0 })
  saveProperty(p)
  renderProperty()
}

function removePropCost(idx) {
  const p = getProperty()
  if (p.additionalCosts && p.additionalCosts[idx]) {
    p.additionalCosts.splice(idx, 1)
    saveProperty(p)
    renderProperty()
  }
}

function updatePropCost(idx, field, value) {
  const p = getProperty()
  if (p.additionalCosts && p.additionalCosts[idx]) {
    if (field === 'amount') p.additionalCosts[idx][field] = parseFloat(value) || 0
    else p.additionalCosts[idx][field] = value
    saveProperty(p)
    renderProperty()
  }
}

// Folded by default: property details are entered once. openPropertySetup()
// is the "I came here to edit" entry point (the total-price hero card).
let _propSetupOpen = false

function propToggleSetupCard(force) {
  _propSetupOpen = force === undefined ? !_propSetupOpen : !!force
  renderProperty()
}

function openPropertySetup(focusId = '') {
  propToggleSetupCard(true)
  const el = document.getElementById('propSetupCard')
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true })
}

function _propSetupCard(p, cats) {
  const catOpts = ['<option value="">— בחר קטגוריה —</option>']
    .concat(cats.map(c => `<option value="${c.id}" ${p.mortgageCategoryId===c.id?'selected':''}>${catIconText(c)} ${escHtml(c.name)}</option>`))
    .join('')
    
  const costsHtml = (p.additionalCosts || []).map((c, i) => `
    <div style="display:flex; gap:0.5rem; margin-bottom: 0.35rem; align-items:center;">
      <input type="text" class="form-input" placeholder="למשל מס רכישה" aria-label="שם העלות" value="${escAttr(c.name || '')}" onchange="updatePropCost(${i}, 'name', this.value)">
      <input type="number" class="form-input" placeholder="סכום" aria-label="סכום העלות" value="${c.amount ? c.amount : ''}" onchange="updatePropCost(${i}, 'amount', this.value)" style="width: 110px;">
      <button class="btn-ghost" onclick="removePropCost(${i})" style="padding: 0.2rem 0.5rem; color: var(--expense);" title="מחק עלות">✕</button>
    </div>
  `).join('')

  const body = !_propSetupOpen ? '' : `
      <div class="prop-setup-grid">
        <label class="form-row"><span class="form-label">שם הנכס</span>
          <input type="text" value="${escAttr(p.name||'')}" oninput="onPropertyMetaChange('name', this.value)" class="form-input"></label>
        <label class="form-row"><span class="form-label">כתובת</span>
          <input type="text" value="${escAttr(p.address||'')}" oninput="onPropertyMetaChange('address', this.value)" class="form-input" placeholder="עיר, רחוב, מספר"></label>
        <label class="form-row"><span class="form-label">מחיר חוזה מקורי</span>
          <input type="text" inputmode="numeric" value="${p.basePrice ? Number(p.basePrice).toLocaleString('en-US') : ''}" onfocus="this.value=this.value.replace(/,/g,'')" onblur="this.value=Number(this.value.replace(/,/g,'')||0).toLocaleString('en-US'); onPropertyMetaChange('basePrice', this.value.replace(/,/g,''))" class="form-input" style="direction:ltr;text-align:left" placeholder="0"></label>
        <label class="form-row"><span class="form-label">תאריך חתימה</span>
          <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy"
            value="${_isoToDmy(p.signedAt||'')}" oninput="_onDateMaskInput(this)"
            onchange="onPropertyMetaChange('signedAt', _dmyToIso(this.value))" class="form-input" style="min-width: 8.5rem; text-align: center;"></label>
        <label class="form-row"><span class="form-label">שווי שוק נוכחי (אופציונלי)</span>
          <input type="text" inputmode="numeric" value="${p.marketValue ? Number(p.marketValue).toLocaleString('en-US') : ''}" onfocus="this.value=this.value.replace(/,/g,'')" onblur="this.value=Number(this.value.replace(/,/g,'')||0).toLocaleString('en-US'); onPropertyMetaChange('marketValue', this.value.replace(/,/g,''))" class="form-input" style="direction:ltr;text-align:left" placeholder="0"></label>
        <label class="form-row"><span class="form-label">קטגוריית תשלומי משכנתא חודשיים</span>
          <select onchange="onPropertyMetaChange('mortgageCategoryId', this.value)" class="form-input">${catOpts}</select></label>
        <label class="form-row"><span class="form-label">ריבית שנתית ממוצעת על המשכנתא, באחוזים</span>
          <input type="number" inputmode="decimal" min="0" max="30" step="0.01" id="propMortgageRate" value="${p.mortgageRate || ''}" onchange="onPropertyMetaChange('mortgageRate', this.value)" class="form-input" style="direction:ltr;text-align:left" placeholder="4.5"></label>
        
        <div class="form-row" style="grid-column: 1 / -1; margin-top:0.5rem; background: var(--bg-elevated); padding: 0.8rem; border-radius: 8px;">
          <span class="form-label" style="display:flex; justify-content:space-between; margin-bottom:0.75rem;">
            <span>עלויות נוספות לנכס (מס רכישה, עו"ד, תיווך, שמאי וכו')</span>
            <button class="btn-ghost" onclick="addPropCost()" style="font-size:0.75rem; padding: 0.15rem 0.5rem;">+ הוסף עלות</button>
          </span>
          <div id="propAdditionalCosts">
            ${costsHtml || '<span style="font-size:0.8rem;color:var(--text-muted);">לא הוגדרו עלויות נוספות</span>'}
          </div>
        </div>
        
        <label class="form-row" style="grid-column: 1 / -1"><span class="form-label">הערות כלליות לנכס</span>
          <textarea rows="2" onchange="onPropertyMetaChange('notes', this.value)" class="form-input" placeholder="הערות לעצמך — קומה, מ״ר, חניות, מחסן…">${escHtml(p.notes||'')}</textarea></label>
      </div>`

  return `
    <div class="card" id="propSetupCard">
      <div class="card-title" style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap">
        <button class="propdoc-fold" onclick="propToggleSetupCard()"
                aria-expanded="${_propSetupOpen}" aria-controls="propSetupBody"
                title="${_propSetupOpen ? 'כווץ' : 'הצג פרטי נכס'}">
          <span class="propdoc-chev${_propSetupOpen ? ' open' : ''}">›</span>
          <span>פרטי הנכס</span>
        </button>
        <div style="display:flex;gap:.5rem">
          <input type="file" id="propXlsxInput" accept=".xlsx,.xls,.csv" style="display:none" onchange="importPropertyXlsx(this.files[0])">
          <button class="btn-ghost" onclick="document.getElementById('propXlsxInput').click()" style="font-size:.85rem;padding:.4rem .9rem">ייבוא מאקסל</button>
        </div>
      </div>
      <div id="propSetupBody">${body}</div>
    </div>`
}

// Nothing entered yet: say what the screen is for instead of a row of zeros.
function _propIsEmpty(t) { return !t.pays.length && !t.totalDue }
function _propEmptyCard() {
  return `<div class="card">${emptyStateHTML({
    icon: uiIcon('home', 30),
    title: 'מעקב אחרי רכישת דירה',
    text: 'מזינים את מחיר הדירה ואת לוח התשלומים, והמסך מראה כמה שולם, כמה נשאר ומתי התשלום הבא.',
    actions: [
      { label: 'פרטי הנכס', onclick: 'openPropertySetup()', primary: true },
      { label: 'הוסף תשלום', onclick: 'addPropertyPayment()' },
      { label: 'ייבוא לוח תשלומים מאקסל', onclick: "document.getElementById('propXlsxInput').click()" },
    ],
  })}</div>`
}

function _propSummaryCards(t) {
  const ratioPct = (t.equityRatio * 100).toFixed(1)
  const financed = t.totalEquity + t.totalMortgage > 0
  const paidPct = t.totalDue > 0 ? Math.min(100, (t.totalPaid / t.totalDue) * 100) : 0
  const late = t.overdue.length
  const next = t.overdue[0] || t.nextPayment
  const today = _iso(new Date())
  const nextLine = next
    ? `<div class="prop-next-date">${formatDate(next.dueDate)}</div>
       <div class="prop-next-amt">${formatCurrency(next.amount)}</div>
       <div class="prop-summary-sub">${late
         ? `באיחור של ${countOf(Math.round((new Date(today) - new Date(next.dueDate)) / 86400000), 'יום אחד', 'ימים')}${late > 1 ? `, ועוד ${countOf(late - 1, 'תשלום אחד', 'תשלומים')} באיחור` : ''}`
         : next.paymentNumber ? `תשלום ${next.paymentNumber}` : ''}</div>
       ${late && t.nextPayment ? `<div class="prop-summary-sub">הבא אחריו: ${formatDate(t.nextPayment.dueDate)}</div>` : ''}`
    : `<div class="prop-next-date" style="color:var(--text-muted)">אין תשלום פתוח</div>`
  return `
    <div class="prop-summary-grid">
      <div class="prop-summary-card prop-card-clickable" onclick="openPropertySetup()" title="לחץ לעדכון פרטי הנכס">
        <div class="prop-summary-label">מחיר כולל, עם מסים ועלויות</div>
        <div class="prop-summary-val">${formatCurrency(t.totalDue)}</div>
        <div class="prop-summary-sub">מחיר חוזה בסיס: ${formatCurrency(Number(t.p.basePrice) || 0)}</div>
      </div>
      <div class="prop-summary-card">
        <div class="prop-summary-label">שולם בפועל</div>
        <div class="prop-summary-val income-color">${formatCurrency(t.totalPaid)}</div>
        <div class="prop-progress-track"><div class="prop-progress-fill" style="width:${paidPct}%"></div></div>
        <div class="prop-summary-sub">${paidPct.toFixed(1)}% מסך ההתחייבות</div>
      </div>
      <div class="prop-summary-card">
        <div class="prop-summary-label">יתרה לתשלום</div>
        <div class="prop-summary-val expense-color">${formatCurrency(t.remaining)}</div>
      </div>
      <div class="prop-summary-card">
        <div class="prop-summary-label">הון עצמי</div>
        <div class="prop-summary-val">${formatCurrency(t.totalEquity)}</div>
        <div class="prop-summary-sub">${financed ? `${ratioPct}% ממה ששולם` : ''}</div>
      </div>
      <div class="prop-summary-card">
        <div class="prop-summary-label">משכנתא</div>
        <div class="prop-summary-val">${formatCurrency(t.totalMortgage)}</div>
        <div class="prop-summary-sub">${financed ? `${(100 - parseFloat(ratioPct)).toFixed(1)}% ממה ששולם` : ''}</div>
      </div>
      <div class="prop-summary-card prop-next-card${late ? ' prop-late-card' : ''}">
        <div class="prop-summary-label">${late ? 'תשלום באיחור' : 'התשלום הבא'}</div>
        ${nextLine}
      </div>
    </div>`
}

// Sorted view shared by the table and the drawer's "next row" navigation.
function _propSortedPays() {
  return getPropertyPayments().slice().sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''))
}

function _propSplitCell(eq, mo, track, mismatchGap) {
  if (eq <= 0 && mo <= 0) {
    return `<div class="prop-split-nums"><span style="color:var(--text-muted)">${mismatchGap ? '' : 'טרם שולם'}</span></div><div class="prop-bar"></div>
      ${mismatchGap ? `<div class="prop-warn-sub">${uiIcon('alert', 12)} חסר פיצול הון/משכנתא</div>` : ''}`
  }
  const sum = eq + mo
  const trackLabel = PROPERTY_TRACKS[track]?.label
  return `
    <div class="prop-split-nums"><span class="ps-eq">הון ${eq.toLocaleString('en-US')}</span><span class="ps-mo">משכ׳ ${mo.toLocaleString('en-US')}</span></div>
    <div class="prop-bar"><i class="pb-eq" style="width:${(eq / sum * 100).toFixed(1)}%"></i><i class="pb-mo" style="width:${(mo / sum * 100).toFixed(1)}%"></i></div>
    ${trackLabel && track ? `<div class="prop-track-sub">מסלול: ${trackLabel}</div>` : ''}
    ${mismatchGap ? `<div class="prop-warn-sub">${uiIcon('alert', 12)} הון+משכנתא ≠ שולם (${mismatchGap > 0 ? 'חסר' : 'עודף'} ${Math.abs(mismatchGap).toLocaleString('en-US')})</div>` : ''}`
}

// Folded by default: the payment schedule is long and mostly history. Folded
// it still answers the two questions people open the screen with — what's due
// next and where the totals stand — under the same column headers.
let _propPaysOpen = false
function propTogglePaysCard() { _propPaysOpen = !_propPaysOpen; renderProperty() }

let _propExtraOpen = false
function propToggleExtraCard() { _propExtraOpen = !_propExtraOpen; renderProperty() }

function _propFoldTitle(open, label, onclick) {
  return `<button class="propdoc-fold" onclick="${onclick}" aria-expanded="${open}" title="${open ? 'כווץ' : 'הרחב'}">
          <span class="propdoc-chev${open ? ' open' : ''}">›</span>
          <span>${label}</span>
        </button>`
}

function _propPaymentsTable(t) {
  const sorted = t.pays.slice().sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''))
  const rows = sorted.length === 0
    ? `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:2rem">עוד אין תשלומים</td></tr>`
    : !_propPaysOpen
      ? ([...t.overdue, t.nextPayment].filter(Boolean).map(_propRow).join('')
          || `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:1rem">אין תשלום פתוח</td></tr>`)
      : sorted.map(_propRow).join('')

  const totalsRow = `
    <tr class="prop-totals-row">
      <td colspan="2">סך הכל</td>
      <td class="prop-amt">${formatCurrency(t.totalDue)}</td>
      <td class="prop-amt prop-amt-paid">${formatCurrency(t.totalPaid)}</td>
      <td class="prop-split">${_propSplitCell(t.totalEquity, t.totalMortgage, '', 0)}</td>
      <td></td>
    </tr>`

  return `
    <div class="card">
      <div class="card-title" style="display:flex;justify-content:space-between;align-items:center">
        ${_propFoldTitle(_propPaysOpen, 'טבלת תשלומים', 'propTogglePaysCard()')}
        <button class="btn-primary" onclick="addPropertyPayment()" style="padding:.4rem .9rem;font-size:.85rem">+ הוסף שורה</button>
      </div>
      <table class="data-table prop-rtable">
        <thead><tr>
          <th>סטטוס · סוג</th>
          <th>מועדים</th>
          <th>סכום</th>
          <th>שולם בפועל</th>
          <th>הון ↔ משכנתא</th>
          <th style="text-align:left">פעולות</th>
        </tr></thead>
        <tbody>
          ${rows}
          ${totalsRow}
        </tbody>
      </table>
      ${!_propPaysOpen && sorted.length > 1 ? `<div style="font-size:.75rem;color:var(--text-muted);margin-top:.4rem">${t.overdue.length ? 'מוצגים תשלומים באיחור והתשלום הבא.' : 'מוצג רק התשלום הבא.'} <button class="link-btn" onclick="propTogglePaysCard()">הצג את כל ${sorted.length} התשלומים</button></div>` : ''}
      <div style="font-size:.75rem;color:var(--text-muted);margin-top:.6rem">
        לחיצה על שורה פותחת אותה לעריכה. אחרי הזנת "שולם בפועל" ו"הון עצמי", חלק המשכנתא מחושב לבד.
      </div>
    </div>`
}

function _propRow(row) {
  const st = _propertyStatus(row)
  const eq = Number(row.equity) || 0
  const mo = Number(row.mortgage) || 0
  const paid = Number(row.paidAmount) || 0
  const mismatch = paid > 0 && Math.abs(eq + mo - paid) > 1

  let variance = ''
  if (row.dueDate && row.paidDate && row.dueDate !== row.paidDate) {
    const days = Math.round((new Date(row.paidDate) - new Date(row.dueDate)) / 86400000)
    if (days !== 0) variance = ` <span class="prop-var" style="color:${days > 0 ? 'var(--expense)' : 'var(--income)'}">${days > 0 ? '+' : ''}${days} ימים</span>`
  }

  const docCount = propDocCountForPayment(row.id)
  const docChip = docCount > 0
    ? `<span class="prop-chip" onclick="propDocShowForPayment('${row.id}')" title="הצג ${docCount} מסמכים מקושרים">${uiIcon('paperclip', 13)}${docCount}</span>`
    : `<span class="prop-chip prop-chip-dim" onclick="propDocBrowse('${row.id}')" title="צרף מסמך לתשלום זה">${uiIcon('paperclip', 13)}+</span>`
  const hasNote = !!row.notes && row.notes.trim() !== ''
  const noteChip = hasNote ? `<span class="prop-chip" title="${escHtml(row.notes)}">${uiIcon('message', 13)}</span>` : ''

  return `
    <tr class="prop-rrow ${mismatch ? 'prop-row-mismatch' : ''} ${_propDrawerRowId === row.id ? 'prop-row-selected' : ''}" onclick="openPropDrawer('${row.id}')">
      <td><span class="prop-status ${st.cls}">${st.label}</span><div class="prop-type-sub">${_propTypeText(row)}</div></td>
      <td class="prop-dates">
        <div><span class="prop-dt-lbl">מתוכנן</span> ${formatDate(row.dueDate) || '—'}</div>
        <div><span class="prop-dt-lbl">שולם</span> ${row.paidDate ? formatDate(row.paidDate) : '—'}${variance}</div>
      </td>
      <td class="prop-amt">${formatCurrency(row.amount)}</td>
      <td class="prop-amt ${paid > 0 ? 'prop-amt-paid' : ''}">${paid > 0 ? formatCurrency(paid) : '—'}</td>
      <td class="prop-split">${_propSplitCell(eq, mo, row.track, mismatch ? paid - (eq + mo) : 0)}</td>
      <td class="prop-racts" onclick="event.stopPropagation()">${docChip}${noteChip}</td>
    </tr>`
}

// ===== EDIT DRAWER (desktop) =====
// The table is read-only; a row click opens this side panel with the full
// editable field set. Lives outside #propertyBody so renderProperty() can
// repaint the table under it without touching focused inputs.
let _propDrawerRowId = null

function _ensurePropDrawer() {
  let el = document.getElementById('propDrawer')
  if (el) return el
  el = document.createElement('div')
  el.id = 'propDrawer'
  el.className = 'prop-drawer'
  document.body.appendChild(el)
  return el
}

// "Add payment" stores the row at once so that it can be edited in place; one
// that was closed without a single detail is taken out again.
function _propDropBlank(id) {
  const row = getPropertyPayments().find(x => x.id === id)
  if (!row || row.dueDate || _propIsPaid(row) || row.amount || row.equity || row.mortgage || row.notes) return
  if (propDocCountForPayment(id)) return
  savePropertyPayments(getPropertyPayments().filter(x => x.id !== id))
}

function openPropDrawer(id) {
  const row = getPropertyPayments().find(x => x.id === id)
  if (!row) return
  if (_propDrawerRowId && _propDrawerRowId !== id) _propDropBlank(_propDrawerRowId)
  _propDrawerRowId = id
  const el = _ensurePropDrawer()
  el.innerHTML = _propDrawerHtml(row)
  el.classList.add('open')
  renderProperty()
}

function closePropDrawer() {
  const el = document.getElementById('propDrawer')
  if (el) el.classList.remove('open')
  if (_propDrawerRowId) { _propDropBlank(_propDrawerRowId); _propDrawerRowId = null; renderProperty() }
}

function openPropDrawerNext() {
  const sorted = _propSortedPays()
  const idx = sorted.findIndex(x => x.id === _propDrawerRowId)
  if (idx >= 0 && idx < sorted.length - 1) openPropDrawer(sorted[idx + 1].id)
  else closePropDrawer()
}

async function propDrawerDelete(id) {
  closePropDrawer()
  deletePropertyPayment(id)
}

function _propDrawerHtml(row) {
  const typeOpts = Object.entries(PROPERTY_TYPES)
    .map(([k, v]) => `<option value="${k}" ${row.type === k ? 'selected' : ''}>${v.label}</option>`).join('')
  const trackOpts = Object.entries(PROPERTY_TRACKS)
    .map(([k, v]) => `<option value="${k}" ${row.track === k ? 'selected' : ''}>${v.label}</option>`).join('')
  const id = row.id
  const dateF = (k, val, lbl) => `<div class="prop-fld"><label>${lbl}</label>
    <input type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${_isoToDmy(val || '')}" oninput="_onDateMaskInput(this)" onchange="onPropertyRowChange('${id}','${k}',_dmyToIso(this.value))" data-field="${k}"></div>`
  const numF = (k, val, lbl) => `<div class="prop-fld"><label>${lbl}</label>
    <input type="number" inputmode="decimal" min="0" value="${val || ''}" placeholder="0" onchange="onPropertyRowChange('${id}','${k}',this.value)" data-field="${k}"></div>`
  const hasNext = (() => { const s = _propSortedPays(); const i = s.findIndex(x => x.id === id); return i >= 0 && i < s.length - 1 })()

  return `
    <div class="prop-drawer-head">
      <h3>עריכת ${_propTypeText(row)}</h3>
      <button class="modal-close" aria-label="סגור" onclick="closePropDrawer()">✕</button>
    </div>
    <div class="prop-fgrid">
      ${dateF('dueDate', row.dueDate, 'מועד מתוכנן')}
      ${dateF('paidDate', row.paidDate, 'תאריך תשלום בפועל')}
      <div class="prop-fld"><label>סוג</label>
        <select onchange="onPropertyRowChange('${id}','type',this.value)" data-field="type">${typeOpts}</select></div>
      ${numF('paymentNumber', row.paymentNumber, 'מספר תשלום')}
      ${numF('amount', row.amount, 'סכום')}
      ${numF('paidAmount', row.paidAmount, 'שולם בפועל')}
      ${numF('equity', row.equity, 'הון עצמי')}
      ${numF('mortgage', row.mortgage, 'משכנתא')}
      <div class="prop-fld"><label>מסלול</label>
        <select onchange="onPropertyRowChange('${id}','track',this.value)" data-field="track">${trackOpts}</select></div>
      <div class="prop-fld"><label>הערות</label>
        <input type="text" value="${escHtml(row.notes || '')}" placeholder="—" onchange="onPropertyRowChange('${id}','notes',this.value)" data-field="notes"></div>
    </div>
    <div class="prop-drawer-docs" id="propDrawerDocs">${_propDrawerDocsHtml(id)}</div>
    <div class="prop-drawer-btns">
      ${hasNext ? `<button class="btn-primary" onclick="openPropDrawerNext()">שמור ופתח את הבא ↓</button>` : ''}
      <button class="btn-ghost" onclick="closePropDrawer()">${hasNext ? 'סגור' : 'שמור וסגור'}</button>
      <button class="btn-ghost" style="color:var(--expense)" onclick="propDrawerDelete('${id}')" title="מחק שורה" aria-label="מחק שורה">${uiIcon('trash', 15)}</button>
    </div>`
}

function _propDrawerDocsHtml(id) {
  const docs = (typeof getPropertyDocs === 'function' ? getPropertyDocs() : []).filter(d => d.linkedPaymentId === id)
  const items = docs.map(d => {
    const c = _pdCat(d.docType)
    return `<div class="prop-drawer-doc" onclick="propDocView('${d.id}')">${_pdCatIcon(c, 14)} ${escHtml(_pdDisplayName(d))}${d.driveFileId ? ` <span style="opacity:.6">${uiIcon('cloudcheck', 12)}</span>` : ''}</div>`
  }).join('')
  return `
    <div class="prop-drawer-docs-title">מסמכים מקושרים${docs.length ? ` (${docs.length})` : ''}</div>
    ${items || '<div style="font-size:.75rem;color:var(--text-muted)">אין מסמכים מקושרים</div>'}
    <div class="prop-drawer-doc" style="color:var(--accent)" onclick="propDocBrowse('${id}')">＋ צרף מסמך</div>`
}

// Values may change under the drawer (auto-fill of mortgage/equity) — refresh
// unfocused inputs and the docs list without rebuilding focused ones.
function _syncPropDrawer() {
  const el = document.getElementById('propDrawer')
  if (!el || !_propDrawerRowId) return
  const row = getPropertyPayments().find(x => x.id === _propDrawerRowId)
  if (!row) { closePropDrawer(); return }
  el.querySelectorAll('[data-field]').forEach(inp => {
    if (inp === document.activeElement) return
    const k = inp.dataset.field
    if (k === 'dueDate' || k === 'paidDate') inp.value = _isoToDmy(row[k] || '')
    else if (k === 'notes' || k === 'type' || k === 'track') inp.value = row[k] || (k === 'notes' ? '' : inp.value)
    else inp.value = row[k] || ''
  })
  const docsEl = document.getElementById('propDrawerDocs')
  if (docsEl) docsEl.innerHTML = _propDrawerDocsHtml(_propDrawerRowId)
}

function _propMortgageCard(t, mort, p) {
  const cat = p.mortgageCategoryId ? getCategoryById(p.mortgageCategoryId) : null
  const { left, rate, months } = _mortgageBalance(t, mort)
  const paidPct = t.totalMortgage > 0 ? Math.min(100, Math.max(0, (1 - left / t.totalMortgage) * 100)) : 0
  const monthsLine = left > 0 && months ? `<div class="prop-summary-sub">עוד ${months < 24 ? `כ-${countOf(months, 'חודש אחד', 'חודשים')}` : `כ-${Math.round(months / 12)} שנים`} בקצב הנוכחי</div>` : ''
  const subline = cat
    ? `מחושב מהקטגוריה <b>${catIconHTML(cat)} ${escHtml(cat.name)}</b> ומהרישומים הידניים. לא כולל את תשלומי הרכישה שלמעלה.`
    : 'בחירת קטגוריה בפרטי הנכס מוסיפה לכאן את התשלומים מתוך העסקאות. אפשר גם לרשום תשלומים ידנית.'
  return `
    <div class="card">
      <div class="card-title" style="display:flex;justify-content:space-between;align-items:center">
        <span>תשלומי משכנתא חודשיים לבנק</span>
        <button class="btn-ghost" onclick="openMortgagePaidModal()" style="font-size:.85rem;padding:.4rem .9rem">פירוט תשלומים</button>
      </div>
      <div style="font-size:.85rem;color:var(--text-muted);margin-bottom:.75rem">${subline}</div>
      <div class="prop-summary-grid">
        <div class="prop-summary-card prop-card-clickable" onclick="openMortgagePaidModal()" title="הצג את כל התשלומים">
          <div class="prop-summary-label">שולם לבנק עד היום ↗</div>
          <div class="prop-summary-val expense-color">${formatCurrency(mort.total)}</div>
          <div class="prop-summary-sub">${mort.count ? countOf(mort.count, 'תשלום אחד', 'תשלומים') : 'עוד לא נרשמו תשלומים'}</div>
        </div>
        <div class="prop-summary-card">
          <div class="prop-summary-label">החזר חודשי</div>
          <div class="prop-summary-val">${formatCurrency(mort.monthly)}</div>
          <div class="prop-summary-sub">${mort.monthlyNote}</div>
        </div>
        <div class="prop-summary-card">
          <div class="prop-summary-label">${rate ? 'יתרת המשכנתא' : 'יתרה בלי ריבית'}</div>
          <div class="prop-summary-val">${formatCurrency(left)}</div>
          <div class="prop-progress-track"><div class="prop-progress-fill" style="width:${paidPct.toFixed(1)}%"></div></div>
          ${monthsLine}
        </div>
      </div>
      <div style="font-size:.75rem;color:var(--text-muted);margin-top:.6rem">${rate
        ? `הערכה לפי ריבית של ${p.mortgageRate}% בשנה והתשלומים בפועל. היתרה המדויקת מופיעה בדוח של הבנק.`
        : `היתרה האמיתית גבוהה יותר, כי חלק מכל תשלום הוא ריבית. <button class="link-btn" onclick="openPropertySetup('propMortgageRate')">הזן ריבית לחישוב מדויק יותר</button>`}</div>
    </div>`
}

// ===== OTHER PROPERTY EXPENSES =====
// Running costs of the apartment beyond the mortgage (ועד בית, ארנונה, ביטוח
// מבנה…). The user already classifies them as expense categories; this card
// only chooses which ones belong to the property and totals them — same raw
// category read as the mortgage card, so both cards count the same way.
function _propExtraExpenses(catIds) {
  const ids = new Set(catIds || [])
  if (!ids.size) return []
  const today = _iso(new Date())
  const now = new Date()
  const yearAgo = _iso(new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()))
  const by = {}
  ids.forEach(id => { by[id] = { catId: id, total: 0, year: 0, count: 0, last: '' } })
  for (const t of getTransactions()) {
    if (!ids.has(t.categoryId) || !t.date || t.date > today) continue
    if (t.type === 'transfer' || t.type === 'refund') continue
    const amt = Number(t.amount) || 0
    if (amt >= 0) continue
    const b = by[t.categoryId]
    b.total += -amt
    b.count++
    if (t.date >= yearAgo) b.year += -amt
    if (t.date > b.last) b.last = t.date
  }
  return Object.values(by)
}

function _propExtraCostsCard(p, cats) {
  const selected = (p.extraCategoryIds || []).filter(id => getCategoryById(id))
  const rows = _propExtraExpenses(selected)
  const addOpts = ['<option value="">+ הוסף קטגוריה…</option>']
    .concat(cats.filter(c => c.id !== p.mortgageCategoryId && !selected.includes(c.id))
      .map(c => `<option value="${c.id}">${catIconText(c)} ${escHtml(c.name)}</option>`))
    .join('')
  const sumTotal = rows.reduce((s, r) => s + r.total, 0)
  const sumYear = rows.reduce((s, r) => s + r.year, 0)
  const body = rows.length === 0
    ? `<div style="font-size:.85rem;color:var(--text-muted)">בחר את קטגוריות ההוצאה של הדירה (ועד בית, ארנונה, ביטוח מבנה, תיקונים…) — הסכומים יחושבו מהעסקאות.</div>`
    : `<div style="overflow-x:auto"><table class="data-table prop-mort-table">
        <thead><tr><th>קטגוריה</th><th class="prop-mort-amt">12 חודשים</th><th class="prop-mort-amt">ממוצע חודשי</th><th class="prop-mort-amt">סך הכל</th><th>אחרון</th><th class="prop-mort-act"></th></tr></thead>
        <tbody>
          ${rows.map(r => {
            const c = getCategoryById(r.catId)
            return `<tr>
              <td>${catIconHTML(c)} ${escHtml(c.name)} <span class="prop-type-sub">${r.count} חיובים</span></td>
              <td class="prop-mort-amt">${formatCurrency(r.year)}</td>
              <td class="prop-mort-amt">${formatCurrency(r.year / 12)}</td>
              <td class="prop-mort-amt">${formatCurrency(r.total)}</td>
              <td>${r.last ? formatDate(r.last) : '—'}</td>
              <td class="prop-mort-act"><button class="prop-mort-del" onclick="propRemoveExtraCat('${r.catId}')" title="הסר מהרשימה" aria-label="הסר מהרשימה">✕</button></td>
            </tr>`
          }).join('')}
          ${rows.length > 1 ? `<tr class="prop-totals-row">
            <td>סך הכל</td>
            <td class="prop-mort-amt">${formatCurrency(sumYear)}</td>
            <td class="prop-mort-amt">${formatCurrency(sumYear / 12)}</td>
            <td class="prop-mort-amt">${formatCurrency(sumTotal)}</td>
            <td></td><td></td>
          </tr>` : ''}
        </tbody>
      </table></div>`
  return `
    <div class="card">
      <div class="card-title" style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;flex-wrap:wrap">
        ${_propFoldTitle(_propExtraOpen, 'הוצאות נוספות לדירה' + (rows.length && !_propExtraOpen ? ` <span class="prop-type-sub">· 12 חודשים ${formatCurrency(sumYear)}</span>` : ''), 'propToggleExtraCard()')}
        ${!_propExtraOpen ? '' : `<select class="form-input" style="width:auto;font-size:.85rem;padding:.35rem .6rem" onchange="propAddExtraCat(this.value)">${addOpts}</select>`}
      </div>
      ${!_propExtraOpen ? '' : `${body}
      <div style="font-size:.75rem;color:var(--text-muted);margin-top:.6rem">
        מחושב מכל העסקאות בקטגוריות שנבחרו. לא כולל את המשכנתא ואת תשלומי הרכישה.
      </div>`}
    </div>`
}

function propAddExtraCat(catId) {
  if (!catId) return
  const p = getProperty()
  const list = p.extraCategoryIds || []
  if (!list.includes(catId)) list.push(catId)
  p.extraCategoryIds = list
  saveProperty(p)
  renderProperty()
}

function propRemoveExtraCat(catId) {
  const p = getProperty()
  p.extraCategoryIds = (p.extraCategoryIds || []).filter(id => id !== catId)
  saveProperty(p)
  renderProperty()
}

// ===== EVENT HANDLERS =====
function onPropertyMetaChange(field, value) {
  const p = getProperty()
  if (field === 'basePrice' || field === 'mortgageRate') p[field] = parseFloat(value) || 0
  else p[field] = value
  saveProperty(p)
  // Free-text fields fire on every keystroke and feed no number on screen.
  // A full re-render replaced the focused input — the page jumped to the
  // top and the caret was lost after each letter.
  if (field === 'name' || field === 'address' || field === 'notes') return
  renderProperty()
}

function onPropertyRowChange(id, field, value) {
  const list = getPropertyPayments()
  const row = list.find(x => x.id === id)
  if (!row) return
  if (['amount', 'paidAmount', 'equity', 'mortgage'].includes(field)) {
    row[field] = parseFloat(value) || 0
    // Auto-fill mortgage = paid - equity when user enters paid + equity but
    // mortgage is empty/zero. Same logic in reverse for equity.
    if (field === 'paidAmount' || field === 'equity') {
      const paid = Number(row.paidAmount) || 0
      const eq = Number(row.equity) || 0
      if (paid > 0 && eq > 0 && (Number(row.mortgage) || 0) === 0) {
        row.mortgage = Math.max(0, paid - eq)
      }
    }
    if (field === 'paidAmount' || field === 'mortgage') {
      const paid = Number(row.paidAmount) || 0
      const mo = Number(row.mortgage) || 0
      if (paid > 0 && mo > 0 && (Number(row.equity) || 0) === 0) {
        row.equity = Math.max(0, paid - mo)
      }
    }
  } else if (field === 'paymentNumber') {
    row[field] = value === '' ? null : (parseInt(value, 10) || null)
  } else {
    row[field] = value
  }
  savePropertyPayments(list)
  renderProperty()
}

function addPropertyPayment() {
  const list = getPropertyPayments()
  // Default new row to next payment number if any prior payments exist.
  const maxNum = list.filter(x => x.type === 'payment' && x.paymentNumber)
    .reduce((m, x) => Math.max(m, x.paymentNumber), 0)
  const row = _propEmptyPayment()
  row.paymentNumber = maxNum + 1
  list.push(row)
  savePropertyPayments(list)
  renderProperty()
  if (typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI) M_editPayment(row.id)
  else openPropDrawer(row.id)
}

async function deletePropertyPayment(id) {
  if (!await confirmDialog('למחוק את התשלום?', { danger: true, confirmText: 'מחק' })) return
  const undo = undoable(['finPropertyPayments'], () => savePropertyPayments(getPropertyPayments().filter(x => x.id !== id)))
  renderProperty()
  toast('התשלום נמחק', { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// ===== MORTGAGE PAID DRILL-DOWN =====
function openMortgagePaidModal() {
  _renderMortgagePaidModal()
  document.getElementById('mortgagePaidModal').classList.add('open')
}
function closeMortgagePaidModal() {
  document.getElementById('mortgagePaidModal').classList.remove('open')
}

function _renderMortgagePaidModal() {
  const p = getProperty()
  const mort = _mortgagePaid(p.mortgageCategoryId)
  const detailRows = mort.list.length === 0
    ? `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:1.25rem">אין תשלומים</td></tr>`
    : mort.list.map(x => {
        const srcBadge = x.source === 'manual'
          ? '<span class="prop-status prop-st-tba">ידני</span>'
          : '<span class="prop-status prop-st-paid">מהעסקאות</span>'
        const delBtn = x.source === 'manual'
          ? `<button class="prop-mort-del" onclick="deleteManualMortgage('${x.id}')" title="מחק" aria-label="מחק">${uiIcon('trash', 13)}</button>`
          : ''
        return `<tr>
          <td>${formatDate(x.date)}</td>
          <td>${srcBadge}</td>
          <td>${escHtml(x.vendor || x.notes || '')}</td>
          <td class="prop-mort-amt">${formatCurrency(x.amount)}</td>
          <td class="prop-mort-act">${delBtn}</td>
        </tr>`
      }).join('')

  const today = _iso(new Date())
  document.getElementById('mortgagePaidBody').innerHTML = `
    <div class="prop-summary-grid" style="margin-bottom:1rem">
      <div class="prop-summary-card">
        <div class="prop-summary-label">סך כולל</div>
        <div class="prop-summary-val expense-color">${formatCurrency(mort.total)}</div>
        <div class="prop-summary-sub">${countOf(mort.count, 'תשלום אחד', 'תשלומים')}</div>
      </div>
      <div class="prop-summary-card">
        <div class="prop-summary-label">החזר חודשי</div>
        <div class="prop-summary-val">${formatCurrency(mort.monthly)}</div>
        <div class="prop-summary-sub">${mort.monthlyNote}</div>
      </div>
    </div>

    <div class="card" style="background:rgba(34,197,94,.06);border-color:rgba(34,197,94,.25);margin-bottom:1rem">
      <div class="card-title" style="font-size:1rem">+ הוסף תשלום ידני</div>
      <div style="font-size:.8rem;color:var(--text-muted);margin-bottom:.6rem">שימושי לתשלומים שנעשו לפני שהתחלת לעקוב באפליקציה.</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:.6rem;align-items:end">
        <label class="form-row"><span class="form-label">תאריך</span>
          <input id="manualMortDate" type="text" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${_isoToDmy(today)}" oninput="_onDateMaskInput(this)" class="form-input"></label>
        <label class="form-row"><span class="form-label">סכום</span>
          <input id="manualMortAmount" type="number" min="0" step="100" placeholder="0" class="form-input"></label>
        <label class="form-row" style="grid-column: span 2"><span class="form-label">הערה</span>
          <input id="manualMortNotes" type="text" placeholder="לדוגמה: החזר ינואר 2024" class="form-input"></label>
        <button class="btn-primary" onclick="addManualMortgage()" style="height:2.4rem">הוסף</button>
      </div>
    </div>

    <h4 style="margin:0 0 .5rem">פירוט תשלומים</h4>
    <table class="data-table prop-mort-table">
      <thead><tr><th>תאריך</th><th>מקור</th><th>פירוט</th><th class="prop-mort-amt">סכום</th><th class="prop-mort-act"></th></tr></thead>
      <tbody>${detailRows}</tbody>
    </table>`
}

function addManualMortgage() {
  const dateInput = document.getElementById('manualMortDate')
  const amtInput  = document.getElementById('manualMortAmount')
  const notesInput= document.getElementById('manualMortNotes')
  const date = _dmyToIso(dateInput.value)
  const amount = parseFloat(amtInput.value) || 0
  if (!date || amount <= 0) { toast('נדרשים תאריך וסכום', { type: 'error' }); return }
  const list = getPropertyManualMortgage()
  list.push({ id: genId(), date, amount, notes: notesInput.value || '' })
  savePropertyManualMortgage(list)
  _renderMortgagePaidModal()
  renderProperty()
}

async function deleteManualMortgage(id) {
  if (!await confirmDialog('למחוק את התשלום?', { danger: true, confirmText: 'מחק' })) return
  const list = getPropertyManualMortgage().filter(x => x.id !== id)
  savePropertyManualMortgage(list)
  _renderMortgagePaidModal()
  renderProperty()
}

// ===== EXCEL IMPORT =====
// The user's own column names, in the order they are tried: "סכום ששולם" is what
// was paid, not the amount, so the narrower name comes first.
const _PROP_XLSX_COLUMNS = [
  ['dueDate',       /מועד|due.?date/i],
  ['paidDate',      /תאריך.*(תשלום|שולם|ביצוע)|paid.?date/i],
  ['dueDate',       /^תאריך$/],
  ['track',         /מסלול|^track$/i],
  ['type',          /תשלום.*פעולה|פעולה.*תשלום|^סוג|^type$/i],
  ['paymentNumber', /מס.*תשלום|payment.?(no|num)/i],
  ['equity',        /הון.*עצמי|^equity$/i],
  ['mortgage',      /משכנתא|^mortgage$/i],
  ['paidAmount',    /שולם|paid.?amount/i],
  ['amount',        /סכום|^amount$/i],
  ['notes',         /הער|^notes?$/i],
]

async function importPropertyXlsx(file) {
  if (!file) return
  document.getElementById('propXlsxInput').value = ''
  try {
    const mapped = _propRowsFromSheets(await extractSheetsFromFile(file))
    if (!mapped.length) { toast('לא נמצאו תשלומים בקובץ. צריך שורת כותרות עם "מועד" ו"סכום"', { type: 'error' }); return }
    const before = getPropertyPayments()
    const found = countOf(mapped.length, 'תשלום אחד', 'תשלומים')
    if (before.length && !await confirmDialog(`לייבא ${found}? הם יחליפו את ${countOf(before.length, 'התשלום הקיים', 'התשלומים הקיימים')}.`, { danger: true, confirmText: 'ייבא' })) return
    // A row that was already here keeps its id: documents are linked to it.
    const rest = before.slice()
    for (const row of mapped) {
      const i = rest.findIndex(o => o.type === row.type && (row.paymentNumber
        ? o.paymentNumber === row.paymentNumber : o.dueDate === row.dueDate && o.amount === row.amount))
      if (i >= 0) row.id = rest.splice(i, 1)[0].id
    }
    const undo = undoable(['finPropertyPayments'], () => savePropertyPayments(mapped))
    renderProperty()
    toast(`${mapped.length === 1 ? 'יובא' : 'יובאו'} ${found}`, { type: 'success', action: { label: 'בטל', onClick: undo } })
  } catch (err) {
    toast('לא ניתן לקרוא את הקובץ: ' + err.message, { type: 'error' })
  }
}

// Payments from the first sheet that has a header row with an amount column.
function _propRowsFromSheets(sheets) {
  for (const { rows } of sheets) {
    for (let h = 0; h < Math.min(rows.length, 15); h++) {
      const fields = rows[h].map(c => _PROP_XLSX_COLUMNS.find(([, re]) => re.test(String(c ?? '').trim()))?.[0])
      if (new Set(fields.filter(Boolean)).size < 2 || !fields.some(f => f === 'amount' || f === 'paidAmount')) continue
      return rows.slice(h + 1).map(cells => {
        const row = _propEmptyPayment()
        fields.forEach((field, i) => {
          const v = cells[i]
          if (!field || v == null || v === '') return
          if (field === 'dueDate' || field === 'paidDate') row[field] = parseDateValue(v) || ''
          else if (field === 'type') row.type = _propTypeFromHebrew(v)
          else if (field === 'track') row.track = _propTrackFromHebrew(v)
          else if (field === 'notes') row.notes = String(v).trim()
          else if (field === 'paymentNumber') row.paymentNumber = parseInt(String(v).replace(/\D/g, ''), 10) || null
          else row[field] = Math.abs(parseAmountValue(v) || 0)
        })
        return row
      // Blank rows, and a total at the bottom: money without a date or a number.
      }).filter(r => (r.amount || r.paidAmount || r.equity || r.mortgage) && (r.dueDate || r.paidDate || r.paymentNumber || r.type !== 'payment'))
    }
  }
  return []
}

function _propTypeFromHebrew(v) {
  const s = String(v || '').trim()
  if (/חתימה/.test(s)) return 'signing'
  if (/מס\s*רכישה/.test(s)) return 'tax'
  if (/תשלום/.test(s)) return 'payment'
  if (!s) return 'other'
  return 'other'
}

function _propTrackFromHebrew(v) {
  const s = String(v || '').trim()
  if (/פריים/.test(s)) return 'prime'
  if (/קבוע/.test(s)) return 'fixed'
  if (/משתנה/.test(s)) return 'variable'
  if (/מעורב|משולב/.test(s)) return 'mixed'
  return ''
}
