// Google Drive sync (drive.js) and the backup payload (app.js).
//
// The rule every case here defends: a change the user made is never replaced
// without asking, and "synced" is only shown once the cloud really has it.
import test from 'node:test'
import assert from 'node:assert'
import { loadApp, makeLocalStorageStub, deepEq } from './helpers.mjs'

// A Drive with one user and real modifiedTime behaviour. `status` forces the
// next matching request to fail: { 'GET search': 500 }.
function makeCloud(files = []) {
  const cloud = {
    files, uploads: 0, creates: 0, status: {}, clock: Date.parse('2026-12-01T10:00:00.000Z'),
    tick() { this.clock += 60000; return new Date(this.clock).toISOString() },
    // Another device saving to the same file.
    otherDeviceWrites(data) {
      const f = this.files[0] || (this.files.push({ id: 'f1' }), this.files[0])
      Object.assign(f, { data, modifiedTime: this.tick(), trashed: false })
    },
    get data() { return this.files.find(f => !f.trashed)?.data },
    async fetch(url, { method, body, headers }) {
      const reply = (status, json) => ({ ok: status < 300, status, json: async () => json, text: async () => JSON.stringify(json) })
      if (cloud.validToken && headers.Authorization !== 'Bearer ' + cloud.validToken) return reply(401, {})
      const kind = method + (url.includes('?q=') ? ' search' : url.includes('alt=media') ? ' data' : '')
      if (cloud.status[kind]) { const s = cloud.status[kind]; delete cloud.status[kind]; return reply(s, { error: {} }) }
      if (kind === 'GET search') {
        const live = cloud.files.filter(f => !f.trashed).sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))
        return reply(200, { files: live.map(({ id, modifiedTime }) => ({ id, modifiedTime })) })
      }
      if (method === 'POST') {
        cloud.creates++
        const f = { id: 'f' + (cloud.files.length + 1), data: JSON.parse(body.split('\r\n\r\n')[2].split('\r\n--')[0]), modifiedTime: cloud.tick() }
        cloud.files.push(f)
        return reply(200, { id: f.id, modifiedTime: f.modifiedTime })
      }
      const f = cloud.files.find(x => url.includes('/files/' + x.id))
      if (!f) return reply(404, { error: {} })
      if (method === 'PATCH') {
        cloud.uploads++
        if (cloud.onUpload) { const h = cloud.onUpload; cloud.onUpload = null; h() }
        f.data = JSON.parse(body); f.modifiedTime = cloud.tick()
        return reply(200, { id: f.id, modifiedTime: f.modifiedTime })
      }
      return reply(200, kind === 'GET data' ? f.data : { id: f.id, modifiedTime: f.modifiedTime, trashed: !!f.trashed })
    },
  }
  return cloud
}

// One device. Pass the same `storage` again to model closing and reopening.
function makeDevice(cloud, { storage = makeLocalStorageStub(), answer = null, silentOk = true, online = true } = {}) {
  const log = { asked: 0, snapshots: [], toasts: [] }
  let tokens = 0
  const ctx = loadApp(['app.js', 'core.js', 'drive.js'], {
    localStorage: storage,
    navigator: { onLine: online },
    fetch: (url, opts) => cloud.fetch(url, opts),
    setTimeout: () => 0, clearTimeout: () => {},
    document: {
      addEventListener: () => {}, getElementById: () => null, querySelector: () => null,
      querySelectorAll: () => [], visibilityState: 'visible', activeElement: null,
    },
    window: { addEventListener: () => {} },
    google: { accounts: { oauth2: {
      revoke: () => {},
      initTokenClient: cfg => ({ requestAccessToken: opts => {
        if (opts?.prompt === '' && !silentOk) cfg.error_callback({ type: 'popup_failed_to_open' })
        else cfg.callback({ access_token: cloud.validToken || 't' + (++tokens) })
      } }),
    } } },
    uiIcon: () => '', toast: m => log.toasts.push(m),
    confirmDialog: async () => true,
    choiceDialog: async () => { log.asked++; return typeof answer === 'function' ? answer() : answer },
    writeLocalSnapshot: async (reason, data) => { log.snapshots.push({ reason, tx: (data || ctx.collectBackupData()).transactions.length }) },
  })
  ctx.navigate = () => {}
  ctx.console = { ...console, error: () => {} }
  ctx._log = log
  ctx.connect = () => { storage.setItem('driveAutoSync', '1'); return ctx._driveConnect().then(() => ctx._eval('_syncState')) }
  ctx.addTx = id => { ctx.DB_set('finTransactions', [...ctx.getTransactions(), { id, amount: -1, type: 'expense', date: '2026-12-01', accountId: 'a' }]) }
  ctx.DB_set = ctx._eval('DB.set')
  ctx.ids = () => ctx.getTransactions().map(t => t.id)
  return ctx
}

