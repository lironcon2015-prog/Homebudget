// ===== MOBILE PROPERTY / MORTGAGE (Dark Glass) =====
// Replaces the 11-column editable payments table with compact read cards (no
// horizontal scrolling); tapping a card opens an edit bottom-sheet. Everything
// else (summary, mortgage card, setup form) reuses the desktop helpers, styled
// natively via mobile.css. renderProperty() delegates here via IS_MOBILE_UI.
let M_propPaySheet = null

function M_renderProperty() {
  const host = document.getElementById('screen-property')
  if (!host) return
  const t = _propertyTotals()
  const p = t.p
  const cats = (typeof getCategoriesSorted === 'function' ? getCategoriesSorted() : []).filter(c => c.type === 'expense')
  const mort = _mortgagePaid(p.mortgageCategoryId)

  // Same order as desktop: hero numbers, payments, mortgage, then the set-once
  // property form (it folds itself — no M_accordion wrapper), then documents.
  host.innerHTML = `
    ${M_topbar(SCREEN_NAMES.property)}
    ${_propIsEmpty(t) ? _propEmptyCard() : _propSummaryCards(t)}
    ${_propIsEmpty(t) ? '' : M_sectionHead('תשלומים', `<button class="m-iconbtn" onclick="addPropertyPayment()" aria-label="הוספת תשלום">+</button>`)}
    <div id="mPropPays">${
      _propIsEmpty(t) ? '' : t.pays.length === 0
        ? '<p class="m-empty-line">עוד אין תשלומים</p>'
        : t.pays.slice().sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')).map(M_propPayCard).join('')
    }</div>
    ${_propIsEmpty(t) && !mort.count ? '' : _propMortgageCard(t, mort, p)}
    ${_propExtraCostsCard(p, cats)}
    ${_propSetupCard(p, cats)}
    ${_propDocsCard()}
  `
  if (typeof M_repaintSync === 'function') M_repaintSync()
}

function M_fmtK(n) {
  n = Number(n) || 0
  if (n >= 1000) { const k = n / 1000; return (k % 1 === 0 ? k : k.toFixed(1)) + 'K' }
  return String(n)
}

function M_propPayCard(row) {
  const st = _propertyStatus(row)
  const eq = Number(row.equity) || 0
  const mo = Number(row.mortgage) || 0
  const paid = Number(row.paidAmount) || 0
  const sum = eq + mo
  const mismatch = paid > 0 && Math.abs(sum - paid) > 1
  const strip = mismatch ? 'm-pp-warn' : { paid: 'm-pp-paid', upcoming: 'm-pp-up', overdue: 'm-pp-late' }[st.key] || 'm-pp-fut'

  let when = `מתוכנן <b>${formatDate(row.dueDate) || '—'}</b>`
  let when2 = ''
  if (row.paidDate) when2 = `שולם <b>${formatDate(row.paidDate)}</b>${paid ? ` (${formatCurrency(paid)})` : ''}`
  else if (st.key === 'upcoming' && row.dueDate) {
    const days = Math.round((new Date(row.dueDate) - new Date(_iso(new Date()))) / 86400000)
    when2 = days === 0 ? 'היום' : `בעוד ${countOf(days, 'יום אחד', 'ימים')}`
  } else if (st.key === 'overdue') when2 = '<span class="neg">טרם שולם</span>'

  const bar = sum > 0
    ? `<div class="m-pp-bar"><i class="m-pp-beq" style="width:${(eq / sum * 100).toFixed(1)}%"></i><i class="m-pp-bmo" style="width:${(mo / sum * 100).toFixed(1)}%"></i></div>`
    : ''
  const docCount = propDocCountForPayment(row.id)
  const chips = [
    eq > 0 ? `<span class="m-pp-chip" style="color:var(--income)">הון <span class="cur">${M_fmtK(eq)}</span></span>` : '',
    mo > 0 ? `<span class="m-pp-chip" style="color:var(--accent)">משכ׳ <span class="cur">${M_fmtK(mo)}</span></span>` : '',
    row.track ? `<span class="m-pp-chip">${PROPERTY_TRACKS[row.track]?.label || ''}</span>` : '',
    docCount > 0 ? `<button type="button" class="m-pp-chip" aria-label="${countOf(docCount, 'מסמך אחד', 'מסמכים')}" onclick="event.stopPropagation();propDocShowForPayment('${row.id}')">${uiIcon('paperclip', 12)}${docCount}</button>` : '',
    row.notes ? `<span class="m-pp-chip">${uiIcon('message', 12)}</span>` : '',
    mismatch ? `<span class="m-pp-chip neg">${uiIcon('alert', 11)} הון+משכ׳ ≠ שולם</span>` : '',
  ].filter(Boolean).join('')

  return `<div class="m-prop-pay ${strip}" onclick="M_editPayment('${row.id}')">
    <div class="m-prop-pay-top">
      <span class="prop-status ${st.cls}">${st.label}</span>
      <button type="button" class="row-open m-prop-pay-type" data-key="pay-${row.id}">${_propTypeText(row)}</button>
      <span class="m-prop-pay-amt">${formatCurrency(row.amount)}</span>
    </div>
    <div class="m-prop-pay-meta m-pp-dates"><span>${when}</span><span>${when2}</span></div>
    ${bar}
    ${chips ? `<div class="m-pp-chips">${chips}</div>` : ''}
  </div>`
}

