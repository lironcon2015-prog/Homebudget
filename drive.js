const DRIVE_CLIENT_ID = '702808266000-m1gro990l5uflm9o5jj56ut6n0b760il.apps.googleusercontent.com'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const DRIVE_FILE_NAME = 'finance-app-backup.json'
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files'
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'
const GIS_SRC = 'https://accounts.google.com/gsi/client'

// '1' = this device holds changes the cloud has not received, '0' = it does
// not, missing = never tracked (an install from before the flag existed). Kept
// in localStorage and not only in memory: a change made offline has to survive
// closing the app, or the next connect replaces it with the cloud's copy.
const DRIVE_DIRTY_KEY = 'driveDirty'
const DRIVE_PUSH_DELAY_MS = 5000
const DRIVE_RECHECK_MS = 5 * 60 * 1000        // on returning to the app
const DRIVE_RETRY_MS = [30000, 120000, 600000] // after a failed sync

let _pendingDriveAction = null
let _driveToken = null
let _driveTokenClient = null
let _silentSignInResolve = null
let _silentSignInPromise = null
let _syncState = 'off'   // last status — lets a freshly-rendered badge repaint itself
let _syncDetail = ''

// ===== SIGN-IN =====
function _gisReady() {
  return typeof google !== 'undefined' && !!google.accounts && !!google.accounts.oauth2
}

// The sign-in script is Google's and loads async, so it can be missing: a slow
// network, or a page opened offline — where the browser never retries it.
async function _ensureGis(timeoutMs = 5000) {
  for (let waited = 0; !_gisReady() && waited < timeoutMs; waited += 100) {
    if (waited === 1000 && navigator.onLine !== false && document.head) {
      const s = document.createElement('script')
      s.src = GIS_SRC
      s.async = true
      document.head.appendChild(s)
    }
    await new Promise(r => setTimeout(r, 100))
  }
  return _gisReady()
}

function _initDriveClient() {
  if (_driveTokenClient) return
  _driveTokenClient = google.accounts.oauth2.initTokenClient({
    client_id: DRIVE_CLIENT_ID,
    scope: DRIVE_SCOPE,
    callback: resp => {
      if (resp.error) { _driveSignInFailed('ההתחברות ל-Google נכשלה: ' + resp.error); return }
      _driveToken = resp.access_token
      _renderDriveUI()
      localStorage.setItem('driveAutoSync', '1')

      // Silent path → just resolve; the caller drives the next step.
      if (_silentSignInResolve) { _silentSignInResolve(true); return }

      const action = _pendingDriveAction
      _pendingDriveAction = null
      if (action === 'backup') driveBackup()
      else if (action === 'restore') driveRestore()
      else driveSync({ interactive: true })
    },
    // Popup blocked or closed. Without this a cancelled sign-in left the
    // pending action armed, and a later unrelated sign-in ran it.
    error_callback: () => _driveSignInFailed('ההתחברות ל-Google לא הושלמה'),
  })
}

function _driveSignInFailed(msg) {
  if (_silentSignInResolve) { _silentSignInResolve(false); return }
  _pendingDriveAction = null
  _showDriveStatus(msg, true)
  if (typeof toast === 'function') toast(msg, { type: 'error' })
}

function driveSignIn() {
  // Straight to the request when the script is ready: the popup only opens
  // while the click that asked for it is still "live".
  if (_gisReady()) { _initDriveClient(); _driveTokenClient.requestAccessToken(); return }
  _showDriveStatus('מתחבר ל-Google…', false)
  _ensureGis().then(ok => {
    if (!ok) { _driveSignInFailed('שירות ההתחברות של Google לא נטען. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.'); return }
    _initDriveClient()
    _driveTokenClient.requestAccessToken()
  })
}

function driveSignOut() {
  if (_driveToken && _gisReady()) google.accounts.oauth2.revoke(_driveToken)
  _driveToken = null
  localStorage.removeItem('driveAutoSync')
  _driveCancelTimers()
  _setSyncStatus('off')
  _renderDriveUI()
}

