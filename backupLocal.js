// ===== LOCAL SNAPSHOTS (IndexedDB) =====
// Safety net under localStorage: rolling snapshots of the full backup payload
// (collectBackupData) written into IndexedDB, which has a far larger quota and
// survives localStorage pressure. Purely additive — the app's read path never
// touches this layer; it exists so "restore" is always possible after a bad
// sync, a destructive restore, or storage corruption.
//
// Retention: nothing outlives SNAP_RETENTION_DAYS (one week) except a small
// safety floor — the 2 newest snapshots survive regardless of age, so a
// dormant install always has something to restore from. Inside the window:
// the newest SNAP_KEEP_RECENT, the first snapshot of each day, and every
// snapshot taken because a person chose to replace data (the "undo my restore"
// lifeline). 'pre-pull' — an ordinary sync download — is not one of those: with
// two devices in daily use it would keep a full copy per download.
//
// Storage layout: two stores so listing stays cheap —
//   meta:    { id, createdAt, reason, txCount, accCount, bytes }
//   payload: { id, data }   (the full backup JSON)

const SNAP_DB_NAME = 'finSnapshots'
const SNAP_KEEP_RECENT = 10
const SNAP_RETENTION_DAYS = 7
const SNAP_SAFETY_FLOOR = 2
const SNAP_DEBOUNCE_MS = 30000

let _snapDebounceTimer = null

function _snapOpenDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    const req = indexedDB.open(SNAP_DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('payload')) db.createObjectStore('payload', { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function _snapTx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['meta', 'payload'], mode)
    const out = fn(tx.objectStore('meta'), tx.objectStore('payload'))
    tx.oncomplete = () => resolve(out)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('IDB transaction aborted'))
  })
}

