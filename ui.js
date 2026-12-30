// ===== SHARED UI PRIMITIVES =====
// Toasts, an async confirm dialog, button loading state, inline form validation,
// and a single source of chart colours. Loaded early (after core.js) so every
// other module can rely on these globals.

// ===== TOASTS =====
// Stacked, non-blocking notifications. Replaces ad-hoc alert()/custom divs.
//   toast('נשמר', { type:'success' })
//   toast('נמחק', { action:{ label:'בטל', onClick:()=>restore() } })
function _toastStack() {
  let c = document.getElementById('toastStack')
  if (!c) {
    c = document.createElement('div')
    c.id = 'toastStack'
    c.className = 'toast-stack'
    document.body.appendChild(c)
  }
  return c
}

function toast(msg, opts = {}) {
  const { type = 'info', duration = 3200, action = null } = opts
  const el = document.createElement('div')
  el.className = `toast toast-${type}`
  // Errors interrupt assertively; everything else announces politely.
  el.setAttribute('role', type === 'error' ? 'alert' : 'status')
  el.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite')

  const span = document.createElement('span')
  span.className = 'toast-msg'
  span.innerHTML = moneyHTML(msg)
  el.appendChild(span)

  let timer
  const dismiss = () => {
    clearTimeout(timer)
    el.classList.remove('open')
    setTimeout(() => el.remove(), 220)
  }

  if (action && action.label) {
    const btn = document.createElement('button')
    btn.className = 'toast-action'
    btn.textContent = action.label
    btn.onclick = () => {
      try { if (typeof action.onClick === 'function') action.onClick() }
      finally { dismiss() }
    }
    el.appendChild(btn)
  }

  _toastStack().appendChild(el)
  requestAnimationFrame(() => el.classList.add('open'))
  // Actions get a longer window so the user can react (e.g. Undo).
  if (duration > 0) timer = setTimeout(dismiss, duration + (action ? 2800 : 0))
  return { dismiss }
}

// ===== CONFIRM DIALOG =====
// Promise-based replacement for blocking confirm(). Resolves true/false.
// ESC / backdrop / cancel → false; Enter / confirm → true. Message is set via
// textContent (safe for interpolated data).
// V2 confirm: centered icon-in-halo, bold question, muted context, centered
// actions with a gradient destructive button. When no explicit title is given,
// the message's first line is promoted to the title (matches how most call
// sites phrase the question on line one and the consequences below).
function confirmDialog(message, opts = {}) {
  const {
    danger = false,
    confirmText = 'אישור',
    cancelText = 'ביטול',
    title = '',
    icon = '',
  } = opts
  return new Promise(resolve => {
    const lastFocused = document.activeElement
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay open'
    overlay.style.zIndex = '1200'

    const box = document.createElement('div')
    box.className = 'modal-box confirm2'
    box.setAttribute('role', 'alertdialog')
    box.setAttribute('aria-modal', 'true')

    const lines = String(message || '').split('\n')
    const headline = title || lines[0] || 'אישור פעולה'
    const rest = title ? message : lines.slice(1).join('\n')

    const ico = document.createElement('div')
    ico.className = 'confirm2-ico' + (danger ? ' confirm2-ico-danger' : '')
    ico.innerHTML = icon || uiIcon(danger ? 'trash' : 'alert', 24)
    box.appendChild(ico)

    const heading = document.createElement('h2')
    heading.className = 'confirm2-title'
    heading.innerHTML = moneyHTML(headline)
    heading.id = 'confirmDlgTitle' + Date.now()
    box.setAttribute('aria-labelledby', heading.id)
    box.appendChild(heading)

    if (rest && rest.trim()) {
      const body = document.createElement('div')
      body.className = 'confirm2-body'
      body.innerHTML = moneyHTML(rest)
      box.appendChild(body)
    }

    const actions = document.createElement('div')
    actions.className = 'confirm2-actions'
    const cancelBtn = document.createElement('button')
    cancelBtn.className = 'btn-ghost'
    cancelBtn.textContent = cancelText
    const okBtn = document.createElement('button')
    okBtn.className = danger ? 'btn-danger-cta' : 'btn-primary'
    okBtn.textContent = confirmText
    actions.appendChild(cancelBtn)
    actions.appendChild(okBtn)
    box.appendChild(actions)
    overlay.appendChild(box)

    const close = val => {
      document.removeEventListener('keydown', onKey)
      overlay.remove()
      _returnFocus(lastFocused)
      resolve(val)
    }
    const onKey = e => {
      if (_topOverlay() !== overlay) return
      if (e.key === 'Escape') { close(false); return }
      if (e.key === 'Enter' && !e.target.closest('button')) { close(true); return }
      if (e.key === 'Tab') _trapFocus(e, box)
    }
    overlay.addEventListener('click', e => { if (e.target === overlay) close(false) })
    cancelBtn.onclick = () => close(false)
    okBtn.onclick = () => close(true)
    document.addEventListener('keydown', onKey)

    document.body.appendChild(overlay)
    okBtn.focus()
  })
}