// One silent attempt at a time: several requests can hit an expired token
// together, and a second attempt used to take the first one's callback — which
// then never resolved.
function _silentDriveSignIn() {
  if (_silentSignInPromise) return _silentSignInPromise
  _silentSignInPromise = new Promise(resolve => {
    if (!_gisReady()) { resolve(false); return }
    const finish = ok => { _silentSignInResolve = null; resolve(ok) }
    _initDriveClient()
    _silentSignInResolve = finish
    setTimeout(() => { if (_silentSignInResolve === finish) finish(false) }, 5000)
    try { _driveTokenClient.requestAccessToken({ prompt: '' }) } catch { finish(false) }
  })
  _silentSignInPromise.then(() => { _silentSignInPromise = null })
  return _silentSignInPromise
}

function _renderDriveUI() {
  const off = document.getElementById('driveNotSignedIn')
  const on = document.getElementById('driveSignedIn')
  if (off) off.hidden = !!_driveToken
  if (on) on.hidden = !_driveToken
  if (_driveToken) _updateDriveLastInfo()
}

function _updateDriveLastInfo() {
  const el = document.getElementById('driveLastBackupInfo')
  if (!el) return
  const at = localStorage.getItem('driveLastUploadAt') || localStorage.getItem('driveBackupAt')
  const last = at ? 'גיבוי אחרון: ' + formatDateTime(at) : 'טרם גובה לענן'
  el.textContent = _driveDirty ? last + ' · יש שינויים שעוד לא הועלו' : last
}

function _showDriveStatus(msg, isErr) {
  const el = document.getElementById('driveStatus')
  if (!el) return
  el.textContent = msg
  el.style.color = isErr ? 'var(--expense)' : 'var(--income)'
  if (!isErr) setTimeout(() => { if (el.textContent === msg) el.textContent = '' }, 4000)
}

// ===== REQUESTS =====
function _driveError(msg, code) {
  const e = new Error(msg)
  e.code = code
  return e
}

async function _driveReq(method, url, body, contentType) {
  const send = () => {
    const headers = { Authorization: 'Bearer ' + _driveToken }
    if (contentType) headers['Content-Type'] = contentType
    const cacheBuster = (url.includes('?') ? '&' : '?') + '_t=' + Date.now()
    return fetch(method === 'GET' ? url + cacheBuster : url, { method, headers, body, cache: 'no-store' })
  }
  let resp = _driveToken ? await send() : null
  if (!resp || resp.status === 401) {
    // Google's tokens last about an hour, so this is the normal state of an app
    // left open — renew quietly and repeat the request before bothering anyone.
    _driveToken = null
    if (document.visibilityState !== 'hidden' && await _silentDriveSignIn()) resp = await send()
    if (!resp || resp.status === 401) {
      _driveToken = null
      _renderDriveUI()
      throw _driveError('החיבור ל-Google Drive פג. צריך להתחבר מחדש.', 'signed-out')
    }
  }
  return resp
}

// Google's error bodies are JSON meant for developers; say what happened.
async function _driveHttpError(r) {
  let reason = ''
  try { reason = (await r.json())?.error?.errors?.[0]?.reason || '' } catch {}
  let msg = `שגיאה מ-Google Drive (${r.status}).`
  if (/storageQuota/i.test(reason)) msg = 'נגמר המקום ב-Google Drive.'
  else if (r.status === 429 || /rateLimit/i.test(reason)) msg = 'יותר מדי בקשות ל-Google Drive. ננסה שוב בעוד רגע.'
  else if (r.status === 403) msg = 'אין הרשאה לגשת ל-Google Drive.'
  else if (r.status === 404) msg = 'קובץ הגיבוי לא נמצא ב-Google Drive.'
  else if (r.status >= 500) msg = 'שירות Google Drive לא זמין כרגע.'
  return _driveError(msg, 'http-' + r.status)
}

