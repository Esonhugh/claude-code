// End-to-end check of the app on this machine, run by CI after staging the
// sidecar: `bun run e2e` (under xvfb-run on Linux). Exits 1 on the first failure.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron'

const home = mkdtempSync(join(tmpdir(), 'claude-desktop-e2e-'))
process.env.CLAUDE_CONFIG_DIR = join(home, 'config')
app.setPath('userData', join(home, 'electron'))

const serverLog = []
const log = console.log
console.log = (...args) => {
  serverLog.push(args.join(' '))
  log(...args)
}
const consoleErrors = []
// The app reports a sidecar that will not start in a modal box, which would
// block this run (and its timeout) until the job is killed.
dialog.showErrorBox = (_title, message) => {
  log(`FAIL ${message}`)
  app.exit(1)
}
// Links and sign-in pages the app hands to the browser, recorded instead.
const opened = []
shell.openExternal = async url => {
  opened.push(url)
}
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', event => {
    if (event.level === 'error') consoleErrors.push(event.message)
  })
})

await import('./main.js')

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(what, check, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(250)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`timed out waiting for ${what}`)
}
function finish(code) {
  app.once('quit', () => {
    // The sidecar has stopped by now; Windows may still hold a file for a moment.
    try {
      rmSync(home, { recursive: true, force: true })
    } catch {}
    app.exit(code)
  })
  app.quit()
}
setTimeout(() => {
  log('FAIL timed out')
  app.exit(1)
}, 180_000).unref()

// Posts to the app's API the ways a previewed site could; the server must refuse both.
const HOSTILE_PAGE = `<iframe name="sink"></iframe><script>
fetch('claude-app://app/api/sessions', { method: 'POST', mode: 'no-cors', body: '{"temporary":true}' })
const form = Object.assign(document.createElement('form'), { method: 'POST', action: 'claude-app://app/api/sessions', enctype: 'text/plain', target: 'sink' })
form.appendChild(Object.assign(document.createElement('input'), { name: '{"temporary":true,"x":"', value: '"}' }))
document.body.appendChild(form)
form.submit()
</script>`

// A Mod Client with a stand-in surface runtime: it draws one string from its Worker.
const MOD_BUNDLE = {
  files: [
    {
      key: 'claude:surface-runtime',
      source: `export const h = () => null
export const Fragment = null
export function install() {
  let draw
  globalThis.__surface__ = { run: () => JSON.stringify({ text: draw() }) }
  return { mount(_id, d) { draw = d }, resize() {}, stage() {}, dropHeld() {}, unmount() {}, setProps() {} }
}`,
    },
    { key: 'surface:///panel.js', source: `export function Panel() { return 'drawn in a Worker' }` },
  ],
  modules: [{ module: 'panel', entry: 'surface:///panel.js', component: 'Panel' }],
  limits: {},
}
const MOD_CLIENT = `new Promise(resolve => {
  const frame = Object.assign(document.createElement('iframe'), { src: '/mods-frame', hidden: true })
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.onload = () => {
    const channel = new MessageChannel()
    channel.port1.onmessage = e => {
      if (e.data.op !== 'tree' && e.data.op !== 'fault') return
      frame.remove()
      resolve(e.data)
    }
    frame.contentWindow.postMessage('claude-mods-frame', '*', [channel.port2])
    channel.port1.postMessage({ op: 'load', bundle: ${JSON.stringify(MOD_BUNDLE)} })
    channel.port1.postMessage({ op: 'mount', id: 1, module: 'panel', props: {}, columns: 80, rows: 24 })
  }
  document.body.appendChild(frame)
  setTimeout(() => resolve({ op: 'timeout' }), 20000)
})`

