// ===== AGENT =====
// What the app would do next, as proposals. Each says what will change, goes through
// the same functions as the screens (rules, links, categories), and writes nothing
// before it is approved. A proposal that was turned down does not come back.
// docs/dev/agent.md

const AGENT_TAKEN_OUT = 3        // times by hand before "always?" is asked

function getAgentDismissed() { return new Set(DB.get('finAgentDismissed', [])) }

// { key, icon, title, detail, yes: { label, run }, more?: { label, run }, also?: { label, run }, covers?: [ids without a category] }
function agentProposals() {
  const dismissed = getAgentDismissed()
  return [..._agentCards(), ..._agentNotMine(), ..._agentKnownCategories(), ..._agentAiCategories()].filter(p => !dismissed.has(p.key))
}

const _agentVendor = t => resolveVendor(t.vendor, t.amount, getTxAliasDay(t)) || t.vendor || '—'
const _whole = n => formatCurrencyPlain(n, { whole: true })     // a detail is text

// ----- a statement that is not here -----
// The balance of the month is right without it, since the bill left the bank. What it
// was spent on is not known.
function missingStatements(month, isFull) {
  if (!isFull) return []
  const detail = ccDetailByBill(), dismissed = getAgentDismissed(), recent = [1, 2, 3].map(n => shiftMonth(month, -n))
  const paid = getTransactions().filter(t => t.date && Math.abs(_daysBetween(t.date, `${month}-15`)) <= 25 && ccLumpTargetForTx(t))
  return getAccounts().filter(a => a.type === 'credit_card' && !detail.has(`${a.id}|${month}`) && recent.some(m => detail.has(`${a.id}|${m}`))
    && paid.some(t => _ccLumpBillMonth(t, a.id) === month && (ccLumpTargetForTx(t) === a.id || ccLumpNeedsLink(t, detail))))
    .map(a => ({
      key: `statement:${a.id}|${month}`, icon: 'file', title: `חסר הדוח של «${a.name}» ל${_budgetFormatMonth(month)}`,
      detail: 'המאזן נכון גם בלעדיו. חסר הפירוט לפי קטגוריה', yes: { label: 'ייבוא', run: () => navigate('import') },
    })).filter(p => !dismissed.has(p.key))
}

// ----- a card payment without its card -----
function unlinkedCardPayments() {
  const detail = ccDetailByBill()
  return getTransactions().filter(t => ccLumpNeedsLink(t, detail)).sort((a, b) => b.date.localeCompare(a.date))
}

// The cards whose bills come closest to the payment, or none when nothing is close.
function guessPaymentCards(t, detail = ccDetailByBill()) {
  const due = Math.abs(t.amount), mine = detail.settled.get(t.id)?.cards || {}
  const open = getAccounts().filter(a => a.type === 'credit_card').map(a => {
    const bill = `${a.id}|${_ccLumpBillMonth(t, a.id)}`
    return { id: a.id, sum: (detail.settled.left.get(bill) || 0) + (mine[a.id] || 0) }
  }).filter(c => c.sum > 0).slice(0, 10)
  let best = null
  for (let bits = 1; bits < 1 << open.length; bits++) {
    const set = open.filter((_, i) => bits >> i & 1), gap = Math.abs(set.reduce((s, c) => s + c.sum, 0) - due)
    if (gap <= due * CC_NEAR_GAP && (!best || gap < best.gap)) best = { gap, ids: set.map(c => c.id) }
  }
  return best ? best.ids : []
}