// ===== CHOICE DIALOG =====
// For a question whose answers are all consequential, so none of them may be
// the thing that happens when the user backs out. Resolves the chosen `value`,
// or null for cancel / ESC / backdrop — null always means "nothing decided".
// (With confirmDialog, ESC meant "overwrite the cloud".)
//   choices: [{ value, label, hint }]
function choiceDialog(message, { title = '', choices = [], cancelText = 'ביטול', icon = '' } = {}) {
  return new Promise(resolve => {
    const lastFocused = document.activeElement
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay open'
    overlay.style.zIndex = '1200'

    const box = document.createElement('div')
    box.className = 'modal-box confirm2 choice2'
    box.setAttribute('role', 'alertdialog')
    box.setAttribute('aria-modal', 'true')

    const ico = document.createElement('div')
    ico.className = 'confirm2-ico'
    ico.innerHTML = icon || uiIcon('alert', 24)
    const heading = document.createElement('h2')
    heading.className = 'confirm2-title'
    heading.id = 'choiceDlgTitle' + Date.now()
    heading.innerHTML = moneyHTML(title)
    box.setAttribute('aria-labelledby', heading.id)
    const body = document.createElement('div')
    body.className = 'confirm2-body'
    body.innerHTML = moneyHTML(message)
    box.append(ico, heading, body)

    const close = val => {
      document.removeEventListener('keydown', onKey)
      overlay.remove()
      _returnFocus(lastFocused)
      resolve(val)
    }
    const list = document.createElement('div')
    list.className = 'choice2-list'
    choices.forEach(c => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'choice2-btn'
      const label = document.createElement('span')
      label.className = 'choice2-label'
      label.textContent = c.label
      btn.appendChild(label)
      if (c.hint) {
        const hint = document.createElement('span')
        hint.className = 'choice2-hint'
        hint.textContent = c.hint
        btn.appendChild(hint)
      }
      btn.onclick = () => close(c.value)
      list.appendChild(btn)
    })
    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'btn-ghost choice2-cancel'
    cancelBtn.textContent = cancelText
    cancelBtn.onclick = () => close(null)
    box.append(list, cancelBtn)
    overlay.appendChild(box)

    const onKey = e => {
      if (_topOverlay() !== overlay) return
      if (e.key === 'Escape') close(null)
      else if (e.key === 'Tab') _trapFocus(e, box)
    }
    overlay.addEventListener('click', e => { if (e.target === overlay) close(null) })
    document.addEventListener('keydown', onKey)
    document.body.appendChild(overlay)
    // Focus the harmless answer: a stray Enter must not pick a version.
    cancelBtn.focus()
  })
}

