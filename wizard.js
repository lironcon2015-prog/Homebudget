// ===== IMPORT TEMPLATE WIZARD =====
// Shown when a user imports a file whose header signature doesn't match any
// saved template. Lets the user map columns → fields, then parses.

let _wizardState = null
// { rows, headerRowIndex, columns, dateFormat, name, lockToAccount, flipAmountSign, onSave, onCancel }

const ROLE_OPTIONS = [
  { v: 'ignore',      l: 'התעלם' },
  { v: 'date',        l: 'תאריך עסקה' },
  { v: 'chargeDate',  l: 'תאריך חיוב' },
  { v: 'amount',      l: 'סכום' },
  { v: 'debit',       l: 'חובה / הוצאה' },
  { v: 'credit',      l: 'זכות / הכנסה' },
  { v: 'vendor',      l: 'ספק' },
  { v: 'description', l: 'תיאור' },
  { v: 'category',    l: 'קטגוריה' },
  { v: 'balance',     l: 'יתרה (לא נקראת)' },
]

const DATE_FORMAT_OPTIONS = [
  { v: 'DD/MM/YYYY', l: 'יום/חודש/שנה' },
  { v: 'DD/MM/YY',   l: 'יום/חודש/שנה בשתי ספרות' },
  { v: 'MM/DD/YYYY', l: 'חודש/יום/שנה' },
  { v: 'YYYY-MM-DD', l: 'שנה-חודש-יום' },
]

// Maps one sheet ({ name, rows }). `onSave(template, lock)` gets the saved
// template and whether the user ticked "always the same account".
function openTplWizard(filename, sheet, { onSave, onCancel = null } = {}) {
  const rows = sheet.rows
  const headerRowIndex = guessHeaderRow(rows)
  const columns = _guessColumnMapping(rows, headerRowIndex)
  _wizardState = {
    rows, headerRowIndex, columns, onSave, onCancel,
    dateFormat: 'DD/MM/YYYY',
    name: _guessTemplateName(filename),
    lockToAccount: false,
    flipAmountSign: _guessFlipSign(rows, headerRowIndex, columns),
  }
  document.getElementById('tplWizardModal').classList.add('open')
  _renderWizard()
}

function closeTplWizard() {
  document.getElementById('tplWizardModal').classList.remove('open')
  _wizardState = null
}

function cancelTplWizard() {
  const onCancel = _wizardState?.onCancel
  closeTplWizard()
  if (onCancel) onCancel()
}

// Card statements print purchases as plain positive amounts.
function _guessFlipSign(rows, headerRowIndex, columns) {
  const col = columns.indexOf('amount')
  if (col < 0 || !(rows[headerRowIndex] || []).some(h => /בית עסק|חיוב/.test(String(h ?? '')))) return false
  const amounts = rows.slice(headerRowIndex + 1).map(r => parseAmountValue(r?.[col])).filter(Boolean)
  return amounts.filter(n => n > 0).length > amounts.length / 2
}

function _wizardCell(c) { return c instanceof Date ? formatDate(parseDateValue(c)) : String(c ?? '') }

function _guessColumnMapping(rows, headerRowIndex) {
  const header = (rows[headerRowIndex] || []).map(_normHeaderCell)
  const mapping = header.map(() => 'ignore')
  const matchOne = (patterns, role) => {
    for (let i = 0; i < header.length; i++) {
      if (mapping[i] !== 'ignore') continue
      if (patterns.some(p => header[i].includes(p))) { mapping[i] = role; return }
    }
  }
  // Charge date FIRST so a header literally named "תאריך חיוב" doesn't get
  // greedily eaten by the generic "תאריך" matcher below.
  matchOne(['תאריך חיוב', 'מועד חיוב', 'יום חיוב', 'charge date', 'billing date'], 'chargeDate')
  matchOne(['תאריך'], 'date')
  matchOne(['חובה', 'debit'], 'debit')
  matchOne(['זכות', 'credit'], 'credit')
  // If no debit/credit split, look for signed amount
  if (!mapping.includes('debit') && !mapping.includes('credit')) {
    // A purchase abroad has two amounts; the one charged is the one that counts.
    matchOne(['סכום חיוב', 'סכום החיוב', 'סכום לחיוב'], 'amount')
    if (!mapping.includes('amount')) matchOne(['סכום', 'amount'], 'amount')
  }
  matchOne(['ספק', 'תיאור', 'פירוט', 'עסקה', 'שם', 'vendor', 'description', 'merchant'], 'vendor')
  matchOne(['הערה', 'נוסף', 'comment', 'notes'], 'description')
  matchOne(['קטגוריה', 'category'], 'category')
  matchOne(['יתרה', 'balance'], 'balance')
  return mapping
}

