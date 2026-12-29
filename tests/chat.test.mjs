// The chat: it fetches what a question needs, and changes nothing by itself.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp, deepEq } from './helpers.mjs'

const month = new Date().toISOString().slice(0, 7)
const tx = (id, vendor, amount, o = {}) => ({ id, vendor, date: `${month}-01`, amount, accountId: 'chk', description: '', categoryId: 'food', type: amount > 0 ? 'income' : 'expense', ...o })
const call = (name, args) => ({ thoughtSignature: 'sig-' + name, functionCall: { id: 'c-' + name, name, args } })
function app(transactions, answers) {
  const c = loadApp(['app.js', 'core.js', 'detect.js', 'autocat.js', 'recurring.js', 'budget.js', 'outlook.js', 'ui.js', 'agent.js', 'chat.js'], {
    window: { addEventListener: () => {} }, uiIcon: () => '', writeLocalSnapshot: () => {}, UK_rerenderActiveScreen: () => {},
  })
  c.toast = c.refreshScreen = c._renderChat = () => {}
  const db = c._eval('DB')
  db.set('finAccounts', [{ id: 'chk', name: 'עו"ש', type: 'checking' }]); db.set('finTransactions', transactions)
  db.set('finCategories', [{ id: 'food', name: 'מזון', type: 'expense' }, { id: 'kids', name: 'ילדים', type: 'expense' }])
  c.sent = []
  c.callGemini = async (key, body) => { c.sent.push(JSON.parse(JSON.stringify(body))); return { candidates: [{ content: { role: 'model', parts: answers.shift() } }] } }
  return c
}
const turn = () => ({ cards: [] })

test('only the rows a question asks for are sent, and the model\'s parts go back untouched', async () => {
  const c = app([tx('1', 'שופרסל', -100), tx('2', 'פז', -200), tx('3', 'שופרסל', -50)], [[{ thought: true, text: 'x' }, call('find_transactions', { text: 'שופרסל' })], [{ text: 'יצאו 150 ₪' }]])
  assert.equal(await c.askAboutData('k', 'כמה בשופרסל?', [{ q: 'קודם', a: 'תשובה' }], turn()), 'יצאו 150 ₪')
  const [first, second] = c.sent
  assert.ok(!JSON.stringify(first).includes('פז'), 'the question goes without the data')
  deepEq(second.contents.slice(-2)[0].parts[1], call('find_transactions', { text: 'שופרסל' }))
  const { functionResponse: r } = second.contents.at(-1).parts[0]
  deepEq([second.contents.at(-1).role, r.id, r.response.found, r.response.total_out], ['user', 'c-find_transactions', 2, 150])
})

test('a change is a card, and is written by the user\'s press only', async () => {
  const c = app([tx('1', 'גן שושנה', -900, { categoryId: '' })], [[call('propose_category', { vendor: 'גן שושנה', category: 'ילדים' })], [{ text: 'הכנתי הצעה' }]])
  const t = turn()
  await c.askAboutData('k', 'לסווג את הגן', [], t)
  assert.equal(t.cards.length, 1)
  assert.equal(c.getTransactions()[0].categoryId, '')
  c._eval('_chatTurns').push(t)
  c.chatCardApprove(0, 0, true)
  assert.equal(c.getTransactions()[0].categoryId, 'kids')
  assert.equal(c.getCategoryRules().length, 1)
  c.chatCardApprove(0, 0, true)
  assert.equal(c.getCategoryRules().length, 1, 'a second press does nothing')
})

test('it stops asking for data in the end, and every function answers on real and on empty data', async () => {
  const loop = Array.from({ length: 6 }, () => [call('get_summary', {})])
  const c = app([tx('1', 'א', -10)], [...loop, [{ text: 'סוף' }]])
  assert.equal(await c.askAboutData('k', 'ש', [], turn()), 'סוף')
  assert.equal(c.sent.at(-1).toolConfig.functionCallingConfig.mode, 'NONE')
  for (const rows of [[], [tx('1', 'א', -10), tx('2', 'ב', 500)]]) {
    const a = app(rows, [])
    for (const name of Object.keys(a._eval('CHAT_TOOLS'))) {
      const out = a._chatRun(name, { vendor: 'א', category: 'מזון', amount: 100, percent: 50, from: '2026-01' }, turn())
      assert.ok(!out.error || (!rows.length && /ספק/.test(out.error)), `${name}: ${out.error}`)
    }
  }
  assert.equal(c._chatRun('constructor', {}, turn()).error, 'unknown function')
})
