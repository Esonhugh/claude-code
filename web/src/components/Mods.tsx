import {
  createContext,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { MessageKey } from '../i18n'
import { CodeBlock, Markdown } from '../markdown/Markdown'
import type { ModPane, ModPlacedRow, ModsState, ModToast } from '../protocol'
import type { HostRequest } from './BackgroundPanes'
import { ModClient, ModClientSite } from './ModClient'

type T = (key: MessageKey, vars?: Record<string, string>) => string

/** This page's place in the Mods remote UI protocol: one desktop client per session. */
export const MOD_SURFACE = 'desktop'
export const MOD_CLIENT = 'web'
/**
 * The viewport `ui_attach` sends. `isFullscreen` marks a client that seats panes itself (the Mods
 * tab, the canvas): without it, the first drawing's viewport makes the session stop placing panes.
 */
export const MOD_LAYOUT = { columns: 80, rows: 24, isFullscreen: false }

type Handler = { plugin: string; handle: number }
type Node =
  | string
  | {
      type: string
      props?: Record<string, unknown>
      children?: Node[]
      hover?: Record<string, unknown>
      press?: Handler
      group?: { plugin: string }
      client?: { plugin: string }
    }
/** What a drawing asks the session: a press, an input change or submit, a pick. */
type Act = (body: Record<string, unknown>) => void

const INK: Record<string, string> = {
  black: '#1f2328',
  red: '#d1242f',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#a333c8',
  cyan: '#1b7c83',
  white: '#8c959f',
  gray: '#6e7781',
  grey: '#6e7781',
}

/** Semantic spacing steps matching ModsPane.tsx spaceSteps (across ch, down em lines). */
const SPACE_STEPS: Readonly<Record<string, readonly [number, number]>> = {
  xs: [1, 0],
  sm: [1, 0],
  md: [2, 1],
  lg: [3, 1],
  xl: [4, 2],
}

const TEXT_SIZES: Readonly<Record<string, string>> = {
  caption: '11px',
  footnote: '11.5px',
  body: '12.5px',
  heading: '14px',
  title: '16px',
}

const TEXT_WEIGHTS: Readonly<Record<string, number>> = {
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
}

const SEMANTIC_INK: Readonly<Record<string, string>> = {
  diffadded: 'var(--mod-green, #1a7f37)',
  diffaddedword: 'var(--mod-green, #1a7f37)',
  diffaddeddimmed: 'var(--mod-green, #1a7f37)',
  diffremoved: 'var(--mod-red, #d1242f)',
  diffremovedword: 'var(--mod-red, #d1242f)',
  diffremoveddimmed: 'var(--mod-red, #d1242f)',
  success: 'var(--ok, #1f8a4c)',
  error: 'var(--bad, #c0392b)',
  warning: 'var(--warn, #a86a00)',
  subtle: 'var(--muted)',
  secondarytext: 'var(--muted)',
  muted: 'var(--muted)',
  text: 'var(--fg)',
  claude: 'var(--accent)',
  suggestion: 'var(--accent)',
  permission: 'var(--perm-edit, var(--accent))',
  autoaccept: 'var(--perm-auto, var(--warn))',
  planmode: 'var(--perm-plan, var(--mod-cyan, #1b7c83))',
}

/** A terminal colour name, semantic theme token, `#hex` or `rgb()`, as CSS; anything else is dropped. */
export function modColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const lower = value.toLowerCase()
  const name = lower.replace(/^ansi:/, '').replace(/bright$/, '')
  if (INK[name]) return `var(--mod-${name}, ${INK[name]})`
  if (SEMANTIC_INK[lower]) return SEMANTIC_INK[lower]
  if (/^#[0-9a-f]{3,8}$/i.test(value) || /^rgba?\([\d\s.,%]+\)$/i.test(value)) return value
  return undefined
}

/** Pane background colour on Web/Desktop: `'transparent'` stays transparent, colours resolve via `modColor`. */
export function modPaneBackground(value: unknown): string | undefined {
  if (value === 'transparent') return 'transparent'
  return modColor(value)
}

/** Cells across (`ch`), spacing step, or percentage; rows down (`em`), spacing step, or percentage. */
const across = (n: unknown) => {
  if (typeof n === 'number') return `${n}ch`
  if (typeof n === 'string') {
    if (Object.hasOwn(SPACE_STEPS, n)) return `${SPACE_STEPS[n]![0]}ch`
    if (/^\d+(\.\d+)?%$/.test(n)) return n
  }
  return undefined
}
const down = (n: unknown) => {
  if (typeof n === 'number') return `${n * 1.45}em`
  if (typeof n === 'string') {
    if (Object.hasOwn(SPACE_STEPS, n)) return `${SPACE_STEPS[n]![1] * 1.45}em`
    if (/^\d+(\.\d+)?%$/.test(n)) return n
  }
  return undefined
}
const keyword = (v: unknown, allowed: string[]) => (typeof v === 'string' && allowed.includes(v) ? v : undefined)

/** A Box's or Text's props as CSS, the way Ink lays them out. */
export function modStyle(type: string, p: Record<string, unknown> = {}): CSSProperties {
  const style: CSSProperties = {}
  const box = type === 'Box' || type === 'div'
  if (box) {
    const column = p.flexDirection === 'column' || p.flexDirection === 'column-reverse'
    Object.assign(style, {
      display: p.display === 'none' ? 'none' : 'flex',
      flexDirection: keyword(p.flexDirection, ['row', 'column', 'row-reverse', 'column-reverse']) ?? 'row',
      flexWrap: keyword(p.flexWrap, ['wrap', 'nowrap', 'wrap-reverse']),
      alignItems: keyword(p.alignItems, ['flex-start', 'center', 'flex-end', 'stretch', 'baseline']),
      alignSelf: keyword(p.alignSelf, ['flex-start', 'center', 'flex-end', 'stretch', 'auto']),
      justifyContent: keyword(p.justifyContent, ['flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly']),
      flexGrow: typeof p.flexGrow === 'number' ? p.flexGrow : undefined,
      flexShrink: typeof p.flexShrink === 'number' ? p.flexShrink : undefined,
      width: across(p.width),
      minWidth: across(p.minWidth) ?? 0,
      maxWidth: '100%',
      height: down(p.height),
      minHeight: down(p.minHeight),
      columnGap: across(p.columnGap ?? p.gap),
      rowGap: down(p.rowGap ?? p.gap),
      overflow: p.overflow === 'hidden' ? 'hidden' : undefined,
    })
    if (column && p.gap !== undefined && p.rowGap === undefined) style.rowGap = down(p.gap)
    for (const [side, css] of [['Top', 'Top'], ['Bottom', 'Bottom'], ['Left', 'Left'], ['Right', 'Right']] as const) {
      const vertical = side === 'Top' || side === 'Bottom'
      const pad = p[`padding${side}`] ?? (vertical ? p.paddingY : p.paddingX) ?? p.padding
      const mar = p[`margin${side}`] ?? (vertical ? p.marginY : p.marginX) ?? p.margin
      if (pad !== undefined) style[`padding${css}`] = vertical ? down(pad) : across(pad)
      if (mar !== undefined) style[`margin${css}`] = vertical ? down(mar) : across(mar)
    }
    if (typeof p.borderStyle === 'string') {
      style.border = `1px ${p.borderStyle === 'double' ? 'double' : 'solid'} ${modColor(p.borderColor) ?? 'var(--line)'}`
      style.borderRadius = p.borderStyle === 'round' ? 8 : 2
      style.padding ??= '0.2em 0.6ch'
    }
  }
  const bg = modColor(p.backgroundColor)
  if (bg) style.background = bg
  const fg = modColor(p.color)
  if (fg) style.color = fg
  if (typeof p.weight === 'string' && Object.hasOwn(TEXT_WEIGHTS, p.weight)) style.fontWeight = TEXT_WEIGHTS[p.weight]
  else if (p.bold) style.fontWeight = 600
  if (typeof p.size === 'string' && Object.hasOwn(TEXT_SIZES, p.size)) style.fontSize = TEXT_SIZES[p.size]
  if (p.mono) style.fontFamily = 'var(--f-mono)'
  if (p.tabular) style.fontVariantNumeric = 'tabular-nums'
  if (p.dir === 'ltr' || p.dir === 'rtl') style.direction = p.dir
  if (p.italic) style.fontStyle = 'italic'
  const lines = [p.underline && 'underline', p.strikethrough && 'line-through'].filter(Boolean)
  if (lines.length) style.textDecoration = lines.join(' ')
  if (p.dimColor) style.opacity = 0.6
  if (p.inverse) Object.assign(style, { background: fg ?? 'var(--fg)', color: bg ?? 'var(--on-accent, #ffffff)' })
  if (type === 'Text' && typeof p.wrap === 'string') {
    if (p.wrap === 'truncate' || p.wrap === 'truncate-end' || p.wrap === 'end' || p.wrap === 'truncate-middle' || p.wrap === 'middle') {
      Object.assign(style, { display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre', minWidth: 0 })
    } else if (p.wrap === 'truncate-start') {
      Object.assign(style, { display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre', minWidth: 0, direction: 'rtl', textAlign: 'left' })
    }
  }
  return style
}

export function safeModLink(href: unknown): href is string {
  if (typeof href !== 'string') return false
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol)
  } catch {
    return false
  }
}

export function isSelfFramedModTree(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false
  const el = node as { type?: unknown; props?: Record<string, unknown> }
  return (el.type === 'Box' || el.type === 'div') && typeof el.props?.borderStyle === 'string'
}

type HoverCtx = {
  counts: Record<string, number>
  bump: (key: string, by: 1 | -1) => void
}
const ModHoverContext = createContext<HoverCtx | undefined>(undefined)
const LocalHoverContext = createContext(false)

function useHoverState(node: Extract<Node, object>) {
  const hover = node.hover
  const scoped = hover && typeof hover.scope === 'string' ? hover.scope : undefined
  const scopeOwner = node.group?.plugin ?? node.press?.plugin ?? ''
  const scopeKey = scoped ? `${scopeOwner}\0${scoped}` : undefined
  const ctx = useContext(ModHoverContext)
  const local = useContext(LocalHoverContext)
  const [selfHovered, setSelfHovered] = useState(false)
  const enteredScope = useRef<string | undefined>(undefined)
  useEffect(() => () => {
    if (enteredScope.current && ctx) ctx.bump(enteredScope.current, -1)
  }, [ctx])
  const handlers = hover
    ? {
        onMouseEnter: () => {
          setSelfHovered(true)
          if (scopeKey && ctx && enteredScope.current !== scopeKey) {
            if (enteredScope.current) ctx.bump(enteredScope.current, -1)
            enteredScope.current = scopeKey
            ctx.bump(scopeKey, 1)
          }
        },
        onMouseLeave: () => {
          setSelfHovered(false)
          if (enteredScope.current && ctx) {
            ctx.bump(enteredScope.current, -1)
            enteredScope.current = undefined
          }
        },
      }
    : {}
  const active = scopeKey ? ((ctx?.counts[scopeKey] ?? 0) > 0) : selfHovered || local
  return { active, selfHovered, handlers }
}

function ModHoverBox({ node, p, children }: { node: Extract<Node, object>; p: Record<string, unknown>; children: ReactNode }) {
  const { active, selfHovered, handlers } = useHoverState(node)
  const parentLocal = useContext(LocalHoverContext)
  const hasBoxKey = typeof p.key === 'string' && p.key.length > 0
  const localValue = hasBoxKey ? selfHovered : parentLocal
  const baseStyle = modStyle(node.type, p)
  const isRow = baseStyle.flexDirection === 'row' || baseStyle.flexDirection === 'row-reverse'
  const hasButtons = Array.isArray(node.children) && node.children.some(c => typeof c === 'object' && c !== null && c.type === 'Button')
  if (isRow && p.flexWrap === undefined && hasButtons) {
    baseStyle.flexWrap = 'wrap'
    baseStyle.rowGap ??= '4px'
  }
  const style = node.hover && active ? { ...baseStyle, ...modStyle(node.type, node.hover) } : baseStyle
  const box = (
    <div className="mod-box" style={style} {...handlers}>
      {children}
    </div>
  )
  return hasBoxKey ? <LocalHoverContext.Provider value={localValue}>{box}</LocalHoverContext.Provider> : box
}

function ModHoverText({ node, p, children }: { node: Extract<Node, object>; p: Record<string, unknown>; children: ReactNode }) {
  const { active, handlers } = useHoverState(node)
  const base = modStyle('Text', p)
  const isShortBadge =
    typeof p.wrap !== 'string' &&
    Array.isArray(node.children) &&
    node.children.length === 1 &&
    typeof node.children[0] === 'string' &&
    node.children[0].trim().length > 0 &&
    node.children[0].trim().length <= 16 &&
    !/\s/.test(node.children[0].trim())
  if (isShortBadge) base.flexShrink = 0
  const style = node.hover && active ? { ...base, ...modStyle('Text', node.hover) } : base
  return (
    <span className="mod-text" style={style} {...handlers}>
      {children}
    </span>
  )
}

function ModHoverButton({
  node,
  p,
  act,
  children,
}: {
  node: Extract<Node, object>
  p: Record<string, unknown>
  act: Act
  children: ReactNode
}) {
  const { active, handlers } = useHoverState(node)
  const hoverStyle = node.hover && active ? modStyle('Text', node.hover) : undefined
  const style =
    p.dimColor || hoverStyle
      ? { ...(p.dimColor ? { opacity: 0.6 } : undefined), ...hoverStyle }
      : undefined
  const plain = p.plain === true
  const dismiss = p.role === 'dismiss'
  const cls = [
    'btn mod-btn',
    plain && 'plain',
    !plain && p.variant === 'primary' && 'primary',
    dismiss && 'mod-btn-dismiss',
  ]
    .filter(Boolean)
    .join(' ')
  const hotkey = typeof p.hotkey === 'string' && p.hotkey ? p.hotkey : undefined
  const labelNode = children || String(p.label ?? '')
  return (
    <button
      type="button"
      className={cls}
      style={style}
      title={hotkey}
      data-mod-hotkey={hotkey}
      data-mod-autofocus={p.autoFocus === true ? 'true' : undefined}
      onClick={() => act({ subtype: 'ui_press', key: p.key, ...node.press })}
      {...handlers}
    >
      {plain && hotkey && <span className="mod-hotkey">{hotkey}: </span>}
      {labelNode}
      {!plain && hotkey && <kbd className="mod-kbd">{hotkey}</kbd>}
    </button>
  )
}

function ModInput({ node, act }: { node: Extract<Node, object>; act: Act }) {
  const p = node.props ?? {}
  const [value, setValue] = useState(typeof p.value === 'string' ? p.value : '')
  // A redraw that carries a new value (the Mod set it) replaces what was typed.
  useEffect(() => setValue(typeof p.value === 'string' ? p.value : ''), [p.value])
  const send = (kind: 'change' | 'submit', v: string) => act({ subtype: 'ui_input', kind, value: v, key: p.key, ...node.press })
  const rows = typeof p.rows === 'number' && Number.isInteger(p.rows) && p.rows > 1 ? p.rows : undefined
  return (
    <form
      className="mod-input"
      onSubmit={e => {
        e.preventDefault()
        send('submit', value)
      }}
    >
      {typeof p.label === 'string' && <span className="mod-label">{p.label}</span>}
      {rows ? (
        <textarea
          rows={rows}
          value={value}
          placeholder={typeof p.placeholder === 'string' ? p.placeholder : undefined}
          autoFocus={p.autoFocus === true}
          onChange={e => {
            setValue(e.target.value)
            send('change', e.target.value)
          }}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault()
              send('submit', value)
            }
          }}
        />
      ) : (
        <input
          value={value}
          placeholder={typeof p.placeholder === 'string' ? p.placeholder : undefined}
          autoFocus={p.autoFocus === true}
          onChange={e => {
            setValue(e.target.value)
            send('change', e.target.value)
          }}
        />
      )}
      {typeof p.submitLabel === 'string' && (
        <button type="submit" className="btn">
          {p.submitLabel}
        </button>
      )}
    </form>
  )
}