function M_editPayment(id) {
  if (typeof UK_sheet !== 'function') return
  const row = getPropertyPayments().find(x => x.id === id)
  if (!row) return
  const typeOpts = Object.entries(PROPERTY_TYPES).map(([k, v]) => `<option value="${k}" ${row.type === k ? 'selected' : ''}>${v.label}</option>`).join('')
  const trackOpts = Object.entries(PROPERTY_TRACKS).map(([k, v]) => `<option value="${k}" ${row.track === k ? 'selected' : ''}>${v.label}</option>`).join('')
  const field = (label, control) => `<label class="m-field"><span class="m-filter-label">${label}</span>${control}</label>`
  const dateInput = (key, label) => field(label, `<input class="m-filter-select" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" value="${_isoToDmy(row[key] || '')}" oninput="_onDateMaskInput(this)" onchange="onPropertyRowChange('${id}','${key}',_dmyToIso(this.value))">`)
  const moneyInput = (key, label) => field(label, _propMoneyInput(row[key], `onPropertyRowChange('${id}','${key}',n)`, `data-field="${key}"`, 'm-filter-select'))
  const select = (key, label, options) => field(label, `<select class="m-filter-select" onchange="onPropertyRowChange('${id}','${key}',this.value)">${options}</select>`)

  const docs = getPropertyDocs().filter(d => d.linkedPaymentId === id)
  const docRows = docs.map(d => `<button type="button" class="m-pp-docrow" onclick="propDocView('${d.id}')">${_pdCatIcon(_pdCat(d.docType), 14)} ${escHtml(_pdDisplayName(d))}${d.driveFileId ? ` <span style="opacity:.6">${uiIcon('cloudcheck', 12, 'currentColor', 'שמור גם ב-Drive')}</span>` : ''}</button>`).join('')

  const html = `
  <div class="m-pp-tabs">
    <button type="button" class="m-pp-tab on" id="mPPTabD" onclick="M_ppTab('details')">פרטים</button>
    <button type="button" class="m-pp-tab" id="mPPTabF" onclick="M_ppTab('docs')">מסמכים${docs.length ? ` (${docs.length})` : ''}</button>
  </div>
  <div class="m-filter-form" id="mPPDetails">
    ${dateInput('dueDate', 'מועד מתוכנן')}
    ${dateInput('paidDate', 'תאריך תשלום בפועל')}
    ${select('type', 'סוג', typeOpts)}
    ${field('מספר תשלום', `<input class="m-filter-select" inputmode="numeric" value="${row.paymentNumber || ''}" onchange="onPropertyRowChange('${id}','paymentNumber',this.value)">`)}
    <div class="m-amt-2col">${moneyInput('amount', 'סכום')}${moneyInput('paidAmount', 'שולם בפועל')}</div>
    <div class="m-amt-2col">${moneyInput('equity', 'הון עצמי')}${moneyInput('mortgage', 'משכנתא')}</div>
    ${select('track', 'מסלול', trackOpts)}
    ${field('הערות', `<input class="m-filter-select" value="${escAttr(row.notes || '')}" onchange="onPropertyRowChange('${id}','notes',this.value)">`)}
    <button type="button" class="btn-danger" style="width:100%;margin-top:1.1rem" onclick="M_delPayment('${id}')">מחיקת התשלום</button>
  </div>
  <div id="mPPDocs" style="display:none">
    ${docRows || '<p class="m-empty-line">אין מסמכים מקושרים לתשלום הזה</p>'}
    <button type="button" class="btn-ghost" style="width:100%;margin-top:.8rem" onclick="M_closePaySheet();propDocBrowse('${id}')">צירוף מסמך או צילום שובר</button>
  </div>`
  M_propPaySheet = UK_sheet({ title: _propTypeLabel(row), content: html,
    onClose: () => { M_propPaySheet = null; _propDropBlank(id); renderProperty() } })
}

function M_ppTab(which) {
  const d = which === 'details'
  document.getElementById('mPPDetails').style.display = d ? '' : 'none'
  document.getElementById('mPPDocs').style.display = d ? 'none' : ''
  document.getElementById('mPPTabD').classList.toggle('on', d)
  document.getElementById('mPPTabF').classList.toggle('on', !d)
}

function M_closePaySheet() { if (M_propPaySheet) M_propPaySheet.close() }

function M_delPayment(id) {
  M_closePaySheet()
  deletePropertyPayment(id)
}
