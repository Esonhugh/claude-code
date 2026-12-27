import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  type AppServerTool,
  type AppTool,
  type McpAppInstance,
  appCsp,
  appTools,
  applyMcpAppOpenRequest,
  callToolResult,
  extractMcpMessageText,
  findAppTool,
  formatMcpModelContext,
  normalizeMcpName,
  openableLink,
  resourceHtml,
  withCsp,
} from '../mcpApps'
import type { Block, Item, SessionEnv } from '../protocol'
import { isDark, useDark } from '../theme'
import type { Control } from './extShared'
import type { T } from './ui'

type ToolBlock = Extract<Block, { kind: 'tool' }>
type Rpc = { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> }

export type McpAppOpenRequest = {
  seq: number
  block?: ToolBlock
  tool?: { serverName: string; toolName: string; resourceUri: string }
  newTab?: boolean
}

const FRAME_PATH = '/mcp-app-frame'
const PROTOCOL_VERSION = '2026-01-26'

// One mcp_status per session (control function); asked again when a tool is missing, mcpServers changes, or refreshed.
const statusCache = new WeakMap<Control, { key?: string; pending: Promise<AppServerTool[]> }>()

export async function loadSessionAppTools(
  control: Control,
  refresh = false,
  cacheKey?: string,
): Promise<AppServerTool[]> {
  const cached = statusCache.get(control)
  if (!refresh && cached && (cacheKey === undefined || cached.key === cacheKey)) {
    return cached.pending
  }
  const pending = control({ subtype: 'mcp_status' }).then(appTools)
  statusCache.set(control, { key: cacheKey, pending })
  try {
    return await pending
  } catch {
    if (statusCache.get(control)?.pending === pending) statusCache.delete(control)
    return []
  }
}

async function lookupAppTool(control: Control, name: string): Promise<AppTool | undefined> {
  const cached = statusCache.get(control)
  const found = findAppTool(await (cached ? cached.pending.catch(() => []) : loadSessionAppTools(control)), name)
  if (found || !cached) return found
  return findAppTool(await loadSessionAppTools(control, true, cached.key), name)
}

function parsedArguments(input: string | undefined): Record<string, unknown> {
  if (!input) return {}
  try {
    const value = JSON.parse(input) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function toolResultPayload(
  result: string | undefined,
  mcp: ToolBlock['mcp'] | Record<string, unknown> | undefined,
  isError: boolean | undefined,
): Record<string, unknown> {
  const parsed = mcp as ToolBlock['mcp'] | undefined
  return {
    content: parsed?.content ?? [{ type: 'text', text: result ?? '' }],
    ...(parsed?.structuredContent !== undefined && { structuredContent: parsed.structuredContent }),
    ...(parsed?._meta && { _meta: parsed._meta }),
    ...(isError && { isError: true }),
  }
}

function findLiveToolBlock(items: readonly Item[], blockId: string): ToolBlock | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'assistant') continue
    for (const b of item.blocks) {
      if (b.kind === 'tool' && b.id === blockId) return b
    }
  }
  return undefined
}

type FrameData = {
  tool: Pick<AppTool, 'serverName' | 'toolName' | 'resourceUri'>
  html: string
}