async function _driveFindFile() {
  // סריקת ענן למציאת הקובץ הכי חדש שקיים כדי לפתור כפילויות (Split Brain)
  const q = encodeURIComponent(`name='${DRIVE_FILE_NAME}' and trashed=false`)
  const r = await _driveReq('GET', `${DRIVE_FILES_URL}?q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime+desc&pageSize=5`)
  // A failed search is not "no file": treating it as one created a second
  // backup file next to the first.
  if (!r.ok) throw await _driveHttpError(r)
  const searchLatest = (await r.json()).files?.[0] || null

  // בדיקת הקובץ שהמכשיר הזה ננעל עליו
  const savedId = localStorage.getItem('driveBackupFileId')
  let savedFile = null
  if (savedId && searchLatest?.id !== savedId) {
    const r2 = await _driveReq('GET', `${DRIVE_FILES_URL}/${savedId}?fields=id,modifiedTime,trashed`)
    if (r2.ok) {
      const f = await r2.json()
      // A file in the bin still answers by id. Writing to it would "back up"
      // into something Google deletes after 30 days.
      if (!f.trashed) savedFile = { id: f.id, modifiedTime: f.modifiedTime }
    }
  }

  // בחירת הקובץ העדכני ביותר מביניהם
  let bestFile = savedFile || searchLatest
  if (savedFile && searchLatest) {
    const tSaved = new Date(savedFile.modifiedTime).getTime()
    const tSearch = new Date(searchLatest.modifiedTime).getTime()
    if (tSearch > tSaved) bestFile = searchLatest
  }

  if (bestFile) localStorage.setItem('driveBackupFileId', bestFile.id)
  return bestFile
}

async function _driveDownload(file) {
  const r = await _driveReq('GET', `${DRIVE_FILES_URL}/${file.id}?alt=media`)
  if (!r.ok) throw await _driveHttpError(r)
  let data = null
  try { data = await r.json() } catch {}
  if (!validateBackupData(data)) throw _driveError('קובץ הגיבוי שבענן פגום, ולכן לא נלקחו ממנו נתונים.', 'bad-file')
  return data
}

async function _driveUpload(file) {
  const seq = _driveChangeSeq
  const payload = JSON.stringify(collectBackupData())
  let r
  if (file) {
    r = await _driveReq('PATCH', `${DRIVE_UPLOAD_URL}/${file.id}?uploadType=media&fields=id,modifiedTime`, payload, 'application/json')
  } else {
    const boundary = 'b' + Math.random().toString(16).slice(2)
    const meta = JSON.stringify({ name: DRIVE_FILE_NAME, mimeType: 'application/json' })
    const body = `--${boundary}\r\nContent-Type: application/json\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${payload}\r\n--${boundary}--`
    r = await _driveReq('POST', `${DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id,modifiedTime`, body, `multipart/related; boundary=${boundary}`)
  }
  if (!r.ok) throw await _driveHttpError(r)
  const saved = await r.json()
  await _driveSetBase({ id: saved.id, modifiedTime: saved.modifiedTime || new Date().toISOString() }, payload)
  localStorage.setItem('driveLastUploadAt', new Date().toISOString())
  // A change made while the upload was in flight is not in it.
  if (seq === _driveChangeSeq) _driveSetDirty(false)
  _updateDriveLastInfo()
}

// The version of the cloud file this device's data corresponds to. Everything
// "newer than us" is measured against it, so every path that ends with the two
// sides equal has to set it — the manual backup didn't, and the next automatic
// sync then blamed "another device" for it.
// The data itself is kept too: a merge starts from what both devices last had.
async function _driveSetBase(file, json = JSON.stringify(collectBackupData())) {
  localStorage.setItem('driveBackupFileId', file.id)
  localStorage.setItem('driveBackupAt', file.modifiedTime)
  localStorage.setItem('driveLastPullAt', file.modifiedTime)
  if (typeof saveSyncBase === 'function') await saveSyncBase(file.modifiedTime, json)
}

async function _driveApplyRemote(file, data, snapshotReason) {
  // The current state becomes a local snapshot before it's replaced — any
  // download is reversible from Settings → גיבוי.
  if (typeof writeLocalSnapshot === 'function') await writeLocalSnapshot(snapshotReason)
  if (!driveUntracked(() => applyBackupData(data))) {
    throw _driveError('אין מספיק מקום בדפדפן לנתונים שבענן. שום דבר לא הוחלף.', 'quota')
  }
  _driveSetDirty(false)
  await _driveSetBase(file)
  _driveCancelTimers()
  _updateDriveLastInfo()
}