function ModSelect({ node, act }: { node: Extract<Node, object>; act: Act }) {
  const p = node.props ?? {}
  const options = (Array.isArray(p.options) ? p.options : []).filter(
    (o): o is { value: string; label?: string } => !!o && typeof (o as { value?: unknown }).value === 'string',
  )
  const [value, setValue] = useState(typeof p.value === 'string' ? p.value : options[0]?.value)
  useEffect(() => {
    if (typeof p.value === 'string') setValue(p.value)
  }, [p.value])
  return (
    <div className="mod-select" role="listbox" aria-label={typeof p.label === 'string' ? p.label : undefined}>
      {typeof p.label === 'string' && <span className="mod-label">{p.label}</span>}
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          role="option"
          aria-selected={o.value === value}
          className={o.value === value ? 'btn on' : 'btn'}
          onClick={() => {
            setValue(o.value)
            act({ subtype: 'ui_select', value: o.value, key: p.key, ...node.press })
          }}
        >
          {o.label ?? o.value}
        </button>
      ))}
    </div>
  )
}

function ModCode({ p }: { p: Record<string, unknown> }) {
  const source = String(p.source ?? '')
  const path = typeof p.path === 'string' ? p.path : undefined
  const startLine = typeof p.startLine === 'number' ? p.startLine : undefined
  const head = path ? `${path}${startLine !== undefined ? `:${startLine}` : ''}` : startLine !== undefined ? `line ${startLine}` : undefined
  if (p.format === 'diff') {
    return (
      <div className="code mod-code">
        {head && (
          <div className="mod-code-head" title={head}>
            {head}
          </div>
        )}
        <pre>
          {source.split('\n').map((line, idx) => {
            const cls = line.startsWith('+') && !line.startsWith('+++')
              ? 'mod-diff-add'
              : line.startsWith('-') && !line.startsWith('---')
                ? 'mod-diff-del'
                : line.startsWith('@@')
                  ? 'mod-diff-hunk'
                  : undefined
            return (
              <div key={idx} className={cls}>
                {line || ' '}
              </div>
            )
          })}
        </pre>
      </div>
    )
  }
  return (
    <div className="mod-code">
      {head && (
        <div className="mod-code-head" title={head}>
          {head}
        </div>
      )}
      <CodeBlock code={source} lang={typeof p.language === 'string' ? p.language : null} streaming={false} />
    </div>
  )
}

