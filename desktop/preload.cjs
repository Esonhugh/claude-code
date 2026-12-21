// Session sockets for the page (web/src/api.ts `DesktopBridge`), relayed by the main process,
// and the page's appearance setting for the window's native theme.
const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Map()
const browserListeners = new Map()
let next = 0

ipcRenderer.on('socket:event', (_event, n, type, data, code, reason) => {
  const listener = listeners.get(n)
  if (!listener) return
  if (type === 'close') listeners.delete(n)
  listener(type, data, code, reason)
})

ipcRenderer.on('browser:state', (_event, id, state) => {
  const listener = browserListeners.get(id)
  if (listener) listener(state)
})

contextBridge.exposeInMainWorld('claudeDesktop', {
  socket(path, onEvent) {
    const n = ++next
    listeners.set(n, onEvent)
    ipcRenderer.send('socket:open', n, path)
    return {
      send: data => ipcRenderer.send('socket:send', n, data),
      close: (code, reason) => ipcRenderer.send('socket:close', n, code, reason),
    }
  },
  setTheme(mode) {
    if (mode === 'system' || mode === 'light' || mode === 'dark') ipcRenderer.send('theme:set', mode)
  },
  pickDirectory(defaultPath) {
    return ipcRenderer.invoke('dialog:pickDirectory', typeof defaultPath === 'string' ? defaultPath : undefined)
  },
  openLocal(sessionId, path, reveal) {
    return ipcRenderer.invoke(
      'shell:openLocal',
      typeof sessionId === 'string' ? sessionId : '',
      typeof path === 'string' ? path : undefined,
      typeof reveal === 'boolean' ? reveal : undefined,
    )
  },
  browser: {
    navigate(id, url) {
      return ipcRenderer.invoke('browser:navigate', String(id), String(url))
    },
    setBounds(id, bounds) {
      ipcRenderer.send('browser:bounds', String(id), bounds)
    },
    action(id, act) {
      ipcRenderer.send('browser:action', String(id), String(act))
    },
    close(id) {
      const key = String(id)
      browserListeners.delete(key)
      ipcRenderer.send('browser:close', key)
    },
    subscribe(id, fn) {
      const key = String(id)
      browserListeners.set(key, fn)
      return () => {
        if (browserListeners.get(key) === fn) browserListeners.delete(key)
      }
    },
  },
})
