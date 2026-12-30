// ===== FEEDBACK: bug reports & feature ideas =====
// Lightweight in-app capture so issues/ideas can be jotted down without
// breaking flow, then reviewed (and handed to Claude) from Settings.
// Stored under 'finFeedback' and included in the JSON backup.

function getFeedback() { return DB.get('finFeedback', []) }
function saveFeedback(list) { DB.set('finFeedback', list) }

// ===== GitHub sync (optional) =====
// When a token + repo are configured, each item is also opened as a GitHub
// issue (label user-feedback + bug/enhancement) so a Claude session can read
// and triage it automatically. The token enters the backup
// only locked with a password (connections.js).
function getGithubToken() { return DB.get('finGithubToken', '') }
function getGithubRepo() { return DB.get('finGithubRepo', 'lironcon2015-prog/homebudget') }

async function saveGithubConfig() {
  DB.set('finGithubToken', document.getElementById('ghToken').value.trim())
  DB.set('finGithubRepo', document.getElementById('ghRepo').value.trim())
  await loadGithubConfig()
}

// Reports in a public repository are public too, so whether it is one is worth
// asking GitHub. The answer is kept with the name it was given for.
const _PRIVATE_REPO_KEY = 'githubPrivateRepo'
function _reportsArePrivate() { return localStorage.getItem(_PRIVATE_REPO_KEY) === getGithubRepo() }

async function loadGithubConfig() {
  document.getElementById('ghRepo').value = getGithubRepo()
  document.getElementById('ghToken').value = getGithubToken()
  const repo = getGithubRepo()
  if (!getGithubToken() || !repo) { _settingsMsg('ghStatus', 'אין חיבור. מה שנרשם נשמר רק באפליקציה'); return }
  _settingsMsg('ghStatus', 'בודק…')
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}`, { headers: { 'Authorization': 'Bearer ' + getGithubToken(), 'Accept': 'application/vnd.github+json' } })
    if (!res.ok) { _settingsMsg('ghStatus', res.status === 401 ? 'GitHub לא מקבל את המפתח' : 'המאגר לא נמצא, או שלמפתח אין גישה אליו', false); return }
    const isPrivate = (await res.json()).private === true
    if (isPrivate) localStorage.setItem(_PRIVATE_REPO_KEY, repo)
    else localStorage.removeItem(_PRIVATE_REPO_KEY)
    _settingsMsg('ghStatus', isPrivate ? '✓ מחובר למאגר פרטי' : 'מחובר למאגר ציבורי: כל אחד יכול לקרוא את הדיווחים', isPrivate)
  } catch { _settingsMsg('ghStatus', 'אין חיבור ל-GitHub כרגע', false) }
}

async function createGithubIssue(item) {
  const token = getGithubToken(), repo = getGithubRepo()
  if (!token || !repo) return null
  const labels = ['user-feedback', item.type === 'bug' ? 'bug' : 'enhancement']
  const body = `${item.text || ''}\n\n---\n- סוג: ${item.type === 'bug' ? 'באג' : 'רעיון'}\n- מסך: ${item.screen}\n- גרסה: ${item.appVersion}\n- נוצר: ${formatDateTime(item.createdAt)}`
  const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: (item.title || item.text || 'משוב').slice(0, 120), body, labels }),
  })
  if (!res.ok) {
    throw new Error(res.status === 401 ? 'המפתח לא תקין' : res.status === 403 || res.status === 404 ? 'המאגר לא נמצא, או שלמפתח אין הרשאה לפתוח בו דיווחים'
      : `GitHub לא קיבל את הדיווח (קוד ${res.status})`)
  }
  const data = await res.json()
  return { number: data.number, url: data.html_url }
}

// Persist any issue metadata back onto the stored item.
function _markFeedbackSynced(id, issue) {
  const list = getFeedback()
  const it = list.find(x => x.id === id)
  if (it) { it.issueNumber = issue.number; it.issueUrl = issue.url; saveFeedback(list) }
}

async function syncFeedbackItem(id) {
  const it = getFeedback().find(x => x.id === id)
  if (!it) return
  try {
    const issue = await createGithubIssue(it)
    if (issue) { _markFeedbackSynced(id, issue); toast('נשלח ל-GitHub', { type: 'success' }); renderFeedbackList() }
  } catch (e) {
    toast(`לא נשלח ל-GitHub. ${errorText(e)}`, { type: 'error' })
  }
}


// Two subtle ghost buttons mounted into every screen's .page-header.
const FEEDBACK_DOCK_HTML = `
  <div class="feedback-dock" role="group" aria-label="משוב">
    <button class="fb-btn" type="button" title="דיווח על באג" aria-label="דיווח על באג" onclick="openFeedbackModal('bug')"><span class="fb-ic" aria-hidden="true">${uiIcon('bug', 15)}</span><span class="fb-label">באג</span></button>
    <button class="fb-btn" type="button" title="הצעת רעיון לפיתוח" aria-label="הצעת רעיון לפיתוח" onclick="openFeedbackModal('idea')"><span class="fb-ic" aria-hidden="true">${uiIcon('lightbulb', 15)}</span><span class="fb-label">רעיון</span></button>
  </div>`

function mountFeedbackButtons() {
  document.querySelectorAll('.page-header').forEach(h => {
    if (!h.querySelector('.feedback-dock')) h.insertAdjacentHTML('beforeend', FEEDBACK_DOCK_HTML)
  })
}
document.addEventListener('DOMContentLoaded', mountFeedbackButtons)

async function openFeedbackModal(type) {
  const isBug = type === 'bug', screen = SCREEN_NAMES[_currentScreen]
  const sent = !getGithubToken() ? '' : _reportsArePrivate() ? ' הדיווח נשלח גם ל-GitHub.'
    : ' <b>הדיווח נפתח גם במאגר ציבורי ב-GitHub, וכל אחד יכול לקרוא אותו. בלי שמות, סכומים או פרטי חשבון.</b>'
  const v = await formDialog({
    title: isBug ? 'דיווח על באג' : 'רעיון לשיפור',
    fields: [
      { key: 'title', label: 'בקצרה', placeholder: isBug ? 'מה לא עבד?' : 'מה כדאי להוסיף או לשנות?' },
      { key: 'text', label: 'פירוט', type: 'area', placeholder: isBug ? 'מה נעשה, מה היה אמור לקרות ומה קרה' : 'במה זה יעזור',
        hint: `נשמרים גם שם המסך (${screen}) ומספר הגרסה.${sent}` },
    ],
    check: x => x.title || x.text ? '' : 'צריך לכתוב לפחות באחד השדות',
  })
  if (!v) return
  const item = { id: genId(), type, title: v.title, text: v.text, screen, appVersion: APP_VERSION, createdAt: Date.now(), status: 'open' }
  saveFeedback([...getFeedback(), item])
  renderFeedbackList()
  toast(isBug ? 'הבאג נשמר' : 'הרעיון נשמר', { type: 'success' })
  if (getGithubToken()) syncFeedbackItem(item.id)   // the copy here is already saved
}

// ===== SETTINGS TAB: review list =====
function toggleFeedbackStatus(id) {
  const list = getFeedback()
  const it = list.find(x => x.id === id)
  if (!it) return
  it.status = it.status === 'done' ? 'open' : 'done'
  saveFeedback(list)
  renderFeedbackList()
}
function deleteFeedbackItem(id) {
  const undo = undoable(['finFeedback'], () => saveFeedback(getFeedback().filter(x => x.id !== id)))
  renderFeedbackList()
  toast('נמחק', { type: 'success', action: { label: 'בטל', onClick: undo } })
}
const _fbDate = ts => formatDate(_iso(new Date(ts)))

function _feedbackDigest() {
  const list = getFeedback()
  if (list.length === 0) return ''
  const block = (label, type) => {
    const items = list.filter(x => x.type === type)
    if (items.length === 0) return ''
    const lines = items.map(x => `- [${x.status === 'done' ? 'x' : ' '}] ${x.title || '(ללא כותרת)'}${x.text ? ' — ' + x.text : ''}  _(מסך: ${x.screen}, גרסה: ${x.appVersion}, ${_fbDate(x.createdAt)})_`).join('\n')
    return `## ${label} (${items.length})\n${lines}`
  }
  return [block('באגים', 'bug'), block('רעיונות', 'idea')].filter(Boolean).join('\n\n')
}