function _snapReq(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function listLocalSnapshots() {
  const db = await _snapOpenDb()
  try {
    const metas = await _snapReq(db.transaction('meta').objectStore('meta').getAll())
    return (metas || []).sort((a, b) => b.createdAt - a.createdAt)
  } finally { db.close() }
}

// reason: one of the keys of _SNAP_REASON_LABEL.
// `payload` stores something other than the current state — the cloud version a
// sync is about to replace.
//
// Snapshots queue behind each other: one that was already being written used to
// make the next call a silent no-op, and the next call is sometimes the one
// standing between a restore and the data it replaces.
let _snapQueue = Promise.resolve()
function writeLocalSnapshot(reason = 'auto', payload = null) {
  if (typeof collectBackupData !== 'function') return Promise.resolve(null)
  const run = _snapQueue.then(() => _snapWrite(reason, payload || collectBackupData()))
  _snapQueue = run
  return run
}

async function _snapWrite(reason, data) {
  try {
    // Nothing worth snapshotting on a completely empty install.
    if (!(data.transactions?.length || data.accounts?.length)) return null
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const meta = {
      id,
      createdAt: Date.now(),
      reason,
      txCount: data.transactions?.length || 0,
      accCount: data.accounts?.length || 0,
      bytes: JSON.stringify(data).length,
    }
    const db = await _snapOpenDb()
    try {
      await _snapTx(db, 'readwrite', (m, p) => { m.put(meta); p.put({ id, data }) })
      await _snapPrune(db)
    } finally { db.close() }
    return meta
  } catch (e) {
    console.error('local snapshot failed:', e)
    return null
  }
}

async function _snapPrune(db) {
  const metas = (await _snapReq(db.transaction('meta').objectStore('meta').getAll()) || [])
    .sort((a, b) => b.createdAt - a.createdAt)
  const keep = new Set()
  metas.slice(0, SNAP_SAFETY_FLOOR).forEach(m => keep.add(m.id))
  const cutoff = Date.now() - SNAP_RETENTION_DAYS * 86400000
  const inWindow = metas.filter(m => m.createdAt >= cutoff)
  inWindow.slice(0, SNAP_KEEP_RECENT).forEach(m => keep.add(m.id))
  const seenDays = new Set()
  for (const m of inWindow) {
    if (/^(pre-restore|pre-dates|cloud-replaced)/.test(String(m.reason || ''))) { keep.add(m.id); continue }
    const day = new Date(m.createdAt).toDateString()
    if (!seenDays.has(day)) { seenDays.add(day); keep.add(m.id) }
  }
  const drop = metas.filter(m => !keep.has(m.id)).map(m => m.id)
  if (drop.length) await _snapTx(db, 'readwrite', (m, p) => { drop.forEach(id => { m.delete(id); p.delete(id) }) })
}

async function _snapGetPayload(id) {
  const db = await _snapOpenDb()
  try {
    const rec = await _snapReq(db.transaction('payload').objectStore('payload').get(id))
    return rec ? rec.data : null
  } finally { db.close() }
}

// Debounced auto-snapshot — wired into DB.set via _onLocalSnapshotKeyWrite.
function _onLocalSnapshotKeyWrite(key) {
  if (typeof _isBackupKey === 'function' && !_isBackupKey(key)) return
  if (_snapDebounceTimer) clearTimeout(_snapDebounceTimer)
  _snapDebounceTimer = setTimeout(() => { _snapDebounceTimer = null; writeLocalSnapshot('auto') }, SNAP_DEBOUNCE_MS)
}

// ===== RESTORE =====
async function restoreLocalSnapshot(id) {
  const metas = await listLocalSnapshots()
  const meta = metas.find(m => m.id === id)
  if (!meta) { toast('הגיבוי לא נמצא', { type: 'error' }); return }
  const when = formatDateTime(meta.createdAt)
  const ok = await confirmDialog(
    `לשחזר את הנתונים מגיבוי מקומי מ-${when} (${meta.txCount} עסקאות)?\nהמצב הנוכחי יישמר כגיבוי נוסף לפני השחזור.`,
    { danger: true, confirmText: 'שחזר', title: 'שחזור מגיבוי מקומי' })
  if (!ok) return
  const data = await _snapGetPayload(id)
  if (typeof validateBackupData === 'function' && !validateBackupData(data)) {
    toast('הגיבוי הזה פגום — לא בוצע שחזור', { type: 'error' }); return
  }
  // Safety net: the current state becomes a snapshot BEFORE it's replaced.
  await writeLocalSnapshot('pre-restore-local')
  if (!applyBackupData(data)) return
  toast('שוחזר מגיבוי מקומי — מרענן…', { type: 'success' })
  setTimeout(() => location.reload(), 1200)
}

// ===== SETTINGS UI =====
const _SNAP_REASON_LABEL = {
  'auto': 'אוטומטי', 'manual': 'ידני', 'exit': 'ביציאה',
  'pre-restore-drive': 'לפני שחזור מהענן', 'pre-restore-local': 'לפני שחזור מקובץ או מגיבוי מקומי',
  'pre-pull': 'לפני עדכון מהענן', 'cloud-replaced': 'הגרסה שהוחלפה בענן',
  'pre-billing-month-migration': 'לפני עדכון מבנה הנתונים', 'pre-dates': 'לפני תיקון תאריכים מקובצי אקסל',
}

async function renderLocalSnapshots() {
  const el = document.getElementById('localSnapshotsList')
  if (!el) return
  const summary = document.getElementById('localSnapshotsSummary')
  let metas = []
  try { metas = await listLocalSnapshots() } catch (e) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:.85rem">גיבוי מקומי לא זמין בדפדפן זה.</p>'
    return
  }
  if (summary) summary.textContent = `הצג רשימת גיבויים (${metas.length})`
  if (metas.length === 0) {
    el.innerHTML = '<p style="color:var(--text-muted);font-size:.85rem">אין עדיין גיבויים מקומיים — נוצרים אוטומטית אחרי כל שינוי.</p>'
    return
  }
  const fmtKb = b => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB')
  el.innerHTML = metas.map(m => `
    <div class="list-item" style="gap:.5rem;flex-wrap:wrap">
      <div style="flex:1;min-width:180px">
        <div class="list-item-name">${formatDateTime(m.createdAt)}</div>
        <div class="list-item-sub">${_SNAP_REASON_LABEL[m.reason] || escHtml(m.reason || '')} · ${m.txCount} עסקאות · ${fmtKb(m.bytes || 0)}</div>
      </div>
      <button class="btn-ghost" style="font-size:.8rem;padding:.35rem .75rem" onclick="restoreLocalSnapshot('${m.id}')">↩ שחזר</button>
    </div>`).join('')
}

async function createLocalSnapshotNow() {
  const meta = await writeLocalSnapshot('manual')
  toast(meta ? 'נוצר גיבוי מקומי' : 'אין נתונים לגבות', { type: meta ? 'success' : 'info' })
  renderLocalSnapshots()
}

// ===== INIT =====
document.addEventListener('DOMContentLoaded', () => {
  // Ask the browser not to evict our storage under pressure (iOS/Android
  // PWAs). Best-effort; ignored where unsupported.
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {})
  } catch (e) {}

  // One snapshot per day guaranteed even without writes.
  setTimeout(async () => {
    try {
      const metas = await listLocalSnapshots()
      const today = new Date().toDateString()
      if (!metas.some(m => new Date(m.createdAt).toDateString() === today)) writeLocalSnapshot('auto')
    } catch (e) {}
  }, 4000)

  // Leaving the page: flush a pending Drive push (best-effort — the browser
  // may kill it) and capture a final local snapshot if writes are pending.
  const flush = () => {
    if (typeof _driveDirty !== 'undefined' && _driveDirty && _driveToken) driveSync().catch(() => {})
    if (_snapDebounceTimer) {
      clearTimeout(_snapDebounceTimer)
      _snapDebounceTimer = null
      writeLocalSnapshot('exit')
    }
  }
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush() })
})
