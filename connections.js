// ===== KEYS AND CONNECTIONS, ENCRYPTED =====
// The backup file and the copy in Drive are plain text, so a key never goes into
// them as it is. It goes in locked with a password that is kept nowhere: one
// string, stored under 'connectionsBackup' and carried by BACKUP_RAW_FIELDS like
// any other field. docs/dev/sync.md

const CONN_STORE = 'connectionsBackup'
const CONN_SIG = 'connectionsBackupSig'      // of this device only: what was here when it was last backed up
const CONN_MIN_PASSWORD = 10
const CONN_ROUNDS = 600000                   // slows down guessing the password of a stolen file
const CONN_ITEMS = [
  ['מפתח Gemini', ['geminiApiKey']],
  ['החיבור ל-GitHub', ['finGithubToken', 'finGithubRepo']],
  ['המראה', ['uiTheme', 'uiAccent', 'uiPrivacy']],
  ['ההעדפות של המכשיר', ['aiAfterImport', 'finGmailDocLabel', 'txByPurchaseDate']],
]
const _CONN_KEYS = CONN_ITEMS.flatMap(([, keys]) => keys)

const _connB64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const _connBytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

function _connHere() {
  return Object.fromEntries(_CONN_KEYS.map(k => [k, localStorage.getItem(k)]).filter(([, v]) => v !== null && v !== '' && v !== '""'))
}
const _connNames = values => CONN_ITEMS.filter(([, keys]) => keys.some(k => k in values)).map(([name]) => name)
const _connHasKeys = values => 'geminiApiKey' in values || 'finGithubToken' in values

function connectionsBackup() {
  try { return JSON.parse(localStorage.getItem(CONN_STORE)) } catch { return null }
}

async function _connSign(values) {
  return _connB64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(values))))
}

async function _connKey(password, salt, rounds) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

async function lockConnections(values, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await _connKey(password, salt, CONN_ROUNDS), new TextEncoder().encode(JSON.stringify(values)))
  return JSON.stringify({ v: 1, at: new Date().toISOString(), rounds: CONN_ROUNDS, salt: _connB64(salt), iv: _connB64(iv), data: _connB64(data) })
}

// Resolves to null for a wrong password: the cipher itself says so.
async function unlockConnections(box, password) {
  const key = await _connKey(password, _connBytes(box.salt), box.rounds)
  try {
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: _connBytes(box.iv) }, key, _connBytes(box.data))))
  } catch { return null }
}

// Only what is in the backup is written; the rest of this device stays.
function applyConnections(values) {
  for (const k of _CONN_KEYS) {
    if (typeof values[k] !== 'string') continue
    localStorage.setItem(k, values[k])
    _dbCache.delete(k)
    _dbRev[k] = (_dbRev[k] || 0) + 1
  }
}

async function backupConnections() {
  const values = _connHere(), old = connectionsBackup()
  if (!_connHasKeys(values)) { toast('אין במכשיר הזה מפתחות לגבות', { type: 'error' }); return }
  const form = await formDialog({
    title: 'גיבוי החיבורים', confirmText: 'הצפנה וגיבוי',
    fields: [
      { key: 'password', label: 'סיסמה לגיבוי', type: 'password', hint: `לפחות ${CONN_MIN_PASSWORD} תווים. הסיסמה לא נשמרת בשום מקום ואי אפשר לשחזר אותה, ולכן כדאי לשמור אותה במנהל הסיסמאות.` },
      { key: 'again', label: 'הסיסמה שוב', type: 'password', hint: `ייכללו: ${_joinHebrew(_connNames(values))}.${old ? ` הגיבוי מ-${formatDateTime(old.at)} יוחלף.` : ''}` },
    ],
    check: v => v.password.length < CONN_MIN_PASSWORD ? `הסיסמה קצרה מדי. צריך לפחות ${CONN_MIN_PASSWORD} תווים` : v.password !== v.again ? 'הסיסמאות לא זהות' : '',
  })
  if (!form) return
  try {
    const box = await lockConnections(values, form.password)
    localStorage.setItem(CONN_STORE, box)
    localStorage.setItem(CONN_SIG, await _connSign(values))
  } catch { toast('הגיבוי לא נשמר', { type: 'error' }); return }
  _onBackupKeyWrite(CONN_STORE)
  toast('החיבורים גובו מוצפנים', { type: 'success' })
  renderConnections()
}

async function restoreConnections() {
  const box = connectionsBackup()
  if (!box) return
  for (let wrong = false; ;) {
    const form = await formDialog({
      title: 'שחזור החיבורים', confirmText: 'שחזור',
      fields: [{ key: 'password', label: 'סיסמת הגיבוי', type: 'password', current: true,
        hint: `${wrong ? '<span class="expense-color">הסיסמה לא נכונה.</span> ' : ''}הגיבוי מ-${formatDateTime(box.at)} יחליף את המפתחות ואת המראה שמוגדרים במכשיר הזה.` }],
      check: v => v.password ? '' : 'צריך להקליד את הסיסמה',
    })
    if (!form) return
    let values
    try { values = await unlockConnections(box, form.password) } catch { toast('הגיבוי פגום ולא ניתן לקרוא אותו', { type: 'error' }); return }
    if (!values) { wrong = true; continue }
    applyConnections(values)
    localStorage.setItem(CONN_SIG, await _connSign(_connHere()))
    UK_applyTheme(UK_getTheme())
    UK_setPrivacy(UK_isPrivacy())
    UK_refreshChartColors()
    toast(`שוחזרו: ${_joinHebrew(_connNames(values))}`, { type: 'success' })
    refreshScreen()
    return
  }
}

async function renderConnections() {
  const box = connectionsBackup(), values = _connHere()
  document.getElementById('connRestoreBtn').hidden = !box
  if (!box) { _settingsMsg('connStatus', _connHasKeys(values) ? 'עוד אין גיבוי של החיבורים' : ''); return }
  const from = `גיבוי מ-${formatDateTime(box.at)}`
  if (!_connHasKeys(values)) { _settingsMsg('connStatus', `${from}. המפתחות עוד לא שוחזרו במכשיר הזה`); return }
  const sig = localStorage.getItem(CONN_SIG)
  _settingsMsg('connStatus', sig && sig !== await _connSign(values) ? `${from}. מאז השתנו כאן הגדרות, וכדאי לגבות שוב` : from)
}
