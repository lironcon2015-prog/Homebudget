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
// snapshot taken before a person's choice, a new version or a repair replaced data
// (the lifeline). 'pre-pull' — an ordinary sync download — is not one of those: with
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
    if (/^(pre-restore|pre-dates|pre-update|pre-merge|cloud-replaced)/.test(String(m.reason || ''))) { keep.add(m.id); continue }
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

// ===== WHAT BOTH DEVICES LAST HAD =====
// The data as of the last sync, the starting point of a merge (merge.js). A database
// of its own: it is not a copy to restore from, and is not thinned with them.
function _syncBaseStore(mode, act) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    const open = indexedDB.open('finSyncBase', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('base')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('base', mode), req = act(tx.objectStore('base'))
      tx.oncomplete = () => { open.result.close(); resolve(req.result) }
      tx.onerror = tx.onabort = () => { open.result.close(); reject(tx.error) }
    }
  })
}
// Without it the next conflict is a choice between two whole versions, as it used to be.
const saveSyncBase = (at, json) => _syncBaseStore('readwrite', s => s.put({ at, json }, 'last')).catch(e => console.warn('sync base not saved:', e))
const loadSyncBase = () => _syncBaseStore('readonly', s => s.get('last')).catch(() => null)

// ===== RESTORE =====
async function restoreLocalSnapshot(id) {
  const metas = await listLocalSnapshots()
  const meta = metas.find(m => m.id === id)
  if (!meta) { toast('העותק כבר לא קיים', { type: 'error' }); return }
  const when = formatDateTime(meta.createdAt)
  const ok = await confirmDialog(
    `לחזור למצב של ${when} (${countOf(meta.txCount, 'עסקה אחת', 'עסקאות')})? לפני כן יישמר עותק של המצב הנוכחי.`,
    { danger: true, confirmText: 'שחזור', title: 'שחזור עותק' })
  if (!ok) return
  const data = await _snapGetPayload(id)
  if (typeof validateBackupData === 'function' && !validateBackupData(data)) {
    toast('העותק הזה פגום. לא שוחזר דבר', { type: 'error' }); return
  }
  // Safety net: the current state becomes a snapshot BEFORE it's replaced.
  await writeLocalSnapshot('pre-restore-local')
  if (!applyBackupData(data)) return
  toast('הנתונים שוחזרו. הדף נטען מחדש…', { type: 'success' })
  setTimeout(() => location.reload(), 1200)
}

// ===== SETTINGS UI =====
const _SNAP_REASON_LABEL = {
  'auto': 'אוטומטי', 'manual': 'ידני', 'exit': 'ביציאה',
  'pre-restore-drive': 'לפני שחזור מהענן', 'pre-restore-local': 'לפני שחזור מקובץ או מגיבוי מקומי',
  'pre-pull': 'לפני עדכון מהענן', 'pre-merge': 'לפני מיזוג עם המכשיר האחר', 'cloud-replaced': 'הגרסה שהוחלפה בענן',
  'pre-billing-month-migration': 'לפני עדכון מבנה הנתונים', 'pre-update': 'לפני עדכון גרסה', 'pre-dates': 'לפני תיקון תאריכים מקובצי אקסל',
}

async function renderLocalSnapshots() {
  const summary = document.getElementById('localSnapshotsSummary')
  if (!summary) return
  let metas = []
  try { metas = await listLocalSnapshots() } catch (e) {
    summary.textContent = 'הדפדפן הזה לא מאפשר לשמור עותקים'
    return
  }
  summary.textContent = metas.length ? `${countOf(metas.length, 'עותק אחד', 'עותקים')}, האחרון מ-${formatDateTime(metas[0].createdAt)}` : 'עוד אין עותקים'
  _fillList('localSnapshotsList', metas.map(m => _setRow({
    name: formatDateTime(m.createdAt),
    sub: `${_SNAP_REASON_LABEL[m.reason] || ''} · ${countOf(m.txCount, 'עסקה אחת', 'עסקאות')}`,
    action: `<button class="btn-ghost btn-sm" onclick="restoreLocalSnapshot('${m.id}')">שחזור</button>`,
  })).join(''), 'העותק הראשון נשמר אחרי השינוי הבא.')
}

async function createLocalSnapshotNow() {
  const meta = await writeLocalSnapshot('manual')
  toast(meta ? 'העותק נשמר' : 'אין עדיין נתונים לשמור', { type: meta ? 'success' : 'info' })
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
