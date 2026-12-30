// ===== MENU =====
// [panel, name, what fills it], by subject. The open panel is part of the address
// (#settings/backup): "back" and a reload stay where they were, and any screen
// can link straight to a panel. A phone starts from the list; on a computer the
// list stands beside the panel that was open last.
const SETTINGS_MENU = [
  ['כסף', [
    ['accounts', 'חשבונות', renderAccountList],
    ['reconcile', 'התאמה ליתרה בבנק', renderReconcile],
  ]],
  ['סיווג', [
    ['categories', 'קטגוריות', renderCategoryList],
    ['rules', 'כללי סיווג', renderRulesList],
    ['aliases', 'איחוד ספקים', renderAliasList],
  ]],
  ['ייבוא', [
    ['data', 'קבצים שיובאו', renderImportBatches],
    ['templates', 'מבני קבצים', renderTemplatesList],
    ['api', 'Gemini', renderGeminiSettings],
  ]],
  ['האפליקציה', [
    ['backup', 'גיבוי וייצוא', renderBackupSettings],
    ['appearance', 'מראה', () => UK_syncAppearanceUI()],
    ['feedback', 'באגים ורעיונות', () => { renderFeedbackList(); loadGithubConfig() }],
    ['about', 'גרסה ועדכון', () => { document.getElementById('appVersion').textContent = `הגרסה המותקנת: ${APP_VERSION}` }],
  ]],
]
let _settingsTab = 'accounts'

function openSettingsTab(name) { navigate('settings/' + name) }

function renderSettings() {
  const tabs = SETTINGS_MENU.flatMap(([, items]) => items)
  const open = tabs.find(t => t[0] === _currentPlace) || (IS_MOBILE_UI ? null : tabs.find(t => t[0] === _settingsTab))
  if (open) _settingsTab = open[0]
  _fillList('settingsNav', SETTINGS_MENU.map(([group, items]) => `
    <div class="settings-group">
      <div class="settings-group-name">${group}</div>
      ${items.map(([id, name]) => `<a class="settings-link" data-key="${id}" href="#settings/${id}" onclick="openSettingsTab('${id}')" ${open && open[0] === id ? 'aria-current="page"' : ''}>${name}<span class="set-row-go" aria-hidden="true">‹</span></a>`).join('')}
    </div>`).join(''))
  document.getElementById('settingsBody').classList.toggle('is-open', !!open)
  document.querySelectorAll('.settings-panel').forEach(p => { p.hidden = !open || p.id !== 'tab-' + open[0] })
  if (open) open[2]()
}

// ===== SHARED PIECES =====
// One line of a list: a name, what is known about it, and at the end a figure.
// With `open` the whole line is a button; otherwise `action` holds its button.
function _setRow({ key = '', name, sub = '', end = '', open = '', action = '' }) {
  const text = `<span class="set-row-text"><span class="set-row-name">${name}</span>${sub ? `<span class="set-row-sub">${sub}</span>` : ''}</span>${end ? `<span class="set-row-end">${end}</span>` : ''}`
  return open
    ? `<button type="button" class="set-row" data-key="${key}" onclick="${open}">${text}<span class="set-row-go" aria-hidden="true">‹</span></button>`
    : `<div class="set-row">${text}${action}</div>`
}

function _fillList(id, html, empty = '') {
  const el = document.getElementById(id)
  if (el) keepFocus(el, () => { el.innerHTML = html || `<p class="empty-line">${empty}</p>` })
}

function _settingsMsg(id, text, ok = true) {
  const el = document.getElementById(id)
  if (!el) return
  el.textContent = text
  el.classList.toggle('is-error', !ok)
}

// ===== ACCOUNTS =====
function renderAccountList() {
  _fillList('accList', getAccounts().map(a => _setRow({
    key: a.id,
    name: escHtml(a.name),
    sub: [ACCOUNT_TYPE_NAMES[a.type], escHtml(a.institution || ''), a.type === 'credit_card' ? `חיוב ב-${a.billingDay || 10} בחודש` : ''].filter(Boolean).join(' · '),
    end: PL_ACCOUNT_TYPES.has(a.type) ? formatCurrency(getAccountBalance(a.id)) : '',
    open: `openAccountForm('${a.id}')`,
  })).join(''), 'עוד אין חשבונות.')
  const none = getNoStatementCards()
  document.getElementById('noStatementCard').hidden = !none.length
  _fillList('noStatementList', none.map((r, i) => _setRow({
    name: escHtml(r.vendor), sub: r.shared ? 'חוץ מתשלום שהסכום שלו קרוב לדוח שיובא' : 'כל תשלום שכתוב כך בבנק',
    action: `<button type="button" class="btn-ghost btn-sm" aria-label="הסרה: ${escAttr(r.vendor)}" onclick="removeNoStatementCard(${i})">הסרה</button>`,
  })).join(''))
}