// ===== V2 MODAL HERO =====
// Shared header band for drill/edit modals: icon tile · name + meta · big
// number. Pass amountHtml pre-formatted (formatCurrency output is HTML).
function v2ModalHero({ icon = uiIcon('file', 20), tileBg = 'var(--accent-dim)', name = '', meta = '', amountHtml = '', amountCls = '' }) {
  return `
    <div class="mhero2">
      <div class="mhero2-tile" style="background:${tileBg}">${icon}</div>
      <div class="mhero2-mid">
        <div class="mhero2-name">${name}</div>
        ${meta ? `<div class="mhero2-meta">${meta}</div>` : ''}
      </div>
      ${amountHtml ? `<div class="mhero2-amt ${amountCls}">${amountHtml}</div>` : ''}
    </div>`
}

// ===== REFUNDS BUCKET (shared presentation) =====
// Refunds are not netted into expenses (see core.js) — they surface as one
// credit line wherever a breakdown is shown. The line is a DISPLAY bucket, so
// the drill-down still names the categories the refunds carry: that is how the
// user reconnects an August refund to a purchase made in February, without the
// app having to guess a link between them.
let _refundBucketLast = null

function refundBucketLineHTML(bucket, opts = {}) {
  if (!bucket || !(bucket.total > 0)) return ''
  _refundBucketLast = bucket
  const { compact = false } = opts
  const names = bucket.rows.slice(0, 3).map(r => r.name).join(' · ')
  const more = bucket.rows.length > 3 ? ` +${bucket.rows.length - 3}` : ''
  return `
    <div class="refund-bucket ${compact ? 'refund-bucket-compact' : ''}" role="button" tabindex="0" onclick="openRefundBucketSheet()"
         title="כסף שחזר בתקופה. הוא לא מנוכה מההוצאות. לחיצה מציגה לפי קטגוריה">
      <div class="refund-bucket-head">
        <span class="refund-bucket-name">${uiIcon('undo', 15)} ${REFUND_BUCKET_NAME}</span>
        <span class="refund-bucket-amt">${formatCurrency(-bucket.total)}</span>
      </div>
      <div class="refund-bucket-sub">${countOf(bucket.count, 'החזר אחד', 'החזרים')}${names ? ' · ' + escHtml(names) + more : ''}</div>
    </div>`
}

function openRefundBucketSheet() {
  const bucket = _refundBucketLast
  if (!bucket) return
  const rows = bucket.rows.map(r => `
    <div class="refund-sheet-row" role="button" tabindex="0" onclick="_refundSheetGo('${r.catId}')">
      <span class="refund-sheet-cat">${escHtml(r.name)}</span>
      <span class="refund-sheet-count">${countOf(r.count, 'עסקה אחת', 'עסקאות')}</span>
      <span class="refund-sheet-amt">${formatCurrency(r.total)}</span>
    </div>`).join('')
  UK_sheet({
    title: `${REFUND_BUCKET_NAME}, ${formatCurrencyPlain(bucket.total)}`,
    content: `
      <p class="refund-sheet-note">הקטגוריה אומרת על מה היה ההחזר, גם אם ההוצאה עצמה הייתה בתקופה אחרת.
      ההחזרים לא מנוכים מההוצאות. הם נספרים בנטו ובתזרים.</p>
      <div class="refund-sheet-list">${rows}</div>`,
    actions: [{ label: 'סגירה' }],
  })
}

function _refundSheetGo(catId) {
  document.querySelectorAll('.uk-sheet-overlay').forEach(o => o.remove())
  goToTransactionsByCategory(catId)
}

// Keeps Tab/Shift+Tab cycling inside `container` (focus trap for modals).
function _trapFocus(e, container) {
  const all = [...container.querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.disabled && el.getClientRects().length)
  if (!all.length) return
  const at = all.indexOf(document.activeElement)
  if (at < 0 || (e.shiftKey ? at === 0 : at === all.length - 1)) {
    e.preventDefault()
    all[e.shiftKey ? all.length - 1 : 0].focus()
  }
}