// ===== AUTO-SYNC =====
// Once the user signs in once, the app stays connected: every page load
// silently re-obtains a token (via GIS prompt:''), and from then on driveSync()
// compares the two sides and does the one thing that loses nothing:
//
//   cloud unchanged, local changes   → upload
//   cloud newer,     no local change → download
//   cloud newer,     local changes   → merge; ask only about what changed on both
//   neither                          → nothing
//
// "Local changes" is the persisted flag above. Without it a change made while
// disconnected was invisible: it was overwritten by the next download, or
// stayed on this device under a "synced" badge.
const _DRIVE_BACKUP_KEYS = new Set([...BACKUP_FIELDS, ...BACKUP_RAW_FIELDS].map(f => f[1]))
let _driveDebounceTimer = null
let _driveRetryTimer = null
let _driveRetries = 0
let _driveSyncPromise = null
let _driveSyncAgain = false
let _driveLastCheckAt = 0
let _driveChangeSeq = 0
let _driveDirty = localStorage.getItem(DRIVE_DIRTY_KEY) === '1'
let _driveConflictDeferred = false  // the user chose to decide later — stop asking on every edit
let _driveSuppressPush = false      // true while writing data that is not a user change

function driveAutoSyncEnabled() { return localStorage.getItem('driveAutoSync') === '1' }

function _driveSetDirty(dirty) {
  _driveDirty = dirty
  if (dirty) _driveChangeSeq++
  try { localStorage.setItem(DRIVE_DIRTY_KEY, dirty ? '1' : '0') } catch (e) {}
}

// Runs `fn` without its writes counting as changes the user made: restoring the
// cloud's copy, and the boot-time migrations every device runs for itself.
function driveUntracked(fn) {
  const prev = _driveSuppressPush
  _driveSuppressPush = true
  try { return fn() } finally { _driveSuppressPush = prev }
}

function _driveCancelTimers() {
  if (_driveDebounceTimer) clearTimeout(_driveDebounceTimer)
  if (_driveRetryTimer) clearTimeout(_driveRetryTimer)
  _driveDebounceTimer = _driveRetryTimer = null
}

function _driveSchedule(ms) {
  _driveCancelTimers()
  _driveDebounceTimer = setTimeout(() => { _driveDebounceTimer = null; driveSync() }, ms)
}

const _SYNC_STATES = {
  'off':        { txt: '',                cls: '',             title: '' },
  'signed-out': { txt: 'חיבור ל-Drive',    cls: 'sync-warn',    title: 'הסנכרון מופעל אך לא מחובר. לחיצה תתחבר ל-Google' },
  'idle':       { txt: '✓ מסונכרן',        cls: 'sync-ok',      title: 'הנתונים מסונכרנים ל-Drive' },
  'pending':    { txt: 'ממתין לסנכרון',    cls: 'sync-syncing', title: 'יש שינויים שעוד לא הועלו. לחיצה תעלה אותם עכשיו' },
  'syncing':    { txt: '↻ מסנכרן…',       cls: 'sync-syncing', title: '' },
  'offline':    { txt: 'לא מקוון',         cls: 'sync-warn',    title: 'אין חיבור לאינטרנט. הסנכרון ימשיך כשיחזור' },
  'conflict':   { txt: 'נדרשת החלטה',      cls: 'sync-warn',    title: 'הענן עודכן ממכשיר אחר ויש כאן שינויים שלא הועלו. לחיצה תפתח את הבחירה' },
  'error':      { txt: 'הסנכרון נכשל',     cls: 'sync-err',     title: 'לחיצה תנסה שוב' },
}
const _SYNC_CLASSES = ['sync-ok', 'sync-syncing', 'sync-warn', 'sync-err']

function _setSyncStatus(s, detail) {
  _syncState = _SYNC_STATES[s] ? s : 'off'
  if (detail !== undefined || s !== 'error') _syncDetail = detail || ''
  const m = _SYNC_STATES[_syncState]
  document.querySelectorAll('.sync-status').forEach(el => {
    el.classList.remove(..._SYNC_CLASSES)
    if (m.cls) el.classList.add(m.cls)
    el.textContent = m.txt
    el.title = _syncDetail ? `${_syncDetail} ${m.title}` : m.title
    el.style.display = m.txt ? 'inline-flex' : 'none'
    el.onclick = m.txt ? driveSyncBadgeClick : null
  })
}

function driveSyncBadgeClick() {
  if (_syncState === 'signed-out') driveSignIn()
  else if (_syncState === 'idle') openSettingsTab('backup')
  else if (_syncState !== 'syncing') driveSync({ interactive: true })
}

// Whether a localStorage key belongs in this app's backup payload.
//
// Deliberately does NOT match the portfolio's juniorinvest:* keys. That app
// shares our origin and localStorage but syncs itself, to its own Drive file —
// picking its writes up here too would make two apps push one document and
// silently undo each other. See the note in app.js.
function _isBackupKey(key) {
  return _DRIVE_BACKUP_KEYS.has(key)
}