/** Shared sandboxed SEP-1865 MCP App iframe host used both inline and inside the right sidebar. */
function McpAppFrame({
  tool,
  control,
  t,
  displayMode,
  blockId,
  input,
  result,
  isError,
  mcp,
  reloadSeq,
  fillHeight,
  onOpenInSidebar,
  onSendMessage,
  onUpdateModelContext,
}: {
  tool: Pick<AppTool, 'serverName' | 'toolName' | 'resourceUri'>
  control: Control
  t: T
  displayMode: 'inline' | 'fullscreen'
  blockId?: string
  input?: string
  result?: string
  isError?: boolean
  mcp?: ToolBlock['mcp'] | Record<string, unknown>
  reloadSeq?: number
  fillHeight?: boolean
  onOpenInSidebar?: () => void
  onSendMessage?: (text: string) => void
  onUpdateModelContext?: (key: string, value: string | undefined) => void
}) {
  const [app, setApp] = useState<FrameData>()
  const [height, setHeight] = useState(160)
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>()
  const frame = useRef<HTMLIFrameElement>(null)
  const latest = useRef({ blockId, input, result, isError, mcp })
  latest.current = { blockId, input, result, isError, mcp }
  const callbacksRef = useRef({ onOpenInSidebar, onSendMessage, onUpdateModelContext })
  callbacksRef.current = { onOpenInSidebar, onSendMessage, onUpdateModelContext }
  const initialized = useRef(false)
  const sentResult = useRef(false)
  const sentTheme = useRef<'light' | 'dark' | undefined>(undefined)
  const sentDisplayMode = useRef<'inline' | 'fullscreen' | undefined>(undefined)
  const sentDims = useRef<string | undefined>(undefined)
  const theme = useDark() ? 'dark' : 'light'

  useEffect(() => {
    let live = true
    initialized.current = false
    sentResult.current = false
    void (async () => {
      const response = await control({
        subtype: 'mcp_read_resource',
        serverName: tool.serverName,
        uri: tool.resourceUri,
      }).catch(() => undefined)
      const resource = response && resourceHtml(response)
      if (resource && live) setApp({ tool, html: withCsp(resource.html, appCsp(resource.meta)) })
    })()
    return () => {
      live = false
    }
  }, [control, tool.serverName, tool.toolName, tool.resourceUri, reloadSeq])

  useEffect(() => {
    if (!fillHeight || typeof ResizeObserver === 'undefined') return
    const el = frame.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect
      if (!rect || !rect.width || !rect.height) return
      setContainerSize({ width: Math.round(rect.width), height: Math.round(rect.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fillHeight, app])

  const post = useCallback(
    (message: Record<string, unknown>) =>
      frame.current?.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*'),
    [],
  )

  const sendResult = useCallback(() => {
    const current = latest.current
    if (!initialized.current || sentResult.current || current.result === undefined) return
    sentResult.current = true
    post({
      method: 'ui/notifications/tool-result',
      params: toolResultPayload(current.result, current.mcp, current.isError),
    })
  }, [post])

  useEffect(sendResult, [result, mcp, isError, sendResult])

  const sendHostContext = useCallback(() => {
    if (!initialized.current) return
    const currentTheme = isDark() ? 'dark' : 'light'
    const patch: Record<string, unknown> = {}
    if (sentTheme.current !== currentTheme) {
      sentTheme.current = currentTheme
      patch.theme = currentTheme
    }
    if (sentDisplayMode.current !== displayMode) {
      sentDisplayMode.current = displayMode
      patch.displayMode = displayMode
    }
    if (containerSize) {
      const dimKey = `${containerSize.width}x${containerSize.height}`
      if (sentDims.current !== dimKey) {
        sentDims.current = dimKey
        patch.containerDimensions = containerSize
      }
    }
    if (Object.keys(patch).length > 0) {
      post({ method: 'ui/notifications/host-context-changed', params: patch })
    }
  }, [displayMode, containerSize, post])

  useEffect(sendHostContext, [theme, displayMode, containerSize, sendHostContext])

  useEffect(() => {
    if (!app) return
    const reply = (id: Rpc['id'], res: unknown) => post({ id, result: res })
    const fail = (id: Rpc['id'], message: string) => post({ id, error: { code: -32000, message } })

    const callTool = async (id: Rpc['id'], params: Record<string, unknown>) => {
      const name = typeof params.name === 'string' ? params.name : ''
      const status = await (statusCache.get(control)?.pending ?? Promise.resolve([] as AppServerTool[])).catch(() => [])
      const target = status.find(s => s.serverName === tool.serverName && s.toolName === name)
      // An app calls only its own server's tools. One for the app alone, or read-only, runs;
      // any other is one the model could call too, so it needs the user's yes.
      if (target?.appVisible === false) return fail(id, `Tool not available to apps: ${name}`)
      const ok =
        (target && (!target.modelVisible || target.readOnly)) ||
        window.confirm(t('mcpAppCallConfirm', { server: tool.serverName, tool: name }))
      if (!ok) return fail(id, `Tool call refused: ${name}`)
      try {
        const args = typeof params.arguments === 'object' && params.arguments !== null ? params.arguments : {}
        const fullName = `mcp__${normalizeMcpName(tool.serverName)}__${normalizeMcpName(name)}`
        reply(id, callToolResult(await control({ subtype: 'mcp_call', tool: fullName, arguments: args })))
      } catch (error) {
        fail(id, error instanceof Error ? error.message : String(error))
      }
    }

    const onMessage = async (event: MessageEvent) => {
      const win = frame.current?.contentWindow
      if (!win || event.source !== win) return
      const data = event.data as Rpc & { type?: string }
      if (data?.type === 'claude-mcp-app-ready') {
        initialized.current = false
        sentResult.current = false
        sentTheme.current = undefined
        sentDisplayMode.current = undefined
        sentDims.current = undefined
        win.postMessage({ type: 'claude-mcp-app', html: app.html }, '*')
        return
      }
      if (data?.jsonrpc !== '2.0' || typeof data.method !== 'string') return
      const params = data.params ?? {}
      const cbs = callbacksRef.current
      switch (data.method) {
        case 'ui/initialize': {
          sentTheme.current = isDark() ? 'dark' : 'light'
          sentDisplayMode.current = displayMode
          sentDims.current = containerSize ? `${containerSize.width}x${containerSize.height}` : undefined
          return reply(data.id, {
            protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
            hostInfo: { name: 'claude-web', version: '1' },
            hostCapabilities: {
              openLinks: {},
              serverTools: {},
              serverResources: {},
              logging: {},
              ...(cbs.onSendMessage ? { message: {} } : {}),
              ...(cbs.onUpdateModelContext ? { updateModelContext: {} } : {}),
            },
            hostContext: {
              theme: sentTheme.current,
              displayMode,
              availableDisplayModes: cbs.onOpenInSidebar
                ? ['inline', 'fullscreen', 'pip']
                : displayMode === 'fullscreen'
                  ? ['inline', 'fullscreen']
                  : ['inline'],
              locale: navigator.language,
              ...(containerSize ? { containerDimensions: containerSize } : {}),
              toolInfo: { id: latest.current.blockId ?? 'sidebar', tool: { name: tool.toolName } },
            },
          })
        }
        case 'ui/notifications/initialized':
          initialized.current = true
          post({ method: 'ui/notifications/tool-input', params: { arguments: parsedArguments(latest.current.input) } })
          sendHostContext()
          return sendResult()
        case 'ui/notifications/size-changed':
          if (!fillHeight && typeof params.height === 'number') {
            setHeight(Math.min(Math.max(Math.ceil(params.height), 40), 2000))
          }
          return
        case 'ui/notifications/message':
          return
        case 'ui/open-link': {
          const url = openableLink(params.url)
          if (!url) return fail(data.id, 'Only http(s) links open')
          window.open(url, '_blank', 'noopener,noreferrer')
          return reply(data.id, {})
        }
        case 'ui/request-display-mode': {
          const requested = params.mode
          if (requested === 'fullscreen' || requested === 'pip') {
            if (displayMode === 'fullscreen') return reply(data.id, { mode: 'fullscreen' })
            if (cbs.onOpenInSidebar) {
              cbs.onOpenInSidebar()
              return reply(data.id, { mode: requested === 'pip' ? 'pip' : 'fullscreen' })
            }
          }
          return reply(data.id, { mode: displayMode })
        }
        case 'ui/message': {
          const text = extractMcpMessageText(params.content)
          if (!text) return fail(data.id, 'Empty message')
          if (!cbs.onSendMessage) return fail(data.id, 'Messaging unavailable')
          const previewText = text.length > 240 ? `${text.slice(0, 240)}…` : text
          const ok = window.confirm(t('mcpAppSendMessageConfirm', { server: tool.serverName, text: previewText }))
          if (!ok) return reply(data.id, { isError: true })
          cbs.onSendMessage(text)
          return reply(data.id, {})
        }
        case 'ui/update-model-context': {
          const formatted = formatMcpModelContext(tool.serverName, tool.toolName, params)
          cbs.onUpdateModelContext?.(`${tool.serverName}:${tool.toolName}`, formatted)
          return reply(data.id, {})
        }
        case 'tools/call':
          return callTool(data.id, params)
        case 'resources/read': {
          const uri = typeof params.uri === 'string' ? params.uri : ''
          if (!uri.startsWith('ui://')) return fail(data.id, 'Only ui:// resources can be read')
          try {
            return reply(data.id, await control({ subtype: 'mcp_read_resource', serverName: tool.serverName, uri }))
          } catch (error) {
            return fail(data.id, error instanceof Error ? error.message : String(error))
          }
        }
        case 'ping':
          return reply(data.id, {})
        default:
          if (data.id !== undefined) post({ id: data.id, error: { code: -32601, message: `Method not found: ${data.method}` } })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [app, control, tool.serverName, tool.toolName, displayMode, fillHeight, containerSize, post, sendHostContext, sendResult, t])

  if (!app) return null
  return (
    <iframe
      ref={frame}
      className={fillHeight ? 'mcp-app mcp-app-fill' : 'mcp-app'}
      title={t('mcpAppTitle', { server: app.tool.serverName })}
      src={`${FRAME_PATH}${reloadSeq ? `?r=${reloadSeq}` : ''}`}
      sandbox="allow-scripts allow-forms"
      style={fillHeight ? undefined : { height }}
    />
  )
}

/** A tool call's MCP App, under its tool card, when the tool names a `ui://` resource. */
export function McpApp({
  block,
  control,
  t,
  onOpenInSidebar,
  onSendMessage,
  onUpdateModelContext,
}: {
  block: ToolBlock
  control?: Control
  t: T
  onOpenInSidebar?: (block: ToolBlock) => void
  onSendMessage?: (text: string) => void
  onUpdateModelContext?: (key: string, value: string | undefined) => void
}) {
  const [tool, setTool] = useState<AppTool>()
  const latest = useRef(block)
  latest.current = block

  useEffect(() => {
    if (!control || !block.name.startsWith('mcp__')) return
    let live = true
    void (async () => {
      const found = await lookupAppTool(control, block.name)
      if (live) setTool(found)
    })()
    return () => {
      live = false
    }
  }, [control, block.name])

  if (!tool || !control) return null
  const frame = (
    <McpAppFrame
      tool={tool}
      control={control}
      t={t}
      displayMode="inline"
      blockId={block.id}
      input={block.input}
      result={block.result}
      isError={block.isError}
      mcp={block.mcp}
      onOpenInSidebar={onOpenInSidebar ? () => onOpenInSidebar(latest.current) : undefined}
      onSendMessage={onSendMessage}
      onUpdateModelContext={onUpdateModelContext}
    />
  )
  if (!onOpenInSidebar) return frame
  return (
    <div className="mcp-app-wrap">
      <div className="mcp-app-bar">
        <span className="mono mcp-app-badge">
          {tool.serverName} · {tool.toolName}
        </span>
        <button type="button" className="footbtn mcp-app-pin" onClick={() => onOpenInSidebar(latest.current)}>
          {t('mcpAppOpenInSidebar')}
        </button>
      </div>
      {frame}
    </div>
  )
}

/** Right-sidebar peer tab hosting connected MCP Apps with keep-alive multi-instance sub-tabs. */
export function McpAppsPane({
  sessionId,
  active,
  control,
  items,
  mcpServers,
  openRequest,
  onSendMessage,
  onUpdateModelContext,
  onCountChange,
  t,
}: {
  sessionId: string
  active: boolean
  control?: Control
  items: readonly Item[]
  mcpServers?: SessionEnv['mcpServers']
  openRequest?: McpAppOpenRequest
  onSendMessage?: (text: string) => void
  onUpdateModelContext?: (key: string, value: string | undefined) => void
  onCountChange?: (count: number) => void
  t: T
}) {
  const [available, setAvailable] = useState<AppTool[]>([])
  const [loaded, setLoaded] = useState<{ control: Control; key: string } | null>(null)
  const [paneState, setPaneState] = useState<{
    sessionId: string
    instances: McpAppInstance[]
    activeKey?: string
    showLauncher: boolean
  }>({ sessionId, instances: [], showLauncher: false })
  const [reloadSeqs, setReloadSeqs] = useState<Record<string, number>>({})
  const [refreshTick, setRefreshTick] = useState(0)
  const seqRef = useRef(0)
  const lastOpenRef = useRef<{ sessionId: string; seq: number }>({ sessionId, seq: 0 })

  const activeState =
    paneState.sessionId === sessionId
      ? paneState
      : { sessionId, instances: [] as McpAppInstance[], activeKey: undefined, showLauncher: false }
  const { instances, activeKey, showLauncher } = activeState

  const mcpKey = useMemo(
    () => (mcpServers ?? []).map(s => `${s.name}:${s.status}`).join(','),
    [mcpServers],
  )
  const isLoaded = !control || (loaded?.control === control && loaded.key === mcpKey)

  useEffect(() => {
    if (!control) {
      setAvailable([])
      setLoaded(null)
      return
    }
    let live = true
    void (async () => {
      const list = await loadSessionAppTools(control, refreshTick > 0, mcpKey)
      if (!live) return
      const apps = list.filter(
        (item): item is AppServerTool & { resourceUri: string } => typeof item.resourceUri === 'string',
      )
      setAvailable(apps)
      setLoaded({ control, key: mcpKey })
    })()
    return () => {
      live = false
    }
  }, [control, mcpKey, refreshTick, active])

  useEffect(() => {
    if (!isLoaded && instances.length === 0) return
    onCountChange?.(instances.length || available.length)
  }, [isLoaded, instances.length, available.length, onCountChange])

  useEffect(() => {
    if (!openRequest || !openRequest.seq) return
    if (lastOpenRef.current.sessionId === sessionId && lastOpenRef.current.seq === openRequest.seq) return
    if (!openRequest.tool && (!openRequest.block || !control)) return
    lastOpenRef.current = { sessionId, seq: openRequest.seq }
    let live = true
    void (async () => {
      const resolved =
        openRequest.tool ??
        (openRequest.block && control ? await lookupAppTool(control, openRequest.block.name) : undefined)
      if (!live || !resolved) return
      setPaneState(prev => {
        const cur = prev.sessionId === sessionId ? prev : { sessionId, instances: [], showLauncher: false }
        const next = applyMcpAppOpenRequest(
          cur.instances,
          cur.activeKey,
          openRequest,
          resolved,
          () => `mcp-app-${++seqRef.current}`,
        )
        return {
          sessionId,
          instances: next.instances,
          activeKey: next.activeKey,
          showLauncher: false,
        }
      })
    })()
    return () => {
      live = false
    }
  }, [sessionId, openRequest, control])

  const openTool = (tool: AppTool) => {
    setPaneState(prev => {
      const cur = prev.sessionId === sessionId ? prev : { sessionId, instances: [], showLauncher: false }
      const next = applyMcpAppOpenRequest(
        cur.instances,
        cur.activeKey,
        { tool: { serverName: tool.serverName, toolName: tool.toolName, resourceUri: tool.resourceUri } },
        tool,
        () => `mcp-app-${++seqRef.current}`,
      )
      return {
        sessionId,
        instances: next.instances,
        activeKey: next.activeKey,
        showLauncher: false,
      }
    })
  }

  const closeInstance = (key: string) => {
    setPaneState(prev => {
      const cur = prev.sessionId === sessionId ? prev : { sessionId, instances: [], showLauncher: false }
      const idx = cur.instances.findIndex(item => item.key === key)
      const remaining = cur.instances.filter(item => item.key !== key)
      if (remaining.length === 0) {
        return { sessionId, instances: [], activeKey: undefined, showLauncher: false }
      }
      const nextActive =
        cur.activeKey === key ? remaining[Math.min(Math.max(0, idx), remaining.length - 1)]!.key : cur.activeKey
      return { sessionId, instances: remaining, activeKey: nextActive, showLauncher: cur.showLauncher }
    })
  }

  const refreshCurrent = () => {
    if (!showLauncher && activeKey) {
      setReloadSeqs(prev => ({ ...prev, [activeKey]: (prev[activeKey] ?? 0) + 1 }))
    }
    setRefreshTick(n => n + 1)
  }

  const launcherVisible = instances.length === 0 || showLauncher

  return (
    <div className="mcp-apps-pane">
      <div className="builtin-browser-tabs mcp-app-tabs" role="tablist" aria-label={t('sideMcpApps')}>
        {instances.map(inst => {
          const isSelected = !launcherVisible && inst.key === activeKey
          const label = `${inst.serverName} · ${inst.toolName}`
          return (
            <div
              key={inst.key}
              className={`builtin-browser-tab${isSelected ? ' active' : ''}`}
              onAuxClick={e => {
                if (e.button === 1) {
                  e.preventDefault()
                  closeInstance(inst.key)
                }
              }}
            >
              <button
                type="button"
                role="tab"
                className="builtin-browser-tab-btn"
                aria-selected={isSelected}
                title={inst.resourceUri}
                onClick={() =>
                  setPaneState(prev => {
                    const cur = prev.sessionId === sessionId ? prev : { sessionId, instances: [], showLauncher: false }
                    return { ...cur, activeKey: inst.key, showLauncher: false }
                  })
                }
              >
                <span className="builtin-browser-tab-title">{label}</span>
              </button>
              <button
                type="button"
                className="builtin-browser-tab-close"
                aria-label={t('closeTab', { name: label })}
                onClick={() => closeInstance(inst.key)}
              >
                ×
              </button>
            </div>
          )
        })}
        <button
          type="button"
          className="builtin-browser-newtab"
          aria-label={t('mcpAppAddTab')}
          title={t('mcpAppAddTab')}
          onClick={() =>
            setPaneState(prev => {
              const cur = prev.sessionId === sessionId ? prev : { sessionId, instances: [], showLauncher: false }
              return { ...cur, showLauncher: true }
            })
          }
        >
          +
        </button>
        {control && (
          <button
            type="button"
            className="builtin-browser-newtab mcp-app-refresh"
            aria-label={t('mcpAppRefresh')}
            title={t('mcpAppRefresh')}
            onClick={refreshCurrent}
          >
            ↻
          </button>
        )}
      </div>

      {launcherVisible && (
        <div className="mcp-app-services">
          <div className="mcp-app-services-head">{t('mcpAppServicesHeading')}</div>
          {!control ? (
            <p className="note">{t('mcpAppReadonly')}</p>
          ) : available.length === 0 ? (
            <p className="note">{t('mcpAppEmpty')}</p>
          ) : (
            <div className="mcp-app-service-list">
              {available.map(tool => (
                <div key={`${tool.serverName}:${tool.toolName}:${tool.resourceUri}`} className="mcp-app-service-row">
                  <div className="mcp-app-service-meta">
                    <b>
                      {tool.serverName} · {tool.toolName}
                    </b>
                    <span className="mono mcp-app-service-uri">{tool.resourceUri}</span>
                  </div>
                  <button type="button" className="btn" onClick={() => openTool(tool)}>
                    {t('mcpAppLaunch')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {control &&
        instances.map(inst => {
          const liveBlock = inst.blockId ? findLiveToolBlock(items, inst.blockId) : undefined
          return (
            <div
              key={inst.key}
              className="mcp-app-instance"
              hidden={launcherVisible || activeKey !== inst.key}
            >
              <McpAppFrame
                tool={inst}
                control={control}
                t={t}
                displayMode="fullscreen"
                blockId={inst.blockId}
                input={liveBlock?.input ?? inst.blockInput}
                result={liveBlock?.result ?? inst.blockResult}
                isError={liveBlock?.isError ?? inst.blockIsError}
                mcp={liveBlock?.mcp ?? inst.blockMcp}
                reloadSeq={reloadSeqs[inst.key] ?? 0}
                fillHeight
                onSendMessage={onSendMessage}
                onUpdateModelContext={onUpdateModelContext}
              />
            </div>
          )
        })}
    </div>
  )
}
