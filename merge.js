// ===== MERGE =====
// Two devices changed the data since they last agreed. Three versions are compared,
// item by item: what both had (`base`), what is here (`local`) and what is in the
// cloud (`remote`). A side that did not touch an item gives way to the one that did,
// and only an item both of them changed, differently, is a question.
// No screen and no storage in here: docs/dev/sync.md

// What a save or an import stamps on an item. Not something a person changed.
const _MERGE_STAMPS = new Set(['createdAt', 'updatedAt', 'importedAt', 'importBatch', 'sourceFile', 'srcRow', 'categorySource', 'learnedAt'])
// The same thing entered on both devices has two ids. Everything else is the same
// thing only when all of it is equal.
const _MERGE_SAME = {
  accounts: x => `${x.type}|${x.name}`,
  categories: x => `${x.type}|${x.name}`,
  sourceDocs: x => x.contentHash,
  // Two purchases typed by hand may really be two. Two reads of one line of a file are not.
  transactions: x => x.srcRowHash && [x.srcRowHash, x.accountId, x.date, x.amount].join('|'),
  budgets: x => `${x.categoryId}|${x.monthKey}`,
  shareRules: x => `${x.key}|${x.side}|${x.from}`,
  noStatementCards: x => x.key,
}
const _MERGE_QUIET = new Set(['sourceDocs', 'feedback'])   // the app's own records: nobody has an opinion on them

function _mergeText(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null'
  if (Array.isArray(x)) return `[${x.map(_mergeText).join()}]`
  return `{${Object.keys(x).filter(k => !_MERGE_STAMPS.has(k) && x[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + _mergeText(x[k])).join()}}`
}
const _mergeEqual = (a, b) => a === b || (a !== undefined && b !== undefined && (JSON.stringify(a) === JSON.stringify(b) || _mergeText(a) === _mergeText(b)))

// key -> item, in order. A key that repeats keeps every item it has.
function _mergeIndex(value) {
  if (!Array.isArray(value)) return new Map(Object.entries(value || {}))
  const out = new Map(), seen = new Map()
  for (const x of value) {
    const key = x?.id != null ? String(x.id) : _mergeText(x), n = (seen.get(key) || 0) + 1
    seen.set(key, n)
    out.set(n > 1 ? `${key}#${n}` : key, x)
  }
  return out
}

// `local` with the cloud's id on whatever both devices added separately.
function _mergeAlign(base, local, remote, fields) {
  const ids = new Map()
  for (const field of fields) {
    if (!Array.isArray(local[field]) || !Array.isArray(remote[field])) continue
    const was = _mergeIndex(base[field]), here = _mergeIndex(local[field]), there = _mergeIndex(remote[field]), waiting = new Map()
    const name = _MERGE_SAME[field] || (x => _mergeText({ ...x, id: undefined }))
    const added = (from, other) => [...from].filter(([key, x]) => x?.id != null && !was.has(key) && !other.has(key) && name(x)).map(([, x]) => x)
    for (const x of added(there, here)) waiting.set(name(x), [...(waiting.get(name(x)) || []), x.id])
    for (const x of added(here, there)) { const id = waiting.get(name(x))?.shift(); if (id != null) ids.set(String(x.id), id) }
  }
  if (!ids.size) return local
  return JSON.parse(JSON.stringify(local).replace(/"([^"\\]+)"/g, (all, id) => ids.has(id) ? JSON.stringify(ids.get(id)) : all))
}

// `choices`: id of a question -> 'local' or 'remote'. Whatever is still open comes
// back in `asks`, and then `data` is not a result yet.
function mergeBackups(base, local, remote, choices = {}) {
  const lists = BACKUP_FIELDS.map(f => f[0]), roots = ['accounts', 'categories', 'sourceDocs']
  local = _mergeAlign(base, local, remote, roots)
  local = _mergeAlign(base, local, remote, lists.filter(f => !roots.includes(f)))
  const data = {}, asks = []
  const pick = (field, key, b, l, r) => {
    if (_mergeEqual(l, r) || _mergeEqual(l, b)) return r
    if (_mergeEqual(r, b)) return l
    if (_MERGE_QUIET.has(field)) return r ?? l
    const id = `${field}:${key}`
    if (!choices[id]) asks.push({ id, field, key, local: l, remote: r, base: b })
    return choices[id] === 'remote' ? r : l
  }
  for (const [field] of BACKUP_FIELDS) {
    const b = base[field], l = local[field], r = remote[field]
    if (r === undefined || _mergeEqual(r, b)) { data[field] = l; continue }   // a version from before the field existed did not empty it
    if (_mergeEqual(l, b) || l == null) { data[field] = r; continue }
    const was = _mergeIndex(b), here = _mergeIndex(l), there = _mergeIndex(r), out = new Map()
    for (const key of new Set([...here.keys(), ...there.keys()])) {
      const x = pick(field, key, was.get(key), here.get(key), there.get(key))
      if (x !== undefined) out.set(key, x)
    }
    data[field] = Array.isArray(l) ? [...out.values()] : Object.fromEntries(out)
  }
  for (const [field] of BACKUP_RAW_FIELDS) data[field] = typeof remote[field] === 'string' ? pick(field, '', base[field] || '', local[field] || '', remote[field]) : local[field]
  // One device deleted an account or a category, the other one used it.
  for (const [field, ref] of [['accounts', ['accountId', 'transferAccountId', 'ccPaymentForAccountId']], ['categories', ['categoryId']]]) {
    const have = new Set((data[field] || []).map(x => x.id)), used = new Set((data.transactions || []).flatMap(t => ref.map(k => t[k])))
    for (const x of [...(local[field] || []), ...(remote[field] || [])]) if (!have.has(x.id) && used.has(x.id)) { have.add(x.id); data[field] = [...(data[field] || []), x] }
  }
  // What the cloud's copy already went through decides which migrations run again.
  data.migrations = remote.migrations
  data.exportedAt = remote.exportedAt
  data.appVersion = remote.appVersion
  return { data, asks }
}