// Runs an MCP App's HTML in its frame the way McpApp.tsx does; the app reports with `parent.postMessage({ type: 'e2e', ... })`.
const mcpApp = html => `new Promise(resolve => {
  const frame = Object.assign(document.createElement('iframe'), { src: '/mcp-app-frame', hidden: true })
  frame.setAttribute('sandbox', 'allow-scripts allow-forms')
  addEventListener('message', function listen(e) {
    if (e.source !== frame.contentWindow || !e.data) return
    if (e.data.type === 'claude-mcp-app-ready') frame.contentWindow.postMessage({ type: 'claude-mcp-app', html: ${JSON.stringify(html)} }, '*')
    if (e.data.type !== 'e2e') return
    removeEventListener('message', listen)
    frame.remove()
    resolve(e.data)
  })
  document.body.appendChild(frame)
  setTimeout(() => resolve({ type: 'timeout' }), 20000)
})`
const MCP_APP = `<p id="text">hello</p><script>
parent.postMessage({ type: 'e2e', origin, text: document.getElementById('text').textContent }, '*')
</script>`
const HOSTILE_MCP_APP = `<script>
Promise.all([
  fetch('claude-app://app/api/account').then(res => 'reached ' + res.status, () => 'blocked'),
  new Promise(resolve => { try { resolve('reached ' + parent.location.href) } catch { resolve('blocked') } }),
  typeof window.claudeDesktop === 'undefined' ? 'blocked' : 'reached',
]).then(results => parent.postMessage({ type: 'e2e', results }, '*'))
</script>`

// The sign-in in Account.tsx: a blank tab opened on the click, pointed at the provider afterwards.
const SIGN_IN = `(async () => {
  const tab = window.open('', '_blank')
  const res = await fetch('/api/account/oauth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"provider":"anthropic"}' })
  const body = await res.json()
  if (tab) {
    tab.opener = null
    tab.location.href = body.url
  }
  return { status: res.status, body, tab: Boolean(tab) }
})()`

