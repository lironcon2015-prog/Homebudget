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

// "העברה בביט", "PAYBOX", "העברה": the payee is a person the line does not name, so
// the text says nothing about what the money was for.
const _NAMELESS_WORD = /^(?:bit|paybox|pay|box|[בלמהו]?(?:ביט|פייבוקס|העבר(?:ה|ת|ות)?)|פיי|בוקס|כספים|כסף|תשלום|זיכוי|חיוב|בנקאית|מיידית|דיגיטלית|מאת|ל?מקבל|לטובת|אפליקצי(?:ה|ית)|באפליקציה|ב?אינטרנט|[למב]?חשבון|בע|מ|אל|של|ל|ב)$/
function isNamelessPayment(vendor) {
  const words = normalizeVendorForAutocat(vendor).split(' ')
  return words.some(w => /^(?:bit|paybox|box|[בלמהו]?(?:ביט|פייבוקס|העבר(?:ה|ת|ות)?)|בוקס)$/.test(w)) && words.every(w => _NAMELESS_WORD.test(w))
}

// vendor → category → how many times. Only a person's choice teaches: a guess
// that was counted as one kept itself alive, and eight wrong guesses outvoted the
// correction. Rows from before sources were kept (or from the file itself) teach
// only about vendors the user never decided on.
// What AI decided teaches through a rule of its own (learnCategories), which the
// user can see and delete; its rows must not bring a deleted rule back.
const _AUTOCAT_GUESSES = new Set(['ai', 'autocat', 'rule'])
function _surest(seen) {
  const [top] = Object.entries(seen || {}).sort((a, b) => b[1] - a[1])
  return top && top[1] / Object.values(seen).reduce((s, n) => s + n, 0) >= AUTOCAT_CONFIDENCE_THRESHOLD ? top[0] : ''
}
function _buildVendorCategoryRules(txs) {
  const chosen = {}, older = {}
  for (const t of txs) {
    if (!t.categoryId || !t.vendor || t.oneOff || _AUTOCAT_GUESSES.has(t.categorySource) || isNamelessPayment(t.vendor)) continue
    const k = normalizeVendorForAutocat(t.vendor)
    if (!k) continue
    const rules = t.categorySource === 'manual' ? chosen : older
    if (!rules[k]) rules[k] = {}
    rules[k][t.categoryId] = (rules[k][t.categoryId] || 0) + 1
  }
  // Two choices that disagree decide nothing by themselves: the rest is counted too.
  for (const k in chosen) if (!_surest(chosen[k])) for (const id in older[k] || {}) chosen[k][id] = (chosen[k][id] || 0) + older[k][id]
  return { ...older, ...chosen }
}

// The category the user gave this vendor by hand, or ''. It beats any guess,
// the built-in list's and the AI's included.
function chosenCategoryByVendor(txs) {
  const rules = _buildVendorCategoryRules(txs.filter(t => t.categorySource === 'manual'))
  return vendor => _surest(rules[normalizeVendorForAutocat(vendor)])
}

// ----- what the app learned from AI -----
// Rules like the user's own, in the same list, marked `learned`. `pattern` is a
// normalised name: `exact` stands for that vendor only, and without it for every
// vendor that has those words (the business, whatever the branch). They come after
// the user's rules and after a category chosen by hand, and before any guess.
const _hasWords = (text, words) => ` ${text} `.includes(` ${words} `)
const _learnedId = pattern => 'ai:' + pattern

let _learnedCache = { key: '', find: null }
function learnedCategoryFor(vendor) {
  const key = DB.rev ? DB.rev('finCategoryRules') + ':' + DB.rev('finTransactions') : ''
  if (!key || _learnedCache.key !== key || !_learnedCache.find) {
    const rules = getCategoryRules().filter(r => r.learned && r.categoryId)
    const exact = new Map(rules.filter(r => r.exact).map(r => [r.pattern, r.categoryId]))
    const wide = rules.filter(r => !r.exact).sort((a, b) => b.pattern.length - a.pattern.length)
    const chosen = rules.length ? chosenCategoryByVendor(getTransactions()) : null
    _learnedCache = { key, find: v => {
      const name = rules.length && !isNamelessPayment(v) ? normalizeVendorForAutocat(v) : ''
      return !name ? '' : chosen(v) || exact.get(name) || wide.find(r => _hasWords(name, r.pattern))?.categoryId || ''
    } }
  }
  return _learnedCache.find(vendor)
}