function removeNoStatementCard(i) {
  const undo = undoable(['finNoStatementCards'], () => {
    DB.set('finNoStatementCards', getNoStatementCards().filter((_, n) => n !== i))
    invalidateAllCaches()
  })
  renderSettings()
  toast('התשלומים האלה יחכו שוב לשיוך לכרטיס', { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// The type is asked only once: changing it later would move years of
// transactions into or out of the totals.
async function openAccountForm(id) {
  const acc = getAccounts().find(a => a.id === id) || { type: 'checking' }
  const isType = (...types) => v => types.includes(v.type || acc.type)
  const v = await formDialog({
    title: id ? 'עריכת חשבון' : 'חשבון חדש',
    fields: [
      { key: 'name', label: 'שם החשבון', value: acc.name, placeholder: 'למשל: עו"ש משותף' },
      ...(id ? [] : [{ key: 'type', label: 'סוג', type: 'select', value: acc.type, options: Object.entries(ACCOUNT_TYPE_NAMES) }]),
      { key: 'institution', label: 'בנק או חברה', value: acc.institution, placeholder: 'לא חובה' },
      { key: 'openingBalance', label: 'יתרת פתיחה', type: 'number', money: true, value: acc.openingBalance || 0, show: isType('checking', 'cash'),
        hint: 'כמה היה בחשבון לפני העסקה הראשונה שיובאה.' },
      { key: 'billingDay', label: 'יום החיוב בחודש', type: 'number', value: acc.billingDay || 10, show: isType('credit_card'),
        hint: 'עסקאות מהיום הזה והלאה נספרות בחודש הבא.' },
      { key: 'identifiers', label: 'מספרים שמזהים את החשבון בדוחות', type: 'lines', value: acc.identifiers, show: v => !isType('cash')(v),
        hint: '4 הספרות האחרונות של הכרטיס או מספר חשבון הבנק, אחד בכל שורה. נשמרים לבד בייבוא הראשון.' },
      { key: 'patterns', label: 'איך התשלומים לחשבון הזה כתובים בדף הבנק', type: 'lines', value: acc.paymentVendorPatterns, show: isType(...PATTERN_MATCHABLE_TYPES),
        hint: 'טקסט אחד בכל שורה, למשל "ויזה כאל". תשלום מהבנק שהטקסט מופיע בו מקושר לחשבון הזה.' },
    ],
    remove: id ? 'מחיקת החשבון' : '',
    check: x => !x.name ? 'צריך שם לחשבון'
      : isType('credit_card')(x) && !(Number.isInteger(x.billingDay) && x.billingDay >= 1 && x.billingDay <= 31) ? 'יום החיוב הוא מספר בין 1 ל-31' : '',
  })
  if (!v) return
  if (v.remove) { deleteAccount(id); return }

  const type = v.type || acc.type
  const saved = {
    ...acc, type, name: v.name, institution: v.institution, openingBalance: v.openingBalance || 0,
    identifiers: [...new Set(v.identifiers.map(normalizeAccountIdentifier).filter(Boolean))],
    ...(type === 'credit_card' ? { billingDay: v.billingDay } : {}),
    ...(PATTERN_MATCHABLE_TYPES.has(type) ? { paymentVendorPatterns: v.patterns } : {}),
  }
  let linked = 0
  const undo = undoable(['finAccounts', 'finTransactions'], () => {
    DB.set('finAccounts', id ? getAccounts().map(a => a.id === id ? saved : a)
      : [...getAccounts(), { ...saved, id: genId(), currency: 'ILS', createdAt: Date.now() }])
    invalidateAllCaches()
    linked = autoLinkTransfersByPattern()
  })
  renderSettings()
  toast(_joinHebrew([`החשבון "${v.name}" נשמר`, ...(linked ? [countOf(linked, 'תשלום אחד קושר', 'תשלומים קושרו')] : [])]),
    { type: 'success', action: { label: 'בטל', onClick: undo } })
}

function runAutoLinkTransfers() {
  let linked = 0
  const undo = undoable(['finTransactions'], () => { linked = autoLinkTransfersByPattern() })
  if (!linked) { toast('כל התשלומים כבר מקושרים', { type: 'info' }); return }
  renderSettings()
  toast(countOf(linked, 'תשלום אחד קושר', 'תשלומים קושרו'), { type: 'success', action: { label: 'בטל', onClick: undo } })
}

async function deleteAccount(id) {
  const name = getAccounts().find(a => a.id === id)?.name || ''
  const owned = getTransactions().filter(t => t.accountId === id).length
  const msg = owned
    ? `למחוק את החשבון "${name}" ואת ${countOf(owned, 'העסקה האחת', 'העסקאות')} שלו?`
    : `למחוק את החשבון "${name}"?`
  if (!await confirmDialog(msg, { danger: true, confirmText: 'מחיקה' })) return
  const undo = undoable(['finTransactions', 'finAccounts', 'finImportTemplates', 'finSourceDocs', 'finReconciliation', 'finCategoryRules'], () => {
    // Drop tx on the deleted account, and scrub stale cross-account links.
    const remainingTx = getTransactions().filter(t => t.accountId !== id)
    remainingTx.forEach(t => {
      if (t.transferAccountId === id)     delete t.transferAccountId
      if (t.ccPaymentForAccountId === id) delete t.ccPaymentForAccountId
    })
    DB.set('finTransactions', remainingTx)
    DB.set('finAccounts', getAccounts().filter(a => a.id !== id))
    // Without these the same file is "already imported" into an account that is
    // gone, and its known layout is tied to nowhere.
    saveTemplates(getTemplates().map(t => t.accountId === id ? { ...t, accountId: null } : t))
    saveSourceDocs(getSourceDocs().filter(d => d.accountId !== id))
    saveCategoryRules(getCategoryRules().map(({ cardId, ...r }) => cardId && cardId !== id ? { ...r, cardId } : r).filter(r => r.categoryId || r.cardId || r.share || r.recurring))
    const { [id]: _gone, ...rest } = getReconciliationData()
    setReconciliationData(rest)
    invalidateAllCaches()
  })
  renderSettings()
  toast(`החשבון "${name}" נמחק`, { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// ===== BALANCE RECONCILIATION =====
// The user types in the end-of-month balance from the bank, we compute the same
// number from the transactions and point at the first month where the two part —
// that is where the bookkeeping bug sits (duplicate row, wrong sign, missed line).
// Every later month only carries it on.
function getReconciliationData() { return DB.getObj('finReconciliation', {}) }
function setReconciliationData(d) { DB.set('finReconciliation', d) }

// Checking and cash only: the balance of a card or a savings account is not
// known in real time, so there is nothing to compare it with.
function renderReconcile() {
  const accs = getAccounts().filter(a => PL_ACCOUNT_TYPES.has(a.type))
  const sel = document.getElementById('reconcileAccount')
  const before = sel.value
  sel.innerHTML = accs.map(a => `<option value="${a.id}">${escHtml(a.name)}</option>`).join('')
  if (accs.some(a => a.id === before)) sel.value = before
  sel.disabled = accs.length < 2
  renderReconcileTable()
}

// Oldest first. `gap` is null until the bank's balance was typed in.
function reconcileRows(accountId, today = _iso(new Date())) {
  const first = getTransactions()
    .filter(t => t.date && [t.accountId, t.transferAccountId, t.ccPaymentForAccountId].includes(accountId))
    .reduce((min, t) => !min || t.date < min ? t.date : min, '')
  if (!first || first > today) return []
  const months = monthsInPeriod({ start: first, end: today })
  const calc = getAccountBalanceSeries(accountId, months.map(m => monthPeriod(m).end))
  const bank = getReconciliationData()[accountId] || {}
  return months.map((month, i) => {
    const typed = bank[month] !== '' && bank[month] != null && isFinite(Number(bank[month])) ? Number(bank[month]) : null
    return { month, calc: calc[i], bank: typed, gap: typed === null ? null : Math.round((typed - calc[i]) * 100) / 100 }
  })
}

function renderReconcileTable() {
  const accountId = document.getElementById('reconcileAccount').value
  const rows = accountId ? reconcileRows(accountId) : []
  if (!rows.length) { _fillList('reconcileTable', '', accountId ? 'אין עסקאות בחשבון הזה.' : 'אין חשבון עו"ש או מזומן.'); return }

  const gap = rows.find(r => r.gap)
  const checked = rows.filter(r => r.gap === 0)
  const summary = gap
    ? `<p class="rec-summary is-gap">הפער מתחיל ב-${formatMonth(gap.month)}: בבנק ${formatCurrency(Math.abs(gap.gap))} ${gap.gap > 0 ? 'יותר' : 'פחות'} מאשר באפליקציה.</p>`
    : checked.length ? `<p class="rec-summary is-ok">✓ היתרות זהות עד ${formatMonth(checked[checked.length - 1].month)}.</p>` : ''
  const row = r => `
    <div class="rec-row ${r === gap ? 'is-gap' : ''}">
      <button type="button" class="card-link" data-key="m${r.month}" onclick="openMonthInTransactions('${accountId}','${r.month}')" aria-label="העסקאות של ${formatMonth(r.month)}">${formatMonth(r.month)}</button>
      <span class="rec-calc">${formatCurrency(r.calc)}</span>
      <input type="text" inputmode="decimal" dir="ltr" data-key="b${r.month}" value="${r.bank ?? ''}" placeholder="היתרה בבנק" autocomplete="off"
             aria-label="היתרה בבנק בסוף ${formatMonth(r.month)}" onchange="saveReconcileEntry('${accountId}','${r.month}',this.value)">
      <span class="rec-gap">${r.gap === null ? '' : r.gap === 0 ? '<span class="rec-ok">✓ זהה</span>' : `${formatCurrency(r.gap, { sign: true })}
        <button type="button" class="btn-ghost btn-sm" data-key="a${r.month}" onclick="performBalanceAdjustment('${accountId}','${r.month}')">התאמה</button>`}</span>
    </div>`
  _fillList('reconcileTable', `${summary}
    <div class="rec-head" aria-hidden="true"><span>חודש</span><span>באפליקציה</span><span>בבנק</span><span>הפרש</span></div>
    ${rows.slice().reverse().map(row).join('')}`)
}

function saveReconcileEntry(accountId, month, raw) {
  const value = parseAmountValue(raw)
  if (raw.trim() && value === null) { toast('צריך סכום במספרים', { type: 'error' }); renderReconcileTable(); return }
  const all = getReconciliationData()
  const { [month]: _before, ...rest } = all[accountId] || {}
  setReconciliationData({ ...all, [accountId]: value === null ? rest : { ...rest, [month]: Math.round(value * 100) / 100 } })
  renderReconcileTable()
}

// Posts one row for the gap, counted neither as income nor as an expense, on the
// last day of the month (or today, while the month is still running). Every
// later month moves by the same sum, which may close other gaps or open new ones.
async function performBalanceAdjustment(accountId, month) {
  const acc = getAccounts().find(a => a.id === accountId)
  const gap = reconcileRows(accountId).find(r => r.month === month)?.gap
  if (!acc || !gap) return
  const when = formatMonth(month), sum = formatCurrencyPlain(Math.abs(gap))
  const msg = `${gap > 0 ? `להוסיף ${sum} ליתרה` : `להפחית ${sum} מהיתרה`} של ${acc.name} בסוף ${when}? היתרה תהיה זהה לבנק. ההתאמה לא נספרת כהכנסה או כהוצאה.`
  if (!await confirmDialog(msg, { confirmText: 'התאמה', title: 'התאמת יתרה' })) return
  const date = [monthPeriod(month).end, _iso(new Date())].sort()[0]
  const undo = undoable(['finTransactions'], () => DB.set('finTransactions', [...getTransactions(), {
    id: genId(),
    accountId,
    date,
    amount: gap,
    vendor: 'התאמת יתרה',
    description: `התאמת היתרה של ${acc.name} לבנק, ${when}`,
    type: 'transfer',            // see txTypeLabel: moves the balance, counted nowhere
    categoryId: '',
    notes: '',
    createdAt: Date.now(),
    balanceAdjustment: true,
  }]))
  renderReconcileTable()
  toast(`היתרה של ${when} הותאמה (${formatCurrencyPlain(gap, { sign: true })})`, { type: 'success', action: { label: 'בטל', onClick: undo } })
}

function openMonthInTransactions(accountId, month) {
  openTransactions({ account: accountId, period: monthPeriod(month) })
}

// ===== CATEGORIES =====
function renderCategoryList() {
  const cats = getCategoriesSorted()
  const mark = (icon, title) => `<span class="cat-savings-badge" title="${title}">${uiIcon(icon, 12, undefined, title)}</span>`
  _fillList('catList', [['הוצאות', 'expense'], ['הכנסות', 'income']].map(([title, type]) => `
    <h3 class="settings-sub">${title}</h3>
    <div class="cat-grid">${cats.filter(c => c.type === type).map(c => `
      <button type="button" class="cat-chip" data-key="${c.id}" onclick="openCatEditModal('${c.id}')">
        <span class="cat-chip-ic">${catIconHTML(c)}</span>
        <span class="cat-chip-name">${escHtml(c.name)}</span>
        ${c.isSavings ? mark('coins', 'הוצאה שהיא חיסכון') : c.isSavingsReduction ? mark('trendingdown', 'הכנסה הונית') : ''}
      </button>`).join('')}</div>`).join(''))
}

// One window for a new category and for an existing one.
let _catEditId = null
function openCatEditModal(id = null) {
  const cat = id ? getCategoryById(id) : { name: '', type: 'expense', color: '#3b82f6', icon: '', system: false }
  if (!cat) return
  _catEditId = id
  document.getElementById('catEditTitle').textContent = id ? 'עריכת קטגוריה' : 'קטגוריה חדשה'
  document.getElementById('catEditDeleteBtn').hidden = !id || cat.system
  const flag = (inputId, rowId, on, title, note) => `
    <label class="settings-check" id="${rowId}"><input type="checkbox" id="${inputId}" ${on ? 'checked' : ''}><span>${title}<small>${note}</small></span></label>`
  document.getElementById('catEditBody').innerHTML = `
    <div class="editm-row2">
      <div class="modal-row"><label class="form-label" for="catEditName">שם</label><input id="catEditName" value="${escAttr(cat.name)}" placeholder="למשל: חופשות"></div>
      <div class="modal-row"><label class="form-label" for="catEditType">סוג</label><select id="catEditType" onchange="_onCatEditTypeChange()" ${cat.system ? 'disabled' : ''}>
        <option value="expense" ${cat.type === 'expense' ? 'selected' : ''}>הוצאה</option><option value="income" ${cat.type === 'income' ? 'selected' : ''}>הכנסה</option></select></div>
    </div>
    <div class="modal-row"><label class="form-label" for="catEditColor">צבע</label><input type="color" id="catEditColor" value="${cat.color || '#64748b'}"></div>
    <div class="modal-row"><div class="form-label">אייקון</div>${iconPickerMarkup('catEditIcon', cat.icon || '')}</div>
    ${flag('catEditIsSavings', 'catEditSavingsRow', cat.isSavings, 'הוצאה שהיא חיסכון', 'נספרת כהוצאה, כי הכסף יצא מהעו"ש, אבל נחשבת חיסכון באחוז החיסכון.')}
    ${flag('catEditIsSavingsReduction', 'catEditCapitalRow', cat.isSavingsReduction, 'הכנסה הונית', 'פדיון חיסכון, דיבידנד או מכירת ניירות ערך. נספרת כהכנסה, אבל לא באחוז החיסכון.')}`
  _onCatEditTypeChange()
  document.getElementById('catEditModal').classList.add('open')
  if (!id) document.getElementById('catEditName').focus()
}

function _onCatEditTypeChange() {
  const type = document.getElementById('catEditType').value
  document.getElementById('catEditSavingsRow').hidden = type !== 'expense'
  document.getElementById('catEditCapitalRow').hidden = type !== 'income'
}

function closeCatEditModal() {
  document.getElementById('catEditModal').classList.remove('open')
  _catEditId = null
}

function saveCatEdit() {
  const cats = getCategories()
  let cat = cats.find(c => c.id === _catEditId)
  const name = document.getElementById('catEditName').value.trim()
  const type = cat?.system ? cat.type : document.getElementById('catEditType').value
  if (!name) { toast('צריך שם לקטגוריה', { type: 'error' }); return }
  if (cats.some(c => c !== cat && c.type === type && c.name === name)) { toast('כבר יש קטגוריה בשם הזה', { type: 'error' }); return }
  if (!cat) cats.push(cat = { id: genId(), type, system: false })
  // Its budgets follow, or they stay in the totals of the other side unseen.
  if (type !== cat.type) saveBudgets(getBudgets().map(b => b.categoryId === cat.id ? { ...b, type } : b))
  Object.assign(cat, {
    name, type,
    icon: document.getElementById('catEditIcon').value.trim() || 'ic:file',
    color: document.getElementById('catEditColor').value,
    isSavings: type === 'expense' && document.getElementById('catEditIsSavings').checked,
    isSavingsReduction: type === 'income' && document.getElementById('catEditIsSavingsReduction').checked,
  })
  DB.set('finCategories', cats)
  invalidateAllCaches()
  closeCatEditModal()
  renderSettings()
}

async function deleteFromCatModal() {
  const cat = getCategoryById(_catEditId)
  if (!cat || cat.system) return
  const usage = _categoryUsage(cat.id)
  const remove = toId => {
    const undo = undoable(CATEGORY_REF_KEYS, () => _deleteCategoryAndScrub(cat.id, toId))
    closeCatEditModal()
    renderSettings()
    toast(`הקטגוריה "${cat.name}" נמחקה`, { type: 'success', action: { label: 'בטל', onClick: undo } })
  }
  if (!usage.length) {
    if (await confirmDialog(`למחוק את הקטגוריה "${cat.name}"?`, { danger: true, confirmText: 'מחיקה' })) remove('')
    return
  }
  const options = getCategoriesSorted().filter(c => c.type === cat.type && c.id !== cat.id)
    .map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('')
  const sheet = UK_sheet({
    title: `מחיקת "${cat.name}"`,
    content: `<p style="margin:0 0 1rem;line-height:1.6">בקטגוריה יש ${_joinHebrew(usage)}.</p>
      <label class="form-label" for="catDeleteMoveTo">להעביר אל</label>
      <select id="catDeleteMoveTo" class="form-input"><option value="">בלי קטגוריה. התקציב והכללים יימחקו</option>${options}</select>`,
    actions: [
      { label: 'ביטול' },
      { label: 'מחיקת הקטגוריה', className: 'btn-danger', onClick: () => remove(sheet.body.querySelector('select').value) },
    ],
  })
}

// ===== DELETING A CATEGORY =====
// Everything that can point at a category. The list serves the deletion and its
// undo — a new place that stores a category id has to be added here, or it is
// left pointing at nothing: a budget row no screen shows, a rule that files
// transactions under a category that does not exist.
const CATEGORY_REF_KEYS = ['finCategories', 'finTransactions', 'finBudgets', 'finCategoryRules', 'finProperty', 'finAnalysisExcludedCats']

// "3 עסקאות, תקציב לחודש אחד ו-2 כללי סיווג"
function _joinHebrew(list) {
  const last = list[list.length - 1]
  return list.length < 2 ? last : `${list.slice(0, -1).join(', ')} ו${/^\d/.test(last) ? '-' : ''}${last}`
}

function _categoryUsage(id) {
  const txs = getTransactions().filter(t => t.categoryId === id).length
  const months = getBudgets().filter(b => b.categoryId === id).length
  const rules = getCategoryRules().filter(r => r.categoryId === id).length
  return [
    txs    && countOf(txs, 'עסקה אחת', 'עסקאות'),
    months && (months === 1 ? 'תקציב לחודש אחד' : `תקציב ל-${months} חודשים`),
    rules  && countOf(rules, 'כלל סיווג אחד', 'כללי סיווג'),
  ].filter(Boolean)
}

// With `toId` the transactions, budgets and rules move to that category. Without
// it the transactions lose their category, and the budgets and rules go too.
function _deleteCategoryAndScrub(id, toId = '') {
  DB.set('finCategories', getCategories().filter(c => c.id !== id))
  _moveCategoryRefs(cid => cid === id, toId)
}

function _moveCategoryRefs(gone, toId = '') {
  const txs = getTransactions()
  let moved = 0
  txs.forEach(t => {
    if (!t.categoryId || !gone(t.categoryId)) return
    t.categoryId = toId
    if (!toId) delete t.categorySource
    moved++
  })
  if (moved) DB.set('finTransactions', txs)
  // Rows of an import that is still under review.
  if (typeof _parsedTx !== 'undefined') _parsedTx.forEach(t => { if (t._categoryId && gone(t._categoryId)) t._categoryId = toId })

  const kept = getBudgets().filter(b => !gone(b.categoryId))
  if (toId) getBudgets().filter(b => gone(b.categoryId)).forEach(b => {
    const there = kept.find(x => x.categoryId === toId && x.monthKey === b.monthKey)
    if (there) {
      if ('regular' in there || 'regular' in b) there.regular = Math.round(((there.regular ?? there.amount) + (b.regular ?? b.amount)) * 100) / 100
      there.amount = Math.round((there.amount + b.amount) * 100) / 100
    }
    else kept.push({ ...b, categoryId: toId })
  })
  saveBudgets(kept)

  const rules = getCategoryRules()
  saveCategoryRules(rules.flatMap(r => {
    if (!r.categoryId || !gone(r.categoryId)) return [r]
    if (toId) return [{ ...r, categoryId: toId }]
    const { categoryId: _gone, ...rest } = r
    return rest.cardId || rest.share || rest.recurring ? [rest] : []
  }))

  const p = DB.get('finProperty', null)
  if (p) {
    if (p.mortgageCategoryId && gone(p.mortgageCategoryId)) p.mortgageCategoryId = toId
    if (p.extraCategoryIds) {
      p.extraCategoryIds = [...new Set(p.extraCategoryIds.map(x => gone(x) ? toId : x))].filter(x => x && x !== p.mortgageCategoryId)
    }
    saveProperty(p)
  }
  saveAnalysisExcludedCats(getAnalysisExcludedCats().filter(x => !gone(x)))
  invalidateAllCaches()
}

// Categories deleted before the deletion took care of all this.
function migrateDeletedCategoryRefs_v1() {
  if (localStorage.getItem('migration_deleted_cat_refs_v1') === '1') return
  const known = new Set([...getCategories().map(c => c.id), ANALYSIS_EXCL_UNCATEGORIZED])
  _moveCategoryRefs(id => !known.has(id) && !_budgetCategoryProxy(id))
  localStorage.setItem('migration_deleted_cat_refs_v1', '1')
}

// ===== CATEGORY RULES =====
// ===== WHAT IS MINE =====
// One form for a transaction and for a rule: tx is what the rule is about.
function shareTagHTML(t, cls = 'type-badge type-transfer') {
  const share = txShare(t)
  if (share.mode === 'all') return ''
  const text = share.mode === 'none' ? 'לא שלי' : `שלי ${formatCurrency(Math.abs(_shareOf(t.amount, share)))}`
  return ` <span class="${cls}">${text}</span>`
}

function shareSummary(t) {
  const share = txShare(t), byPurchase = t.type === 'refund' && t.refundForTxId
  if (share.mode === 'all') return t.share ? 'הכול, בעסקה הזו' : 'הכול'
  return shareLabel(share) + (t.share ? ', בעסקה הזו' : byPurchase ? ', לפי ההוצאה שהוחזרה' : `, לפי כלל מ-${formatMonth(shareRuleAt(t, getTxEffectiveMonth(t)).from)}`)
}

const _SHARE_MODES = [['all', 'הכול שלי'], ['none', 'לא שלי'], ['amount', 'סכום קבוע שלי'], ['percent', 'אחוז שלי']]
function _shareFields(share) {
  return [
    { key: 'mode', label: 'כמה מזה שלי', type: 'select', value: share.mode, options: _SHARE_MODES },
    { key: 'amount', label: 'הסכום שלי מכל עסקה', type: 'number', money: true, value: share.mode === 'amount' ? share.value : '', show: v => v.mode === 'amount' },
    { key: 'percent', label: 'האחוז שלי', type: 'number', value: share.mode === 'percent' ? Math.round(share.value * 100) / 100 : '', show: v => v.mode === 'percent' },
  ]
}
function _shareError(v) {
  return v.mode === 'amount' && !(v.amount > 0) ? 'צריך סכום' : v.mode === 'percent' && !(v.percent > 0 && v.percent < 100) ? 'צריך אחוז בין 0 ל-100'
    : v.scope !== 'tx' && !_myToIso(v.from) ? 'צריך חודש, למשל 01/2026' : ''
}
function _shareChoice(v) { return v.mode === 'amount' || v.mode === 'percent' ? { mode: v.mode, value: v[v.mode] } : { mode: v.mode } }

async function openShareForm(txId) {
  const tx = getTransactions().find(t => t.id === txId)
  if (!tx) return
  const name = resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx)) || tx.vendor, month = getTxEffectiveMonth(tx)
  const rule = shareRuleAt(tx, month), byVendor = !!shareVendorKey(tx) && !isNamelessPayment(tx.vendor)
  const v = await formDialog({
    title: `${name}, ${formatCurrencyPlain(tx.amount)}`,
    fields: [
      ..._shareFields(txShare(tx)),
      { key: 'scope', label: 'על מה זה חל', type: 'select', value: tx.share || !byVendor ? 'tx' : 'vendor',
        options: [...(byVendor ? [['vendor', shareSide(tx) === 'in' ? `כל הכסף שנכנס בשם "${name}"` : `כל הכסף שיוצא בשם "${name}"`]] : []), ['tx', 'רק העסקה הזו']],
        hint: byVendor ? '' : 'בשורה הזו אין שם של מקבל, ולכן אי אפשר לקבוע כלל לעסקאות הבאות.' },
      { key: 'from', label: 'החל מחודש', value: formatMonth(rule?.from || month), placeholder: 'mm/yyyy', show: x => x.scope === 'vendor', hint: 'גם עסקאות שכבר נשמרו מהחודש הזה והלאה.' },
    ],
    check: _shareError,
  })
  if (!v) return
  const undo = undoable(['finTransactions', 'finShareRules'], () => {
    const txs = getTransactions(), row = txs.find(t => t.id === txId), choice = _shareChoice(v)
    if (v.scope === 'vendor') { delete row.share; setShareRule(row, choice, _myToIso(v.from)) }
    else if (choice.mode === 'all' && !rule && !row.refundForTxId) delete row.share
    else row.share = choice
    DB.set('finTransactions', txs)
  })
  const text = document.getElementById('editShareText'), now = getTransactions().find(t => t.id === txId)
  if (text && _editId === txId) text.innerHTML = shareSummary(now)
  UK_rerenderActiveScreen()
  toast(v.scope === 'vendor' ? 'הכלל נשמר' : 'העסקה עודכנה', { type: 'success', action: { label: 'בטל', onClick: undo } })
  if (v.scope === 'tx') offerRule(txId, 'share')
}

function renderShareRules() {
  const rules = [...getShareRules()].sort((a, b) => a.vendor.localeCompare(b.vendor, 'he') || a.side.localeCompare(b.side) || a.from.localeCompare(b.from))
  _fillList('shareRulesList', rules.map(r => _setRow({
    key: r.id, name: escHtml(r.vendor), sub: `${r.side === 'in' ? 'כסף שנכנס' : 'כסף שיוצא'}, מ-${formatMonth(r.from)}`, end: shareLabel(r), open: `openShareRuleForm('${r.id}')`,
  })).join(''), 'עוד אין כללים.')
}

async function openShareRuleForm(id) {
  const rule = getShareRules().find(r => r.id === id)
  if (!rule) return
  const v = await formDialog({
    title: rule.vendor, remove: 'מחיקת הכלל', check: _shareError,
    fields: [..._shareFields(rule), { key: 'from', label: 'החל מחודש', value: formatMonth(rule.from), placeholder: 'mm/yyyy' }],
  })
  if (!v) return
  const undo = undoable(['finShareRules'], () => {
    const from = v.remove ? '' : _myToIso(v.from), rest = getShareRules().filter(r => r.id !== id)
    // Two rules of one vendor cannot start in the same month.
    DB.set('finShareRules', v.remove ? rest : [...rest.filter(r => r.key !== rule.key || r.side !== rule.side || r.from !== from),
      { id, key: rule.key, side: rule.side, vendor: rule.vendor, from, ..._shareChoice(v) }])
  })
  renderShareRules()
  toast(v.remove ? 'הכלל נמחק' : 'הכלל נשמר', { type: 'success', action: { label: 'בטל', onClick: undo } })
}

let _learnedList = []      // as drawn: the rows open by their place in it
function renderRulesList() {
  renderShareRules()
  const catLabel = id => {
    const c = getCategoryById(id)
    return c ? `${catIconHTML(c)} ${escHtml(c.name)}` : 'קטגוריה שנמחקה'
  }
  const also = r => [
    r.cardId ? `תשלום של ${escHtml(getAccounts().find(a => a.id === r.cardId)?.name || 'כרטיס שנמחק')}` : '',
    r.share ? shareLabel(r.share) : '',
    r.recurring ? `שייך ל${escHtml(_recurringLinkName(r.recurring))}` : '',
  ].filter(Boolean).join(' · ')
  _fillList('rulesList', getCategoryRules().filter(r => !r.learned).map(r => _setRow({
    key: r.id, name: escHtml(r.pattern), sub: also(r), end: r.categoryId ? catLabel(r.categoryId) : '', open: `openRuleForm('${r.id}')`,
  })).join(''), 'עוד אין כללים שלך. הכללים המובנים פועלים.')
  const chosen = chosenCategoryByVendor(getTransactions())
  _learnedList = getCategoryRules().filter(r => r.learned).sort((a, b) => a.pattern.localeCompare(b.pattern, 'he'))
  document.getElementById('learnedRulesTitle').textContent = `מה שנלמד מהסיווג עם AI (${_learnedList.length})`
  _fillList('learnedRulesList', _learnedList.map((r, i) => {
    const mine = r.exact ? chosen(r.pattern) : ''
    return _setRow({ name: escHtml(r.pattern), sub: mine && mine !== r.categoryId ? `לא פועל: נבחרה ביד ${escHtml(getCategoryById(mine)?.name || 'קטגוריה אחרת')}` : r.exact ? '' : 'גם בסניפים אחרים',
      end: catLabel(r.categoryId), open: `openRuleForm(_learnedList[${i}].id)` })
  }).join(''), 'עוד לא נלמד כלום. כל סיווג עם AI יופיע כאן.')
  _fillList('defaultRulesList', DEFAULT_CATEGORY_RULES.map(r =>
    _setRow({ name: catLabel(r.categoryId), sub: escHtml(defaultRulePatternLabels(r).join(' · ')) })).join(''))
}

// The charge a rule ties its rows to, by the name on screen.
function _recurringLinkName(link) {
  return getAllRecurring().find(r => link === r.key || link === r.sourceKey)?.vendor
    || (link.startsWith('mgroup:') ? 'קבוצה שפורקה' : link)
}

// The third time the same thing is done by hand to one vendor, it is a rule the app
// was not told about. Returns the rule to offer, or null.
const RULE_OFFER_AFTER = 3
function repeatedFix(tx, what) {
  if (!tx || isNamelessPayment(tx.vendor)) return null
  const key = shareVendorKey(tx), side = shareSide(tx)
  if (!key) return null
  const same = getTransactions().filter(t => shareSide(t) === side && shareVendorKey(t) === key)
  const times = test => same.filter(test).length
  const covered = getCategoryRules().filter(r => !r.learned && _ruleHits(r, tx))
  const pattern = rulePattern(tx.vendor)
  if (what === 'category' && tx.categoryId && !covered.some(r => r.categoryId)
    && times(t => t.categorySource === 'manual' && t.categoryId === tx.categoryId) === RULE_OFFER_AFTER) return { pattern, categoryId: tx.categoryId }
  if (what === 'card' && tx.ccPaymentForAccountId && !covered.some(r => r.cardId)
    && times(t => t.ccLinkManual && t.ccPaymentForAccountId === tx.ccPaymentForAccountId) >= RULE_OFFER_AFTER) return { pattern, cardId: tx.ccPaymentForAccountId }
  if (what === 'share' && tx.share && tx.share.mode !== 'all' && !covered.some(r => r.share)
    && times(t => t.share?.mode === tx.share.mode && t.share.value === tx.share.value) >= RULE_OFFER_AFTER) return { pattern, share: { ...tx.share, side } }
  return null
}
function offerRule(txId, what) {
  const tx = getTransactions().find(t => t.id === txId), preset = repeatedFix(tx, what)
  if (!preset) return false
  toast(`${resolveVendor(tx.vendor, tx.amount, getTxAliasDay(tx))} תוקן ידנית כבר ${RULE_OFFER_AFTER} פעמים. אפשר לקבוע כלל, והוא יפעל בכל ייבוא.`,
    { type: 'info', duration: 9000, action: { label: 'קביעת כלל', onClick: () => openRuleForm('', preset) } })
  return true
}

const _RULE_SHARE_SIDES = [['out', 'כסף שיוצא'], ['in', 'כסף שנכנס'], ['both', 'שניהם']]
// `preset` fills a new rule from what the user has just done by hand.
async function openRuleForm(id, preset = {}) {
  const rule = getCategoryRules().find(r => r.id === id) || preset
  const cards = getAccounts().filter(a => a.type === 'credit_card')
  const charges = getAllRecurring().filter(r => r.approved && r.source !== 'installment').map(r => [r.groupId ? r.key : r.sourceKey, r.vendor])
  if (rule.recurring && !charges.some(([k]) => k === rule.recurring)) charges.push([rule.recurring, _recurringLinkName(rule.recurring)])
  const v = await formDialog({
    title: id ? 'עריכת כלל' : 'כלל חדש',
    fields: [
      { key: 'pattern', label: 'הטקסט שמופיע בעסקה', value: rule.pattern, placeholder: 'למשל: שופרסל', hint: 'הכלל פועל בכל ייבוא, וגם על העסקאות שכבר כאן.' },
      { key: 'categoryId', label: 'קטגוריה', type: 'select', value: rule.categoryId || '', options: [['', 'בלי לקבוע'], ...getCategoriesSorted().filter(c => c.type !== 'transfer').map(c => [c.id, c.name])] },
      ...(cards.length ? [{ key: 'cardId', label: 'תשלום של כרטיס', type: 'select', value: rule.cardId || '', options: [['', 'לא'], ...cards.map(a => [a.id, a.name])],
        hint: 'השורה בעו״ש היא התשלום המרוכז של הכרטיס, והקניות עצמן נספרות מהדוח שלו.' }] : []),
      ..._shareFields(rule.share || SHARE_ALL),
      { key: 'side', label: 'על איזה כסף', type: 'select', value: rule.share?.side || 'out', options: _RULE_SHARE_SIDES, show: x => x.mode !== 'all', hint: 'חל מהחודש הזה והלאה, ועל כל עסקה שתיובא מעכשיו.' },
      ...(charges.length ? [{ key: 'recurring', label: 'שייך לחיוב קבוע', type: 'select', value: rule.recurring || '', options: [['', 'לא'], ...charges] }] : []),
    ],
    remove: id ? 'מחיקת הכלל' : '',
    check: x => !x.pattern ? 'צריך טקסט לזיהוי'
      : x.mode === 'amount' && !(x.amount > 0) ? 'צריך סכום' : x.mode === 'percent' && !(x.percent > 0 && x.percent < 100) ? 'צריך אחוז בין 0 ל-100'
      : x.categoryId || x.cardId || x.recurring || x.mode !== 'all' ? '' : 'צריך לבחור מה הכלל עושה',
  })
  if (!v) return
  let sorted = 0, changed = 0
  const undo = undoable(['finCategoryRules', 'finTransactions'], () => {
    if (v.remove) { deleteCategoryRule(id); return }
    const does = {
      ...(v.categoryId ? { categoryId: v.categoryId } : {}), ...(v.cardId ? { cardId: v.cardId } : {}),
      ...(v.mode !== 'all' ? { share: { ..._shareChoice(v), side: v.side } } : {}), ...(v.recurring ? { recurring: v.recurring } : {}),
    }
    if (id) saveCategoryRules(getCategoryRules().map(r => r.id === id ? { id, pattern: v.pattern, createdAt: r.createdAt, ...does } : r))
    else addCategoryRule(v.pattern, does)
    const txs = getTransactions()
    changed = applyRuleActions(txs, { rules: [{ pattern: v.pattern, ...does }], shareFrom: _ym(new Date()) })
    if (changed) DB.set('finTransactions', txs)
    sorted = applyRulesToUncategorized()
  })
  UK_rerenderActiveScreen()
  toast(v.remove ? 'הכלל נמחק' : _joinHebrew(['הכלל נשמר', ...(sorted ? [countOf(sorted, 'עסקה אחת קיבלה קטגוריה', 'עסקאות קיבלו קטגוריה')] : []),
    ...(changed ? [countOf(changed, 'עסקה אחת עודכנה', 'עסקאות עודכנו')] : [])]),
    { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// Scan all uncategorized transactions and apply rules retroactively.
function applyRulesToUncategorized() {
  const txs = getTransactions()
  let changed = 0
  txs.forEach(t => {
    if (t.categoryId) return
    if (t.type === 'transfer') return
    const cid = matchVendorToCategory(t.vendor, t.description)
    if (cid) { t.categoryId = cid; t.categorySource = 'rule'; changed++ }
  })
  if (changed > 0) DB.set('finTransactions', txs)
  return changed
}

// ===== NAMES TO CHECK =====
// Bit/paybox payees whose name looks cut and whose original text was not kept,
// so migrateBitNames_v1 could not repair them. Only the user knows who they are.
let _namesToCheck = []

function findNamesToCheck() {
  const checked = new Set(DB.get('finCheckedNames', []))
  const found = new Map()
  for (const t of getTransactions()) {
    const name = t.detectedRecipient
    if (!name || !looksCutName(name) || t.vendor !== `${t.detectedProvider} ${name}` || checked.has(t.vendor)) continue
    if (t.description && bitPayeeName(t.description) === name) continue   // that is what the statement says
    const e = found.get(t.vendor) || { vendor: t.vendor, name, count: 0, last: t }
    e.count++
    if ((t.date || '') > (e.last.date || '')) e.last = t
    found.set(t.vendor, e)
  }
  return [...found.values()].sort((a, b) => b.count - a.count)
}

function renderNamesToCheck() {
  const card = document.getElementById('namesToCheckCard')
  if (!card) return
  _namesToCheck = findNamesToCheck()
  card.hidden = !_namesToCheck.length
  _fillList('namesToCheckList', _namesToCheck.map((e, i) => `
    <div class="set-row name-fix">
      <span class="set-row-text">
        <span class="set-row-name">${escHtml(e.vendor)}</span>
        <span class="set-row-sub">${countOf(e.count, 'עסקה אחת', 'עסקאות')} · האחרונה ${formatDate(e.last.date)}, ${formatCurrency(e.last.amount)}</span>
      </span>
      <input type="text" id="nameFix${i}" value="${escAttr(e.name)}" aria-label="השם המלא במקום ${escAttr(e.name)}"
             onkeydown="if(event.key==='Enter')saveNameFix(${i})">
      <button class="btn-primary btn-sm" onclick="saveNameFix(${i})">שמירה</button>
      <button class="btn-ghost btn-sm" onclick="confirmNameFix(${i})">השם נכון</button>
    </div>`).join(''))
}

// A corrected name takes the vendor's rules and settings along, see carryVendorRename.
function _changeNames(change, message) {
  const undo = undoable(['finTransactions', 'finCheckedNames', 'finVendorAliases', 'finCategoryRules', 'finManualRecurringGroups', 'finHiddenTopVendors', ...RECURRING_ENTRY_KEYS], change)
  toast(message, { type: 'success', action: { label: 'בטל', onClick: undo } })
  renderNamesToCheck()
}

function confirmNameFix(i) {
  const { vendor } = _namesToCheck[i]
  _changeNames(() => DB.set('finCheckedNames', [...DB.get('finCheckedNames', []), vendor]), `השם ${vendor} נשאר כמו שהוא`)
}

function saveNameFix(i) {
  const { vendor, name } = _namesToCheck[i]
  const fixed = document.getElementById('nameFix' + i).value.trim().replace(/\s+/g, ' ')
  if (!fixed || fixed === name) { confirmNameFix(i); return }
  const txs = getTransactions()
  const renamed = new Map()
  const rows = txs.filter(t => t.vendor === vendor)
  _changeNames(() => {
    rows.forEach(t => setBitPayee(t, fixed, renamed))
    if (DB.set('finTransactions', txs)) renamed.forEach((to, from) => to.forEach(n => carryVendorRename(from, n)))
  }, `השם תוקן ב${rows.length === 1 ? 'עסקה אחת' : `-${rows.length} עסקאות`}`)
}

// ===== VENDOR NAMES =====
const ALIAS_REMOVED = 'האיחוד נמחק. השמות מוצגים שוב כמו בדוח'

// `preset` fills a new one ({ displayName, patterns }). Resolves to the saved
// name, or to null when nothing changed.
async function openAliasForm(id, preset = {}) {
  const a = id ? getVendorAliases().find(x => x.id === id) : preset
  const v = await formDialog({
    title: id ? 'עריכת איחוד ספקים' : 'איחוד ספקים',
    fields: [
      { key: 'displayName', label: 'השם שיוצג', value: a.displayName, placeholder: 'למשל: דמי שכירות' },
      { key: 'patterns', label: 'הטקסטים שיזהו את הספק, אחד בכל שורה', type: 'lines', value: a.patterns,
        hint: 'כל עסקה ששם הספק שלה כולל את אחד הטקסטים תוצג בשם שלמעלה, גם בייבוא הבא.' },
      { key: 'amountMin', label: 'מסכום', type: 'number', value: a.amountMin, placeholder: 'לא חובה', half: true },
      { key: 'amountMax', label: 'עד סכום', type: 'number', value: a.amountMax, placeholder: 'לא חובה', half: true },
      { key: 'dayMin', label: 'מיום בחודש', type: 'number', value: a.dayMin, placeholder: 'לא חובה', half: true },
      { key: 'dayMax', label: 'עד יום בחודש', type: 'number', value: a.dayMax, placeholder: 'לא חובה', half: true,
        hint: 'סכום ויום מבדילים בין תשלומים שונים עם אותו טקסט, למשל שתי הוראות קבע.' },
    ],
    remove: id ? 'מחיקת האיחוד' : '',
    check: x => !x.displayName ? 'צריך שם להצגה' : !x.patterns.length ? 'צריך לפחות טקסט אחד לזיהוי'
      : [x.dayMin, x.dayMax].some(d => d !== null && (d < 1 || d > 31)) ? 'יום בחודש הוא מספר בין 1 ל-31'
      : (x.amountMin !== null && x.amountMax !== null && x.amountMin > x.amountMax) || (x.dayMin !== null && x.dayMax !== null && x.dayMin > x.dayMax) ? 'ההתחלה גדולה מהסוף' : '',
  })
  if (!v) return null
  if (v.remove) { removeAlias(id); return null }
  const shownBefore = a.displayName
  if (id) updateVendorAlias(id, v.patterns, v.displayName, v.amountMin, v.amountMax, v.dayMin, v.dayMax)
  else addVendorAlias(v.patterns, v.displayName, v.amountMin, v.amountMax, v.dayMin, v.dayMax)
  if (shownBefore) carryShownName(shownBefore, v.displayName)
  renderAliasList()
  toast('השם נשמר', { type: 'success' })
  return v.displayName
}

function removeAlias(id) {
  const undo = undoable(['finVendorAliases'], () => deleteVendorAlias(id))
  renderAliasList()
  toast(ALIAS_REMOVED, { type: 'success', action: { label: 'בטל', onClick: undo } })
}

function renderAliasList() {
  renderNamesToCheck()
  const limit = (min, max, what, show) => min == null && max == null ? ''
    : min === max ? `רק ${what} ${show(min)}`
    : [`רק ${what}`, min == null ? '' : `מ-${show(min)}`, max == null ? '' : `עד ${show(max)}`].filter(Boolean).join(' ')
  const limits = a => [limit(a.amountMin, a.amountMax, 'סכום', n => formatCurrency(n)), limit(a.dayMin, a.dayMax, 'יום', String)].filter(Boolean)
  _fillList('aliasList', getVendorAliases().map(a => _setRow({
    key: a.id, name: escHtml(a.displayName), sub: [...(a.patterns || []).map(escHtml), ...limits(a)].join(' · '), open: `openAliasForm('${a.id}')`,
  })).join(''), 'עוד לא אוחדו ספקים.')
}

// ===== IMPORTED FILES =====
let _batches = []
// Rows from before each import had an id of its own go by the name of the file.
function _batchKey(t) { return t.importBatch || (t.sourceFile ? 'file:' + t.sourceFile : '') }

function _listBatches() {
  const found = new Map()
  getTransactions().forEach(t => {
    const key = _batchKey(t)
    const b = found.get(key) || { key, file: key ? t.sourceFile || 'קובץ ללא שם' : 'עסקאות שנוספו ידנית', at: key ? t.importedAt || t.createdAt || 0 : 0, count: 0, from: t.date, to: t.date, accounts: new Set() }
    b.count++
    b.accounts.add(t.accountId)
    if (t.date < b.from) b.from = t.date
    if (t.date > b.to) b.to = t.date
    found.set(key, b)
  })
  return [...found.values()].sort((a, b) => b.at - a.at)
}

function renderImportBatches() {
  _batches = _listBatches()
  const names = new Map(getAccounts().map(a => [a.id, a.name]))
  _fillList('importBatchList', _batches.map((b, i) => _setRow({
    name: escHtml(b.file),
    sub: [
      [...b.accounts].map(id => names.get(id)).filter(Boolean).map(escHtml).join(', '),
      countOf(b.count, 'עסקה אחת', 'עסקאות'),
      b.from === b.to ? formatDate(b.from) : `${formatDate(b.from)} עד ${formatDate(b.to)}`,
      b.at ? `יובא ${formatDateTime(b.at)}` : '',
    ].filter(Boolean).join(' · '),
    action: `<button class="btn-ghost btn-sm set-row-remove" onclick="deleteImportBatch(${i})">מחיקה</button>`,
  })).join(''), 'אין עסקאות.')
}

// Files whose rows are all gone leave the log too, or importing one of them
// again would answer "already imported".
function _keepOnlyTransactions(keep) {
  const all = getTransactions(), rest = all.filter(keep)
  const stays = new Set(rest.map(t => t.srcDoc)), gone = new Set(all.map(t => t.srcDoc).filter(id => id && !stays.has(id)))
  DB.set('finTransactions', rest)
  saveSourceDocs(getSourceDocs().filter(d => !gone.has(d.id)))
}

async function deleteImportBatch(i) {
  const { key, file, count } = _batches[i]
  const what = countOf(count, 'העסקה האחת', 'העסקאות')
  if (!await confirmDialog(key ? `למחוק את ${what} מהקובץ "${file}"?` : `למחוק את ${what} שנוספו ידנית?`, { danger: true, confirmText: 'מחיקה' })) return
  _removeRows(t => _batchKey(t) !== key, count)
}

async function deleteAllTransactions() {
  const count = getTransactions().length
  if (!count) { toast('אין עסקאות למחיקה', { type: 'info' }); return }
  if (!await confirmDialog(count === 1 ? 'למחוק את העסקה?' : `למחוק את כל ${countOf(count, '', 'העסקאות')}?`, { danger: true, confirmText: 'מחיקת הכול' })) return
  _removeRows(() => false, count)
}

function _removeRows(keep, count) {
  const undo = undoable(['finTransactions', 'finSourceDocs'], () => _keepOnlyTransactions(keep))
  renderImportBatches()
  toast(countOf(count, 'עסקה אחת נמחקה', 'עסקאות נמחקו'), { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// ===== KNOWN FILE LAYOUTS =====
function renderTemplatesList() {
  const names = new Map(getAccounts().map(a => [a.id, a.name]))
  _fillList('templatesList', getTemplates().map(t => _setRow({
    key: t.id,
    name: escHtml(t.name),
    sub: [escHtml(names.get(t.accountId) || ''), t.lastUsedAt ? `שימוש אחרון ${formatDate(_iso(new Date(t.lastUsedAt)))}` : '', t.txCount ? countOf(t.txCount, 'עסקה אחת', 'עסקאות') : ''].filter(Boolean).join(' · '),
    open: `openTemplateForm('${t.id}')`,
  })).join(''), 'עוד אין. המבנה הראשון נשמר בייבוא הראשון של קובץ אקסל או CSV.')
}

async function openTemplateForm(id) {
  const t = getTemplates().find(x => x.id === id)
  if (!t) return
  const v = await formDialog({
    title: 'מבנה קובץ',
    fields: [{ key: 'name', label: 'שם', value: t.name, hint: t.headerPreview?.length ? `העמודות בקובץ: ${escHtml(t.headerPreview.filter(Boolean).join(' · '))}` : '' }],
    remove: 'מחיקה',
    check: x => x.name ? '' : 'צריך שם',
  })
  if (!v) return
  const undo = undoable(['finImportTemplates'], () => v.remove ? deleteTemplate(id) : saveTemplates(getTemplates().map(x => x.id === id ? { ...x, name: v.name } : x)))
  renderTemplatesList()
  toast(v.remove ? 'המבנה נמחק. בייבוא הבא מאותו מקור בוחרים שוב מה יש בכל עמודה' : 'השם נשמר', { type: 'success', action: { label: 'בטל', onClick: undo } })
}

// ===== GEMINI =====
function renderGeminiSettings() {
  document.getElementById('apiKeyInput').value = getApiKey()
  document.getElementById('modelsInput').value = getGeminiModels().join('\n')
  document.getElementById('modelsTestResult').innerHTML = ''
  _renderStatementModel()
  document.getElementById('aiAfterImport').checked = localStorage.getItem('aiAfterImport') === '1'
  document.getElementById('promptInput').value = getPrompt()
  _settingsMsg('apiKeyMsg', getApiKey() ? '✓ יש מפתח שמור' : 'עוד אין מפתח')
  _settingsMsg('modelsMsg', '')
  _settingsMsg('promptMsg', '')
}

function saveApiKey() {
  const key = document.getElementById('apiKeyInput').value.trim()
  if (key) localStorage.setItem('geminiApiKey', key)
  else localStorage.removeItem('geminiApiKey')
  _settingsMsg('apiKeyMsg', key ? '✓ המפתח נשמר' : 'המפתח נמחק')
}

function _renderStatementModel() {
  const now = getStatementModel()
  document.getElementById('statementModel').innerHTML = [...new Set([now, ...getGeminiModels()])].map(m => `<option ${m === now ? 'selected' : ''}>${escHtml(m)}</option>`).join('')
}
function saveStatementModel(model) {
  localStorage.setItem('geminiStatementModel', model)
  _onBackupKeyWrite('geminiStatementModel')
  _settingsMsg('modelsMsg', '✓ נשמר')
}
// On this device only, like the key it needs.
function saveAiAfterImport(on) {
  if (on) localStorage.setItem('aiAfterImport', '1')
  else localStorage.removeItem('aiAfterImport')
}

function _parseModelsInput() {
  return document.getElementById('modelsInput').value.split(/[\n,]+/).map(s => s.trim()).filter(Boolean)
}

function saveGeminiModelsFromUI() {
  const list = _parseModelsInput()
  if (!list.length) { _settingsMsg('modelsMsg', 'צריך לפחות מודל אחד', false); return }
  setGeminiModels(list)
  _renderStatementModel()
  _settingsMsg('modelsMsg', '✓ נשמר')
}

async function resetGeminiModelsFromUI() {
  if (!await confirmDialog('לחזור לרשימת המודלים המקורית?', { confirmText: 'חזרה לברירת המחדל' })) return
  localStorage.removeItem('geminiModels')
  _onBackupKeyWrite('geminiModels')
  document.getElementById('modelsInput').value = getGeminiModels().join('\n')
  _settingsMsg('modelsMsg', '✓ נשמר')
}

// Asks every model on the list, saved or not, one short question.
async function runGeminiModelsTest() {
  const list = _parseModelsInput(), btn = document.getElementById('modelsTestBtn')
  if (!getApiKey()) { _settingsMsg('modelsMsg', 'צריך לשמור קודם מפתח', false); return }
  if (!list.length) { _settingsMsg('modelsMsg', 'צריך לפחות מודל אחד', false); return }
  btn.disabled = true
  _settingsMsg('modelsMsg', 'בודק…')
  try {
    const results = await testGeminiModels(getApiKey(), 'בדיקה', list)
    _settingsMsg('modelsMsg', '')
    _fillList('modelsTestResult', results.map(r => _setRow({
      name: `<bdi dir="ltr">${escHtml(r.model)}</bdi>`,
      sub: r.ok ? `ענה אחרי ${(r.ms / 1000).toFixed(1)} שניות` : `<bdi>${escHtml(r.error)}</bdi>`,
      end: r.ok ? '<span class="rec-ok">✓ עונה</span>' : '<span class="rec-bad">לא עונה</span>',
    })).join(''))
  } finally {
    btn.disabled = false
  }
}

function savePrompt() {
  const val = document.getElementById('promptInput').value.trim()
  if (!val) { _settingsMsg('promptMsg', 'ההנחיות לא יכולות להיות ריקות', false); return }
  localStorage.setItem('geminiPrompt', val)
  _onBackupKeyWrite('geminiPrompt')
  _settingsMsg('promptMsg', '✓ נשמר')
}

async function resetPrompt() {
  if (!await confirmDialog('לחזור להנחיות המקוריות?', { confirmText: 'חזרה לברירת המחדל' })) return
  localStorage.removeItem('geminiPrompt')
  _onBackupKeyWrite('geminiPrompt')
  document.getElementById('promptInput').value = DEFAULT_PROMPT
  _settingsMsg('promptMsg', '✓ נשמר')
}

// ===== BACKUP AND EXPORT =====
function renderBackupSettings() {
  _renderDriveUI()
  renderLocalSnapshots()
  renderConnections()
  const { start, end } = getActivePeriod()
  document.getElementById('reportPeriodNote').textContent = `סיכום, קטגוריות ורשימת העסקאות של התקופה שנבחרה בלוח הבקרה: ${formatDate(start)} עד ${formatDate(end)}.`
}
