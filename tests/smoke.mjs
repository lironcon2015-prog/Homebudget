// End-to-end smoke test against a local server (python3 -m http.server 8000).
// Requires playwright-core + a chromium binary:
//   PW_CHROMIUM=/path/to/chrome node tests/smoke.mjs
import { createRequire } from 'node:module'

const require = createRequire(process.env.PW_REQUIRE_FROM || import.meta.url)
const { chromium } = require('playwright-core')

const BASE = process.env.SMOKE_URL || 'http://localhost:8000'
const CHROME = process.env.PW_CHROMIUM || '/opt/pw-browsers/chromium'

const failures = []
function check(name, cond, detail = '') {
  const ok = !!cond
  console.log(`${ok ? 'ok' : 'NOT OK'} - ${name}${ok || !detail ? '' : ' — ' + detail}`)
  if (!ok) failures.push(name)
}

const XSS_VENDOR = `חברה בע"מ <img src=x onerror="window.__xss=1">`

const SEED = {
  accounts: [
    { id: 'acc1', name: 'עו"ש', type: 'checking', openingBalance: 1000, currency: 'ILS', createdAt: 1 },
    { id: 'sav1', name: 'חיסכון', type: 'savings', openingBalance: 0, currency: 'ILS', paymentVendorPatterns: ['הפקדה לחיסכון'], createdAt: 1 },
    { id: 'cc1', name: 'ויזה', type: 'credit_card', billingDay: 10, paymentVendorPatterns: ['ויזה 1234'], createdAt: 1 },
  ],
  transactions: [
    { id: 't1', accountId: 'acc1', date: '2026-06-15', amount: -120, vendor: XSS_VENDOR, description: 'תיאור <b>מוזרק</b>', type: 'expense', categoryId: 'cat_food', notes: 'הערה "עם" גרשיים', createdAt: 1 },
    { id: 't2', accountId: 'acc1', date: '2026-06-20', amount: -500, vendor: 'הפקדה לחיסכון', description: '', type: 'expense', categoryId: 'cat_invest_out', transferAccountId: 'sav1', createdAt: 1 },
    { id: 't3', accountId: 'acc1', date: '2026-07-01', amount: 8000, vendor: 'משכורת', description: '', type: 'income', categoryId: 'cat_salary', createdAt: 1 },
    { id: 't4', accountId: 'cc1', date: '2026-06-05', amount: -75, vendor: 'מסעדה', description: '', type: 'expense', categoryId: 'cat_rest', createdAt: 1 },
    { id: 't5', accountId: 'acc1', date: '2026-06-25', amount: -900, vendor: 'ויזה 1234 תשלום', description: '', type: 'expense', ccPaymentForAccountId: 'cc1', createdAt: 1 },
  ],
}

async function newPage(browser, { mobile = false } = {}) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    ...(mobile ? { hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' } : {}),
  })
  const errors = []
  page.on('pageerror', e => errors.push('pageerror: ' + e.message))
  page.on('console', m => {
    const t = m.text()
    if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(t)) errors.push('console: ' + t)
  })
  page._errors = errors
  return page
}

async function seed(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await page.evaluate(data => {
    localStorage.clear()
    localStorage.setItem('finAccounts', JSON.stringify(data.accounts))
    localStorage.setItem('finTransactions', JSON.stringify(data.transactions))
  }, SEED)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(600)
}

