// ===== MOBILE SHELL =====
// Chrome + shared helpers for the native mobile layer (Dark Glass). The bottom
// tab bar / FAB live in index.html (mobile-only via CSS); this file owns the
// "More" launcher and small markup helpers reused by the M_* screen renderers.
// All state hangs off the single MOBILE namespace to keep the global surface tiny.
const MOBILE = { moreSheet: null, periodSheet: null }

// Secondary screens that don't get a primary tab — reached from the "עוד" tab.
const M_MORE_ITEMS = [
  { screen: 'budget',    icon: 'percent' },
  { screen: 'recurring', icon: 'refresh' },
  { screen: 'property',  icon: 'home' },
  { screen: 'import',    icon: 'download' },
  { screen: 'settings',  icon: 'gear' },
]

function M_openMore() {
  if (typeof UK_haptic === 'function') UK_haptic('tap')
  const rows = M_MORE_ITEMS.map(it => `
    <button class="m-more-row" onclick="M_navMore('${it.screen}')">
      <span class="m-more-ic">${uiIcon(it.icon, 18)}</span>
      <span class="m-more-label">${SCREEN_NAMES[it.screen]}</span>
      <span class="m-more-chev">‹</span>
    </button>`).join('')
  const driveOn = (typeof _driveToken !== 'undefined' && _driveToken)
  const driveRow = `
    <button class="m-more-row" onclick="M_openDriveBackup()">
      <span class="m-more-ic">${uiIcon('cloud', 18)}</span>
      <span class="m-more-label">גיבוי וסנכרון (Google Drive)</span>
      <span class="m-more-status ${driveOn ? 'pos' : ''}">${driveOn ? 'מחובר ✓' : 'לא מחובר'}</span>
    </button>`
  const content = `<div class="m-more-list">${rows}${driveRow}</div>`
  if (typeof UK_sheet === 'function') {
    MOBILE.moreSheet = UK_sheet({ title: 'עוד', content })
  } else {
    navigate('settings')
  }
}

function M_navMore(screen) {
  if (MOBILE.moreSheet) { MOBILE.moreSheet.close(); MOBILE.moreSheet = null }
  navigate(screen)
}

// Jump straight to Settings → Backup (Drive sign-in / sync) from the More sheet.
function M_openDriveBackup() {
  if (MOBILE.moreSheet) { MOBILE.moreSheet.close(); MOBILE.moreSheet = null }
  openSettingsTab('backup')
}

// ===== SHARED MARKUP HELPERS =====
// Drive sync indicator — same .sync-status element the desktop navbar uses, so
// _setSyncStatus() (which targets ALL .sync-status) fills it in and wires its
// click to whatever the current state calls for.
function M_syncBadge() {
  return `<button type="button" class="sync-status m-sync" style="display:none"></button>`
}

// Repaint a freshly-rendered badge from the last known sync state.
function M_repaintSync() {
  if (typeof _setSyncStatus === 'function' && typeof _syncState !== 'undefined') _setSyncStatus(_syncState, _syncDetail)
}

// Sticky top bar for a mobile screen: title + sync badge + right-side actions.
// The באג/רעיון feedback dock rides here too — the M_* renderers replace each
// screen's markup (no .page-header), so without this mobile users would have
// no way to file feedback.
function M_topbar(title, actionsHTML = '') {
  const fbDock = (typeof FEEDBACK_DOCK_HTML !== 'undefined') ? FEEDBACK_DOCK_HTML : ''
  return `<header class="m-topbar">
    <h1 class="m-topbar-title">${title}</h1>
    <div class="m-topbar-actions">${fbDock}${M_syncBadge()}${actionsHTML}</div>
  </header>`
}

// The screens that have no layout of their own on the phone open with the same bar.
document.addEventListener('DOMContentLoaded', () => {
  if (!IS_MOBILE_UI) return
  document.querySelectorAll('.page-header').forEach(h => { h.outerHTML = M_topbar(SCREEN_NAMES[h.closest('.screen').id.slice('screen-'.length)]) })
})

// Section header with optional trailing link/control.
function M_sectionHead(title, rightHTML = '') {
  return `<div class="m-section-head"><h2>${title}</h2>${rightHTML}</div>`
}