// ===== THE QUESTION =====
const _MERGE_NAMES = {
  accounts: 'חשבון', categories: 'קטגוריה', budgets: 'תקציב', rules: 'כלל', shareRules: 'החלק שלי', noStatementCards: 'כרטיס בלי דוחות', templates: 'מבנה קובץ', aliases: 'שם ספק',
  recurringGroups: 'קבוצת חיובים', recurringAmountOverride: 'סכום של חיוב קבוע', recurringCadenceOverride: 'תדירות של חיוב קבוע', recurringApproved: 'חיוב קבוע',
  property: 'פרטי הנכס', propertyPayments: 'תשלום על הנכס', propertyManualMortgage: 'תשלום משכנתא', propertyDocs: 'מסמך', propertyDocCats: 'סוג מסמך',
  reconciliation: 'התאמת יתרה', anomVendorMutes: 'התראות שהושתקו', geminiPrompt: 'הנחיות לקריאת קבצים', geminiModels: 'מודלים', geminiStatementModel: 'מודל לקריאת דוחות', connections: 'גיבוי החיבורים',
}

function _mergeSides({ field, local, remote }) {
  const cat = id => [...getCategories()].find(c => c.id === id)?.name || NO_CATEGORY, any = local || remote || {}
  const SHOWN = {
    vendor: ['ספק', String], amount: ['סכום', formatCurrencyPlain], date: ['תאריך', formatDate], categoryId: ['קטגוריה', cat], type: ['סוג', v => ({ income: 'הכנסה', expense: 'הוצאה', refund: 'החזר', transfer: 'העברה' })[v] || v],
    accountId: ['חשבון', v => getAccounts().find(a => a.id === v)?.name || ''], notes: ['הערה', String], monthOverride: ['חודש', formatMonth], name: ['שם', String], displayName: ['שם', String], title: ['שם', String],
  }
  const say = (x, other) => {
    if (x === undefined) return 'נמחק'
    if (field === 'connections') return x ? `מ-${formatDateTime(JSON.parse(x).at)}` : 'אין גיבוי'
    if (typeof x !== 'object' || !x) return String(x)
    const parts = Object.entries(SHOWN).filter(([k]) => field !== 'budgets' || k === 'amount').filter(([k]) => k in x || (other && k in other)).filter(([k]) => !other || !_mergeEqual(x[k], other[k])).map(([k, [label, show]]) => `${label}: ${x[k] == null || x[k] === '' ? (k === 'categoryId' ? NO_CATEGORY : 'ריק') : show(x[k])}`)
    return parts.join(' · ') || 'שינוי אחר בפרטים'
  }
  const name = field === 'transactions' ? `${any.vendor || ''}, ${formatDate(any.date)}` : field === 'budgets' ? `תקציב ${cat(any.categoryId)}, ${formatMonth(any.monthKey)}`
    : [_MERGE_NAMES[field] || 'הגדרה', any.name || any.displayName || any.title || any.vendor || any.pattern || ''].filter(Boolean).join(': ')
  return { name, local: say(local, remote), remote: say(remote, local) }
}

// Resolves to the choices, or to null when the window was closed without deciding.
function askMergeChoices(asks) {
  return new Promise(resolve => {
    let picked = null
    const side = (i, value, label, text) => `<label class="merge-side"><input type="radio" name="merge${i}" value="${value}" ${value === 'local' ? 'checked' : ''}><span><b>${label}</b> ${moneyHTML(escHtml(text))}</span></label>`
    UK_sheet({
      title: 'השתנה בשני המכשירים',
      content: `<p class="autocat-summary">כל שאר השינויים כבר משולבים. כאן צריך לבחור מה נכון.</p><div class="autocat-list">${asks.map((a, i) => {
        const s = _mergeSides(a)
        return `<fieldset class="merge-row"><legend>${escHtml(s.name)}</legend>${side(i, 'local', 'במכשיר הזה:', s.local)}${side(i, 'remote', 'במכשיר האחר:', s.remote)}</fieldset>`
      }).join('')}</div>`,
      actions: [{ label: 'שמירה', primary: true, onClick: () => {
        picked = Object.fromEntries(asks.map((a, i) => [a.id, document.querySelector(`input[name="merge${i}"]:checked`)?.value || 'local']))
      } }],
      onClose: () => resolve(picked),
    })
  })
}
