/**
 * Client-half contract tests for the toolbox bundle.
 *
 * `client.js` is a browser-global module, so it is evaluated in a `node:vm`
 * sandbox with a stub module loader and a stub React. The tests then drive the
 * plugin's `apply` against a stub Cordis context and inspect what it registered:
 * the dictionaries handed to the locale service, the slot registrations and the
 * input-trigger/user-text wiring. No DOM is created and no component renders.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function loadClient() {
  let definition = null
  const storage = new Map()
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value
        },
      },
      localStorage: {
        getItem: (key) => (storage.has(key) ? storage.get(key) : null),
        setItem: (key, value) => storage.set(key, String(value)),
      },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      addEventListener() {},
      removeEventListener() {},
      innerWidth: 1440,
      innerHeight: 900,
      isSecureContext: true,
    },
    document: {
      documentElement: { setAttribute() {}, removeAttribute() {} },
      body: { appendChild() {}, removeChild() {} },
      createElement: () => ({ style: {}, setAttribute() {}, select() {} }),
      querySelector: () => null,
    },
    navigator: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Element: class Element {},
    AbortController,
    AbortSignal,
    fetch: async () => {
      throw new Error('fetch is not available in this test')
    },
    Date,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    Symbol,
    Error,
    RegExp,
    String,
    Number,
    Object,
    Array,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'client.js' })
  assert.ok(definition, 'the module loader received a definition')
  assert.equal(definition.id, 'dsh-ui-toolbox')

  const React = {
    createElement: () => null,
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect() {},
    useRef: (value) => ({ current: value === undefined ? null : value }),
    useMemo: (fn) => fn(),
    Fragment: Symbol('Fragment'),
  }
  const plugin = definition.factory((name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return { createPortal: () => null }
    throw new Error('unexpected require: ' + name)
  })
  return plugin
}

function applyPlugin(plugin) {
  const calls = { locale: null, slots: [], registered: [], effects: [], sources: [], rules: [] }
  const ctx = {
    get: () => undefined,
    effect(fn, label) {
      calls.effects.push(label)
      fn()
      return () => {}
    },
    locale: {
      register(namespace, dictionaries) {
        calls.locale = { namespace, dictionaries }
        return () => {}
      },
      bind() {
        return (key) => key
      },
    },
    inputTriggers: {
      registerSource(source) {
        calls.sources.push(source)
        return () => {}
      },
    },
    uiConversation: {
      userText: {
        register(rule) {
          calls.rules.push(rule)
          return () => {}
        },
      },
    },
    slots: {
      inject(name, callback) {
        calls.slots.push(name)
        const iterator = callback()
        if (iterator && typeof iterator.next === 'function') {
          let step = iterator.next()
          while (!step.done) step = iterator.next()
        }
        return () => {}
      },
      register(options, component) {
        calls.registered.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  return calls
}

const plugin = loadClient()
const calls = applyPlugin(plugin)

test('the plugin declares the services it needs', () => {
  assert.equal(
    plugin.inject.slice().sort().join(','),
    ['inputTriggers', 'locale', 'sessions', 'slots', 'uiConversation'].sort().join(',')
  )
})

test('the footer slot carries one toolbox entry', () => {
  const footer = calls.registered.find((entry) => entry.options.name === 'sidebar.footer.action')
  assert.ok(footer, 'footer action registered')
  assert.equal(footer.options.id, 'toolbox')
  assert.equal(typeof footer.component, 'function')
})

test('the overlay host is registered', () => {
  const overlay = calls.registered.find((entry) => entry.options.name === 'shell.overlay')
  assert.ok(overlay, 'overlay registered')
  assert.equal(overlay.options.id, 'toolbox')
})

test('the element chip renderer and text rule are registered', () => {
  const chip = calls.registered.find((entry) => entry.options.name === 'conversation.user.text.node')
  assert.ok(chip, 'chip node registered')
  assert.equal(chip.options.key, 'elementRef')
  assert.equal(calls.rules.length, 1)
  assert.equal(calls.rules[0].id, 'elementRef')
})

test('the @ element trigger source is registered', () => {
  assert.equal(calls.sources.length, 1)
  assert.equal(calls.sources[0].trigger, '@')
  assert.equal(calls.sources[0].name, 'element')
})

test('the locale dictionaries are complete and paired', () => {
  assert.ok(calls.locale, 'dictionaries registered')
  assert.equal(calls.locale.namespace, 'toolbox')
  const { zh, en } = calls.locale.dictionaries
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'zh and en hold the same keys')

  // Every literal key used through t(...) must exist in both dictionaries.
  const used = new Set()
  const pattern = /(?:\bt|tRef\.current)\(\s*'([^']+)'/g
  let match
  while ((match = pattern.exec(SOURCE)) !== null) used.add(match[1])
  for (const key of used) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, key), `zh is missing ${key}`)
    assert.ok(Object.prototype.hasOwnProperty.call(en, key), `en is missing ${key}`)
  }

  for (const mode of ['launchd', 'systemd', 'custom', 'exit', 'respawn']) {
    assert.ok(Object.prototype.hasOwnProperty.call(zh, 'restart.mode.' + mode), `missing restart.mode.${mode}`)
  }
})

test('the restart surface is wired into the client', () => {
  assert.match(SOURCE, /\/dsh-ui-toolbox\/api/)
  assert.match(SOURCE, /x-dsh-toolbox-action/)
  assert.match(SOURCE, /bootId/)
  assert.match(SOURCE, /function requestRestart/)
  assert.match(SOURCE, /function pollForBoot/)
  assert.match(SOURCE, /function renderRestartOverlay/)
  assert.match(SOURCE, /function IconRestart/)
})

test('the toolbox keeps its own footer row with an overflow menu', () => {
  // The dedicated row: footer actions wrap and the toolbox takes a full line.
  assert.match(SOURCE, /html\[data-dsh-toolbox\] \[class\*="footerActions"\] \{[^}]*flex-wrap: wrap;/)
  assert.match(SOURCE, /\.dsh-toolbox-foot-float \{\s*flex: 0 1 auto;/)
  // No overlay leftovers: the settings area must not be narrowed anymore.
  assert.doesNotMatch(SOURCE, /settingsArea\] \{ width: calc\(100% - /)
  // Overflow menu.
  assert.match(SOURCE, /const MAX_VISIBLE_TOOLS = 4/)
  assert.match(SOURCE, /function openToolMenu/)
  assert.match(SOURCE, /function renderToolMenu/)
  assert.match(SOURCE, /dsh-toolbox-menu-item/)
  assert.match(SOURCE, /function IconMore/)
})