// ===== PERIOD BAR =====
// Compact native period control: 3 quick presets + an "עוד" button that opens a
// sheet with every other preset and a custom range. Reuses the engine's
// periodPresets()/getActivePeriod()/setActivePeriod(). The onChange callback is
// stashed on the container element so the inline handlers can reach it.
const M_PERIOD_QUICK = ['this_month', 'last_month', 'last_3m']

function M_renderPeriodBar(containerId, onChange) {
  const el = document.getElementById(containerId)
  if (!el) return
  el._onChange = onChange
  const active = getActivePeriod()
  const presets = periodPresets()
  const quick = M_PERIOD_QUICK.map(k => presets.find(p => p.key === k)).filter(Boolean)
  const isQuick = quick.some(p => p.key === active.key)
  el.innerHTML = `<div class="m-period-bar">
    ${quick.map(p => `<button class="m-period-chip ${active.key === p.key ? 'active' : ''}" onclick="M_setPeriod('${p.key}','${containerId}')">${p.short || p.label}<small>${periodMonthsText(p)}</small></button>`).join('')}
    <button class="m-period-chip m-period-more ${isQuick ? '' : 'active'}" onclick="M_openPeriodMore('${containerId}')">${isQuick ? 'עוד' : 'אחר'} ▾</button>
  </div>${isQuick ? '' : `<div class="m-period-note">${active.key === 'custom' ? '' : active.label + ' · '}${isDayRange(active) || active.key === 'custom' && active.label === 'כל התקופות' ? active.label : periodMonthsText(active)}${isDayRange(active) ? ' · לפי תאריך העסקה' : ''}</div>`}`
}

function M_setPeriod(key, containerId) {
  const p = periodPresets().find(x => x.key === key)
  if (!p) return
  setActivePeriod(p)
  if (typeof UK_haptic === 'function') UK_haptic('tap')
  const el = document.getElementById(containerId)
  const cb = el && el._onChange
  M_renderPeriodBar(containerId, cb)
  if (cb) cb(p)
}

function M_openPeriodMore(containerId) {
  if (typeof UK_sheet !== 'function') return
  const active = getActivePeriod()
  const rest = periodPresets().filter(p => !M_PERIOD_QUICK.includes(p.key))
  const rows = rest.map(p => `
    <button class="m-more-row" onclick="M_pickPeriodMore('${p.key}','${containerId}')">
      <span class="m-more-label">${p.label}<small>${periodMonthsText(p)}</small></span>
      ${active.key === p.key ? '<span class="pos">✓</span>' : '<span class="m-more-chev">‹</span>'}
    </button>`).join('')
  const custom = `
    <div class="m-period-custom">
      <label class="form-label">טווח מותאם</label>
      <div class="m-amt-range">
        <input id="mPerStart" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" aria-label="מתאריך" value="${_isoToDmy(active.start || '')}" oninput="_onDateMaskInput(this)">
        <input id="mPerEnd" inputmode="numeric" maxlength="10" placeholder="dd/mm/yyyy" aria-label="עד תאריך" value="${_isoToDmy(active.end || '')}" oninput="_onDateMaskInput(this)">
      </div>
      <div id="mPerError" class="error-msg" role="alert"></div>
      <button class="btn-primary" style="width:100%;margin-top:.5rem" onclick="M_applyCustomPeriod('${containerId}')">הצגת הטווח</button>
    </div>`
  MOBILE.periodSheet = UK_sheet({ title: 'תקופה', content: `<div class="m-more-list">${rows}</div>${custom}` })
}

function M_pickPeriodMore(key, containerId) {
  if (MOBILE.periodSheet) { MOBILE.periodSheet.close(); MOBILE.periodSheet = null }
  M_setPeriod(key, containerId)
}

function M_applyCustomPeriod(containerId) {
  const { period: p, error } = parseCustomPeriod(document.getElementById('mPerStart').value, document.getElementById('mPerEnd').value)
  document.getElementById('mPerError').textContent = error || ''
  if (error) return
  setActivePeriod(p)
  if (MOBILE.periodSheet) { MOBILE.periodSheet.close(); MOBILE.periodSheet = null }
  const el = document.getElementById(containerId)
  const cb = el && el._onChange
  M_renderPeriodBar(containerId, cb)
  if (cb) cb(p)
}