/** One element of a Mod's drawing, as the wire tree describes it. */
export function ModNode({ node, act, t, slot }: { node: Node; act: Act; t: T; slot?: ReactNode }): ReactNode {
  if (typeof node === 'string') return node
  if (!node || typeof node !== 'object') return null
  const p = node.props ?? {}
  const kids = (node.children ?? []).map((c, i) => <ModNode key={i} node={c} act={act} t={t} slot={slot} />)
  switch (node.type) {
    case 'Box':
    case 'div':
      return <ModHoverBox node={node} p={p}>{kids}</ModHoverBox>
    case 'Text':
    case 'span':
      return <ModHoverText node={node} p={p}>{kids}</ModHoverText>
    case 'b':
      return <b>{kids}</b>
    case 'Button':
      return (
        <ModHoverButton node={node} p={p} act={act}>
          {kids.length ? kids : null}
        </ModHoverButton>
      )
    case 'Input':
      return <ModInput node={node} act={act} />
    case 'Select':
      return <ModSelect node={node} act={act} />
    case 'Link':
      return safeModLink(p.href) ? (
        <a href={p.href} target="_blank" rel="noopener noreferrer">
          {kids.length ? kids : String(p.label ?? p.href)}
        </a>
      ) : (
        <span>{kids.length ? kids : String(p.label ?? '')}</span>
      )
    case 'Code':
      return <ModCode p={p} />
    case 'Markdown': {
      const pressable = Array.isArray(p.pressableLinks) ? p.pressableLinks : []
      return (
        <div
          className="mod-md"
          style={p.dimColor ? { opacity: 0.6 } : undefined}
          onClickCapture={e => {
            const href = (e.target as Element).closest('a')?.getAttribute('href')
            if (!href || !node.press || !pressable.includes(href)) return
            e.preventDefault()
            act({ subtype: 'ui_press', href, key: p.key, ...node.press })
          }}
        >
          <Markdown text={String(p.text ?? '')} />
        </div>
      )
    }
    case 'Svg':
      return typeof p.source === 'string' ? (
        <img
          className="mod-svg"
          // An <img> runs no script the SVG carries.
          src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.source)}`}
          alt={String(p.alt ?? '')}
          width={typeof p.width === 'number' ? p.width : undefined}
          height={typeof p.height === 'number' ? p.height : undefined}
        />
      ) : null
    case 'Client':
      return <ModClient node={node} t={t} />
    case 'engine':
      // Where the page's own drawing of the row goes (`await next(e)` in the hook).
      return slot ?? null
    default:
      return null
  }
}

type Grid = { columns: number; rows: number }

/** The cells a box holds, measured in the page's monospace font, as a terminal would count them. */
export function useGrid(box: RefObject<HTMLElement | null>, rows?: number): Grid | undefined {
  const [grid, setGrid] = useState<Grid>()
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    let timer = 0
    const measure = () => {
      const r = el.getBoundingClientRect()
      // A hidden tab measures 0 wide: keep the last grid rather than shrink its Client.
      if (!r.width && !r.height) return
      // Measured with the box, since a box mounted hidden has no font metrics yet.
      const probe = document.createElement('span')
      probe.className = 'mod-cell-probe'
      probe.textContent = '0'.repeat(10)
      el.appendChild(probe)
      const cell = probe.getBoundingClientRect()
      probe.remove()
      const cw = cell.width / 10 || 8
      const ch = cell.height || 18
      const next = {
        columns: Math.max(10, Math.floor(r.width / cw)),
        rows: rows ?? Math.max(4, Math.floor((r.height || window.innerHeight * 0.6) / ch)),
      }
      setGrid(g => (g && g.columns === next.columns && g.rows === next.rows ? g : next))
    }
    measure()
    const sized = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = window.setTimeout(measure, 120)
    })
    sized.observe(el)
    return () => {
      clearTimeout(timer)
      sized.disconnect()
    }
  }, [box, rows])
  return grid
}

function useModHoverState() {
  const [counts, setCounts] = useState<Record<string, number>>({})
  const bumpRef = useRef((id: string, delta: number) => {
    setCounts(prev => {
      const next = (prev[id] ?? 0) + delta
      if (next <= 0) {
        if (!(id in prev)) return prev
        const { [id]: _, ...rest } = prev
        return rest
      }
      return { ...prev, [id]: next }
    })
  })
  return { counts, bump: bumpRef.current }
}

function collectModHotkeys(node: Node | null | undefined, out: { key: string; raw: string }[] = []): { key: string; raw: string }[] {
  if (!node || typeof node !== 'object') return out
  const raw = typeof node.props?.hotkey === 'string' ? node.props.hotkey.trim() : ''
  if (node.type === 'Button' && raw) {
    const low = raw.toLowerCase()
    const normalized = low === 'esc' ? 'escape' : low === 'return' ? 'enter' : low === 'space' ? ' ' : low
    out.push({ key: normalized, raw })
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectModHotkeys(child, out)
  }
  return out
}

function isEditableEventTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

export function modRenderProps(
  component: 'Pane' | 'AbovePrompt' | 'Placed',
  grid: Grid,
  extra?: { title?: string; isWorking?: boolean; isCollapsed?: boolean },
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    bodyColumns: grid.columns,
    maxRows: grid.rows,
  }
  if (extra?.isWorking !== undefined) props.isWorking = extra.isWorking
  if (extra?.isCollapsed !== undefined) props.isCollapsed = extra.isCollapsed
  if (extra?.title !== undefined) props.title = extra.title
  if (component === 'AbovePrompt') {
    props.hasSurvey = false
  } else if (component === 'Pane') {
    props.isFocused = true
    props.placement = 'dock'
    props.scroll = { offset: 0, bodyRows: grid.rows }
    props.view = {}
  } else if (component === 'Placed') {
    props.placement = 'inline'
    props.view = {}
  }
  return props
}

/**
 * A Mod's drawing of one render site (`Pane`, `AbovePrompt`, `Placed`), asked of the session
 * and drawn again whenever the session says it changed or the space it has does.
 */
export function ModView({
  request,
  component,
  instanceId,
  mods,
  t,
  rows,
  className,
  hidden,
  title,
  isWorking,
  isCollapsed,
  onEmpty,
  onTree,
}: {
  request: HostRequest
  component: 'Pane' | 'AbovePrompt' | 'Placed'
  instanceId: string
  mods: ModsState
  t: T
  rows?: number
  className?: string
  hidden?: boolean
  title?: string
  isWorking?: boolean
  isCollapsed?: boolean
  /** Told whether the site drew anything, so its frame can hide. */
  onEmpty?: (empty: boolean) => void
  /** Told the latest non-empty rendered tree (or null when empty/error). */
  onTree?: (tree: Node | null) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const grid = useGrid(box, rows)
  const [tree, setTree] = useState<Node | null>()
  const [error, setError] = useState<string>()
  const [hashes, setHashes] = useState<Record<string, string>>()
  const hover = useModHoverState()
  const onEmptyRef = useRef(onEmpty)
  onEmptyRef.current = onEmpty
  const onTreeRef = useRef(onTree)
  onTreeRef.current = onTree
  const seq = (mods.seq[`${component}:${instanceId}`] ?? 0) + (mods.seq['*'] ?? 0)
  const latest = useRef(0)
  useEffect(() => {
    if (!grid) return
    const mine = ++latest.current
    const props = modRenderProps(component, grid, { title, isWorking, isCollapsed })
    request({
      subtype: 'ui_render',
      surface: MOD_SURFACE,
      client_id: MOD_CLIENT,
      component,
      instance_id: instanceId,
      props,
      viewport: grid,
    }).then(
      res => {
        if (mine !== latest.current) return
        setError(undefined)
        const next = (res.tree ?? null) as Node | null
        const modules = res.client_modules as Record<string, string> | undefined
        setHashes(h => (JSON.stringify(h) === JSON.stringify(modules) ? h : modules))
        setTree(next)
        const empty = !next || (typeof next === 'object' && next.type === 'engine')
        onTreeRef.current?.(empty ? null : next)
        onEmptyRef.current?.(empty)
      },
      (err: unknown) => {
        if (mine !== latest.current) return
        setError(err instanceof Error ? err.message : String(err))
        onTreeRef.current?.(null)
        onEmptyRef.current?.(true)
      },
    )
  }, [request, component, instanceId, seq, grid, title, isWorking, isCollapsed])

  useEffect(() => {
    if (component !== 'Pane' || !tree || !box.current) return
    if (box.current.closest('[hidden]')) return
    if (isEditableEventTarget(document.activeElement)) return
    const target = box.current.querySelector<HTMLElement>('[data-mod-autofocus="true"]')
    if (target && document.activeElement !== target) {
      target.focus({ preventScroll: true })
    }
  }, [component, tree])

  const act: Act = body => {
    void request({ surface: MOD_SURFACE, client_id: MOD_CLIENT, component, instance_id: instanceId, ...body }).catch(
      (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
    )
  }

  const hotkeys = collectModHotkeys(tree)
  const onKeyDown = (e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: EventTarget | null; preventDefault: () => void }) => {
    if (hotkeys.length === 0) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (isEditableEventTarget(e.target)) return
    const pressed = e.key.toLowerCase()
    const match = hotkeys.find(h => h.key === pressed)
    if (!match || !box.current) return
    const btn = Array.from(box.current.querySelectorAll<HTMLButtonElement>('button[data-mod-hotkey]')).find(
      b => (b.dataset.modHotkey ?? '').trim().toLowerCase() === match.raw.toLowerCase(),
    )
    if (btn && !btn.disabled) {
      e.preventDefault()
      btn.click()
    }
  }

  return (
    <div ref={box} tabIndex={-1} hidden={hidden} onKeyDown={onKeyDown} className={`mod-view ${className ?? ''}`}>
      {error && component === 'Pane' && <div className="mod-note">{error}</div>}
      {tree && (
        <ModHoverContext.Provider value={hover}>
          <ModClientSite.Provider value={{ request, component, instanceId, hashes }}>
            <ModNode node={tree} act={act} t={t} />
          </ModClientSite.Provider>
        </ModHoverContext.Provider>
      )}
      {tree === undefined && !error && component === 'Pane' && <div className="mod-note">{t('loading')}</div>}
    </div>
  )
}

/**
 * Collapsible `AbovePrompt` container with `[-]`/`[+]` toggle and `Ctrl+X` -> `Ctrl+A` shortcut.
 * Keeps `ModView` mounted (with `hidden` when collapsed) so Mod client state stays alive.
 */
export function ModAbovePromptBand({
  request,
  mods,
  t,
  rows = 6,
  isWorking,
}: {
  request: HostRequest
  mods: ModsState
  t: T
  rows?: number
  isWorking?: boolean
}) {
  const [empty, setEmpty] = useState(true)
  const [collapsed, setCollapsed] = useState(false)
  const emptyRef = useRef(true)
  emptyRef.current = empty

  useEffect(() => {
    let chordUntil = 0
    const onWindowKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'x') {
        chordUntil = Date.now() + 800
        return
      }
      if (key === 'a' && Date.now() <= chordUntil) {
        chordUntil = 0
        if (!emptyRef.current) {
          e.preventDefault()
          setCollapsed(c => !c)
        }
      }
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [])

  return (
    <div className={`mod-band-wrap${collapsed && !empty ? ' mod-band-collapsed' : ''}`}>
      {!empty && (
        <button
          type="button"
          className="mod-band-toggle"
          aria-expanded={!collapsed}
          title={collapsed ? '+' : '-'}
          onClick={() => setCollapsed(c => !c)}
        >
          {collapsed ? '[+]' : '[-]'}
        </button>
      )}
      <ModView
        request={request}
        component="AbovePrompt"
        instanceId="main"
        mods={mods}
        t={t}
        rows={rows}
        isWorking={isWorking}
        isCollapsed={collapsed}
        hidden={collapsed}
        className="mod-band"
        onEmpty={setEmpty}
      />
    </div>
  )
}

const noopHostRequest: HostRequest = async () => ({})

/** The side panel's peer Mods tab: status entries plus every pane a Mod opened as internal sub-tabs. */
export function ModsTab({
  mods,
  t,
  request = noopHostRequest,
  canvasMod,
  onModCanvas,
}: {
  mods: ModsState
  t: T
  request?: HostRequest
  canvasMod?: string
  onModCanvas?: (pane: ModPane) => void
}) {
  const status = Object.entries(mods.status)
  const focusTarget = mods.focusRequestedId ?? mods.shownId
  const [activePaneId, setActivePaneId] = useState<string | undefined>(focusTarget)
  const lastTargetRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    const prev = lastTargetRef.current
    if (prev && !mods.panes.some(p => p.id === prev)) {
      lastTargetRef.current = undefined
    }
    if (!focusTarget || !mods.panes.some(p => p.id === focusTarget)) return
    if (lastTargetRef.current === focusTarget) return
    lastTargetRef.current = focusTarget
    setActivePaneId(focusTarget)
  }, [focusTarget, mods.panes])

  const resolvedActiveId =
    activePaneId && mods.panes.some(p => p.id === activePaneId)
      ? activePaneId
      : focusTarget && mods.panes.some(p => p.id === focusTarget)
        ? focusTarget
        : mods.panes[0]?.id

  return (
    <div className="mods-tab mods-pane-host">
      {status.length > 0 && (
        <section className="mod-status">
          {status.map(([plugin, text]) => (
            <div key={plugin}>
              <span className="mono mod-plugin">{plugin}</span> {text}
            </div>
          ))}
        </section>
      )}
      {mods.panes.length > 0 ? (
        <>
          <div className="builtin-browser-tabs mods-pane-tabs" role="tablist" aria-label={t('sideMods')}>
            {mods.panes.map(pane => {
              const isSelected = resolvedActiveId === pane.id
              return (
                <div
                  key={pane.id}
                  className={`builtin-browser-tab${isSelected ? ' active' : ''}`}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault()
                      if (lastTargetRef.current === pane.id) lastTargetRef.current = undefined
                      void request({ subtype: 'ui_close', id: pane.id, client_id: MOD_CLIENT }).catch(() => {})
                    }
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    className="builtin-browser-tab-btn"
                    aria-selected={isSelected}
                    onClick={() => setActivePaneId(pane.id)}
                  >
                    <span className="builtin-browser-tab-title">{pane.title}</span>
                  </button>
                  <button
                    type="button"
                    className="builtin-browser-tab-close"
                    aria-label={t('closeTab', { name: pane.title })}
                    onClick={() => {
                      if (lastTargetRef.current === pane.id) lastTargetRef.current = undefined
                      void request({ subtype: 'ui_close', id: pane.id, client_id: MOD_CLIENT }).catch(() => {})
                    }}
                  >
                    ×
                  </button>
                </div>
              )
            })}
          </div>
          {/* Mounted while hidden so a Mod client keeps its state across sub-tab switches. */}
          {mods.panes.map(pane => (
            <div key={pane.id} className="mods-pane-slot" hidden={resolvedActiveId !== pane.id}>
              <ModPaneTab
                pane={pane}
                mods={mods}
                request={request}
                t={t}
                onCanvas={onModCanvas && canvasMod !== pane.id ? () => onModCanvas(pane) : undefined}
              />
            </div>
          ))}
        </>
      ) : status.length === 0 ? (
        <p className="note">{t('modsNone')}</p>
      ) : null}
    </div>
  )
}

/** One Mod pane as its own details tab; `onCanvas` is absent while the canvas shows it. */
export function ModPaneTab({
  pane,
  mods,
  request,
  t,
  onCanvas,
}: {
  pane: ModPane
  mods: ModsState
  request: HostRequest
  t: T
  onCanvas?: () => void
}) {
  const [selfFramed, setSelfFramed] = useState(false)
  const hideTitle = selfFramed && Boolean(onCanvas)
  const paneBg = modPaneBackground(pane.backgroundColor)
  return (
    <section
      className={`mods-tab mod-pane${selfFramed ? ' self-framed' : ''}`}
      style={paneBg ? { background: paneBg } : undefined}
    >
      <header>
        {!hideTitle && <b>{pane.title}</b>}
        <span className="mono mod-plugin">{pane.plugin}</span>
        <button type="button" className="btn" onClick={onCanvas} disabled={!onCanvas}>
          {t('modOpenCanvas')}
        </button>
      </header>
      {onCanvas ? (
        <ModView
          request={request}
          component="Pane"
          instanceId={pane.id}
          mods={mods}
          t={t}
          rows={pane.rows ?? 16}
          title={pane.title}
          onTree={tree => setSelfFramed(isSelfFramedModTree(tree))}
        />
      ) : (
        <p className="note">{t('modOnCanvas')}</p>
      )}
    </section>
  )
}

export type ModThemeBackdropState = {
  active: boolean
  vars: Record<string, string>
  overrideColorScheme?: 'dark' | 'light'
  hearsPointer?: boolean
  plugin?: string
}

type ThemeGlassSpec = {
  blur?: number
  tint?: string
  opacity?: number
}

type ThemeSpec = {
  overrideColorScheme?: 'dark' | 'light'
  plugin?: string
  backdrop?: {
    scene?: string
    id?: string
    color?: string
    gradient?: string
    glass?: ThemeGlassSpec | false
    hearsPointer?: boolean
  }
}

function parseRgbColor(color: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!color || typeof color !== 'string') return fallback
  const s = color.trim()
  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16)
      const g = parseInt(hex[1]! + hex[1]!, 16)
      const b = parseInt(hex[2]! + hex[2]!, 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b]
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b]
    }
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s)
  if (m) {
    return [Number(m[1]), Number(m[2]), Number(m[3])]
  }
  return fallback
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

export function extractCombinedThemeSpec(
  tRes: Record<string, unknown> | undefined,
  bRes: Record<string, unknown> | undefined,
): { spec?: ThemeSpec; plugin?: string } {
  const tp = asRecord(tRes?.props)
  const bp = asRecord(bRes?.props)
  const direct = asRecord(tRes?.theme)
  const tb = asRecord(tp?.backdrop) ?? asRecord(direct?.backdrop)
  const plugin =
    (typeof bp?.plugin === 'string' && bp.plugin) ||
    (typeof tp?.plugin === 'string' && tp.plugin) ||
    (typeof bRes?.plugin === 'string' && bRes.plugin) ||
    (typeof tRes?.plugin === 'string' && tRes.plugin) ||
    (typeof direct?.plugin === 'string' && direct.plugin) ||
    undefined
  const rawScheme = bp?.overrideColorScheme ?? tp?.overrideColorScheme ?? direct?.overrideColorScheme
  const overrideColorScheme = rawScheme === 'dark' || rawScheme === 'light' ? rawScheme : undefined
  const scene =
    (typeof bp?.scene === 'string' && bp.scene) ||
    (typeof tb?.scene === 'string' && tb.scene) ||
    undefined
  const id =
    (typeof bp?.id === 'string' && bp.id) ||
    (typeof tb?.id === 'string' && tb.id) ||
    undefined
  const color = typeof tb?.color === 'string' ? tb.color : undefined
  const gradient = typeof tb?.gradient === 'string' ? tb.gradient : undefined
  const rawGlass =
    bp?.glass === false || tb?.glass === false
      ? false
      : (asRecord(bp?.glass) ?? asRecord(tb?.glass))
  const glass: ThemeGlassSpec | false | undefined =
    rawGlass === false
      ? false
      : rawGlass
        ? {
            ...(typeof rawGlass.blur === 'number' ? { blur: rawGlass.blur } : {}),
            ...(typeof rawGlass.tint === 'string' ? { tint: rawGlass.tint } : {}),
            ...(typeof rawGlass.opacity === 'number' ? { opacity: rawGlass.opacity } : {}),
          }
        : undefined
  const hearsPointer = bp?.isPointerHeard === true || tb?.hearsPointer === true
  const hasBackdrop = Boolean(scene || id || color || gradient || tb || rawGlass !== undefined)
  if (!hasBackdrop && !overrideColorScheme && !plugin) return {}
  return {
    plugin,
    spec: {
      ...(overrideColorScheme ? { overrideColorScheme } : {}),
      ...(plugin ? { plugin } : {}),
      ...(hasBackdrop
        ? {
            backdrop: {
              ...(scene ? { scene } : {}),
              ...(id ? { id } : {}),
              ...(color ? { color } : {}),
              ...(gradient ? { gradient } : {}),
              ...(glass !== undefined ? { glass } : {}),
              ...(hearsPointer ? { hearsPointer: true } : {}),
            },
          }
        : {}),
    },
  }
}

function defaultBackdropGrid(): { columns: number; rows: number } {
  if (typeof window === 'undefined') return { columns: 120, rows: 40 }
  return {
    columns: Math.max(80, Math.floor(window.innerWidth / 8)),
    rows: Math.max(24, Math.floor(window.innerHeight / 16)),
  }
}

/** Renders the active Mod `Theme` (`instance_id: 'theme'` + `'backdrop'`) and reports glass vars to App. */
export function ModThemeLayer({
  request,
  mods,
  t,
  onBackdropChange,
}: {
  request: HostRequest
  mods: ModsState
  t: T
  onBackdropChange?: (state: ModThemeBackdropState | null) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const measured = useGrid(box)
  const [viewport, setViewport] = useState(defaultBackdropGrid)
  const [themeSpec, setThemeSpec] = useState<{ spec?: ThemeSpec; plugin?: string }>({})
  const [backdropRes, setBackdropRes] = useState<{ tree: Node | null; hashes?: Record<string, string>; plugin?: string }>({
    tree: null,
  })
  const onBackdropChangeRef = useRef(onBackdropChange)
  onBackdropChangeRef.current = onBackdropChange

  useEffect(() => {
    const onResize = () => setViewport(defaultBackdropGrid())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const seq = (mods.seq['Theme:theme'] ?? 0) + (mods.seq['Theme:backdrop'] ?? 0) + (mods.seq['*'] ?? 0)
  const latest = useRef(0)

  useEffect(() => {
    const mine = ++latest.current
    const g = measured ?? viewport
    Promise.all([
      request({
        subtype: 'ui_render',
        surface: MOD_SURFACE,
        client_id: MOD_CLIENT,
        component: 'Theme',
        instance_id: 'theme',
        props: {},
        viewport: g,
      }).catch(() => undefined),
      request({
        subtype: 'ui_render',
        surface: MOD_SURFACE,
        client_id: MOD_CLIENT,
        component: 'Theme',
        instance_id: 'backdrop',
        props: { bodyColumns: g.columns, maxRows: g.rows },
        viewport: g,
      }).catch(() => undefined),
    ]).then(([tRes, bRes]) => {
      if (mine !== latest.current) return
      const extracted = extractCombinedThemeSpec(tRes, bRes)
      setThemeSpec(extracted)

      const rawTree = (bRes?.tree ?? null) as Node | null
      const validTree = rawTree && typeof rawTree === 'object' && rawTree.type !== 'engine' ? rawTree : null
      const hashes = bRes?.client_modules as Record<string, string> | undefined
      setBackdropRes({ tree: validTree, hashes, plugin: extracted.plugin })
    })
  }, [request, seq, measured?.columns, measured?.rows, viewport.columns, viewport.rows])

  const backdropSpec = themeSpec.spec?.backdrop
  const staticBg = backdropSpec?.gradient ?? backdropSpec?.color
  const hasBackdropTree = Boolean(backdropRes.tree)
  const active = Boolean(hasBackdropTree || staticBg || backdropSpec?.scene || backdropSpec?.id)

  const glass = backdropSpec?.glass
  const scheme =
    themeSpec.spec?.overrideColorScheme === 'dark' || themeSpec.spec?.overrideColorScheme === 'light'
      ? themeSpec.spec.overrideColorScheme
      : undefined
  const fallbackRgb: [number, number, number] = scheme === 'light' ? [246, 248, 252] : [14, 17, 24]
  const vars: Record<string, string> = {}
  if (active) {
    if (glass === false) {
      vars['--mod-glass-blur'] = '0px'
    } else {
      const blur = typeof glass?.blur === 'number' ? glass.blur : 12
      const opacity = typeof glass?.opacity === 'number' ? Math.max(0, Math.min(1, glass.opacity)) : 0.72
      const [r, g, b] = parseRgbColor(glass?.tint, fallbackRgb)
      vars['--mod-glass-blur'] = `${blur}px`
      vars['--mod-glass-bg'] = `rgba(${r}, ${g}, ${b}, ${opacity})`
      vars['--mod-glass-box-bg'] = `rgba(${r}, ${g}, ${b}, ${Math.min(0.96, Number((opacity + 0.1).toFixed(3)))})`
      vars['--mod-glass-main-bg'] = `rgba(${r}, ${g}, ${b}, ${Math.max(0.14, Number((opacity * 0.44).toFixed(3)))})`
      vars['--mod-glass-surface'] = `rgba(${r}, ${g}, ${b}, ${Math.min(0.84, Number((opacity * 0.72).toFixed(3)))})`
      vars['--mod-glass-sunken'] = `rgba(${r}, ${g}, ${b}, ${Math.min(0.9, Number((opacity * 0.9).toFixed(3)))})`
      vars['--mod-glass-pop-bg'] = `rgba(${r}, ${g}, ${b}, 0.92)`
    }
  }

  const nextState: ModThemeBackdropState | null =
    active || scheme
      ? {
          active,
          vars,
          overrideColorScheme: scheme,
          hearsPointer: Boolean(backdropSpec?.hearsPointer),
          plugin: backdropRes.plugin ?? themeSpec.plugin,
        }
      : null
  const serialized = JSON.stringify(nextState)
  const lastSent = useRef<string>('')
  useEffect(() => {
    if (serialized === lastSent.current) return
    lastSent.current = serialized
    onBackdropChangeRef.current?.(nextState)
  }, [serialized])

  useEffect(() => {
    return () => {
      onBackdropChangeRef.current?.(null)
    }
  }, [])

  if (!active) return <div ref={box} className="mod-backdrop mod-backdrop-inactive" hidden aria-hidden="true" />
  const act: Act = body => {
    void request({ surface: MOD_SURFACE, client_id: MOD_CLIENT, component: 'Theme', instance_id: 'backdrop', ...body }).catch(() => {})
  }
  return (
    <div
      ref={box}
      className="mod-backdrop"
      style={staticBg && !hasBackdropTree ? { background: staticBg } : undefined}
      aria-hidden="true"
    >
      {backdropRes.tree && (
        <ModClientSite.Provider
          value={{ request, component: 'Theme', instanceId: 'backdrop', hashes: backdropRes.hashes }}
        >
          <ModNode node={backdropRes.tree} act={act} t={t} />
        </ModClientSite.Provider>
      )}
    </div>
  )
}

/** Toasts a Mod raised, each for its own time; a click puts one away early. */
export function ModToasts({ toasts }: { toasts: ModToast[] }) {
  const [now, setNow] = useState(() => Date.now())
  const [gone, setGone] = useState<string[]>([])
  const live = toasts.filter(x => x.at + x.timeoutMs > now && !gone.includes(x.id))
  const next = Math.min(...live.map(x => x.at + x.timeoutMs))
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(50, next - Date.now()))
    return () => clearTimeout(timer)
  }, [next, toasts])
  useEffect(() => setNow(Date.now()), [toasts])
  if (!live.length) return null
  return (
    <div className="mod-toasts" role="status" aria-live="polite">
      {live.map(x => (
        <button key={x.id} type="button" className="mod-toast" onClick={() => setGone(g => [...g, x.id])}>
          <span className="mono mod-plugin">{x.plugin}</span> {x.text}
        </button>
      ))}
    </div>
  )
}

/**
 * The canvas after one of its tabs closes: the Mod tabs left, whether the file tab stays,
 * and what shows next (the last Mod tab, else the file, else nothing).
 */
export function closeCanvasTab(
  mods: string[],
  hasFile: boolean,
  closing: { mod: string } | 'file',
): { mods: string[]; keepFile: boolean; show?: { mod: string } | 'file' } {
  const left = closing === 'file' ? mods : mods.filter(id => id !== closing.mod)
  const keepFile = hasFile && closing !== 'file'
  const last = left[left.length - 1]
  return { mods: left, keepFile, show: last !== undefined ? { mod: last } : keepFile ? 'file' : undefined }
}

/** The Mod tabs to keep mounted on the canvas: its tabs, plus the one shown if it is not among them. */
export function canvasTabMods(mods: string[] | undefined, shown: { mod: string } | object): string[] {
  const list = mods ?? []
  return 'mod' in shown && !list.includes(shown.mod) ? [...list, shown.mod] : list
}

/** A Mod's pane on the canvas, the column a file preview takes. */
export function ModCanvas({
  pane,
  id,
  mods,
  request,
  t,
  onClose,
}: {
  pane?: ModPane
  id: string
  mods?: ModsState
  request: HostRequest
  t: T
  onClose: () => void
}) {
  return (
    <aside className="preview mod-canvas" aria-label={pane?.title ?? id}>
      <div className="arthead preview-bar">
        <span className="kind mono">MOD</span>
        <span className="nm">
          <b className="mono preview-name">{pane?.title ?? id}</b>
          {pane && <small className="mono">{pane.plugin}</small>}
        </span>
        <span className="grp" style={{ marginLeft: 'auto' }}>
          <button type="button" className="btn" aria-label={t('close')} onClick={onClose}>
            ×
          </button>
        </span>
      </div>
      <div className="artbody preview-body">
        {pane && mods ? (
          <ModView request={request} component="Pane" instanceId={id} mods={mods} t={t} className="mod-canvas-view" />
        ) : (
          <div className="preview-note">{t('modPaneClosed')}</div>
        )}
      </div>
    </aside>
  )
}

type Sites = {
  request: HostRequest
  seq: ModsState['seq']
  viewport?: Grid
  t: T
  /** Per component: whether any Mod hooks it; absent until the first row asks. */
  hooked: Record<string, boolean>
  /** True for the one row that may ask first, so a long transcript sends one probe a component. */
  claim: (component: string) => boolean
  learn: (component: string, hooked: boolean) => void
}

const ModSitesContext = createContext<Sites | undefined>(undefined)

/**
 * Lets the rows inside ask the session for Mods' drawings of them. Which components
 * any Mod hooks is learnt from the first answer each and forgotten when the hooks change.
 */
export function ModSitesProvider({
  on,
  request,
  mods,
  box,
  t,
  children,
}: {
  /** False while the session is not running here: rows are the page's own. */
  on: boolean
  request: HostRequest
  mods: ModsState
  /** The transcript, whose width Mods are told as `viewport`. */
  box: RefObject<HTMLElement | null>
  t: T
  children: ReactNode
}) {
  const viewport = useGrid(box)
  const [hooked, setHooked] = useState<Record<string, boolean>>({})
  const asking = useRef(new Set<string>())
  const all = mods.seq['*'] ?? 0
  useEffect(() => {
    asking.current.clear()
    setHooked({})
  }, [all, request, on])
  const claim = useCallback((component: string) => {
    if (asking.current.has(component)) return false
    asking.current.add(component)
    return true
  }, [])
  const learn = useCallback((component: string, on: boolean) => {
    asking.current.add(component)
    setHooked(h => (h[component] === on ? h : { ...h, [component]: on }))
  }, [])
  const value = useMemo(
    () => (on ? { request, seq: mods.seq, viewport, t, hooked, claim, learn } : undefined),
    [on, request, mods.seq, viewport, t, hooked, claim, learn],
  )
  return <ModSitesContext.Provider value={value}>{children}</ModSitesContext.Provider>
}

type Drawn = { tree: Node; props: Record<string, unknown>; key: string; hashes?: Record<string, string> }

/**
 * One of the page's own rows (a message, a tool card, the spinner) as Mods draw it:
 * the page's row where the tree holds `engine`, drawn from the props the hooks passed on.
 * With no Mod on the component, or `off` (a reply still streaming), the page's row alone.
 */
export function useModComponentActive(component: string, off?: boolean): boolean {
  const sites = useContext(ModSitesContext)
  return Boolean(sites && !off && sites.hooked[component] !== false)
}

export function ModSite({
  component,
  id,
  props,
  off,
  children,
}: {
  component: string
  id: string
  props: Record<string, unknown>
  off?: boolean
  children: (props: Record<string, unknown>) => ReactNode
}) {
  const sites = useContext(ModSitesContext)
  const known = sites?.hooked[component]
  const active = Boolean(sites && !off && known !== false)
  const key = active ? JSON.stringify(props) : ''
  const seq = sites?.seq[`${component}:${id}`] ?? 0
  const [drawn, setDrawn] = useState<Drawn>()
  useEffect(() => {
    if (!active || !sites) return
    if (known === undefined && !sites.claim(component)) return
    let live = true
    const ask = () =>
      sites
        .request({
          subtype: 'ui_render',
          surface: MOD_SURFACE,
          client_id: MOD_CLIENT,
          component,
          instance_id: id,
          props: JSON.parse(key) as Record<string, unknown>,
          ...(sites.viewport ? { viewport: sites.viewport } : {}),
        })
        .then(
          res => {
            sites.learn(component, res.hooked === true)
            if (!live) return
            const tree = res.tree as Node | undefined
            const own = !tree || (typeof tree === 'object' && tree.type === 'engine' && (tree as { ref?: unknown }).ref === 0)
            setDrawn(own ? undefined : { tree: tree!, props: (res.props as Record<string, unknown>) ?? {}, key, hashes: res.client_modules as Record<string, string> | undefined })
          },
          () => {
            // No Mods session here (or it refused the props): the page's row stands.
            sites.learn(component, false)
          },
        )
    // The first row asks at once; later changes (a growing tool output) settle first.
    const timer = known === undefined ? (void ask(), 0) : window.setTimeout(ask, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [sites, component, id, key, seq, off, known])
  const hover = useModHoverState()
  if (!sites || off || known === false || !drawn) return children(props)
  const act: Act = body => {
    void sites.request({ surface: MOD_SURFACE, client_id: MOD_CLIENT, component, instance_id: id, ...body }).catch(() => {})
  }
  return (
    <div className="mod-site">
      <ModHoverContext.Provider value={hover}>
        <ModClientSite.Provider value={{ request: sites.request, component, instanceId: id, hashes: drawn.hashes }}>
          <ModNode node={drawn.tree} act={act} t={sites.t} slot={children(drawn.key === key ? { ...props, ...drawn.props } : props)} />
        </ModClientSite.Provider>
      </ModHoverContext.Provider>
    </div>
  )
}

/** Splits turns after anchored Mod Placed cards and groups placed rows by anchor id. */
export function buildPlacedGroups(
  items: readonly { id: string; kind: string; parts?: string[] }[],
  placed: readonly ModPlacedRow[],
  extraSplit: (id: string) => boolean,
) {
  const rawToItemId = new Map<string, string>()
  const splitIds = new Set<string>()
  for (const item of items) {
    rawToItemId.set(item.id, item.id)
    if (item.kind === 'assistant' && item.parts) {
      for (const part of item.parts) rawToItemId.set(part, item.id)
    }
  }
  for (const row of placed) {
    const itemId = row.afterUuid ? rawToItemId.get(row.afterUuid) : undefined
    if (itemId) splitIds.add(itemId)
  }
  return {
    splitAfter: (id: string) => extraSplit(id) || splitIds.has(id),
    group: (turns: { ids: string[] }[]) => {
      const itemToLastId = new Map<string, string>()
      for (const turn of turns) {
        const lastId = turn.ids.at(-1)
        if (!lastId) continue
        for (const id of turn.ids) itemToLastId.set(id, lastId)
      }
      const byAnchor = new Map<string, ModPlacedRow[]>()
      for (const row of placed) {
        const itemId = row.afterUuid ? rawToItemId.get(row.afterUuid) : undefined
        const anchor = (itemId && itemToLastId.get(itemId)) ?? ''
        const list = byAnchor.get(anchor)
        if (list) list.push(row)
        else byAnchor.set(anchor, [row])
      }
      return byAnchor
    },
  }
}