function _agentCards() {
  const names = new Map(getAccounts().map(a => [a.id, a.name]))
  return unlinkedCardPayments().map(t => {
    const cards = guessPaymentCards(t), pick = { label: 'בחירת כרטיס', run: () => openEditModal(t.id) }
    const none = { label: 'אין דוחות לכרטיס הזה', run: () => markNoStatements(t.id) }
    const named = cards.map(id => `«${names.get(id)}»`).join(' ו')
    return {
      key: `card:${t.id}`, icon: 'card', covers: t.categoryId ? [] : [t.id], yes: cards.length ? { label: 'קישור', run: () => linkPaymentToCards(t.id, cards) } : none, more: pick, ...(cards.length ? { also: none } : {}),
      title: cards.length > 1 ? `התשלום הזה הוא של הכרטיסים ${named}?` : cards.length ? `התשלום הזה הוא של ${named}?` : 'של איזה כרטיס התשלום הזה?',
      detail: `${_agentVendor(t)} · ${formatDate(t.date)} · ${_whole(Math.abs(t.amount))}`,
    }
  })
}

// One debit can pay for several cards. The first is the link every screen knows;
// `ccPaymentCards` has them all, for _settleCcLumps.
function linkPaymentToCards(txId, cards) {
  _agentDo(['finTransactions'], () => {
    const all = getTransactions(), t = all.find(x => x.id === txId)
    if (!t) return
    t.ccPaymentForAccountId = cards[0]
    t.ccLinkManual = true
    if (cards.length > 1) t.ccPaymentCards = cards
    delete t.ccNoStatement
    DB.set('finTransactions', all)
  }, 'התשלום קושר לכרטיס')
}

// The statements of this card are never imported: every payment written like this
// one, past and future, is an ordinary expense. When the bank writes the payments of
// a card with statements the same way, the user says which ones are meant.
async function markNoStatements(txId) {
  const t = getTransactions().find(x => x.id === txId)
  if (!t) return
  const detail = ccDetailByBill(), key = ccPaymentTextKey(t)
  const ofCard = x => x.ccPaymentForAccountId || (ccLumpNeedsLink(x, detail) ? guessPaymentCards(x, detail).length : detail.settled?.get(x.id)?.paid)
  const alike = key ? getTransactions().filter(x => x.id !== txId && x.amount < 0 && x.type !== 'transfer' && ccPaymentTextKey(x) === key) : []
  let scope = key ? 'all' : 'one'
  if (alike.some(ofCard)) scope = await choiceDialog('חלק מהתשלומים שכתובים כך שייכים לכרטיס שיש לו דוחות.', {
    title: _agentVendor(t), icon: uiIcon('card', 24),
    choices: [
      { value: 'shared', label: 'כל מה שלא מתאים לדוח', hint: 'תשלום שהסכום שלו קרוב לדוח שיובא יישאר של הכרטיס ההוא' },
      { value: 'one', label: 'רק התשלום הזה', hint: `${formatDate(t.date)} · ${formatCurrencyPlain(Math.abs(t.amount))}` },
    ],
  })
  if (!scope) return
  const before = unlinkedCardPayments().length
  const undo = undoable(['finTransactions', 'finNoStatementCards'], () => {
    if (scope === 'one') DB.set('finTransactions', getTransactions().map(x => x.id === txId ? { ...x, ccNoStatement: true } : x))
    if (scope !== 'one') DB.set('finNoStatementCards', [...getNoStatementCards().filter(r => r.key !== key), { id: genId(), key, vendor: t.vendor, shared: scope === 'shared' }])
    invalidateAllCaches()
  })
  const n = before - unlinkedCardPayments().length
  toast(`${countOf(n, 'תשלום אחד נספר', 'תשלומים נספרים')} מעכשיו כעסקה רגילה${scope === 'one' ? '' : ', וכך גם הבאים'}`, { type: 'success', action: { label: 'בטל', onClick: undo } })
  refreshScreen()
}

