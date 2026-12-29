// The Gemini model cascade (callGemini in app.js).
//
// A newly released model answers 503 "currently experiencing high demand" for
// weeks after launch, intermittently. The cascade has to ride that out: retry
// the model, fall through to the next one, and never let a transient failure
// escape as a hard error while a healthy model is still in the list.
import test from 'node:test'
import assert from 'node:assert'
import { loadApp } from './helpers.mjs'

// Scripted responses per call, in order. Each entry is either
// { status, body } or { throw: 'message' } for a fetch that rejects.
function makeCtx(script, models = ['gemini-3.7-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
  const calls = []
  const toasts = []
  let i = 0
  const ctx = loadApp(['app.js'], {
    performance,
    // No real waiting: the backoff is exercised, not slept through.
    // The long one is the request's own time limit.
    setTimeout: (fn, ms) => { if (ms < 60000) fn(); return 0 },
    AbortController,
    clearTimeout: () => {},
    toast: (msg) => toasts.push(msg),
    fetch: async (url, init) => {
      ctx._bodies.push(JSON.parse(init.body))
      const step = script[Math.min(i, script.length - 1)]
      i++
      calls.push(String(url).match(/models\/([^:]+):/)[1])
      if (step.throw) throw new Error(step.throw)
      return {
        ok: step.status === 200,
        status: step.status,
        json: async () => step.body ?? {},
      }
    },
  })
  ctx.localStorage.setItem('geminiModels', JSON.stringify(models))
  ctx._calls = calls
  ctx._bodies = []
  ctx._toasts = toasts
  return ctx
}

const OK = { status: 200, body: { candidates: [{ content: { parts: [{ text: 'hi' }] } }] } }
const HIGH_DEMAND = {
  status: 503,
  body: { error: { status: 'UNAVAILABLE', message: 'The model is currently experiencing high demand.' } },
}
const RATE_LIMIT = { status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } } }

test('a transient 503 is retried on the same model before demoting', async () => {
  const ctx = makeCtx([HIGH_DEMAND, OK])
  const data = await ctx.callGemini('k', {})
  assert.ok(data.candidates)
  assert.deepStrictEqual(ctx._calls, ['gemini-3.7-flash', 'gemini-3.7-flash'],
    'the preferred model gets another chance instead of an instant demotion')
  assert.strictEqual(ctx._toasts.length, 0, 'a recovered blip is not worth a toast')
})

test('a persistently overloaded model falls through to the next one', async () => {
  const ctx = makeCtx([HIGH_DEMAND, HIGH_DEMAND, HIGH_DEMAND, OK])
  const data = await ctx.callGemini('k', {})
  assert.ok(data.candidates)
  assert.deepStrictEqual(ctx._calls.slice(0, 3), Array(3).fill('gemini-3.7-flash'))
  assert.strictEqual(ctx._calls[3], 'gemini-2.5-flash')
  assert.match(ctx._toasts[0], /gemini-3\.7-flash.*gemini-2\.5-flash/)
})

test('a benched model is skipped on the next request while a healthy one is left', async () => {
  const ctx = makeCtx([HIGH_DEMAND, HIGH_DEMAND, HIGH_DEMAND, OK])
  await ctx.callGemini('k', {})
  ctx._calls.length = 0
  await ctx.callGemini('k', {})
  assert.strictEqual(ctx._calls[0], 'gemini-2.5-flash',
    'the second request must not pay the overloaded model\'s retries again')
})

test('a successful call clears the model cooldown', async () => {
  const ctx = makeCtx([HIGH_DEMAND, HIGH_DEMAND, HIGH_DEMAND, OK])
  await ctx.callGemini('k', {})
  assert.strictEqual(ctx._eval('_geminiCooldown.has("gemini-3.7-flash")'), true)
  assert.strictEqual(ctx._eval('_geminiCooldown.has("gemini-2.5-flash")'), false)
})

test('a thrown fetch does not abort the cascade', async () => {
  const ctx = makeCtx([{ throw: 'Failed to fetch' }, { throw: 'Failed to fetch' }, { throw: 'Failed to fetch' }, OK])
  const data = await ctx.callGemini('k', {})
  assert.ok(data.candidates)
  assert.strictEqual(ctx._calls[3], 'gemini-2.5-flash')
})

test('an unknown model name is skipped immediately, without retries', async () => {
  const ctx = makeCtx([
    { status: 404, body: { error: { status: 'NOT_FOUND', message: 'models/typo is not found' } } },
    OK,
  ])
  const data = await ctx.callGemini('k', {})
  assert.ok(data.candidates)
  assert.deepStrictEqual(ctx._calls, ['gemini-3.7-flash', 'gemini-2.5-flash'],
    'a name that can never work is not worth three attempts')
})

test('a bad key fails fast instead of walking the whole cascade', async () => {
  const ctx = makeCtx([{ status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'API key not valid' } } }])
  await assert.rejects(() => ctx.callGemini('k', {}), /לא קיבל את המפתח/)
  assert.strictEqual(ctx._calls.length, 1, 'every model would answer the same')
})