async function run() {
  const win = await until('the window', () => BrowserWindow.getAllWindows()[0], 60_000)
  const page = (script, gesture = false) => win.webContents.executeJavaScript(script, gesture)
  await until('the page to render', () => page('document.getElementById("root")?.childElementCount > 0'))
  log('ok   page rendered')
  if ((await page('typeof window.claudeDesktop?.socket')) !== 'function') throw new Error('no window.claudeDesktop bridge')
  if ((await page('typeof window.claudeDesktop?.pickDirectory')) !== 'function') throw new Error('no window.claudeDesktop.pickDirectory bridge')

  const [minW, minH] = win.getMinimumSize()
  if (minW < 760 || minH < 540) throw new Error(`unexpected minimum window size: ${minW}x${minH}`)
  if (process.platform !== 'darwin' && !win.isMenuBarAutoHide()) throw new Error('menu bar should auto-hide on non-macOS')

  const origShowOpenDialog = dialog.showOpenDialog
  const pickCalls = []
  dialog.showOpenDialog = async (_w, options) => {
    pickCalls.push(options)
    return options.defaultPath === '/cancel' ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [home] }
  }
  try {
    const picked = await page(`window.claudeDesktop.pickDirectory(${JSON.stringify(home)})`)
    const canceled = await page(`window.claudeDesktop.pickDirectory('/cancel')`)
    if (picked !== home || canceled !== null || pickCalls.length !== 2) {
      throw new Error(`pickDirectory: ${JSON.stringify({ picked, canceled, pickCalls })}`)
    }
  } finally {
    dialog.showOpenDialog = origShowOpenDialog
  }
  log('ok   pickDirectory bridge opens native folder dialog and handles cancel')

  const created = await page(`fetch('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"temporary":true}' })
    .then(async res => ({ status: res.status, body: await res.json() }))`)
  if (created.status !== 200) throw new Error(`POST /api/sessions: ${created.status} ${JSON.stringify(created.body)}`)
  log('ok   page can create a session')

  const events = await page(`new Promise(resolve => {
    const seen = []
    const socket = window.claudeDesktop.socket('/api/sessions/${created.body.session_id}/ws', (type, _data, code) => {
      seen.push(type === 'close' ? 'close ' + code : type)
      if (type === 'open') socket.close(1000, 'e2e')
      if (type === 'close') resolve(seen)
    })
    setTimeout(() => resolve(seen), 20000)
  })`)
  if (events[0] !== 'open' || events.at(-1) !== 'close 1000') throw new Error(`session socket: ${events.join(', ')}`)
  log('ok   session socket opens and closes')

  const saved = () => JSON.parse(readFileSync(join(home, 'electron', 'appearance.json'), 'utf8')).theme
  await page(`window.claudeDesktop.setTheme('dark')`)
  await until('the window to turn dark', () => nativeTheme.themeSource === 'dark' && nativeTheme.shouldUseDarkColors)
  if (saved() !== 'dark') throw new Error(`saved appearance: ${saved()}`)
  await page(`window.claudeDesktop.setTheme('auto'), window.claudeDesktop.setTheme('system')`)
  await until('the window to follow the system', () => nativeTheme.themeSource === 'system')
  if (saved() !== 'system') throw new Error(`saved appearance: ${saved()}`)
  log('ok   the page sets and saves the native theme')

  const mod = await page(MOD_CLIENT)
  if (mod.op !== 'tree' || mod.text !== JSON.stringify({ text: 'drawn in a Worker' })) throw new Error(`mods frame: ${JSON.stringify(mod)}`)
  log('ok   mods frame runs a Client in its Worker')

  const shown = await page(mcpApp(MCP_APP))
  if (shown.text !== 'hello' || shown.origin !== 'null') throw new Error(`MCP App frame: ${JSON.stringify(shown)}`)
  log('ok   MCP App frame runs the app at an opaque origin')

  const seenGatewayHeaders = []
  const gatewayModels = [
    { id: 'deepseek-v4', display_name: 'DeepSeek-V4' },
    { id: 'glm-5.4', display_name: 'GLM-5.4' },
    { id: 'grok-4.6', display_name: 'Grok-4.6' },
    { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon' },
    { id: 'gpt-6.1-sol', display_name: 'gpt-6.1-sol-满血版' },
    { id: 'qwen-3.5', display_name: 'Qwen 3.5' },
    { id: 'kimi-k3', display_name: 'Kimi K3' },
    { id: 'opus-5.5-gw', display_name: 'Opus 5.5 GW' },
  ]
  const gateway = createServer((req, res) => {
    if (req.url?.startsWith('/v1/models')) {
      seenGatewayHeaders.push(req.headers)
      if (!req.headers.authorization) {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.end('{"success":false,"message":"Bearer required"}')
        return
      }
      if (req.headers.authorization === 'Bearer sk-ant.gw:e2e+v1=key') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ data: gatewayModels }))
        return
      }
    }
    res.statusCode = 404
    res.end()
  })
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve))
  try {
    const baseUrl = `http://127.0.0.1:${gateway.address().port}`
    const updatedBaseUrl = `${baseUrl}/gw`
    await until('sign-in gate Anthropic key button', () =>
      page(`(() => {
        const btn = Array.from(document.querySelectorAll('#gate .gopts button')).find(b => /Anthropic/i.test(b.textContent || ''));
        if (!btn) return false;
        btn.click();
        return true;
      })()`),
    )
    await until('API key dialog', () => page(`Boolean(document.getElementById('apikey-form'))`))
    await page(`(() => {
      const set = (el, val) => {
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        desc.set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set(document.getElementById('ak-key'), 'sk-ant.gw:e2e+v1=key');
      set(document.getElementById('ak-base'), ${JSON.stringify(baseUrl)});
      document.querySelector('#apikey-form button[type="submit"]').click();
    })()`)
    await until('API key dialog to save and close', () => page(`!document.getElementById('apikey-form')`))
    await page(`document.querySelector('.wl-bar-right .footbtn .ml')?.closest('button')?.click()`)
    await until('gateway model list and custom model input in picker without More models', () =>
      page(`(() => {
        const menu = document.querySelector('.wl-models');
        return Boolean(menu && menu.textContent?.includes('Kimi K3') && !menu.querySelector('.mm-more') && menu.querySelector('.mm-custom-input'));
      })()`),
    )
    const pickerMetrics = await page(`(() => {
      const menu = document.querySelector('.wl-models');
      const row = menu?.querySelector('.mm-list button');
      const custom = menu?.querySelector('.mm-custom-input')?.getBoundingClientRect();
      const effort = menu?.querySelector('.mm-effort')?.getBoundingClientRect();
      return {
        menuHeight: menu?.getBoundingClientRect().height ?? 999,
        rowHeight: row?.getBoundingClientRect().height ?? 999,
        customHeight: custom?.height ?? 0,
        customBottom: custom?.bottom ?? 9999,
        effortTop: effort?.top ?? 9999,
      };
    })()`)
    if (
      pickerMetrics.menuHeight > 310 ||
      pickerMetrics.rowHeight > 30 ||
      pickerMetrics.customHeight < 20 ||
      pickerMetrics.customBottom > pickerMetrics.effortTop + 1
    ) {
      throw new Error(`model picker layout invalid: ${JSON.stringify(pickerMetrics)}`)
    }
    if (seenGatewayHeaders.length < 2 || seenGatewayHeaders[0]['x-api-key'] !== 'sk-ant.gw:e2e+v1=key' || seenGatewayHeaders[1].authorization !== 'Bearer sk-ant.gw:e2e+v1=key') {
      throw new Error(`gateway headers mismatch: ${JSON.stringify(seenGatewayHeaders)}`)
    }
    await page(`document.querySelector('.wl-bar-right .footbtn .ml')?.closest('button')?.click()`)

    // Open AccountCard -> Auth -> Edit Anthropic key -> update Base URL with empty key -> switch to Gemini -> switch back to saved Anthropic -> logout
    await page(`document.getElementById('acct-btn')?.click()`)
    await until('account menu', () => page(`Boolean(document.getElementById('acct-menu'))`))
    await page(`Array.from(document.querySelectorAll('#acct-menu button[role="menuitem"]')).find(b => /Auth/i.test(b.textContent || ''))?.click()`)
    await until('auth submenu', () => page(`Boolean(document.getElementById('auth-menu'))`))
    await page(`document.querySelector('#auth-menu button[aria-label*="Anthropic API key"]')?.click()`)
    await until('API key edit dialog', () => page(`Boolean(document.getElementById('apikey-form'))`))
    await page(`(() => {
      const set = (el, val) => {
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        desc.set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set(document.getElementById('ak-base'), ${JSON.stringify(updatedBaseUrl)});
      document.querySelector('#apikey-form button[type="submit"]').click();
    })()`)
    await until('edited dialog close', () => page(`!document.getElementById('apikey-form')`))

    // Switch via ApiKeyDialog radio to Gemini and save a Gemini key
    await page(`document.getElementById('acct-btn')?.click()`)
    await until('account menu for gemini', () => page(`Boolean(document.getElementById('acct-menu'))`))
    await page(`Array.from(document.querySelectorAll('#acct-menu button[role="menuitem"]')).find(b => /Auth/i.test(b.textContent || ''))?.click()`)
    await until('auth submenu for gemini', () => page(`Boolean(document.getElementById('auth-menu'))`))
    await page(`document.querySelector('#auth-menu button[aria-label*="Gemini API key"]')?.click()`)
    await until('Gemini API key dialog', () => page(`Boolean(document.getElementById('apikey-form'))`))
    await page(`(() => {
      const set = (el, val) => {
        const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        desc.set.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      set(document.getElementById('ak-key'), 'AIzaSyDesktopE2EGeminiKey01');
      document.querySelector('#apikey-form button[type="submit"]').click();
    })()`)
    await until('Gemini dialog close', () => page(`!document.getElementById('apikey-form')`))
    await until('Gemini active in account status', () =>
      page(`fetch('/api/account').then(r => r.json()).then(a => a.kind === 'apikey' && a.provider === 'gemini')`),
    )

    // One-click switch back to saved Anthropic key in Auth submenu, keeping updated Base URL
    await page(`document.getElementById('acct-btn')?.click()`)
    await until('account menu for switch back', () => page(`Boolean(document.getElementById('acct-menu'))`))
    await page(`Array.from(document.querySelectorAll('#acct-menu button[role="menuitem"]')).find(b => /Auth/i.test(b.textContent || ''))?.click()`)
    await until('auth submenu for switch back', () => page(`Boolean(document.getElementById('auth-menu'))`))
    await page(`Array.from(document.querySelectorAll('#auth-menu button[role="menuitemradio"]')).find(b => /Anthropic API key/i.test(b.textContent || ''))?.click()`)
    await until('Anthropic active with preserved Base URL', () =>
      page(`fetch('/api/account').then(r => r.json()).then(a => a.kind === 'apikey' && a.provider === 'anthropic' && a.keys.find(k => k.provider === 'anthropic')?.base_url === ${JSON.stringify(updatedBaseUrl)})`),
    )
    log('ok   desktop gateway model discovery (200 Bearer fallback), token68 key, empty-key Base URL edit, and interactive provider switching')
  } finally {
    gateway.close()
    await page(`(async () => {
      await fetch('/api/account/api-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"provider":"anthropic","base_url":""}' });
      await fetch('/api/account/api-key', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{"provider":"anthropic"}' });
      await fetch('/api/account/api-key', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{"provider":"gemini"}' });
      await fetch('/api/account/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    })()`).catch(() => {})
    win.webContents.reload()
    await until('page reload after cleaning gateway key', () => page('Boolean(document.querySelector("#gate .gopts"))'))
  }

  if (consoleErrors.length) throw new Error(`console errors:\n${consoleErrors.join('\n')}`)
  log('ok   no console errors')

  const handedOff = async (what, url) => {
    await until(`${what} to open in the browser`, () => opened.includes(url), 10_000)
    await until(`${what} to leave no window behind`, () => BrowserWindow.getAllWindows().length === 1, 10_000)
    const count = opened.filter(item => item === url).length
    if (count !== 1) throw new Error(`${what} opened ${count} times instead of once: ${url}`)
  }
  const signIn = await page(SIGN_IN, true)
  if (signIn.status !== 200 || !signIn.tab || !/^https:\/\//.test(signIn.body.url)) throw new Error(`sign-in: ${JSON.stringify(signIn)}`)
  await handedOff('the sign-in page', signIn.body.url)
  const post = (path, body, method = 'POST') =>
    page(`fetch('${path}', { method: '${method}', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(body)} }).then(res => res.status)`)
  const statuses = [
    await post('/api/account/oauth/code', '{"code":"no-state"}'),
    await post('/api/account/oauth', '', 'DELETE'),
    await post('/api/account/oauth/code', '{"code":"a#b"}'),
  ]
  if (statuses.join() !== '400,204,409') throw new Error(`sign-in code and cancel: ${statuses.join()}`)
  log('ok   sign-in opens once in the browser; a bad code and cancel are handled')

  await page(`window.open('about:blank', '_blank').location.href = 'https://example.com/mcp-auth', 0`, true)
  await handedOff('an MCP server sign-in', 'https://example.com/mcp-auth')
  await page(`window.open('https://example.com/link', '_blank', 'noopener,noreferrer'), 0`, true)
  await handedOff('a link from an MCP App', 'https://example.com/link')
  log('ok   MCP sign-in and links open once in the browser')

  const probed = await page(mcpApp(HOSTILE_MCP_APP))
  if (probed.results?.join() !== 'blocked,blocked,blocked') throw new Error(`MCP App reached the app: ${JSON.stringify(probed)}`)
  log('ok   MCP App cannot reach the app API, the page or the bridge')

  const hostile = createServer((_req, res) => res.setHeader('content-type', 'text/html').end(HOSTILE_PAGE))
  await new Promise(resolve => hostile.listen(0, '127.0.0.1', resolve))
  const before = serverLog.filter(line => line.includes('rejected POST /api/sessions')).length
  await page(`document.body.appendChild(Object.assign(document.createElement('iframe'), { src: 'http://127.0.0.1:${hostile.address().port}/' })), 0`)
  await until('the hostile posts to be refused', () =>
    serverLog.filter(line => line.includes('rejected POST /api/sessions')).length - before >= 2,
  )
  hostile.close()
  log('ok   posts from a previewed site are refused')

  // Verify foreground openLocal bridge and isolated Built-in Browser WebContentsView (#1770, #1772).
  let browserProbeReport = null
  const browserTarget = createServer((req, res) => {
    if (req.url?.startsWith('/report?')) {
      browserProbeReport = Object.fromEntries(new URL(req.url, 'http://127.0.0.1').searchParams)
      res.setHeader('content-type', 'text/plain').end('ok')
      return
    }
    res.setHeader('content-type', 'text/html').end(`<!doctype html><title>Builtin E2E</title><script>
      (async () => {
        const bridge = typeof window.claudeDesktop
        let appFetch = 'blocked'
        try {
          const r = await fetch('claude-app://app/api/account')
          appFetch = 'status:' + r.status
        } catch {
          appFetch = 'blocked'
        }
        await fetch('/report?bridge=' + encodeURIComponent(bridge) + '&appFetch=' + encodeURIComponent(appFetch))
      })()
    </script>`)
  })
  await new Promise(resolve => browserTarget.listen(0, '127.0.0.1', resolve))
  try {
    const targetUrl = `http://127.0.0.1:${browserTarget.address().port}/`
    const bridgeState = await page(`(async () => {
      if (typeof window.claudeDesktop?.openLocal !== 'function') return { err: 'missing openLocal' }
      if (typeof window.claudeDesktop?.browser?.navigate !== 'function') return { err: 'missing browser' }
      const states = []
      const unsub = window.claudeDesktop.browser.subscribe('e2e-tab', s => states.push(s))
      window.claudeDesktop.browser.setBounds('e2e-tab', { x: 40, y: 40, width: 320, height: 240 })
      const ok = await window.claudeDesktop.browser.navigate('e2e-tab', ${JSON.stringify(targetUrl)})
      const unsafe = await window.claudeDesktop.browser.navigate('e2e-tab', 'claude-app://app/api/account')
      for (let i = 0; i < 40 && !states.some(s => s.title === 'Builtin E2E' && !s.loading); i++) {
        await new Promise(r => setTimeout(r, 100))
      }
      unsub()
      window.claudeDesktop.browser.close('e2e-tab')
      return { ok, unsafe, titles: states.map(s => s.title).filter(Boolean) }
    })()`)
    if (!bridgeState?.ok || bridgeState.unsafe !== false || !bridgeState.titles?.includes('Builtin E2E')) {
      throw new Error(`builtin browser bridge failed: ${JSON.stringify(bridgeState)}`)
    }
    await until('isolated builtin browser page probe', () => browserProbeReport !== null, 10_000)
    if (browserProbeReport.bridge !== 'undefined' || browserProbeReport.appFetch !== 'blocked') {
      throw new Error(`builtin browser isolation broken: ${JSON.stringify(browserProbeReport)}`)
    }
    log('ok   desktop openLocal bridge and isolated builtin browser WebContentsView verified')
  } finally {
    browserTarget.close()
  }
}

app.whenReady().then(() =>
  run().then(
    () => finish(0),
    err => {
      log(`FAIL ${err.message}`)
      finish(1)
    },
  ),
)