// Hook called from DB.set. The change is recorded even with no connection —
// that is exactly when it would otherwise be forgotten.
function _onBackupKeyWrite(key) {
  if (_driveSuppressPush) return
  if (!_isBackupKey(key)) return
  _driveSetDirty(true)
  if (!driveAutoSyncEnabled() || !_driveToken || _driveConflictDeferred) return
  if (navigator.onLine === false) { _setSyncStatus('offline'); return }
  _setSyncStatus('pending')
  _driveSchedule(DRIVE_PUSH_DELAY_MS)
}

// Is there anything here worth protecting? A fresh install is not empty — it
// has the built-in categories — but it has nothing of the user's.
function _driveHasLocalData() {
  return getTransactions().length > 0 || getAccounts().length > 0 ||
    ['finBudgets', 'finCategoryRules', 'finImportTemplates', 'finPropertyPayments', 'finPropertyDocs']
      .some(k => DB.get(k, []).length > 0) ||
    !!DB.get('finProperty', null)
}

// Two devices can reach the same data separately (both ran one migration, both
// imported one file). That is not something to ask about.
function _driveSamePayload(a, b) {
  const empty = v => v == null || v === '' || (typeof v === 'object' && Object.keys(v).length === 0)
  return [...BACKUP_FIELDS, ...BACKUP_RAW_FIELDS].every(([f]) =>
    (empty(a[f]) && empty(b[f])) || JSON.stringify(a[f]) === JSON.stringify(b[f]))
}

// A download redraws the screen. Never under the user's hands: an open window,
// a report being reviewed or a half-typed field would be wiped.
function _driveUiBusy() {
  if (document.querySelector('.modal-overlay.open, .uk-sheet-overlay')) return true
  const review = document.getElementById('importStep3')
  if (review && review.style.display !== 'none' && review.offsetParent) return true
  const a = document.activeElement
  return !!(a && a.matches && a.matches('input:not([type=checkbox]), textarea'))
}

async function _askDriveConflict(file, data) {
  const when = formatDateTime(file.modifiedTime)
  const n = c => `${(c || []).length.toLocaleString('he-IL')} עסקאות`
  return choiceDialog(
    `במכשיר הזה: ${n(getTransactions())}, עם שינויים שעוד לא הועלו.\n` +
    `בענן: ${n(data.transactions)}, עודכן ממכשיר אחר ב-${when}.\n` +
    'הגרסה שתוחלף תישמר בגיבויים המקומיים, ואפשר יהיה לחזור אליה.',
    {
      title: 'יש שינויים גם כאן וגם בענן',
      icon: uiIcon('cloud', 24),
      cancelText: 'להחליט אחר כך',
      choices: [
        { value: 'device', label: 'להמשיך עם המכשיר הזה', hint: 'הענן יתעדכן ממנו, והשינויים מהמכשיר האחר יוחלפו' },
        { value: 'cloud', label: 'להמשיך עם הענן', hint: 'השינויים שעוד לא הועלו מהמכשיר הזה יוחלפו' },
      ],
    })
}

// One comparison of the two sides. Returns the state the badge should show.
async function _driveSyncOnce({ interactive, force }) {
  const file = await _driveFindFile()
  const hasLocal = _driveHasLocalData()
  if (!file) {
    if (hasLocal) await _driveUpload(null)
    return 'idle'
  }
  const base = localStorage.getItem('driveLastPullAt') || ''
  const flag = localStorage.getItem(DRIVE_DIRTY_KEY), tracked = flag !== null
  const dirty = _driveDirty || flag === '1'      // or changed in another window of the app
  if (base && file.modifiedTime <= base) {
    // Untracked = an install from before the flag: anything it changed while
    // disconnected never went up. Nobody else wrote since, so send it now.
    if (hasLocal && (dirty || !tracked || force)) await _driveUpload(file)
    // An install from before merging has nothing to start from yet.
    else if (!await _driveMergeBase()) await _driveSetBase(file)
    return 'idle'
  }

  // The cloud moved (or this device never synced, and its own rows count as
  // changes: connecting must not silently replace them).
  if (!interactive && _driveUiBusy()) return 'postponed'
  const data = await _driveDownload(file)
  if (!hasLocal || (base && !dirty)) {
    await _driveApplyRemote(file, data, 'pre-pull')
    _driveRefreshScreen()
    return 'idle'
  }
  if (_driveSamePayload(data, collectBackupData())) {
    _driveSetDirty(false)
    await _driveSetBase(file)
    return 'idle'
  }
  const common = await _driveMergeBase()
  if (common) return _driveMerge(file, data, common, { interactive, force })
  if (!interactive && (_driveConflictDeferred || document.visibilityState === 'hidden')) return 'conflict'
  const choice = await _askDriveConflict(file, data)
  _driveConflictDeferred = !choice
  if (choice === 'cloud') {
    await _driveApplyRemote(file, data, 'pre-restore-drive')
    _driveRefreshScreen()
    return 'idle'
  }
  if (choice === 'device') {
    if (typeof writeLocalSnapshot === 'function') await writeLocalSnapshot('cloud-replaced', data)
    await _driveUpload(file)
    return 'idle'
  }
  return 'conflict'
}