function _guessTemplateName(filename) {
  const base = filename.replace(/\.[^.]+$/, '').replace(/[_\-]+/g, ' ').trim()
  return base.slice(0, 40) || 'מבנה חדש'
}

function _renderWizard() {
  if (!_wizardState) return
  const { rows, headerRowIndex, columns, dateFormat, name, lockToAccount, flipAmountSign } = _wizardState
  const header = rows[headerRowIndex] || []
  const preview = rows.slice(headerRowIndex + 1, headerRowIndex + 6)

  const body = document.getElementById('tplWizardBody')

  const headerRowSelector = `
    <div class="form-row">
      <label class="form-label" for="tplHeaderRow">שורת הכותרות</label>
      <select id="tplHeaderRow" onchange="_wizardChangeHeaderRow(this.value)">
        ${rows.slice(0, Math.min(15, rows.length)).map((r, i) =>
          `<option value="${i}" ${i===headerRowIndex?'selected':''}>שורה ${i+1} — ${escHtml(r.slice(0,4).map(c => _wizardCell(c).slice(0,18)).join(' | '))}</option>`
        ).join('')}
      </select>
    </div>`

  const columnTable = `
    <div style="overflow-x:auto;margin:.75rem 0">
      <table class="tpl-map-table">
        <thead>
          <tr>${header.map((h, i) => `<th>${escHtml(String(h ?? '').slice(0,30)) || `עמודה ${i+1}`}</th>`).join('')}</tr>
          <tr>${header.map((_, i) => `
            <th>
              <select class="tpl-role-select" data-col="${i}" aria-label="תפקיד העמודה ${escAttr(_wizardCell(header[i]) || String(i + 1))}" onchange="_wizardChangeRole(${i}, this.value)">
                ${ROLE_OPTIONS.map(o => `<option value="${o.v}" ${columns[i]===o.v?'selected':''}>${o.l}</option>`).join('')}
              </select>
            </th>`).join('')}</tr>
        </thead>
        <tbody>
          ${preview.map(r => `<tr>${header.map((_, i) => `<td>${escHtml(_wizardCell(r?.[i]).slice(0,40))}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
    </div>`

  const dateFormatRow = `
    <div class="form-row" style="display:${columns.includes('date') ? 'block' : 'none'}">
      <label class="form-label" for="tplDateFormat">איך כתוב התאריך</label>
      <select id="tplDateFormat" onchange="_wizardState.dateFormat=this.value;_wizardRenderPreview()">
        ${DATE_FORMAT_OPTIONS.map(o => `<option value="${o.v}" ${dateFormat===o.v?'selected':''}>${o.l}</option>`).join('')}
      </select>
    </div>`

  const flipRow = `
    <div class="form-row" style="display:${columns.includes('amount') ? 'block' : 'none'}">
      <label style="display:flex;align-items:center;gap:.5rem;cursor:pointer">
        <input type="checkbox" id="tplFlipSign" ${flipAmountSign?'checked':''}
          onchange="_wizardState.flipAmountSign=this.checked;_wizardRenderPreview()" style="width:auto">
        <span>הסכומים בקובץ הם הוצאות, גם בלי סימן מינוס</span>
      </label>
    </div>`

  const nameRow = `
    <div class="form-row">
      <label class="form-label" for="tplName">שם למבנה הזה</label>
      <input type="text" id="tplName" value="${(typeof escAttr === 'function' ? escAttr(name) : name)}" oninput="_wizardState.name=this.value">
    </div>
    <div class="form-row">
      <label style="display:flex;align-items:center;gap:.5rem;cursor:pointer">
        <input type="checkbox" id="tplLock" ${lockToAccount?'checked':''}
          onchange="_wizardState.lockToAccount=this.checked" style="width:auto">
        <span>קבצים במבנה הזה שייכים תמיד לאותו חשבון</span>
      </label>
      <div class="form-hint">קובץ שכתוב בו מספר של חשבון או כרטיס אחר ישויך לפי המספר.</div>
    </div>`

  body.innerHTML = `
    ${headerRowSelector}
    <div style="font-size:.85rem;color:var(--text-muted);margin:.5rem 0">
      מה יש בכל עמודה? התשובה תיזכר לכל קובץ עם אותן כותרות.
    </div>
    ${columnTable}
    ${dateFormatRow}
    ${flipRow}
    ${nameRow}
    <div id="tplPreviewResult" style="margin-top:.75rem"></div>`

  _wizardRenderPreview()
}

function _wizardChangeHeaderRow(val) {
  _wizardState.headerRowIndex = Number(val)
  _wizardState.columns = _guessColumnMapping(_wizardState.rows, _wizardState.headerRowIndex)
  _renderWizard()
}

function _wizardChangeRole(col, role) {
  _wizardState.columns[col] = role
  // Only one of each role (except description+vendor can coexist)
  if (role !== 'ignore') {
    for (let i = 0; i < _wizardState.columns.length; i++) {
      if (i !== col && _wizardState.columns[i] === role) _wizardState.columns[i] = 'ignore'
    }
  }
  _renderWizard()
}

function _buildTemplateFromWizard() {
  const { rows, headerRowIndex, columns, dateFormat, flipAmountSign } = _wizardState
  const header = rows[headerRowIndex] || []
  const findIdx = (role) => columns.indexOf(role)
  const amountIdx = findIdx('amount')
  const debitIdx  = findIdx('debit')
  const creditIdx = findIdx('credit')

  const chargeDateIdx = findIdx('chargeDate')
  const tplColumns = {
    date: { index: findIdx('date'), format: dateFormat },
    chargeDate: chargeDateIdx >= 0 ? { index: chargeDateIdx, format: dateFormat } : null,
    amount: amountIdx >= 0
      ? { mode: 'signed', index: amountIdx, flipSign: !!flipAmountSign }
      : (debitIdx >= 0 || creditIdx >= 0)
        ? { mode: 'debit_credit', debitIndex: debitIdx, creditIndex: creditIdx }
        : null,
    vendor:      findIdx('vendor') >= 0 ? { index: findIdx('vendor') } : null,
    description: findIdx('description') >= 0 ? { index: findIdx('description') } : null,
    category:    findIdx('category') >= 0 ? { index: findIdx('category') } : null,
    balance:     findIdx('balance') >= 0 ? { index: findIdx('balance') } : null,
  }

  // Mapping a known layout again replaces it: files are matched by the header, so
  // a second template for the same header would never be used.
  const known = findTemplateForHeaderRow(header)
  return {
    id: known?.id || genId(),
    name: _wizardState.name || 'מבנה חדש',
    signature: computeHeaderSignature(header),
    accountId: known?.accountId || null,
    headerRowIndex,
    skipFooterRows: 0,
    columns: tplColumns,
    createdAt: Date.now(),
    lastUsedAt: null,
    txCount: 0,
    headerPreview: header.slice(0, 6).map(h => String(h ?? '').slice(0, 20)),
  }
}

function _wizardRenderPreview() {
  const { rows, columns } = _wizardState
  const el = document.getElementById('tplPreviewResult')
  if (!el) return

  const missing = []
  if (!columns.includes('date')) missing.push('תאריך')
  if (!columns.includes('amount') && !(columns.includes('debit') || columns.includes('credit'))) missing.push('סכום')
  if (!columns.includes('vendor')) missing.push('ספק')

  if (missing.length) {
    el.innerHTML = `<div class="tpl-preview-warn">צריך לבחור עמודה עבור: ${missing.join(', ')}</div>`
    document.getElementById('tplWizardSaveBtn').disabled = true
    document.getElementById('tplWizardStatus').textContent = ''
    return
  }

  const tpl = _buildTemplateFromWizard()
  const { transactions, stats } = parseWithTemplate(rows, tpl)
  document.getElementById('tplWizardSaveBtn').disabled = false
  document.getElementById('tplWizardStatus').textContent =
    `${stats.parsed === 1 ? 'תיקרא' : 'ייקראו'} ${countOf(stats.parsed, 'עסקה אחת', 'עסקאות')}`

  const sample = transactions.slice(0, 3)
  el.innerHTML = `
    <div class="tpl-preview-ok">${sample.length ? 'כך ייראו העסקאות הראשונות:' : 'לא נמצאו עסקאות בבחירה הזו.'}</div>
    <div class="tpl-preview-list">
      ${sample.map(t => `
        <div class="tpl-preview-tx">
          <span>${formatDate(t.date)}</span>
          <span style="font-weight:500">${escHtml(t.vendor)}</span>
          <span style="font-weight:700;color:${t.amount > 0 ? 'var(--income)' : 'var(--expense)'}">${formatCurrency(t.amount, { sign: true })}</span>
        </div>`).join('')}
    </div>`
}

function saveTplWizard() {
  if (!_wizardState) return
  const tpl = _buildTemplateFromWizard()
  upsertTemplate(tpl)
  const { onSave, lockToAccount } = _wizardState
  closeTplWizard()
  if (onSave) return onSave(tpl, lockToAccount)
}