test('when everything is overloaded the error names each model and why', async () => {
  const ctx = makeCtx([HIGH_DEMAND, HIGH_DEMAND, HIGH_DEMAND, RATE_LIMIT], ['gemini-3.7-flash', 'gemini-2.5-flash'])
  await assert.rejects(() => ctx.callGemini('k', {}), err => {
    assert.match(err.message, /gemini-3\.7-flash: עומס \(503\)/)
    assert.match(err.message, /gemini-2\.5-flash: עומס \(429\)/)
    return true
  })
})

test('a cooldown never empties the cascade — benched models are retried last', async () => {
  const ctx = makeCtx([HIGH_DEMAND], ['gemini-3.7-flash'])
  await assert.rejects(() => ctx.callGemini('k', {}))
  ctx._calls.length = 0
  await assert.rejects(() => ctx.callGemini('k', {}))
  assert.strictEqual(ctx._calls[0], 'gemini-3.7-flash', 'the only model still gets tried')
})

test('a refusal is explained in Hebrew, with what to do', async () => {
  const says = async (status, apiStatus, message) => {
    const ctx = makeCtx([{ status, body: { error: { status: apiStatus, message } } }])
    return ctx.callGemini('k', {}).then(() => '', e => e.message)
  }
  assert.match(await says(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.'), /המפתח/)
  assert.match(await says(403, 'PERMISSION_DENIED', 'Requests from referer are blocked.'), /המפתח/)
  assert.match(await says(400, 'INVALID_ARGUMENT', 'The document has no pages.'), /מוגן בסיסמה/)
  assert.match(await says(400, 'INVALID_ARGUMENT', 'Request payload size exceeds the limit: 20971520 bytes.'), /ארוכים מדי/)
  assert.match(await says(400, 'FAILED_PRECONDITION', 'User location is not supported for the API use.'), /במדינה/)
  assert.match(await says(418, '', ''), /קוד 418/)
})

test('without a connection nothing is tried and nothing is called overloaded', async () => {
  const ctx = makeCtx([HIGH_DEMAND])
  ctx.navigator.onLine = false
  await assert.rejects(() => ctx.callGemini('k', {}), /אין חיבור לאינטרנט/)
  assert.strictEqual(ctx._calls.length, 0)
})

test('errorText: our own words stay, the browser and the libraries are translated', () => {
  const { errorText } = makeCtx([HIGH_DEMAND])
  const named = (name, message) => Object.assign(new Error(message), { name })
  assert.strictEqual(errorText(new Error('הקובץ ריק')), 'הקובץ ריק')
  assert.match(errorText(named('NotReadableError', 'The requested file could not be read')), /נעול/)
  assert.match(errorText(new Error('File is password-protected')), /מוגן בסיסמה/)
  assert.match(errorText(new Error('ECMA-376 Encrypted file missing /Version')), /מוגן בסיסמה/)
  assert.strictEqual(errorText(named('TypeError', 'Failed to fetch')), 'אין חיבור לאינטרנט')
  assert.strictEqual(errorText(named('TypeError', 'x is not a function'), 'הקובץ לא נקרא'), 'הקובץ לא נקרא')
})

const LIST = ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
test('each kind of request starts with its own model and level, from the list only', async () => {
  const ctx = makeCtx([OK], LIST), level = i => ctx._bodies[i].generationConfig.thinkingConfig.thinkingLevel
  for (const task of ['small', 'statement', 'chat', 'text']) await ctx.callGemini('k', { contents: [] }, { task })
  assert.deepStrictEqual(ctx._calls, ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-helium', 'gemini-helium'])
  assert.deepStrictEqual([0, 1, 2, 3].map(level), ['low', 'medium', 'high', 'medium'])
  ctx.localStorage.setItem('geminiStatementModel', 'gemini-helium')
  await ctx.callGemini('k', { contents: [] }, { task: 'statement' })
  assert.strictEqual(ctx._calls[4], 'gemini-helium')
  const own = makeCtx([OK], ['my-model'])
  await own.callGemini('k', {}, { task: 'small' })
  assert.deepStrictEqual(own._calls, ['my-model'], 'a model that is not on the list is not asked')
})

test('Helium is asked for the text of a PDF too, and only Helium', async () => {
  const ctx = makeCtx([OK], LIST), body = { contents: [{ parts: [{ text: 'x' }, { inline_data: { mime_type: 'application/pdf', data: '' } }] }] }
  await ctx.callGemini('k', body, { task: 'text' }); await ctx.callGemini('k', body, { task: 'statement' })
  assert.deepStrictEqual(ctx._bodies.map(b => b.contents[0].parts.map(p => !!p.documentMetadata)), [[false, true], [false, false]])
  assert.strictEqual(body.contents[0].parts[1].documentMetadata, undefined)
})

test('a model that does not know thinking levels is asked again without them', async () => {
  const ctx = makeCtx([{ status: 400, body: { error: { status: 'INVALID_ARGUMENT', message: 'Thinking level is not supported for this model.' } } }, OK], ['old-model'])
  await ctx.callGemini('k', { contents: [] })
  assert.deepStrictEqual([ctx._bodies.length, ctx._bodies[1].generationConfig], [2, undefined])
})