// What both sides had when they last agreed, or null when it is not known.
async function _driveMergeBase() {
  const at = localStorage.getItem('driveLastPullAt')
  const saved = at && typeof loadSyncBase === 'function' ? await loadSyncBase() : null
  try { return saved?.at === at ? JSON.parse(saved.json) : null } catch (e) { return null }
}

async function _driveMerge(file, data, common, opts) {
  let choices = {}, merged
  // Asked again if something changed here while the question was open.
  while ((merged = mergeBackups(common, collectBackupData(), data, choices)).asks.length) {
    if (!opts.interactive && (_driveConflictDeferred || document.visibilityState === 'hidden')) return 'conflict'
    const picked = await askMergeChoices(merged.asks)
    _driveConflictDeferred = !picked
    if (!picked) return 'conflict'
    if (!Object.keys(choices).length && typeof writeLocalSnapshot === 'function') await writeLocalSnapshot('cloud-replaced', data)
    choices = { ...choices, ...picked }
  }
  const seq = _driveChangeSeq
  if (typeof writeLocalSnapshot === 'function') await writeLocalSnapshot('pre-merge')
  if (seq !== _driveChangeSeq) return _driveMerge(file, data, common, opts)
  if (!driveUntracked(() => applyBackupData(merged.data))) {
    throw _driveError('אין מספיק מקום בדפדפן לנתונים של שני המכשירים. שום דבר לא הוחלף.', 'quota')
  }
  // Nothing went up yet. From here it is an ordinary change on top of this cloud
  // version, and if the other device saved meanwhile, it is merged again.
  _driveSetDirty(true)
  await _driveSetBase(file, JSON.stringify(data))
  _driveRefreshScreen()
  return _driveSyncOnce(opts)
}

function _driveRefreshScreen() {
  if (typeof _currentScreen !== 'undefined' && _currentScreen) refreshScreen()
}

// The only entry point. Returns the resulting state: 'idle' (both sides equal),
// 'pending', 'conflict', 'offline', 'signed-out', 'error' or 'off'.
//   interactive — a person asked: report failures, reopen a deferred question
//   force       — upload even when nothing changed ("גבה עכשיו")
function driveSync(opts = {}) {
  if (_driveSyncPromise) {
    if (!opts.interactive) { _driveSyncAgain = true; return _driveSyncPromise }
    return _driveSyncPromise.then(() => driveSync(opts))
  }
  _driveSyncPromise = _driveSyncRun(opts)
  const done = () => { _driveSyncPromise = null }
  _driveSyncPromise.then(done, done)
  return _driveSyncPromise
}

