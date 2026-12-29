// ===== INBOX =====
// Transactions without a category, one at a time. Globals prefixed INS_.
function INS_uncategorized() {
  const detail = ccDetailByBill()
  return getTransactions().filter(t => needsCategory(t, detail))
}

// ===== QUICK CATEGORISING =====
let _insInboxQueue = []
let _insInboxSheet = null

function INS_openInbox(ids = INS_uncategorized().map(t => t.id)) {
  _insInboxQueue = [...ids]
  if (!_insInboxQueue.length) { toast('כל העסקאות מסווגות', { type: 'success' }); return }
  _insInboxSheet = UK_sheet({
    title: 'סיווג מהיר',
    content: '<div id="insInboxBody"></div>',
    onClose: () => { _insInboxSheet = null; refreshScreen() },
  })
  _insInboxStep()
}

function _insInboxStep() {
  const body = document.getElementById('insInboxBody')
  if (!body) return
  let id = null
  while (_insInboxQueue.length) {
    const c = _insInboxQueue[0]
    const t = getTransactions().find(x => x.id === c)
    if (t && !t.categoryId) { id = c; break }
    _insInboxQueue.shift()
  }
  if (!id) { body.innerHTML = '<div class="ins-inbox-done">לכל העסקאות יש קטגוריה.</div>'; return }
  const t = getTransactions().find(x => x.id === id)
  const vn = resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '—'
  const cats = getCategoriesSorted()
  const grp = (arr, title) => arr.length
    ? `<div class="cat-pick-section">${title}</div>` + arr.map(c => `<button class="cat-pick-btn" style="--cc:${c.color}" onclick="INS_inboxPick('${id}','${c.id}')">${catIconHTML(c)} <span>${escHtml(c.name)}</span></button>`).join('')
    : ''
  body.innerHTML = `
    <div class="ins-inbox-head">
      ${UK_vendorAvatar(t, { size: 42 })}
      <div class="ins-inbox-headtxt">
        <div class="ins-inbox-vendor">${escHtml(vn)}</div>
        <div class="ins-inbox-meta">${formatDate(t.date)} · ${formatCurrency(t.amount)}</div>
      </div>
      <span class="ins-inbox-count">${countOf(_insInboxQueue.length, 'האחרונה', 'נשארו')}</span>
    </div>
    <input class="cat-pick-search" placeholder="חיפוש קטגוריה…" aria-label="חיפוש קטגוריה" oninput="_filterCatPick(this.value)">
    <div class="cat-pick-grid" id="catPickGrid">
      ${grp(cats.filter(c => c.type === 'expense'), 'הוצאות')}
      ${grp(cats.filter(c => c.type === 'income'), 'הכנסות')}
      <button class="cat-pick-btn cat-pick-none" onclick="INS_inboxSkip()">לעסקה הבאה ←</button>
    </div>`
}

function INS_inboxPick(id, catId) {
  const txs = getTransactions()
  const t = txs.find(x => x.id === id)
  if (!t) return
  t.categoryId = catId
  t.categorySource = 'manual'
  DB.set('finTransactions', txs)
  UK_haptic('tap')
  _insInboxQueue.shift()
  _insInboxStep()
}

function INS_inboxSkip() { _insInboxQueue.shift(); _insInboxStep() }