// The words a rule may go by: the business the AI named, if the vendor really is
// written that way and no vendor with those words has another category.
function _learnedPattern(vendor, brand, categoryId, txs) {
  const whole = normalizeVendorForAutocat(vendor), words = normalizeVendorForAutocat(brand)
  if (words.length < 3 || words === whole || !_hasWords(whole, words) || isNamelessPayment(words)) return { pattern: whole, exact: words !== whole || words.length < 3 }
  const other = txs.some(t => t.categoryId && t.categoryId !== categoryId && t.vendor && _hasWords(normalizeVendorForAutocat(t.vendor), words))
    || getCategoryRules().some(r => r.learned && r.categoryId !== categoryId && _hasWords(r.pattern, words))
  return other ? { pattern: whole, exact: true } : { pattern: words, exact: false }
}

// [{ vendor, categoryId, brand? }] → rules. A vendor that came with different
// categories teaches nothing. Returns how many rules are new or changed.
function learnCategories(found) {
  const txs = getTransactions(), rules = getCategoryRules(), byVendor = new Map()
  for (const f of found) {
    const key = normalizeVendorForAutocat(f.vendor)
    if (!key || !f.categoryId || isNamelessPayment(f.vendor)) continue
    if (!byVendor.has(key)) byVendor.set(key, { ...f, seen: {} })
    const seen = byVendor.get(key).seen
    seen[f.categoryId] = (seen[f.categoryId] || 0) + 1
  }
  let n = 0
  for (const f of byVendor.values()) {
    const categoryId = _surest(f.seen)
    if (!categoryId) continue
    const { pattern, exact } = _learnedPattern(f.vendor, f.brand, categoryId, txs)
    // The same id on every device, so that two that learned one thing have one rule.
    const rule = { id: _learnedId(pattern), pattern, categoryId, learned: true, ...(exact ? { exact } : {}), createdAt: Date.now() }
    const at = rules.findIndex(r => r.id === rule.id)
    if (at < 0) rules.push(rule)
    else if (!rules[at].learned || rules[at].categoryId === categoryId && (!rules[at].exact || exact)) continue
    else rules[at] = rule
    n++
  }
  if (n) saveCategoryRules(rules)
  return n
}

// Until 1.56 every category taught the next import, and then those of AI stopped.
// What they had taught becomes rules, once.
function migrateLearnedCategories_v1() {
  if (localStorage.getItem('migration_learned_categories_v1') === '1') return
  const all = getTransactions(), taught = _buildVendorCategoryRules(all), seen = {}, vendors = new Map()
  for (const t of all) {
    const key = t.categoryId && t.vendor && !t.oneOff && !isNamelessPayment(t.vendor) && getCategoryById(t.categoryId) ? normalizeVendorForAutocat(t.vendor) : ''
    if (!key || _surest(taught[key])) continue
    seen[key] = seen[key] || {}
    seen[key][t.categoryId] = (seen[key][t.categoryId] || 0) + 1
    if (t.categorySource === 'ai' || t.categorySource === 'autocat') vendors.set(key, t.vendor)
  }
  learnCategories([...vendors].map(([key, vendor]) => ({ vendor, categoryId: _surest(seen[key]) })))
  localStorage.setItem('migration_learned_categories_v1', '1')
}