function copyAllFeedback() {
  navigator.clipboard.writeText(_feedbackDigest())
    .then(() => toast('הועתק', { type: 'success' }))
    .catch(() => toast('ההעתקה נכשלה', { type: 'error' }))
}

function renderFeedbackList() {
  const list = getFeedback().slice().sort((a, b) => b.createdAt - a.createdAt)
  const open = list.filter(x => x.status !== 'done').length
  const sent = x => x.issueNumber
    ? `<a class="card-link" href="${escAttr(x.issueUrl)}" target="_blank" rel="noopener">ב-GitHub ↗</a>`
    : getGithubToken() ? `<button type="button" class="card-link" data-key="s${x.id}" onclick="syncFeedbackItem('${x.id}')">לא נשלח ל-GitHub. שליחה</button>` : ''
  _fillList('feedbackList', !list.length ? '' : `
    <div class="fb-toolbar">
      <span>${open ? countOf(open, 'אחד פתוח', 'פתוחים') : 'הכול טופל'}${open < list.length ? `, מתוך ${list.length}` : ''}</span>
      <button class="btn-ghost btn-sm" onclick="copyAllFeedback()">העתקת הכול ל-Claude</button>
    </div>
    ${list.map(x => `
      <div class="fb-item ${x.status === 'done' ? 'fb-item-done' : ''}">
        <div class="fb-item-main">
          <div class="fb-item-title">${uiIcon(x.type === 'bug' ? 'bug' : 'lightbulb', 14, undefined, x.type === 'bug' ? 'באג' : 'רעיון')} ${escHtml(x.title || x.text.split('\n')[0])}</div>
          ${x.title && x.text ? `<div class="fb-item-text">${escHtml(x.text)}</div>` : ''}
          <div class="fb-item-meta">${[escHtml(x.screen), x.appVersion ? `גרסה ${escHtml(x.appVersion)}` : '', _fbDate(x.createdAt), sent(x)].filter(Boolean).join(' · ')}</div>
        </div>
        <div class="fb-item-actions">
          <button class="btn-ghost btn-sm" data-key="d${x.id}" onclick="toggleFeedbackStatus('${x.id}')">${x.status === 'done' ? 'פתיחה מחדש' : 'טופל'}</button>
          <button class="btn-ghost btn-sm" onclick="deleteFeedbackItem('${x.id}')" aria-label="מחיקה" title="מחיקה">${uiIcon('trash', 14)}</button>
        </div>
      </div>`).join('')}`, 'עוד לא נרשם כלום.')
}