// Escape and Tab belong to the window on top. A question asked over a window
// used to close both.
function _topOverlay() {
  const open = document.querySelectorAll('.modal-overlay.open')
  return open[open.length - 1] || null
}

// The same control after its part of the screen was drawn again. One that should
// be found carries an id or a data-key.
function _twinOf(el) {
  if (!el || el.isConnected) return el
  return el.id ? document.getElementById(el.id) : el.dataset.key ? document.querySelector(`[data-key="${CSS.escape(el.dataset.key)}"]`) : null
}

// A window that closes gives the focus back to what opened it. What it changed
// may have redrawn the screen, hence the second look.
function _returnFocus(el, closed = null) {
  if (!el?.focus || el === document.body) return
  if (el.isConnected) el.focus({ preventScroll: true })
  queueMicrotask(() => {
    const at = document.activeElement
    if (at === document.body || closed?.contains(at)) _twinOf(el)?.focus({ preventScroll: true })
  })
}

// The windows that are written in index.html; the ones made here handle their own.
document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('.modal-overlay').forEach(overlay => {
  const box = overlay.querySelector('.modal-box'), title = box.querySelector('h2')
  box.tabIndex = -1
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-modal', 'true')
  if (title) { title.id = title.id || overlay.id + 'Title'; box.setAttribute('aria-labelledby', title.id) }
  let opener = null, wasOpen = false
  overlay.addEventListener('focusin', e => { if (e.relatedTarget && !overlay.contains(e.relatedTarget)) opener = e.relatedTarget })
  new MutationObserver(() => {
    const isOpen = overlay.classList.contains('open')
    if (isOpen === wasOpen) return
    wasOpen = isOpen
    if (!isOpen) { _returnFocus(opener, overlay); opener = null }
    else if (!overlay.contains(document.activeElement)) { opener = document.activeElement; box.focus({ preventScroll: true }) }
  }).observe(overlay, { attributes: true, attributeFilter: ['class'] })
}))
document.addEventListener('keydown', e => {
  const top = _topOverlay()
  if (!top || !top.id || e.defaultPrevented) return
  if (e.key === 'Tab') _trapFocus(e, top)
  else if (e.key === 'Escape') top.querySelector('.modal-close')?.click()
})