// ----- a vendor the user keeps taking out of the budget -----
function _agentNotMine() {
  const by = new Map(), month = _ym(new Date())
  for (const t of getTransactions()) {
    if (!t.excludeFromBudget || !t.vendor || isNamelessPayment(t.vendor) || t.type === 'transfer') continue
    const key = `${shareSide(t)}:${shareVendorKey(t)}`
    if (!by.has(key)) by.set(key, [])
    by.get(key).push(t)
  }
  return [...by].filter(([, rows]) => rows.length >= AGENT_TAKEN_OUT).flatMap(([key, rows]) => {
    const last = rows.reduce((a, b) => b.date > a.date ? b : a)
    if (last.share || (shareRuleAt(last, month) || SHARE_ALL).mode !== 'all') return []
    const money = shareSide(last) === 'in' ? 'ההכנסה' : 'ההוצאה'
    return [{
      key: `notmine:${key}`, icon: 'eyeoff', title: `להוציא את «${_agentVendor(last)}» מהבית?`,
      detail: `${money} הוצאה מהתקציב ${rows.length} פעמים. מעכשיו היא לא תיספר, גם בייבוא הבא`,
      yes: { label: 'אישור', run: () => _agentDo(['finShareRules'], () => setShareRule(last, { mode: 'none' }, getTxEffectiveMonth(last)), 'מעכשיו זה לא נספר') },
      more: { label: 'רק חלק ממנה שלי', run: () => openShareForm(last.id) },
    }]
  })
}

// ----- categories -----
function _agentKnownCategories() {
  const { sure } = computeAutoCategorizePlan()
  if (!sure.size) return []
  const names = [...new Set([...sure.values()].map(id => getCategoryById(id)?.name).filter(Boolean))]
  return [{
    key: `known:${[...sure.keys()].sort().join()}`, icon: 'tag', covers: [...sure.keys()],
    title: `${countOf(sure.size, 'עסקה אחת', 'עסקאות')} של ספקים מוכרים, בלי קטגוריה`,
    detail: `לפי מה שנבחר להם בעבר: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` ועוד ${names.length - 3}` : ''}`,
    yes: { label: 'סיווג', run: () => _applyCategories(computeAutoCategorizePlan().sure, 'autocat') },
  }]
}

function _agentAiCategories() {
  const rows = aiCategoryRows()
  return rows.length ? [{
    key: `ai:${rows.map(r => r.key).sort().join()}`, icon: 'sparkles', covers: rows.flatMap(r => r.ids),
    title: `${countOf(rows.reduce((s, r) => s + r.ids.length, 0), 'עסקה אחת סווגה', 'עסקאות סווגו')} עם AI`, detail: 'הקטגוריות יישמרו רק אחרי אישור',
    yes: { label: 'בדיקה ואישור', run: openAiCategories },
  }] : []
}

// ----- approve and turn down -----
function _agentDo(keys, change, done) {
  const undo = undoable(keys, change)
  invalidateAllCaches()
  toast(done, { type: 'success', action: { label: 'בטל', onClick: undo } })
  refreshScreen()
}

const AGENT_ROWS = 4             // the rest wait under one line
let _agentShown = []         // keys hold vendor names, so the buttons get an index
function agentRun(i, which) {
  const p = _agentShown[i]
  if (p?.[which]) p[which].run()
}
function agentDismiss(i) {
  const p = _agentShown[i]
  if (p) _agentDo(['finAgentDismissed'], () => DB.set('finAgentDismissed', [...getAgentDismissed().add(p.key)]), 'ההצעה ירדה מהרשימה')
}