const payload = (...ids) => ({ transactions: ids.map(id => ({ id })), accounts: [{ id: 'a' }], categories: [], exportedAt: '2026-12-01T00:00:00Z', migrations: {} })

// Two devices that agree, as after a normal day.
async function inSync(opts) {
  const cloud = makeCloud()
  const dev = makeDevice(cloud, opts)
  dev.addTx('t1')
  assert.strictEqual(await dev.connect(), 'idle')
  return { cloud, dev, storage: dev.localStorage }
}

test('connecting for the first time uploads what is here', async () => {
  const { cloud } = await inSync()
  assert.strictEqual(cloud.creates, 1)
  deepEq(cloud.data.transactions.map(t => t.id), ['t1'])
})

test('a change made while disconnected is uploaded on the next connect', async () => {
  const { cloud, storage } = await inSync()
  const reopened = makeDevice(cloud, { storage, online: false })
  assert.strictEqual(await reopened.connect(), 'offline')
  reopened.addTx('offline')
  const later = makeDevice(cloud, { storage })
  assert.strictEqual(await later.connect(), 'idle')
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 'offline'])
})

test('unsynced change + newer cloud: asks, and closing the question changes neither side', async () => {
  const { cloud, storage } = await inSync()
  makeDevice(cloud, { storage }).addTx('mine')
  cloud.otherDeviceWrites(payload('t1', 'theirs'))
  const dev = makeDevice(cloud, { storage, answer: null })
  assert.strictEqual(await dev.connect(), 'conflict')
  assert.strictEqual(dev._log.asked, 1)
  deepEq(dev.ids(), ['t1', 'mine'])
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 'theirs'])
  // Deferred: later background checks stay quiet, the badge reopens it.
  await dev.driveSync()
  assert.strictEqual(dev._log.asked, 1)
  await dev.driveSync({ interactive: true })
  assert.strictEqual(dev._log.asked, 2)
})

test('choosing the cloud keeps the replaced data as a snapshot first', async () => {
  const { cloud, storage } = await inSync()
  makeDevice(cloud, { storage }).addTx('mine')
  cloud.otherDeviceWrites(payload('t1', 'theirs', 'more'))
  const dev = makeDevice(cloud, { storage, answer: 'cloud' })
  assert.strictEqual(await dev.connect(), 'idle')
  deepEq(dev.ids(), ['t1', 'theirs', 'more'])
  deepEq(dev._log.snapshots, [{ reason: 'pre-restore-drive', tx: 2 }])
})

test('choosing this device keeps the replaced cloud version as a snapshot', async () => {
  const { cloud, storage } = await inSync()
  makeDevice(cloud, { storage }).addTx('mine')
  cloud.otherDeviceWrites(payload('t1', 'theirs', 'more'))
  const dev = makeDevice(cloud, { storage, answer: 'device' })
  assert.strictEqual(await dev.connect(), 'idle')
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 'mine'])
  deepEq(dev._log.snapshots, [{ reason: 'cloud-replaced', tx: 3 }])
})

test('no local change + newer cloud: downloads without asking, after a snapshot', async () => {
  const { cloud, storage } = await inSync()
  cloud.otherDeviceWrites(payload('t1', 'theirs'))
  const dev = makeDevice(cloud, { storage })
  assert.strictEqual(await dev.connect(), 'idle')
  assert.strictEqual(dev._log.asked, 0)
  deepEq(dev.ids(), ['t1', 'theirs'])
  deepEq(dev._log.snapshots, [{ reason: 'pre-pull', tx: 1 }])
  assert.strictEqual(cloud.uploads, 0, 'a download is not a change to send back')
})

test('a fresh device takes the cloud without asking; one with its own data asks', async () => {
  const { cloud } = await inSync()
  const fresh = makeDevice(cloud)
  fresh.initDefaultData()
  assert.strictEqual(await fresh.connect(), 'idle')
  assert.strictEqual(fresh._log.asked, 0)
  deepEq(fresh.ids(), ['t1'])

  const used = makeDevice(cloud)
  used.addTx('own')
  assert.strictEqual(await used.connect(), 'conflict')
  deepEq(used.ids(), ['own'])
})