// One form in one window, to add and to edit. `fields`:
//   { key, label, value, type: 'text' | 'number' | 'password' | 'lines' | 'select', options: [[value, text]], hint, half, money, show: values => bool }
// `check(values)` returns the text of an error. Resolves to the values, to
// { remove: true } when `remove` (a button's text) was pressed, or to null.
function formDialog({ title, fields, confirmText = 'שמירה', check = null, remove = '' }) {
  return new Promise(resolve => {
    let result = null
    const control = f => {
      const attrs = `id="form_${f.key}" ${f.placeholder ? `placeholder="${escAttr(f.placeholder)}"` : ''}`
      if (f.type === 'select') return `<select ${attrs}>${f.options.map(([v, text]) => `<option value="${escAttr(v)}" ${v === f.value ? 'selected' : ''}>${escHtml(text)}</option>`).join('')}</select>`
      if (f.type === 'lines') return `<textarea ${attrs} rows="3">${escHtml((f.value || []).join('\n'))}</textarea>`
      if (f.type === 'area') return `<textarea ${attrs} rows="5">${escHtml(f.value || '')}</textarea>`
      if (f.type === 'password') return `<input type="password" dir="ltr" ${attrs} autocomplete="${f.current ? 'current' : 'new'}-password">`
      return `<input type="text" ${attrs} ${f.money ? 'class="money-input"' : ''} ${f.type === 'number' ? 'inputmode="decimal" dir="ltr"' : ''} value="${escAttr(f.value ?? '')}" autocomplete="off">`
    }
    const sheet = UK_sheet({
      title, width: 'min(520px,95vw)', onClose: () => resolve(result),
      content: `<form class="form-sheet" novalidate>
        <div class="form-sheet-fields">${fields.map(f => `
          <div class="form-sheet-row ${f.half ? 'form-sheet-half' : ''}" data-key="${f.key}">
            <label class="form-label" for="form_${f.key}">${f.label}</label>${control(f)}${f.hint ? `<div class="form-hint">${f.hint}</div>` : ''}
          </div>`).join('')}</div>
        <p class="error-msg" role="alert"></p>
        <div class="form-sheet-foot">
          ${remove ? `<button type="button" class="btn-ghost form-sheet-remove">${remove}</button>` : ''}
          <button type="button" class="btn-ghost form-sheet-cancel">ביטול</button>
          <button type="submit" class="btn-primary">${confirmText}</button>
        </div>
      </form>`,
    })
    const form = sheet.box.querySelector('form')
    const values = () => Object.fromEntries(fields.map(f => {
      const raw = form.querySelector(`#form_${f.key}`).value
      return [f.key, f.type === 'number' ? parseAmountValue(raw) : f.type === 'lines' ? raw.split('\n').map(s => s.trim()).filter(Boolean) : raw.trim()]
    }))
    const sync = () => {
      const v = values()
      fields.forEach(f => { if (f.show) form.querySelector(`[data-key="${f.key}"]`).hidden = !f.show(v) })
    }
    form.addEventListener('change', sync)
    form.addEventListener('submit', e => {
      e.preventDefault()
      const v = values()
      // A sum that cannot be read is not an empty one.
      const unread = fields.find(f => f.type === 'number' && v[f.key] === null && form.querySelector(`#form_${f.key}`).value.trim() && (!f.show || f.show(v)))
      const error = unread ? `${unread.label}: צריך מספר` : check?.(v) || ''
      form.querySelector('.error-msg').textContent = error
      if (error) return
      result = v
      sheet.close()
    })
    form.querySelector('.form-sheet-cancel').onclick = () => sheet.close()
    const removeBtn = form.querySelector('.form-sheet-remove')
    if (removeBtn) removeBtn.onclick = () => { result = { remove: true }; sheet.close() }
    sync()
  })
}

// ===== PROMPT DIALOG =====
// Promise-based replacement for blocking prompt(). Resolves the entered string,
// or null on cancel/ESC/backdrop. Mirrors confirmDialog's focus + trap handling.
function promptDialog(message, opts = {}) {
  const {
    defaultValue = '',
    multiline = false,
    placeholder = '',
    confirmText = 'אישור',
    cancelText = 'ביטול',
    title = '',
  } = opts
  return new Promise(resolve => {
    const lastFocused = document.activeElement
    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay open'
    overlay.style.zIndex = '1200'

    const box = document.createElement('div')
    box.className = 'modal-box'
    box.style.width = 'min(440px,95vw)'
    box.setAttribute('role', 'dialog')
    box.setAttribute('aria-modal', 'true')

    if (title) {
      const h = document.createElement('div')
      h.className = 'modal-header'
      h.innerHTML = '<h2></h2>'
      const heading = h.querySelector('h2')
      heading.innerHTML = moneyHTML(title)
      heading.id = 'promptDlgTitle' + Date.now()
      box.setAttribute('aria-labelledby', heading.id)
      box.appendChild(h)
    }

    const label = document.createElement('label')
    label.className = 'form-label'
    label.style.cssText = 'display:block;white-space:pre-line;margin-bottom:.5rem'
    label.innerHTML = moneyHTML(message)
    box.appendChild(label)

    const field = document.createElement(multiline ? 'textarea' : 'input')
    if (!multiline) field.type = 'text'
    if (multiline) field.rows = 4
    field.value = defaultValue
    if (placeholder) field.placeholder = placeholder
    label.appendChild(field)

    const actions = document.createElement('div')
    actions.style.cssText = 'display:flex;gap:.6rem;justify-content:flex-end;margin-top:1.25rem'
    const cancelBtn = document.createElement('button')
    cancelBtn.className = 'btn-ghost'
    cancelBtn.textContent = cancelText
    const okBtn = document.createElement('button')
    okBtn.className = 'btn-primary'
    okBtn.textContent = confirmText
    actions.appendChild(cancelBtn)
    actions.appendChild(okBtn)
    box.appendChild(actions)
    overlay.appendChild(box)

    const close = val => {
      document.removeEventListener('keydown', onKey)
      overlay.remove()
      _returnFocus(lastFocused)
      resolve(val)
    }
    const onKey = e => {
      if (_topOverlay() !== overlay) return
      if (e.key === 'Escape') { close(null); return }
      if (e.key === 'Enter' && e.target === field && !multiline) { close(field.value); return }
      if (e.key === 'Tab') _trapFocus(e, box)
    }
    overlay.addEventListener('click', e => { if (e.target === overlay) close(null) })
    cancelBtn.onclick = () => close(null)
    okBtn.onclick = () => close(field.value)
    document.addEventListener('keydown', onKey)

    document.body.appendChild(overlay)
    field.focus()
    field.select && field.select()
  })
}

