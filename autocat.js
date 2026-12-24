// ===== AUTO-CATEGORIZE =====
// Deterministic propagation of categories: learns vendor→category rules from
// already-categorized transactions, applies to uncategorized ones.

const AUTOCAT_CONFIDENCE_THRESHOLD = 0.8  // ≥80% of sightings agree → apply

function normalizeVendorForAutocat(v) {
  return (v || '')
    .toLowerCase()
    .replace(/\d+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function _buildVendorCategoryRules(txs) {
  const rules = {}
  for (const t of txs) {
    if (!t.categoryId || !t.vendor) continue
    if (t.oneOff) continue  // one-off manual categorizations don't teach the vendor→category map
    const k = normalizeVendorForAutocat(t.vendor)
    if (!k) continue
    if (!rules[k]) rules[k] = {}
    rules[k][t.categoryId] = (rules[k][t.categoryId] || 0) + 1
  }
  return rules
}

// Rows without a category whose vendor already has one. `sure`: rowId → category.
// `unsure`: vendors that got different categories before; the user decides.
function computeAutoCategorizePlan() {
  const all = getTransactions(), rules = _buildVendorCategoryRules(all), detail = ccDetailByBill()
  const sure = new Map(), unsure = new Map()
  for (const t of all) {
    if (!t.vendor || !needsCategory(t, detail)) continue
    const key = normalizeVendorForAutocat(t.vendor)
    if (!key || !rules[key]) continue
    const seen = Object.entries(rules[key]).sort((a, b) => b[1] - a[1])
    const total = seen.reduce((s, [, n]) => s + n, 0)
    if (seen[0][1] / total >= AUTOCAT_CONFIDENCE_THRESHOLD) sure.set(t.id, seen[0][0])
    else if (unsure.has(key)) unsure.get(key).txIds.push(t.id)
    else unsure.set(key, { vendor: t.vendor, txIds: [t.id], seen })
  }
  return { sure, unsure: [...unsure.values()] }
}

// Writes the categories the map holds, and never over one that exists.
function _setCategories(byId, source) {
  const txs = getTransactions()
  let n = 0
  txs.forEach(t => {
    if (t.categoryId || !byId.has(t.id)) return
    t.categoryId = byId.get(t.id)
    t.categorySource = source
    n++
  })
  if (n) DB.set('finTransactions', txs)
  return n
}

function _applyCategories(byId, source) {
  let n = 0
  const undo = undoable(['finTransactions'], () => { n = _setCategories(byId, source) })
  if (n) {
    toast(countOf(n, 'עסקה אחת קיבלה קטגוריה', 'עסקאות קיבלו קטגוריה'), { type: 'success', action: { label: 'בטל', onClick: undo } })
    refreshScreen()
  }
  return n
}

// ===== UI =====
let _autocatPlan = null

function runAutoCategorize() {
  const plan = computeAutoCategorizePlan()
  if (!plan.sure.size && !plan.unsure.length) {
    toast(getTransactions().some(t => needsCategory(t))
      ? 'לא נמצאו ספקים מוכרים. אחרי שספק מקבל קטגוריה פעם אחת, הסיווג האוטומטי ממשיך לבד.'
      : 'לכל העסקאות כבר יש קטגוריה', { type: 'info', duration: 6000 })
    return
  }
  _applyCategories(plan.sure, 'autocat')
  if (plan.unsure.length) _openAutocatChoices(plan.unsure)
}

function _openAutocatChoices(unsure) {
  _autocatPlan = unsure
  const cats = getCategoriesSorted()
  const options = [['expense', 'הוצאות'], ['income', 'הכנסות']].map(([type, label]) =>
    `<optgroup label="${label}">${cats.filter(c => c.type === type).map(c => `<option value="${escHtml(c.id)}">${escHtml(c.name)}</option>`).join('')}</optgroup>`).join('')
  document.getElementById('autocatModalBody').innerHTML = `
    <p class="autocat-summary">${countOf(unsure.length, 'ספק אחד קיבל', 'ספקים קיבלו')} עד היום קטגוריות שונות. מה מתאים לעסקאות שנשארו בלי קטגוריה?</p>
    <div class="autocat-list">${unsure.map((v, i) => `
      <div class="autocat-row">
        <label class="autocat-row-head" for="autocat${i}">
          <span class="autocat-vendor">${escHtml(resolveVendor(v.vendor) || v.vendor)}</span>
          <span class="autocat-count">${countOf(v.txIds.length, 'עסקה אחת', 'עסקאות')}</span>
        </label>
        <div class="autocat-candidates">עד היום: ${v.seen.map(([id, n]) => `${escHtml(getCategoryById(id)?.name || 'קטגוריה שנמחקה')} (${n})`).join(', ')}</div>
        <select class="autocat-select" id="autocat${i}"><option value="">להשאיר בלי קטגוריה</option>${options}</select>
      </div>`).join('')}</div>`
  document.getElementById('autocatModal').classList.add('open')
}

function applyAutocatChoices() {
  const byId = new Map()
  _autocatPlan.forEach((v, i) => {
    const categoryId = document.getElementById('autocat' + i).value
    if (categoryId) v.txIds.forEach(id => byId.set(id, categoryId))
  })
  closeAutocatModal()
  _applyCategories(byId, 'autocat')
}

function closeAutocatModal() {
  document.getElementById('autocatModal').classList.remove('open')
  _autocatPlan = null
}

// ===== GEMINI VENDOR CATEGORIZATION =====
// Only when asked for: sends the vendor names that have no category (names, no
// amounts) and gets a category for each. The local rules above come first.
async function runGeminiCategorize() {
  const apiKey = getApiKey()
  if (!apiKey) { toast('לסיווג עם AI צריך מפתח Gemini', { type: 'error', action: { label: 'להגדרות', onClick: () => openSettingsTab('api') } }); return }

  const detail = ccDetailByBill()
  const vendors = new Map()      // normalised → as written
  for (const t of getTransactions()) {
    const key = t.vendor && needsCategory(t, detail) ? normalizeVendorForAutocat(t.vendor) : ''
    if (key && !vendors.has(key)) vendors.set(key, t.vendor)
  }
  if (!vendors.size) { toast('לכל העסקאות כבר יש קטגוריה', { type: 'info' }); return }
  if (vendors.size > 200 && !(await confirmDialog(`יש ${vendors.size} ספקים בלי קטגוריה. הסיווג יכול לקחת כמה דקות.`, { confirmText: 'להתחיל' }))) return

  const cats = getCategories()
  const prompt = `סווג כל שם ספק לאחת מהקטגוריות הבאות.
החזר JSON בלבד בפורמט {"vendor_name":"category_id"} — ללא טקסט נוסף, ללא backticks.
אם אין התאמה ברורה, השמט את הספק. השתמש ב-id המדויק מהרשימה (cat_...).

קטגוריות זמינות:
${cats.filter(c => c.type === 'expense' || c.type === 'income').map(c => `- ${c.name} (id=${c.id}, ${c.type === 'expense' ? 'הוצאה' : 'הכנסה'})`).join('\n')}

ספקים לסיווג:
${[...vendors.values()].map(v => `- ${v}`).join('\n')}`

  const btns = document.querySelectorAll('button[onclick="runGeminiCategorize()"]')
  btns.forEach(b => { b.disabled = true })
  toast('שמות הספקים נשלחו לסיווג', { type: 'info' })
  try {
    const data = await callGemini(apiKey, { contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 32768 } })
    const answer = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('')
    const from = answer.indexOf('{'), to = answer.lastIndexOf('}')
    let found
    try { found = JSON.parse(answer.slice(from, to + 1)) } catch { throw new Error('התשובה לא התקבלה במבנה הנכון. אפשר לנסות שוב.') }
    const known = new Set(cats.map(c => c.id)), byVendor = new Map()
    for (const [vendor, id] of Object.entries(found)) if (known.has(id)) byVendor.set(normalizeVendorForAutocat(vendor), id)
    const now = ccDetailByBill(), byId = new Map()
    for (const t of getTransactions()) {
      const id = t.vendor && needsCategory(t, now) && byVendor.get(normalizeVendorForAutocat(t.vendor))
      if (id) byId.set(t.id, id)
    }
    if (!_applyCategories(byId, 'ai')) toast('לא נמצאה קטגוריה מתאימה לאף ספק', { type: 'info' })
  } catch (err) {
    console.error('Gemini categorize error:', err)
    toast('הסיווג לא הושלם. ' + errorText(err), { type: 'error', duration: 6000 })
  } finally {
    btns.forEach(b => { b.disabled = false })
  }
}
