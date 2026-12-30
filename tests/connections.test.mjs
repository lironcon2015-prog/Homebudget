// Keys go into the backup only locked with a password (connections.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const KEY = 'AIzaSecretGeminiKey123', TOKEN = 'github_pat_secret456', PASSWORD = 'סיסמה ארוכה 2027'

function app(stored = {}) {
  const toasts = [], answers = [], writes = []
  const ctx = loadApp(['app.js', 'core.js', 'connections.js'], {
    setTimeout: () => 0, clearTimeout: () => {}, window: { addEventListener: () => {} },
    document: { addEventListener: () => {}, getElementById: () => ({ classList: { toggle() {} } }), querySelector: () => null, querySelectorAll: () => [] },
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, btoa, atob, uiIcon: () => '',
    toast: m => toasts.push(m), _onBackupKeyWrite: k => writes.push(k), _settingsMsg: () => {}, formatDateTime: String, _joinHebrew: l => l.join(', '),
    UK_applyTheme() {}, UK_getTheme() {}, UK_setPrivacy() {}, UK_isPrivacy() {}, UK_refreshChartColors() {},
    formDialog: async o => { const v = answers.shift(); return v && o.check(v) ? null : v },
  })
  Object.entries(stored).forEach(([k, v]) => ctx.localStorage.setItem(k, v))
  return Object.assign(ctx, { toasts, answers, writes, refreshScreen() {} })
}
const full = { geminiApiKey: KEY, finGithubToken: JSON.stringify(TOKEN), finGithubRepo: '"a/b"', uiTheme: 'light' }

test('a new device gets the keys back from the backup and the password, and the file shows none of them', async () => {
  const a = app(full)
  a.answers.push({ password: PASSWORD, again: PASSWORD })
  await a.backupConnections()
  const file = JSON.stringify(a.collectBackupData())
  assert.ok(!file.includes(KEY) && !file.includes(TOKEN) && !file.includes(PASSWORD) && !JSON.stringify([...a.localStorage._store]).includes(PASSWORD))
  deepEq(a.writes, ['connectionsBackup'])

  const b = app({ uiAccent: '#112233' })
  b.applyBackupData(JSON.parse(file))
  assert.equal(b.getApiKey(), '')
  b.answers.push({ password: 'wrong password' }, { password: PASSWORD })
  await b.restoreConnections()
  deepEq([b.getApiKey(), b._eval("DB.get('finGithubToken', '')"), b.localStorage.getItem('uiTheme'), b.localStorage.getItem('uiAccent')], [KEY, TOKEN, 'light', '#112233'])
})

test('a wrong password and a closed window change nothing', async () => {
  const a = app(full)
  a.answers.push({ password: PASSWORD, again: PASSWORD })
  await a.backupConnections()
  a.localStorage.setItem('geminiApiKey', 'newer')
  a.answers.push({ password: PASSWORD + '!' }, null)
  await a.restoreConnections()
  assert.equal(a.getApiKey(), 'newer')
})

test('a device with no keys does not replace a good backup, nor does a short or mistyped password', async () => {
  const a = app({ connectionsBackup: '{"at":"x"}', uiTheme: 'dark' })
  await a.backupConnections()
  assert.equal(a.toasts.length, 1)
  Object.entries(full).forEach(([k, v]) => a.localStorage.setItem(k, v))
  a.answers.push({ password: 'short', again: 'short' }, { password: PASSWORD, again: PASSWORD + '1' })
  await a.backupConnections(); await a.backupConnections()
  deepEq([a.localStorage.getItem('connectionsBackup'), a.writes], ['{"at":"x"}', []])
})

test('a backup from before the field, or from an older version, leaves it in place', () => {
  const a = app({ connectionsBackup: '{"at":"x"}' })
  const { connections, ...old } = a.collectBackupData()
  a.applyBackupData(old)
  assert.equal(a.localStorage.getItem('connectionsBackup'), connections)
})