// ===== INLINE VALIDATION =====
function markInvalid(input, msg) {
  if (!input) return
  input.classList.add('input-invalid')
  let hint = input.parentElement && input.parentElement.querySelector(':scope > .field-error')
  if (!hint) {
    hint = document.createElement('div')
    hint.className = 'field-error'
    input.insertAdjacentElement('afterend', hint)
  }
  hint.textContent = msg || ''
  input.addEventListener('input', () => clearInvalid(input), { once: true })
  input.addEventListener('change', () => clearInvalid(input), { once: true })
}
function clearInvalid(input) {
  if (!input) return
  input.classList.remove('input-invalid')
  const hint = input.parentElement && input.parentElement.querySelector(':scope > .field-error')
  if (hint) hint.remove()
}

// ===== EMPTY STATE =====
// Guided empty/first-run placeholder with optional CTA buttons.
//   emptyStateHTML({ icon: uiIcon('download', 30), title:'אין עסקאות', text:'...', actions:[
//     { label:'ייבוא קובץ', onclick:"navigate('import')", primary:true } ]})
function emptyStateHTML({ icon = '', title = '', text = '', actions = [] } = {}) {
  const btns = actions.map(a =>
    `<button class="${a.primary ? 'btn-primary' : 'btn-ghost'}" onclick="${a.onclick}">${a.label}</button>`
  ).join('')
  return `<div class="empty-state">
    ${icon ? `<div class="empty-state-icon">${icon}</div>` : ''}
    ${title ? `<div class="empty-state-title">${title}</div>` : ''}
    ${text ? `<div class="empty-state-text">${text}</div>` : ''}
    ${btns ? `<div class="empty-state-actions">${btns}</div>` : ''}
  </div>`
}

// Redraws part of a screen without losing the field the person stands in.
function keepFocus(container, redraw) {
  const el = container.contains(document.activeElement) ? document.activeElement : null
  redraw()
  const next = _twinOf(el)
  if (!next || next === el) return
  next.focus({ preventScroll: true })
  if (next.select) next.select()
}

// ===== CHART COLOURS =====
// Single source of truth mirroring the CSS tokens, so chart styling stops
// scattering hardcoded hex across dashboard.js / analysis.js.
const CHART_COLORS = {
  income:    '#2dd4a0',
  incomeBg:  'rgba(45,212,160,.55)',
  expense:   '#fb6a86',
  expenseBg: 'rgba(251,106,134,.55)',
  accent:    '#4f8bff',
  accentBg:  'rgba(79,139,255,.65)',
  refund:    '#38bdf8',
  refundBg:  'rgba(56,189,248,.55)',
  muted:     '#828c9f',
  mutedBg:   'rgba(100,116,139,.4)',
  grid:      'rgba(255,255,255,0.06)',
  ticks:     '#a3acbd',
  surface:   '#0c0d11',
  font:      'Heebo, sans-serif',
}