test('the same data on both sides is not a conflict', async () => {
  const { cloud, storage, dev } = await inSync()
  const other = makeDevice(cloud, { storage })
  other.addTx('same')
  cloud.otherDeviceWrites(JSON.parse(JSON.stringify(other.collectBackupData())))
  const again = makeDevice(cloud, { storage })
  assert.strictEqual(await again.connect(), 'idle')
  assert.strictEqual(again._log.asked, 0)
  assert.ok(dev)
})

test('a change made during an upload is not marked as synced', async () => {
  const { cloud, dev } = await inSync()
  dev.addTx('t2')
  cloud.onUpload = () => dev.addTx('during')
  assert.strictEqual(await dev.driveSync(), 'pending')
  assert.strictEqual(dev.localStorage.getItem('driveDirty'), '1')
  assert.strictEqual(await dev.driveSync(), 'idle')
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 't2', 'during'])
})

// One device with the app open in two windows: one storage, two copies in memory.
test('open twice: a save in one window keeps what the other one saved', async () => {
  const { cloud, dev, storage } = await inSync()
  const other = makeDevice(cloud, { storage })
  assert.deepStrictEqual([...other.ids()], ['t1'])          // now it holds a copy of its own
  dev.addTx('first')
  other._onOtherWindowSave({ key: 'finTransactions' })
  other.addTx('second')
  dev._onOtherWindowSave({ key: 'finTransactions' })
  assert.deepStrictEqual([...dev.ids()], ['t1', 'first', 'second'])
})

test('open twice: an unsynced change of the other window is not replaced by the cloud', async () => {
  const { cloud, dev, storage } = await inSync()
  const other = makeDevice(cloud, { storage })
  await other.connect()
  dev.addTx('mine')
  other._onOtherWindowSave({ key: 'finTransactions' })
  cloud.otherDeviceWrites(payload('t1', 'theirs'))
  assert.strictEqual(await other.driveSync(), 'conflict')
  assert.strictEqual(other._log.asked, 1)
  assert.deepStrictEqual([...other.ids()], ['t1', 'mine'])
})

test('an expired token is renewed and the request repeated', async () => {
  const { cloud, dev } = await inSync()
  dev.addTx('t2')
  cloud.validToken = 'fresh'
  assert.strictEqual(await dev.driveSync(), 'idle')
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 't2'])
})

test('a token that cannot be renewed asks for sign-in and keeps the change pending', async () => {
  const c = makeCloud(), d = makeDevice(c, { silentOk: false })
  d.addTx('t1')
  assert.strictEqual(await d.connect(), 'signed-out')
  d.driveSyncBadgeClick()
  await d._eval('_driveSyncPromise')
  assert.strictEqual(d._eval('_syncState'), 'idle')
  d.addTx('t2')
  c.validToken = 'fresh'
  assert.strictEqual(await d.driveSync(), 'signed-out')
  assert.strictEqual(d.localStorage.getItem('driveDirty'), '1')
  d.driveSyncBadgeClick()
  await d._eval('_driveSyncPromise')
  deepEq(c.data.transactions.map(t => t.id), ['t1', 't2'])
})

test('"back up now" is not mistaken for another device afterwards', async () => {
  const { cloud, dev } = await inSync()
  dev.addTx('t2')
  assert.strictEqual(await dev.driveBackup(), 'idle')
  dev.addTx('t3')
  assert.strictEqual(await dev.driveSync(), 'idle')
  assert.strictEqual(dev._log.asked, 0)
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 't2', 't3'])
})

test('"back up now" over a newer cloud asks instead of overwriting', async () => {
  const { cloud, dev } = await inSync()
  dev.addTx('mine')
  cloud.otherDeviceWrites(payload('t1', 'theirs'))
  assert.strictEqual(await dev.driveBackup(), 'conflict')
  deepEq(cloud.data.transactions.map(t => t.id), ['t1', 'theirs'])
})

test('a failed search is an error, not "no backup file yet"', async () => {
  const { cloud, dev } = await inSync()
  dev.localStorage.removeItem('driveBackupFileId')
  dev.addTx('t2')
  cloud.status['GET search'] = 500
  assert.strictEqual(await dev.driveSync(), 'error')
  assert.strictEqual(cloud.creates, 1, 'no second backup file')
})

test('a backup file in the bin is not written to', async () => {
  const { cloud, dev } = await inSync()
  cloud.files[0].trashed = true
  dev.addTx('t2')
  assert.strictEqual(await dev.driveSync(), 'idle')
  assert.strictEqual(cloud.uploads, 0)
  assert.strictEqual(cloud.creates, 2)
})