// Behavior snapshot: numbers that must stay IDENTICAL across refactors
// (perf caching etc.). Compared against tests/smoke-baseline.json when present.
async function behaviorSnapshot(page) {
  return page.evaluate(() => {
    setActivePeriod({ key: 'custom', label: 'test', start: '2026-06-01', end: '2026-07-31' })
    const p = getActivePeriod()
    const tx = filterByEffectivePeriod(getTransactions(), p)
    const savIds = analysisExpenseSavingsInvestIds()
    const ccDetail = ccDetailByBill()
    const byCat = {}
    tx.forEach(t => {
      const a = analysisExpenseAmount(t, savIds, ccDetail)
      if (a > 0) byCat[t.categoryId || 'none'] = Math.round(((byCat[t.categoryId || 'none'] || 0) + a) * 100) / 100
    })
    return {
      income: sumIncome(tx),
      expenses: sumExpenses(tx),
      hiddenSavings: sumHiddenSavings(tx),
      balChk: getAccountBalance('acc1'),
      balSav: getAccountBalance('sav1'),
      balCc: getAccountBalance('cc1'),
      balChkUpto: getAccountBalance('acc1', '2026-06-20'),
      flowSav: getAccountFlow('sav1', p),
      byCat,
    }
  })
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] })

  // ===== desktop =====
  const page = await newPage(browser)
  await seed(page)

  // all screens load without pageerror
  for (const s of ['dashboard', 'transactions', 'import', 'analysis', 'recurring', 'budget', 'property', 'settings']) {
    await page.evaluate(scr => navigate(scr), s)
    await page.waitForTimeout(250)
  }
  // A field with an icon inside it keeps the icon's room clear of the text.
  const covered = () => [['.filters-bar .search-wrap', 'search-icon', ''], ['.budget-input-wrap', 'budget-currency', 'budget-input']].filter(([wrap, icon, cls]) => {
    const host = document.querySelector(wrap) || document.body.appendChild(Object.assign(document.createElement('div'), { className: wrap.slice(1), innerHTML: `<span class="${icon}">₪</span><input class="${cls}">` }))
    const input = host.querySelector('input'), room = input.getBoundingClientRect().right - parseFloat(getComputedStyle(input).paddingRight)
    return host.querySelector('.' + icon).getBoundingClientRect().left < room - 1
  }).map(x => x[1]).join()
  await page.evaluate(() => navigate('transactions'))
  const under = await page.evaluate(covered)
  check('desktop: no field text runs under its icon', under === '', under)

  // In a wide window the totals stand beside the content and stay while it scrolls.
  const size = page.viewportSize(), noPanel = []
  for (const width of [1500, 1200]) {
    await page.setViewportSize({ width, height: 900 })
    for (const s of ['dashboard', 'import', 'analysis', 'budget']) {
      const ok = await page.evaluate(([s, wide]) => {
        navigate(s)
        const el = [...document.querySelectorAll('.screen.active .side-panel')].find(x => x.offsetHeight)
        const beside = !!el && getComputedStyle(el).position === 'sticky' && el.getBoundingClientRect().right < innerWidth / 2
        return beside === wide && document.documentElement.scrollWidth <= innerWidth
      }, [s, width >= 1360])
      if (!ok) noPanel.push(s + width)
    }
  }
  check('desktop: a side panel in a wide window only', !noPanel.length, noPanel.join())
  await page.setViewportSize({ width: 1500, height: 500 })
  const jump = await page.evaluate(async () => {
    navigate('budget')
    document.querySelector('[data-key="jump|income"]').click()
    await new Promise(r => setTimeout(r, 900))
    const top = id => Math.round(document.querySelector(id).getBoundingClientRect().top)
    return [document.activeElement.id, top('#budgetRows-income') < 400, scrollY > 0]
  })
  check('budget: a total leads to its rows', jump.join() === 'budgetRows-income,true,true', jump.join())
  await page.setViewportSize(size)

  check('desktop: all 8 screens render without pageerror', page._errors.length === 0, page._errors.join(' | '))

  // behavior snapshot vs baseline
  const snap = await behaviorSnapshot(page)
  const fs = await import('node:fs')
  const basePath = new URL('./smoke-baseline.json', import.meta.url)
  if (fs.existsSync(basePath)) {
    const baseline = JSON.parse(fs.readFileSync(basePath, 'utf8'))
    check('behavior snapshot identical to baseline', JSON.stringify(snap) === JSON.stringify(baseline),
      `got ${JSON.stringify(snap)}\nexp ${JSON.stringify(baseline)}`)
  } else {
    fs.writeFileSync(basePath, JSON.stringify(snap, null, 2))
    console.log('ok - baseline written (first run)')
  }

  // XSS vendor is inert + renders as text
  await page.evaluate(() => navigate('transactions'))
  await page.waitForTimeout(300)
  const xssFired = await page.evaluate(() => !!window.__xss)
  check('XSS vendor payload is inert', !xssFired)
  const txText = await page.locator('#txTable').innerText()
  check('vendor with quotes+tags shown as text', txText.includes('חברה בע"מ'))

  // edit roundtrip must not corrupt vendor/notes
  await page.evaluate(() => openEditModal('t1'))
  await page.waitForTimeout(150)
  const vVal = await page.locator('#editVendor').inputValue()
  check('edit modal vendor value intact', vVal === XSS_VENDOR, vVal)
  await page.evaluate(() => saveEditModal())
  await page.waitForTimeout(150)
  const vAfter = await page.evaluate(() => getTransactions().find(t => t.id === 't1').vendor)
  check('vendor unchanged after save roundtrip', vAfter === XSS_VENDOR, vAfter)

  // flow filter shows linked deposit
  await page.evaluate(() => { document.getElementById('txFlowFilter').value = 'sav1'; _txPage = 0; _drawTxTable() })
  await page.waitForTimeout(150)
  check('flow filter matches linked expense row', (await page.locator('#txTable').innerText()).includes('הפקדה לחיסכון'))
  await page.evaluate(() => { document.getElementById('txFlowFilter').value = ''; _drawTxTable() })

  // ===== classification provenance =====
  const prov = await page.evaluate(() => {
    setTxCategory('t4', 'cat_leisure')
    const t = getTransactions().find(x => x.id === 't4')
    openEditModal('t4')
    const modalHtml = document.getElementById('editModalBody').innerHTML
    closeEditModal()
    return { source: t.categorySource, shown: modalHtml.includes('מקור הסיווג') }
  })
  check('categorySource=manual after picker + shown in edit modal', prov.source === 'manual' && prov.shown, JSON.stringify(prov))

  // ===== account basics edit reflects in balances/UI =====
  const acctEdit = await page.evaluate(() => {
    const accs = getAccounts()
    const a = accs.find(x => x.id === 'acc1')
    a.name = 'עו"ש חדש'
    a.openingBalance = 2000
    DB.set('finAccounts', accs)
    invalidatePLCache(); invalidateAccountCache()
    navigate('dashboard')
    return { bal: getAccountBalance('acc1'), html: document.getElementById('dashAccounts').innerHTML }
  })
  check('account edit: opening balance shifts computed balance', acctEdit.bal === 2000 - 120 - 500 + 8000 - 900, String(acctEdit.bal))
  check('account edit: new name rendered', acctEdit.html.includes('עו"ש חדש') || acctEdit.html.includes('עו&quot;ש חדש'))
  await page.evaluate(() => {
    const accs = getAccounts()
    const a = accs.find(x => x.id === 'acc1')
    a.name = 'עו"ש'; a.openingBalance = 1000
    DB.set('finAccounts', accs); invalidatePLCache(); invalidateAccountCache()
  })

  // ===== orphaned-state cleanup =====
  const cleanup = await page.evaluate(() => {
    DB.set('finDismissedAnomalies', ['dup-month:GONE', 'dup-month:t1', 'category-spike:cat_food:2026-06'])
    DB.set('finRecurringHidden', ['mgroup:deadgroup', 'somevendorkey'])
    DB.set('finRecurringAmountOverride', { 'mgroup:deadgroup': { mode: 'manual', amount: -5 }, 'livekey': { mode: 'manual', amount: -9 } })
    cleanupOrphanedStateKeys()
    return {
      dismissed: DB.get('finDismissedAnomalies', []),
      hidden: DB.get('finRecurringHidden', []),
      ov: Object.keys(DB.get('finRecurringAmountOverride', {})),
    }
  })
  check('cleanup drops orphaned keys, keeps live ones',
    JSON.stringify(cleanup.dismissed) === JSON.stringify(['dup-month:t1', 'category-spike:cat_food:2026-06'])
    && JSON.stringify(cleanup.hidden) === JSON.stringify(['somevendorkey'])
    && JSON.stringify(cleanup.ov) === JSON.stringify(['livekey']),
    JSON.stringify(cleanup))
  await page.evaluate(() => { DB.set('finDismissedAnomalies', []); DB.set('finRecurringHidden', []); DB.set('finRecurringAmountOverride', {}) })

  // ===== local snapshots: write → tamper → restore payload equals original =====
  const snapRes = await page.evaluate(async () => {
    const before = JSON.stringify(getTransactions())
    const meta = await writeLocalSnapshot('manual')
    if (!meta) return { ok: false, why: 'no meta' }
    // simulate data damage
    DB.set('finTransactions', [])
    const metas = await listLocalSnapshots()
    const payload = await _snapGetPayload(metas[0].id)
    if (!validateBackupData(payload)) return { ok: false, why: 'invalid payload' }
    applyBackupData(payload)
    const after = JSON.stringify(getTransactions())
    return { ok: before === after, why: 'roundtrip', count: metas.length }
  })
  check('local snapshot write→restore roundtrip identical', snapRes.ok, snapRes.why)
  const badRejected = await page.evaluate(() =>
    !validateBackupData(null) && !validateBackupData([]) && !validateBackupData({}) &&
    !validateBackupData({ transactions: 'x' }) && validateBackupData({ transactions: [] }))
  check('validateBackupData rejects malformed payloads', badRejected)

  // ===== perf: 10k transactions =====
  const perf = await page.evaluate(() => {
    const vendors = ['שופרסל', 'רמי לוי', 'פז', 'מסעדה', 'נטפליקס', 'חשמל', 'ארנונה', 'ביט דנה']
    const txs = getTransactions()
    for (let i = 0; i < 10000; i++) {
      const m = String(1 + (i % 12)).padStart(2, '0')
      const d = String(1 + (i % 28)).padStart(2, '0')
      txs.push({ id: 'p' + i, accountId: i % 5 === 0 ? 'cc1' : 'acc1', date: `202${4 + (i % 3)}-${m}-${d}`,
        amount: -(20 + (i % 400)), vendor: vendors[i % vendors.length], type: 'expense',
        categoryId: i % 3 === 0 ? 'cat_food' : '', createdAt: 1 })
    }
    DB.set('finTransactions', txs)
    const t0 = performance.now()
    navigate('dashboard')
    const t1 = performance.now()
    navigate('transactions')
    const t2 = performance.now()
    navigate('analysis')
    const t3 = performance.now()
    return { dashboard: Math.round(t1 - t0), transactions: Math.round(t2 - t1), analysis: Math.round(t3 - t2) }
  })
  console.log('perf(ms) with 10k tx:', JSON.stringify(perf))
  check('perf: dashboard render < 4000ms', perf.dashboard < 4000, `${perf.dashboard}ms`)
  check('perf: transactions render < 4000ms', perf.transactions < 4000, `${perf.transactions}ms`)
  check('no pageerror after perf run', page._errors.length === 0, page._errors.join(' | '))
  await page.close()

  // ===== a missing chart library costs the chart, not the screen =====
  const np = await newPage(browser)
  await np.route(/vendor\/chart/, r => r.abort())
  await seed(np)
  const noChart = await np.evaluate(() => {
    const out = {}
    for (const [screen, lastPart] of [['analysis', 'topVendors']]) {
      navigate(screen)
      out[screen] = document.getElementById(lastPart).textContent.trim().length > 0
        && document.querySelectorAll(`#screen-${screen} .chart-missing`).length > 0
    }
    return out
  })
  check('no chart library: the analysis still renders', noChart.analysis && !np._errors.length, JSON.stringify(noChart) + np._errors.join(' | '))
  await np.close()

  // ===== spreadsheet libraries load on demand and stay apart =====
  const xl = await (async () => {
    const p = await newPage(browser)
    await seed(p)
    const res = await p.evaluate(async () => {
      const before = typeof window.XLSX
      const style = await loadXlsxStyle()
      const wb = style.utils.book_new()
      style.utils.book_append_sheet(wb, style.utils.aoa_to_sheet([['תאריך'], [new Date(2026, 10, 5)]], { cellDates: true }), 'א')
      const bytes = style.write(wb, { type: 'array', bookType: 'xlsx', cellDates: true })
      const plain = await loadXlsx()
      const back = plain.utils.sheet_to_json(plain.read(bytes, { type: 'array', cellDates: true }).Sheets['א'], { header: 1, raw: true })
      return { before, plain: plain.version, isGlobal: window.XLSX === plain, day: _iso(back[1][0]) }
    })
    await p.close()
    return res
  })()
  check('spreadsheet: loaded on demand, a date survives the round trip',
    xl.before === 'undefined' && xl.plain === '0.20.3' && xl.isGlobal && xl.day === '2026-11-05', JSON.stringify(xl))

  // ===== two statements dropped together, down to the saved rows =====
  const ip = await newPage(browser)
  await seed(ip)
  const imported = await ip.evaluate(async () => {
    const X = await loadXlsx()
    const book = rows => {
      const wb = X.utils.book_new()
      X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(rows, { cellDates: true }), 'א')
      return new File([X.write(wb, { type: 'array', bookType: 'xlsx' })], rows[0][0] + '.xlsx')
    }
    const until = async test => { for (let i = 0; i < 60 && !test(); i++) await new Promise(r => setTimeout(r, 50)) }
    const shown = id => document.getElementById(id).style.display === 'block'
    const before = getTransactions().length
    navigate('import')
    importFiles([
      book([['חשבון עוש'], ['תאריך', 'תיאור', 'סכום'], [new Date(2026, 10, 5), 'עירייה', -610], [new Date(2026, 10, 25), 'החזר מס', 150]]),
      book([['דוח כרטיס'], ['תאריך עסקה', 'שם בית עסק', 'סכום חיוב'], [new Date(2026, 10, 6), 'ספרים', 88.5]]),
    ])
    for (const account of ['acc1', 'cc1']) {
      await until(() => document.getElementById('tplWizardModal').classList.contains('open'))
      saveTplWizard()
      await until(() => shown('importStepAccount'))
      document.getElementById('importAccountPromptSel').value = account
      confirmImportAccount()
      await until(() => shown('importStep3'))
      saveImport()
    }
    await until(() => shown('importStep4'))
    const list = document.getElementById('importDoneList').textContent, saved = getTransactions().slice(before)
    openImported()
    const seen = _getFiltered().filter(t => saved.some(x => x.id === t.id)).length
    return { list, seen, done: document.getElementById('importDoneMsg').textContent,
      rows: getTransactions().slice(before).map(t => [t.accountId, t.date, t.amount].join(' ')) }
  })
  check('import: two spreadsheets, mapped, assigned and saved',
    imported.rows.join() === 'acc1 2026-11-05 -610,acc1 2026-11-25 150,cc1 2026-11-06 -88.5' && imported.seen === 3 && imported.list.includes('בחיוב של 11/2026') && !ip._errors.length,
    JSON.stringify(imported) + ip._errors.join(' | '))
  await ip.close()

  // ===== mobile =====
  const mp = await newPage(browser, { mobile: true })
  await seed(mp)
  const isMobileUi = await mp.evaluate(() => typeof IS_MOBILE_UI !== 'undefined' && IS_MOBILE_UI)
  check('mobile UI gate active', isMobileUi)
  for (const s of ['dashboard', 'transactions', 'analysis', 'recurring', 'budget', 'property', 'settings']) {
    await mp.evaluate(scr => navigate(scr), s)
    await mp.waitForTimeout(250)
  }
  check('mobile: screens render without pageerror', mp._errors.length === 0, mp._errors.join(' | '))
  check('mobile: XSS inert', !(await mp.evaluate(() => !!window.__xss)))
  await mp.evaluate(() => navigate('dashboard'))
  await mp.waitForTimeout(300)
  check('mobile: feedback dock present in topbar', await mp.locator('#screen-dashboard .feedback-dock').count() > 0)
  await mp.close()

  await browser.close()
  console.log(failures.length ? `\nFAILED: ${failures.length}` : '\nALL SMOKE CHECKS PASSED')
  process.exit(failures.length ? 1 : 0)
}

main().catch(e => { console.error('SMOKE CRASHED', e); process.exit(1) })
