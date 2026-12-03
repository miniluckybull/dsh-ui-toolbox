/**
 * Host half of the DSH UI Toolbox bundle (dsh-ui-toolbox).
 *
 * The browser half owns the UI: the sidebar footer icons, the element picker
 * and the restart dialog. A browser cannot signal a Node process, so restart
 * needs this half: one same-origin JSON route under `/dsh-ui-toolbox/api`
 * that reports the process identity and performs an authorized restart.
 *
 * Restart strategy is resolved from the environment once, lazily:
 *   1. `config.restart.command` — an operator-supplied fixed command;
 *   2. macOS launchd  — `launchctl kickstart -k gui/<uid>/<label>`, label found
 *      by matching this process id in `launchctl list` (no hardcoded label);
 *   3. Linux systemd  — `systemctl --user restart <unit>` from `/proc/self/cgroup`;
 *   4. pm2            — `process.exit(0)` and let pm2 relaunch;
 *   5. container      — PID 1 exits so the orchestrator restarts the container;
 *   6. everything else — a detached helper waits for this pid to exit, then
 *      relaunches the same argv (marked DSH_TOOLBOX_RESPAWN=1 so later
 *      generations keep using this path instead of mistaking the orphan for a
 *      supervised process). No port race because the helper waits first.
 *
 * Only `node:` builtins are imported; the module owns no other Host resource.
 */

import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-ui-toolbox'

const API_PREFIX = '/dsh-ui-toolbox/api'
const MIN_RESTART_INTERVAL_MS = 15_000
const DEFAULT_DELAY_MS = 400
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_DELAY_MS = 10_000
const EXEC_TIMEOUT_MS = 10_000

/** One stable identity per process; the browser uses it to prove a restart. */
const BOOT_ID = randomUUID().replaceAll('-', '').slice(0, 12)
const STARTED_AT = new Date().toISOString()

function pluginVersion() {
  try {
    const raw = readFileSync(new URL('./package.json', import.meta.url), 'utf8')
    const pkg = JSON.parse(raw)
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch (error) {
    return '0.0.0'
  }
}

const PLUGIN_VERSION = pluginVersion()

/** Shared, mutable runtime state for the restart endpoint. */
const runtime = {
  lastRestartAt: 0,
  restarting: false,
  strategy: null,
  strategyPromise: null,
}

// ---------------------------------------------------------------------------
// configuration
// ---------------------------------------------------------------------------

function positiveInteger(value, fallback, max) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) return fallback
  return Math.min(Math.floor(number), max)
}

function readConfig(config) {
  const source = config && typeof config === 'object' && config.restart && typeof config.restart === 'object' ? config.restart : {}
  return {
    enabled: source.enabled !== false,
    command: typeof source.command === 'string' ? source.command.trim() : '',
    delayMs: positiveInteger(source.delayMs, DEFAULT_DELAY_MS, MAX_DELAY_MS),
    allowRemote: source.allowRemote === true,
    timeoutMs: Math.max(5_000, positiveInteger(source.timeoutMs, DEFAULT_TIMEOUT_MS, 180_000)),
  }
}

// ---------------------------------------------------------------------------
// strategy resolution
// ---------------------------------------------------------------------------

function execText(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout || ''))
    })
  })
}

function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'"
}

/**
 * Find the launchd job label owning this pid.
 * @param {number} pid - current process id.
 * @returns {Promise<string>} label, or '' when not supervised by launchd.
 */
async function launchdLabelForPid(pid) {
  if (process.platform !== 'darwin') return ''
  try {
    const output = await execText('/bin/launchctl', ['list'])
    for (const line of output.split('\n')) {
      const columns = line.split('\t')
      if (columns.length < 3) continue
      if (columns[0].trim() !== String(pid)) continue
      const label = columns.slice(2).join('\t').trim()
      if (label) return label
    }
  } catch (error) {
    /* launchctl unavailable: fall through to the other strategies */
  }
  return ''
}

/**
 * Read the systemd user unit that owns this process from its cgroup.
 * @returns {Promise<string>} unit name such as `dsh-web.service`, or ''.
 */
async function systemdUnitForPid() {
  if (process.platform !== 'linux') return ''
  try {
    const raw = await fsp.readFile('/proc/self/cgroup', 'utf8')
    const matches = raw.match(/[^/\n]+\.service/g)
    if (!matches || matches.length === 0) return ''
    return matches[matches.length - 1]
  } catch (error) {
    return ''
  }
}

function respawnManual() {
  return 'dsh web'
}