test('a damaged cloud file never replaces good data', async () => {
  const { cloud, storage } = await inSync()
  cloud.otherDeviceWrites({ transactions: 'oops' })
  const dev = makeDevice(cloud, { storage })
  assert.strictEqual(await dev.connect(), 'error')
  deepEq(dev.ids(), ['t1'])
})

test('re-saving identical data is not a change', async () => {
  const { dev } = await inSync()
  assert.strictEqual(dev.localStorage.getItem('driveDirty'), '0')
  dev.DB_set('finTransactions', dev.getTransactions())
  assert.strictEqual(dev.localStorage.getItem('driveDirty'), '0')
})

// ---------- the payload ----------

test('everything in the payload is restored, and every key in it triggers a sync', () => {
  const a = makeDevice(makeCloud())
  const seed = {
    finSourceDocs: [{ id: 'd1', contentHash: 'h' }],
    finAnomVendorMutes: { 'dup-month:x': 3 },
    finReconciliation: { chk: { target: 5 } },
  }
  for (const [k, v] of Object.entries(seed)) a.DB_set(k, v)
  a.addTx('t1')
  a.localStorage.setItem('geminiPrompt', 'שלי')
  a.setGeminiModels(['m1'])
  const b = makeDevice(makeCloud())
  assert.strictEqual(b.applyBackupData(JSON.parse(JSON.stringify(a.collectBackupData()))), true)
  for (const [k, v] of Object.entries(seed)) deepEq(JSON.parse(b.localStorage.getItem(k)), v)
  assert.strictEqual(b.getPrompt(), 'שלי')
  deepEq(b.getGeminiModels(), ['m1'])
  for (const [, key] of a._eval('BACKUP_FIELDS')) assert.ok(a._isBackupKey(key), key + ' must be synced')
})

test('a backup without the newer fields leaves them alone', () => {
  const d = makeDevice(makeCloud())
  d.localStorage.setItem('geminiPrompt', 'שלי')
  d.DB_set('finSourceDocs', [{ id: 'd1' }])
  d.applyBackupData(payload('x'))
  assert.strictEqual(d.getPrompt(), 'שלי')
  deepEq(JSON.parse(d.localStorage.getItem('finSourceDocs')), [{ id: 'd1' }])
})

test('a restore that does not fit is undone completely', () => {
  const storage = makeLocalStorageStub()
  const d = makeDevice(makeCloud(), { storage })
  d.addTx('t1')
  d.DB_set('finBudgets', [{ id: 'b1' }])
  const real = storage.setItem
  storage.setItem = (k, v) => { if (k === 'finBudgets' && String(v).includes('b2')) throw new Error('QuotaExceeded'); real(k, v) }
  assert.strictEqual(d.applyBackupData({ ...payload('n1', 'n2'), budgets: [{ id: 'b2' }] }), false)
  deepEq(d.ids(), ['t1'])
  deepEq(d.getAccounts(), [])
  deepEq(JSON.parse(storage.getItem('finBudgets')), [{ id: 'b1' }])
})

test('an old backup goes through the migrations it never had', () => {
  const run = data => {
    const d = makeDevice(makeCloud())
    const ran = []
    d._eval('MIGRATIONS').forEach(m => { d.localStorage.setItem(m[0], '1'); m[2] = () => ran.push(m[0]) })
    d.applyBackupData(data)
    return ran
      .filter(k => d.localStorage.getItem(k) === null)
  }
  const old = { ...payload('x'), migrations: undefined }
  // No record of what ran: everything released after the backup was made, and
  // everything that is as new as the record itself.
  const since = day => makeDevice(makeCloud())._eval('MIGRATIONS').filter(m => !m[1] || m[1] >= day).map(m => m[0])
  deepEq(run({ ...old, exportedAt: '2026-08-01T00:00:00Z' }), since('2026-08-01'))
  assert.ok(since('2026-08-01').includes('migration_relink_cc_lumps_v1'))
  const fromOldVersionNextWeek = run({ ...old, exportedAt: '2030-01-01T00:00:00Z' })
  assert.ok(fromOldVersionNextWeek.includes('migration_bit_names_v1'))
  assert.ok(!fromOldVersionNextWeek.includes('migration_relink_cc_lumps_v1'))
  const flags = Object.fromEntries(makeDevice(makeCloud())._eval('MIGRATIONS').map(m => [m[0], '1']))
  delete flags.migration_billing_month_v1
  deepEq(run({ ...old, exportedAt: '2026-12-20T00:00:00Z', migrations: flags }), ['migration_billing_month_v1'])
})