function agentRowsHTML(list = agentProposals()) {
  _agentShown = list
  const rows = list.map((p, i) => `<div class="todo-row">
    <span class="todo-ic">${uiIcon(p.icon, 18)}</span>
    <div class="todo-main"><strong>${escHtml(p.title)}</strong><span>${moneyHTML(p.detail)}</span></div>
    <div class="todo-btns">
      <button type="button" class="btn-primary btn-sm" onclick="agentRun(${i},'yes')">${p.yes.label}</button>
      ${p.more ? `<button type="button" class="btn-ghost btn-sm" onclick="agentRun(${i},'more')">${p.more.label}</button>` : ''}
      ${p.also ? `<button type="button" class="btn-ghost btn-sm" onclick="agentRun(${i},'also')">${p.also.label}</button>` : ''}
      <button type="button" class="todo-no" aria-label="הסרת ההצעה: ${escAttr(p.title)}" title="להסיר את ההצעה" onclick="agentDismiss(${i})">✕</button>
    </div>
  </div>`)
  if (rows.length <= AGENT_ROWS + 1) return rows.join('')
  return rows.slice(0, AGENT_ROWS).join('') + `<details class="cat-more" id="agentMore" ${document.getElementById('agentMore')?.open ? 'open' : ''}><summary>עוד ${rows.length - AGENT_ROWS} הצעות</summary>${rows.slice(AGENT_ROWS).join('')}</details>`
}

// ===== CATEGORIES FROM AI, WAITING FOR APPROVAL =====
// Vendor → category as the model answered. On this device only: approving writes
// the category to the transactions and a rule for the next ones, and those are synced.
function aiCategoryRows() {
  const found = DB.get('finAiCategories', {}), detail = ccDetailByBill(), rows = new Map()
  if (!Object.keys(found).length) return []
  for (const t of getTransactions()) {
    const key = t.vendor && needsCategory(t, detail) ? normalizeVendorForAutocat(t.vendor) : '', { id, brand = '' } = key && found[key] ? (typeof found[key] === 'string' ? { id: found[key] } : found[key]) : {}
    if (!id || !getCategoryById(id)) continue
    if (!rows.has(key)) rows.set(key, { key, vendor: _agentVendor(t), raw: t.vendor, brand, categoryId: id, ids: [] })
    rows.get(key).ids.push(t.id)
  }
  return [...rows.values()].sort((a, b) => b.ids.length - a.ids.length)
}

function openAiCategories() {
  const rows = aiCategoryRows(), cats = getCategoriesSorted(), txs = getTransactions()
  const wide = r => { const p = _learnedPattern(r.raw, r.brand, r.categoryId, txs); return p.exact ? '' : p.pattern }
  if (!rows.length) return
  const options = chosen => [['expense', 'הוצאות'], ['income', 'הכנסות']].map(([type, label]) => `<optgroup label="${label}">${cats.filter(c => c.type === type)
    .map(c => `<option value="${escAttr(c.id)}" ${c.id === chosen ? 'selected' : ''}>${escHtml(c.name)}</option>`).join('')}</optgroup>`).join('')
  UK_sheet({
    title: 'סיווג לאישור',
    content: `<p class="autocat-summary">מה שיאושר יישמר ככלל, ועסקאות כאלה יסווגו לבד בייבוא הבא. מה שלא מתאים אפשר לשנות, או להשאיר בלי קטגוריה.</p><div class="autocat-list">${rows.map((r, i) => `
      <div class="autocat-row">
        <label class="autocat-row-head" for="aicat${i}"><span class="autocat-vendor">${escHtml(r.vendor)}</span><span class="autocat-count">${countOf(r.ids.length, 'עסקה אחת', 'עסקאות')}</span></label>
        ${wide(r) ? `<div class="autocat-candidates">הכלל יחול על כל ספק שכתוב בו «${escHtml(wide(r))}»</div>` : ''}
        <select class="autocat-select" id="aicat${i}"><option value="">להשאיר בלי קטגוריה</option>${options(r.categoryId)}</select>
      </div>`).join('')}</div>`,
    actions: [{ label: 'אישור', primary: true, onClick: () => {
      const byId = new Map(), learn = []
      rows.forEach((r, i) => {
        const id = document.getElementById(`aicat${i}`).value
        if (!id) return
        r.ids.forEach(x => byId.set(x, id))
        learn.push({ vendor: r.raw, brand: r.brand, categoryId: id })
      })
      DB.set('finAiCategories', {})
      if (!_applyCategories(byId, 'ai', learn)) refreshScreen()
    } }],
  })
}
