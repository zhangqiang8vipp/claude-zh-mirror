import test from 'node:test'
import assert from 'node:assert/strict'
import { assertValidDistro, parseWslListVerbose } from '../server/wsl-control.mjs'

test('parseWslListVerbose detects running, stopped, default and missing distros', () => {
  const sample = [
    '  NAME              STATE           VERSION',
    '* ai-agent          Stopped         2',
    '  docker-desktop    Running         2',
    '  claude            Stopped         2',
  ].join('\r\n')

  assert.deepEqual(parseWslListVerbose(sample, 'claude'), {
    distro: 'claude',
    exists: true,
    isDefault: false,
    running: false,
    state: 'Stopped',
    version: 2,
  })
  assert.deepEqual(parseWslListVerbose(sample, 'ai-agent'), {
    distro: 'ai-agent',
    exists: true,
    isDefault: true,
    running: false,
    state: 'Stopped',
    version: 2,
  })
  assert.deepEqual(parseWslListVerbose(sample, 'docker-desktop'), {
    distro: 'docker-desktop',
    exists: true,
    isDefault: false,
    running: true,
    state: 'Running',
    version: 2,
  })
  assert.deepEqual(parseWslListVerbose(sample, 'missing'), {
    distro: 'missing',
    exists: false,
    isDefault: false,
    running: false,
    state: 'NotFound',
    version: null,
  })
})

test('assertValidDistro blocks unsafe names', () => {
  assert.equal(assertValidDistro('claude'), 'claude')
  assert.throws(() => assertValidDistro(''), /非法/)
  assert.throws(() => assertValidDistro('claude;rm -rf /'), /非法/)
  assert.throws(() => assertValidDistro('../claude'), /非法/)
})