// The accent colour fading out under a line.
function chartFade(ctx, height) {
  const g = ctx.createLinearGradient(0, 0, 0, height)
  g.addColorStop(0, _UK_hexToRgba(CHART_COLORS.accent, .35))
  g.addColorStop(1, _UK_hexToRgba(CHART_COLORS.accent, 0))
  return g
}

// Every chart is drawn through here, so one that fails — library missing, bad
// data — leaves a line of text in its place and the rest of the screen goes on.
// `config` may be a function of the 2D context, for gradients.
function drawChart(canvasId, config) {
  const canvas = document.getElementById(canvasId)
  if (!canvas) return null
  canvas.parentNode.querySelector('.chart-missing')?.remove()
  canvas.style.display = ''
  try {
    Chart.getChart(canvas)?.destroy()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) Chart.defaults.animation = false
    const ctx = canvas.getContext('2d')
    return new Chart(ctx, typeof config === 'function' ? config(ctx) : config)
  } catch (err) {
    console.warn('Chart not drawn:', canvasId, err)
    canvas.style.display = 'none'
    canvas.insertAdjacentHTML('afterend', '<p class="chart-missing">הגרף לא נטען. המספרים במסך מלאים.</p>')
    return null
  }
}

// Income, expenses and refunds by month: dashboard and analysis, both layouts.
function drawFlowChart(canvasId, months, { small = false } = {}) {
  const sums = months.map(m => ({ inc: sumIncome(m.txs), exp: sumExpenses(m.txs), ref: sumRefunds(m.txs) }))
  const bar = (label, key) => ({ type: 'bar', label, data: sums.map(s => s[key]), borderRadius: small ? 5 : 6, borderSkipped: false,
    backgroundColor: CHART_COLORS[{ inc: 'incomeBg', exp: 'expenseBg', ref: 'refundBg' }[key]] })
  const font = { family: CHART_COLORS.font, size: small ? 10 : 11 }
  const axis = { ticks: { color: CHART_COLORS.ticks, font }, border: { display: false } }
  return drawChart(canvasId, ctx => ({
    data: {
      labels: months.map(m => monthShort(m.month)),
      datasets: [
        bar('הכנסות', 'inc'), bar('הוצאות', 'exp'),
        // Only when there are any: an empty series still takes a place in the legend.
        ...(sums.some(s => s.ref > 0) ? [bar('החזרים', 'ref')] : []),
        { type: 'line', label: 'נטו', data: sums.map(s => s.inc - s.exp + s.ref), borderColor: CHART_COLORS.accent, backgroundColor: chartFade(ctx, small ? 200 : 280),
          borderWidth: 2.5, tension: 0.45, fill: true, hidden: true, pointRadius: small ? 3 : 4, pointBackgroundColor: CHART_COLORS.accent },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: CHART_COLORS.ticks, font, boxWidth: small ? 10 : 12, padding: small ? 12 : 16 } },
        tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${formatCurrencyPlain(c.raw)}` } },
      },
      scales: { x: { ...axis, grid: { display: false } }, y: { ...axis, ticks: { ...axis.ticks, callback: formatAxisMoney }, grid: { color: CHART_COLORS.grid } } },
    },
  }))
}

// A row of figures: { label, text, tone, icon, tip }.
function statTilesHTML(tiles) {
  return tiles.map(s => `
    <div class="bento-stat" title="${escAttr(s.tip || '')}">
      <div class="bento-stat-icon tone-${s.tone}">${uiIcon(s.icon, 18)}</div>
      <div class="bento-stat-label">${s.label}</div>
      <div class="bento-stat-value ${s.tone}-color">${s.text}</div>
    </div>`).join('')
}

// One category: name, amount, share of the whole. A press lists its transactions.
function catBarHTML({ catId, name, color, total }, whole, tag = '') {
  return `<button type="button" class="cat-bar" onclick="goToTransactionsByCategory('${catId}')">
    <span class="cat-bar-header"><span>${escHtml(name)}${tag}</span><span class="cat-bar-vals">${formatCurrency(total)}<span class="cat-bar-pct">${_catSharePct(total, whole)}</span></span></span>
    <span class="cat-bar-track"><span class="cat-bar-fill" style="width:${whole > 0 ? Math.round(total / whole * 100) : 0}%;background:${color}"></span></span>
  </button>`
}

// Share of a whole. Tiny rows would all read "0.0%", as if nothing was spent.
function _catSharePct(total, whole) {
  if (!(whole > 0)) return ''
  const pct = total / whole * 100
  return pct > 0 && pct < 0.1 ? '\u2066<0.1%\u2069' : pct.toFixed(1) + '%'
}

// Two right answers to "how much did I spend": what left the bank, and what was
// bought. Whoever sees both numbers is told why.
function spendingGapNote(periodTx, purchases) {
  const bank = sumExpenses(periodTx)
  if (Math.abs(bank - purchases) < 1) return ''
  const why = purchases > bank ? 'ההפרש הוא קניות בכרטיס שהתשלום עליהן לא נמצא בבנק בתקופה הזו, או זיכויים שקוזזו מהחיוב'
    : 'ההפרש הוא עמלות כרטיס, או תשלום על קניות ששויכו לתקופה אחרת'
  return `<p class="gap-note">סך הכול ${formatCurrency(purchases)} לפי הקניות עצמן. מהבנק ירדו ${formatCurrency(bank)}. ${why}.</p>`
}

// Text on a canvas does not switch to the font when it arrives; draw once more.
document.fonts?.ready.then(() => {
  if (typeof Chart !== 'undefined') Object.values(Chart.instances).forEach(c => c.update('none'))
})

// ===== SIDE PANEL =====
// A side panel stays in view. One taller than the window goes with the page
// until its end shows, and stops there, with no scrolling of its own.
window.addEventListener('scroll', () => {
  for (const el of document.querySelectorAll('.screen.active :is(.side-panel, .tx-side)'))
    if (el.offsetHeight) el.style.top = `${Math.min(24, window.innerHeight - el.offsetHeight - 24)}px`
}, { passive: true })

// ===== SPREADSHEET LIBRARIES =====
// About 1.4 MB, needed only to open or write a spreadsheet, so they load on
// first use. Two builds on purpose — docs/dev/reports.md.
const _scriptLoads = new Map()
function _loadScript(src) {
  if (!_scriptLoads.has(src)) _scriptLoads.set(src, new Promise((res, rej) => {
    const el = document.createElement('script')
    el.src = src
    el.onload = res
    el.onerror = () => { _scriptLoads.delete(src); el.remove(); rej(new Error('רכיב האקסל לא נטען. כדאי לרענן את הדף ולנסות שוב')) }
    document.head.appendChild(el)
  }))
  return _scriptLoads.get(src)
}

// Reads statements. Stays the value of window.XLSX.
async function loadXlsx() {
  if (!window.XLSX) await _loadScript('vendor/xlsx-0.20.3.min.js')
  return window.XLSX
}

// Writes the styled report. It claims window.XLSX too, so that is handed back.
async function loadXlsxStyle() {
  if (!window.XLSX_STYLE) {
    const plain = window.XLSX
    await _loadScript('vendor/xlsx-js-style-1.2.0.min.js')
    window.XLSX_STYLE = window.XLSX
    window.XLSX = plain
  }
  return window.XLSX_STYLE
}
