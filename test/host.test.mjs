/**
 * Host-half contract tests for the toolbox restart endpoint.
 *
 * The plugin is loaded for real (fresh module instance per scenario), mounted
 * on a stub Cordis context, and driven through the registered HTTP handler with
 * fake request/response objects. Nothing here starts or stops a real process:
 * `restart.command` is always a harmless shell command, and every scenario that
 * reaches execution uses `/bin/true` or `/bin/false`.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

const MODULE = new URL('../index.js', import.meta.url)

// Keep the audit log of these tests out of the real DSH home.
const TEST_HOME = mkdtempSync(path.join(os.tmpdir(), 'toolbox-host-test-'))
process.env.DSH_HOME = TEST_HOME
after(() => {
  rmSync(TEST_HOME, { recursive: true, force: true })
})

let version = 0
async function loadPlugin(config) {
  version += 1
  const module = await import(MODULE.href + '?v=' + String(version))
  const routes = []
  const effects = []
  const ctx = {
    inject(services, callback) {
      callback({
        webServer: {
          protocol: 'http:',
          getOrigin: () => 'http://127.0.0.1:3080',
          register(route) {
            routes.push(route)
            return () => {}
          },
        },
        effect(fn, label) {
          effects.push(label)
          return fn()
        },
      })
    },
  }
  module.apply(ctx, config || {})
  assert.equal(routes.length, 1, 'one prefix route is registered')
  return { handler: routes[0].handler, route: routes[0], effects }
}

function request(options = {}) {
  return {
    method: options.method || 'GET',
    url: options.url || '/dsh-ui-toolbox/api/state',
    headers: options.headers || {},
    socket: { remoteAddress: options.remote || '127.0.0.1' },
    resume() {},
  }
}

function response() {
  return {
    status: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    writeHead(status, headers) {
      this.status = status
      Object.assign(this.headers, headers || {})
      return this
    },
    end(body) {
      this.body = body || ''
      this.json = this.body ? JSON.parse(this.body) : null
    },
  }
}

async function call(handler, req) {
  const res = response()
  await handler(req, res)
  return res
}

const SAME_SITE = { 'sec-fetch-site': 'same-origin' }
const ACTION = { 'x-dsh-toolbox-action': 'restart' }

test('GET /state reports process identity', async () => {
  const { handler, route } = await loadPlugin()
  assert.equal(route.kind, 'prefix')
  assert.equal(route.path, '/dsh-ui-toolbox/api')

  const res = await call(handler, request())
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
  assert.match(res.json.bootId, /^[0-9a-f]{12}$/)
  assert.equal(res.json.pid, process.pid)
  assert.equal(typeof res.json.startedAt, 'string')
  assert.equal(res.json.pluginVersion, '0.3.0')
  assert.equal(res.json.canRestart, true)
  assert.ok(['launchd', 'systemd', 'custom', 'exit', 'respawn'].includes(res.json.mode))
  assert.equal(typeof res.json.manual, 'string')
  assert.equal(res.json.timeoutMs, 60000)
})

test('state rejects non-GET', async () => {
  const { handler } = await loadPlugin()
  const res = await call(handler, request({ method: 'POST' }))
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET')
})

test('restart requires the action header', async () => {
  const { handler } = await loadPlugin()
  const res = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE } })
  )
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'missing_action_header')
})

test('restart rejects a cross-origin request', async () => {
  const { handler } = await loadPlugin()
  const res = await call(
    handler,
    request({
      method: 'POST',
      url: '/dsh-ui-toolbox/api/restart',
      headers: { origin: 'http://evil.example', ...ACTION },
    })
  )
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'cross_origin')
})

test('restart rejects a non-loopback peer by default', async () => {
  const { handler } = await loadPlugin()
  const res = await call(
    handler,
    request({
      method: 'POST',
      url: '/dsh-ui-toolbox/api/restart',
      headers: { ...SAME_SITE, ...ACTION },
      remote: '10.0.0.5',
    })
  )
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'remote_not_allowed')
})

test('restart is disabled by configuration', async () => {
  const { handler } = await loadPlugin({ restart: { enabled: false } })
  const state = await call(handler, request())
  assert.equal(state.json.canRestart, false)
  const res = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(res.status, 403)
  assert.equal(res.json.error, 'restart_disabled')
})

test('an accepted restart answers 202 and runs the configured command', async () => {
  const { handler } = await loadPlugin({ restart: { command: 'true', delayMs: 1 } })
  const res = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(res.status, 202)
  assert.equal(res.json.ok, true)
  assert.equal(res.json.mode, 'custom')
  assert.equal(res.json.manual, 'true')
  // The command runs on a timer; give it a moment so a rejected promise would
  // surface as an unhandled rejection before the test ends.
  await new Promise((resolve) => setTimeout(resolve, 120))
})

test('a failed command releases the lock and allows an immediate retry', async () => {
  const { handler } = await loadPlugin({ restart: { command: 'false', delayMs: 1 } })
  const first = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(first.status, 202)
  await new Promise((resolve) => setTimeout(resolve, 150))
  const second = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(second.status, 202)
})

test('a completed command keeps the rate limit for quick retries', async () => {
  const { handler } = await loadPlugin({ restart: { command: 'true', delayMs: 1 } })
  const first = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(first.status, 202)
  await new Promise((resolve) => setTimeout(resolve, 120))
  const second = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(second.status, 429)
  assert.equal(second.json.error, 'rate_limited')
  assert.ok(second.json.retryAfterMs > 0)
})

test('an in-flight restart refuses a second request', async () => {
  const { handler } = await loadPlugin({ restart: { command: 'true', delayMs: 5000 } })
  const first = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(first.status, 202)
  const second = await call(
    handler,
    request({ method: 'POST', url: '/dsh-ui-toolbox/api/restart', headers: { ...SAME_SITE, ...ACTION } })
  )
  assert.equal(second.status, 409)
  assert.equal(second.json.error, 'restart_in_progress')
})

test('an Origin matching the listener is accepted', async () => {
  const { handler } = await loadPlugin({ restart: { command: 'true', delayMs: 5000 } })
  const res = await call(
    handler,
    request({
      method: 'POST',
      url: '/dsh-ui-toolbox/api/restart',
      headers: { origin: 'http://127.0.0.1:3080', ...ACTION },
    })
  )
  assert.equal(res.status, 202)
})

test('unknown routes answer 404', async () => {
  const { handler } = await loadPlugin()
  const res = await call(handler, request({ url: '/dsh-ui-toolbox/api/nope' }))
  assert.equal(res.status, 404)
})