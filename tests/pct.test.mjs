import test from 'node:test'
import assert from 'node:assert/strict'
import { loadApp } from './helpers.mjs'

test('a signed percent keeps its sign on the left in Hebrew text', () => {
  const { signedPct } = loadApp(['app.js'])
  assert.equal(signedPct(-342.94, 1), '\u2066−342.9%\u2069')
  assert.equal(signedPct(209, 0, '+'), '\u2066+209%\u2069')
  assert.equal(signedPct(48.6, 1), '48.6%')
  assert.equal(signedPct(-0.01, 1), '0.0%')
})