// Rows without a category whose vendor already has one. `sure`: rowId → category.
// `unsure`: vendors that got different categories before; the user decides.
function computeAutoCategorizePlan() {
  const all = getTransactions(), rules = _buildVendorCategoryRules(all), detail = ccDetailByBill()
  const sure = new Map(), unsure = new Map()
  for (const t of all) {
    if (!t.vendor || !needsCategory(t, detail)) continue
    const key = normalizeVendorForAutocat(t.vendor)
    if (!key || isNamelessPayment(t.vendor)) continue
    const learned = learnedCategoryFor(t.vendor)
    if (learned) { sure.set(t.id, learned); continue }
    if (!rules[key]) continue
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

// `learn`: what to remember for the next imports (learnCategories).
function _applyCategories(byId, source, learn = []) {
  let n = 0, rules = 0
  const undo = undoable(['finTransactions', 'finCategoryRules'], () => { n = _setCategories(byId, source); rules = learnCategories(learn) })
  if (n) {
    toast(countOf(n, 'עסקה אחת קיבלה קטגוריה', 'עסקאות קיבלו קטגוריה') + (rules ? '. בייבוא הבא זה יקרה לבד' : ''), { type: 'success', action: { label: 'בטל', onClick: undo } })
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
      ? 'לא נמצאו ספקים מוכרים. אחרי שבוחרים קטגוריה לספק, הסיווג האוטומטי ממשיך לבד.'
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
// amounts) and gets a category for each, which the user approves (agent.js). The
// local rules above come first.
// `quiet`: after an import, by the setting. It says nothing unless there is something to approve.
async function runGeminiCategorize({ quiet = false } = {}) {
  const apiKey = getApiKey()
  if (!apiKey) { toast('לסיווג עם AI צריך מפתח Gemini', { type: 'error', action: { label: 'להגדרות', onClick: () => openSettingsTab('api') } }); return }

  const detail = ccDetailByBill(), { sure } = computeAutoCategorizePlan()
  const vendors = new Map()      // normalised → as written
  for (const t of getTransactions()) {
    if (sure.has(t.id)) continue     // known already: no need to ask
    const key = t.vendor && needsCategory(t, detail) && !isNamelessPayment(t.vendor) ? normalizeVendorForAutocat(t.vendor) : ''
    if (key && !vendors.has(key)) vendors.set(key, t.vendor)
  }
  if (!vendors.size && sure.size && !quiet) { runAutoCategorize(); return }
  if (!vendors.size) { if (!quiet) toast('לכל העסקאות כבר יש קטגוריה', { type: 'info' }); return }
  if (vendors.size > 200 && !quiet && !(await confirmDialog(`יש ${vendors.size} ספקים בלי קטגוריה. הסיווג יכול לקחת כמה דקות.`, { confirmText: 'להתחיל' }))) return

  const cats = getCategories(), names = [...vendors.values()], keys = [...vendors.keys()]
  const prompt = `סווג כל שם ספק לאחת מהקטגוריות הבאות.
לכל ספק: n הוא המספר שלו ברשימה, id הוא ה-id המדויק של הקטגוריה.
brand הוא שם העסק בלבד, מועתק מתוך שם הספק בדיוק כפי שהוא כתוב, בלי סניף, עיר, מספר או צורת תשלום. לפיו יזוהו סניפים אחרים של אותו עסק, ולכן מילה כללית כמו "מסעדה" או "סופר" אינה brand. אם אין שם ברור, השמט את brand.
אם אין התאמה ברורה, השמט את הספק.

קטגוריות זמינות:
${cats.filter(c => c.type === 'expense' || c.type === 'income').map(c => `- ${c.name} (id=${c.id}, ${c.type === 'expense' ? 'הוצאה' : 'הכנסה'})`).join('\n')}

ספקים לסיווג:
${names.map((v, i) => `${i + 1}. ${v}`).join('\n')}`

  const btns = document.querySelectorAll('button[onclick="runGeminiCategorize()"]')
  btns.forEach(b => { b.disabled = true })
  if (!quiet) toast('שמות הספקים נשלחו לסיווג', { type: 'info' })
  try {
    const data = await callGemini(apiKey, { contents: [{ parts: [{ text: prompt }] }], generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: { type: 'ARRAY', items: { type: 'OBJECT', required: ['n', 'id'], properties: { n: { type: 'INTEGER' }, id: { type: 'STRING' }, brand: { type: 'STRING' } } } },
    } }, { task: 'text' })     // it teaches every import after it, so not the weakest model
    const answer = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('')
    let found
    try { found = JSON.parse(answer.slice(answer.indexOf('['), answer.lastIndexOf(']') + 1)) } catch { throw new Error('התשובה לא התקבלה במבנה הנכון. אפשר לנסות שוב.') }
    const known = new Set(cats.map(c => c.id)), byVendor = new Map()
    for (const { n, id, brand } of found) {
      const key = keys[n - 1], words = normalizeVendorForAutocat(brand)
      // The name of another line of the list: the numbers slipped, so the category is not this one's.
      if (!known.has(id) || !key || words && !_hasWords(key, words) && keys.some(k => _hasWords(k, words))) continue
      byVendor.set(key, { id, brand: brand || '' })
    }
    DB.set('finAiCategories', Object.fromEntries(byVendor))
    const got = aiCategoryRows().length
    if (quiet) { if (got) toast(`${countOf(got, 'ספק אחד סווג', 'ספקים סווגו')} עם AI`, { type: 'info', duration: 9000, action: { label: 'בדיקה ואישור', onClick: openAiCategories } }) }
    else if (got) openAiCategories()
    else toast('לא נמצאה קטגוריה מתאימה לאף ספק', { type: 'info' })
  } catch (err) {
    console.error('Gemini categorize error:', err)
    if (!quiet) toast('הסיווג לא הושלם. ' + errorText(err), { type: 'error', duration: 6000 })
  } finally {
    btns.forEach(b => { b.disabled = false })
  }
}