function descriptor(mode, extra) {
  return Object.assign({ mode: mode, canRestart: true, manual: '' }, extra || {})
}

async function resolveStrategy(config) {
  if (config.command) {
    return descriptor('custom', { canRestart: true, command: config.command, manual: config.command })
  }

  // A process this plugin respawned is an orphan (ppid 1) with no supervisor
  // to bring it back, so it must keep using the respawn path for later
  // restarts; the marker is inherited by every generation.
  if (process.env.DSH_TOOLBOX_RESPAWN === '1') {
    return descriptor('respawn', { manual: respawnManual() })
  }

  const label = await launchdLabelForPid(process.pid)
  if (label) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : ''
    const manual = `launchctl kickstart -k gui/${uid}/${label}`
    return descriptor('launchd', { label: label, manual: manual })
  }

  const unit = await systemdUnitForPid()
  if (unit) {
    return descriptor('systemd', { unit: unit, manual: `systemctl --user restart ${unit}` })
  }

  // pm2 keeps its own supervisor; exiting is the right handoff.
  if (process.env.pm_id !== undefined || process.env.PM2_HOME !== undefined) {
    return descriptor('exit', { supervisor: 'pm2', manual: 'pm2 restart <app>' })
  }

  // PID 1 means the process *is* the container's init: exiting lets the
  // orchestrator restart the container.
  if (process.pid === 1) {
    return descriptor('exit', { supervisor: 'container', manual: '' })
  }

  // Anything else (a terminal, an unidentified supervisor, an orphan) gets a
  // detached respawn: it is the only path that guarantees a new process.
  return descriptor('respawn', { manual: respawnManual() })
}

function strategy(config) {
  if (runtime.strategy !== null) return Promise.resolve(runtime.strategy)
  if (runtime.strategyPromise === null) {
    runtime.strategyPromise = resolveStrategy(config)
      .then((resolved) => {
        runtime.strategy = resolved
        return resolved
      })
      .catch((error) => {
        runtime.strategyPromise = null
        throw error
      })
  }
  return runtime.strategyPromise
}

// ---------------------------------------------------------------------------
// execution
// ---------------------------------------------------------------------------

function logPath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'logs', 'toolbox-restart.log')
}

async function appendAudit(record) {
  try {
    const file = logPath()
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.appendFile(file, JSON.stringify(record) + '\n', 'utf8')
  } catch (error) {
    /* auditing must never block the restart */
  }
}

function spawnRespawn() {
  const argv = process.argv.slice(1)
  const command = [
    `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.2; done;`,
    'exec',
    shellQuote(process.execPath),
    argv.map(shellQuote).join(' '),
    '>>',
    shellQuote(logPath().replace(/toolbox-restart\.log$/, 'toolbox-respawn.log')),
    '2>&1',
  ].join(' ')
  const child = spawn('/bin/sh', ['-c', command], {
    detached: true,
    stdio: 'ignore',
    cwd: process.cwd(),
    env: Object.assign({}, process.env, { DSH_TOOLBOX_RESPAWN: '1' }),
  })
  child.unref()
  exitSoon(300)
}

function exitSoon(delayMs) {
  const timer = setTimeout(() => {
    process.exit(0)
  }, delayMs)
  if (typeof timer.unref === 'function') timer.unref()
}

async function executeRestart(resolved, config) {
  if (resolved.mode === 'custom') {
    await execText('/bin/sh', ['-c', config.command])
    return
  }
  if (resolved.mode === 'launchd') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : ''
    await execText('/bin/launchctl', ['kickstart', '-k', `gui/${uid}/${resolved.label}`])
    return
  }
  if (resolved.mode === 'systemd') {
    await execText('systemctl', ['--user', 'restart', resolved.unit])
    return
  }
  if (resolved.mode === 'exit') {
    exitSoon(0)
    return
  }
  if (resolved.mode === 'respawn') {
    spawnRespawn()
    return
  }
  throw new Error(`unsupported restart mode: ${resolved.mode}`)
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * Same-origin proof: the browser-computed `Sec-Fetch-Site`, or an Origin that
 * matches the listener's own origin (the header value is not trusted alone).
 */
function sameOriginRequest(req, webServer) {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
  const site = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : ''
  if (site === 'same-origin' || site === 'none') return true
  const allowed = []
  try {
    allowed.push(webServer.getOrigin())
  } catch (error) {
    /* no advertised origin */
  }
  const host = req.headers.host
  if (host) allowed.push(`${webServer.protocol || 'http:'}//${host}`)
  return origin !== '' && allowed.includes(origin)
}

