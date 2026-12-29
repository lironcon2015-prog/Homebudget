// ===== MOBILE DASHBOARD =====
// The phone's bar over the same three cards as on the computer (dashHTML).
function M_renderDashboard() {
  const last = lastImportInfo(getTransactions())
  document.getElementById('screen-dashboard').innerHTML = `
    ${M_topbar(SCREEN_NAMES.dashboard, `
      <button class="m-iconbtn" onclick="UK_togglePrivacy()" aria-label="הסתרת סכומים">${uiIcon('eyeoff', 17)}</button>
      <button class="m-iconbtn" onclick="navigate('settings')" aria-label="הגדרות">${uiIcon('gear', 17)}</button>
    `)}
    <div id="dashBody" class="stack-inner">${dashHTML()}</div>
    ${last ? `<p class="gap-note">${last.text}</p>` : ''}`
  M_repaintSync()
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