async function _driveSyncRun({ interactive = false, force = false }) {
  _driveCancelTimers()
  _driveSyncAgain = false
  if (!driveAutoSyncEnabled()) { _setSyncStatus('off'); return 'off' }
  if (navigator.onLine === false) { _setSyncStatus('offline'); return 'offline' }
  if (document.visibilityState !== 'hidden') _driveLastCheckAt = Date.now()
  _setSyncStatus('syncing')
  let state
  try {
    state = await _driveSyncOnce({ interactive, force })
    _driveRetries = 0
  } catch (e) {
    console.error('drive sync failed:', e)
    if (e.code === 'signed-out') { _setSyncStatus('signed-out'); return 'signed-out' }
    if (navigator.onLine === false) { _setSyncStatus('offline'); return 'offline' }
    const msg = e.code ? e.message : 'אין תגובה מ-Google Drive.'
    _setSyncStatus('error', msg)
    // A passing failure must not wait for the next edit to be retried.
    if (e.code !== 'bad-file' && e.code !== 'quota') {
      const wait = DRIVE_RETRY_MS[Math.min(_driveRetries++, DRIVE_RETRY_MS.length - 1)]
      _driveRetryTimer = setTimeout(() => { _driveRetryTimer = null; driveSync() }, wait)
    }
    return 'error'
  }
  if (state === 'postponed') { _setSyncStatus('pending'); _driveSchedule(DRIVE_RETRY_MS[0]); return 'pending' }
  if (state === 'idle' && (_driveDirty || _driveSyncAgain)) {
    _setSyncStatus('pending')
    _driveSchedule(DRIVE_PUSH_DELAY_MS)
    return 'pending'
  }
  _setSyncStatus(state)
  return state
}

const _DRIVE_BACKUP_RESULT = {
  'idle': 'גובה בהצלחה',
  'pending': 'גובה. שינויים שנעשו בינתיים יועלו מיד',
  'conflict': 'לא גובה: צריך לבחור קודם באיזו גרסה להמשיך',
  'offline': 'לא גובה: אין חיבור לאינטרנט',
  'signed-out': 'לא גובה: צריך להתחבר מחדש ל-Google',
}
async function driveBackup() {
  if (!_driveToken) {
    _pendingDriveAction = 'backup'
    driveSignIn()
    return 'signed-out'
  }
  _showDriveStatus('מגבה…', false)
  const state = await driveSync({ interactive: true, force: true })
  const ok = state === 'idle' || state === 'pending'
  const msg = _DRIVE_BACKUP_RESULT[state] || ('לא גובה: ' + _syncDetail)
  _showDriveStatus(msg, !ok)
  // The status line lives in Settings; the command palette runs this from anywhere.
  if (typeof _currentScreen !== 'undefined' && _currentScreen !== 'settings') toast(msg, { type: ok ? 'success' : 'error' })
  return state
}

async function driveRestore() {
  if (!_driveToken) {
    _pendingDriveAction = 'restore'
    driveSignIn()
    return
  }
  if (!await confirmDialog('שחזור יחליף את כל הנתונים הנוכחיים בגיבוי האחרון מ-Drive — כולל שינויים מקומיים שעדיין לא גובו. להמשיך?', { danger: true, confirmText: 'שחזור', title: 'שחזור מ-Drive' })) return
  _showDriveStatus('משחזר…', false)
  try {
    const file = await _driveFindFile()
    if (!file) throw _driveError('לא נמצא קובץ גיבוי ב-Google Drive.', 'no-file')
    const data = await _driveDownload(file)
    await _driveApplyRemote(file, data, 'pre-restore-drive')
    _showDriveStatus('שוחזר — מרענן…', false)
    setTimeout(() => location.reload(), 1500)
  } catch (e) {
    _showDriveStatus('לא שוחזר: ' + (e.code ? e.message : 'אין תגובה מ-Google Drive.'), true)
  }
}

// ===== INIT =====
async function _driveConnect() {
  if (!driveAutoSyncEnabled()) { _setSyncStatus('off'); return }
  if (navigator.onLine === false) { _setSyncStatus('offline'); return }
  _driveLastCheckAt = Date.now()
  if (!_driveToken) {
    _setSyncStatus('signed-out')
    if (!await _ensureGis() || !await _silentDriveSignIn()) { _setSyncStatus('signed-out'); return }
  }
  await driveSync()
}

// Registered regardless of whether the first connect worked: opening the app
// offline used to skip them, so nothing happened when the network came back.
function driveAutoSyncInit() {
  window.addEventListener('online', () => { _driveConnect() })
  window.addEventListener('offline', () => { if (driveAutoSyncEnabled()) _setSyncStatus('offline') })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !driveAutoSyncEnabled()) return
    const waiting = _syncState === 'conflict' && !_driveConflictDeferred
    if (waiting || Date.now() - _driveLastCheckAt > DRIVE_RECHECK_MS) _driveConnect()
  })
  return _driveConnect()
}
document.addEventListener('DOMContentLoaded', () => { driveAutoSyncInit() })