function createHandler(config, webServer) {
  return async function handle(req, res) {
    let url
    try {
      url = new URL(String(req.url || '/'), 'http://toolbox.invalid')
    } catch (error) {
      sendJson(res, 400, { ok: false, error: 'bad_request' })
      return
    }

    let suffix = url.pathname.slice(API_PREFIX.length)
    suffix = suffix.replace(/\/+$/, '')
    const method = String(req.method || 'GET').toUpperCase()

    if (suffix === '' || suffix === '/state') {
      if (method !== 'GET') {
        res.setHeader('allow', 'GET')
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
        return
      }
      try {
        const resolved = await strategy(config)
        sendJson(res, 200, {
          ok: true,
          bootId: BOOT_ID,
          pid: process.pid,
          startedAt: STARTED_AT,
          pluginVersion: PLUGIN_VERSION,
          platform: process.platform,
          mode: resolved.mode,
          label: resolved.label || '',
          unit: resolved.unit || '',
          canRestart: resolved.canRestart === true && config.enabled,
          manual: resolved.manual || '',
          allowRemote: config.allowRemote,
          timeoutMs: config.timeoutMs,
        })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
      }
      return
    }

    if (suffix === '/restart') {
      if (method !== 'POST') {
        res.setHeader('allow', 'POST')
        sendJson(res, 405, { ok: false, error: 'method_not_allowed' })
        return
      }
      req.resume()
      if (!config.enabled) {
        sendJson(res, 403, { ok: false, error: 'restart_disabled' })
        return
      }
      if (req.headers['x-dsh-toolbox-action'] !== 'restart') {
        sendJson(res, 403, { ok: false, error: 'missing_action_header' })
        return
      }
      if (!sameOriginRequest(req, webServer)) {
        sendJson(res, 403, { ok: false, error: 'cross_origin' })
        return
      }
      const remote = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : ''
      if (!config.allowRemote && !isLoopback(remote)) {
        sendJson(res, 403, { ok: false, error: 'remote_not_allowed' })
        return
      }
      if (runtime.restarting) {
        sendJson(res, 409, { ok: false, error: 'restart_in_progress' })
        return
      }
      const waitMs = MIN_RESTART_INTERVAL_MS - (Date.now() - runtime.lastRestartAt)
      if (waitMs > 0) {
        sendJson(res, 429, { ok: false, error: 'rate_limited', retryAfterMs: waitMs })
        return
      }
      let resolved
      try {
        resolved = await strategy(config)
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error && error.message ? error.message : String(error) })
        return
      }
      if (!resolved.canRestart) {
        sendJson(res, 500, { ok: false, error: 'restart_unsupported' })
        return
      }

      runtime.restarting = true
      runtime.lastRestartAt = Date.now()
      sendJson(res, 202, {
        ok: true,
        bootId: BOOT_ID,
        mode: resolved.mode,
        label: resolved.label || '',
        unit: resolved.unit || '',
        manual: resolved.manual || '',
      })

      const timer = setTimeout(() => {
        appendAudit({
          at: new Date().toISOString(),
          pid: process.pid,
          bootId: BOOT_ID,
          mode: resolved.mode,
          label: resolved.label || '',
          unit: resolved.unit || '',
          remote: remote,
          result: 'accepted',
        })
          .then(() => executeRestart(resolved, config))
          .then(() => {
            // A command can return without replacing this process (for example
            // a misconfigured custom command); release the lock so the button
            // stays usable, while the rate limit still prevents fast retries.
            runtime.restarting = false
          })
          .catch(async (error) => {
            runtime.restarting = false
            runtime.lastRestartAt = 0
            await appendAudit({
              at: new Date().toISOString(),
              pid: process.pid,
              bootId: BOOT_ID,
              mode: resolved.mode,
              result: 'error',
              error: error && error.message ? error.message : String(error),
            })
          })
      }, config.delayMs)
      if (typeof timer.unref === 'function') timer.unref()
      return
    }

    sendJson(res, 404, { ok: false, error: 'not_found' })
  }
}

// ---------------------------------------------------------------------------
// plugin
// ---------------------------------------------------------------------------

export function apply(ctx, config = {}) {
  const settings = readConfig(config)
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    const handler = createHandler(settings, webServer)
    webCtx.effect(
      function registerToolboxApi() {
        return webServer.register({ kind: 'prefix', path: API_PREFIX, handler: handler })
      },
      'dsh-ui-toolbox: restart api'
    )
  })
}