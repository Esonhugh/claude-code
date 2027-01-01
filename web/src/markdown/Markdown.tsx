import type {
  Definition,
  ListItem,
  Nodes,
  Parents,
  Root,
  RootContent,
  Table,
} from 'mdast'
// The default import keeps `bun test` (classic JSX from the root tsconfig) working.
import React, {
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { FileIcon } from '../components/FileIcon'
import { baseName, workspaceRelativePath } from '../files'
import { LANGS, type Lang, translate } from '../i18n'
import { useDark } from '../theme'
import { WebPreviewContext } from '../webPreview'
import { cachedHighlight, highlight } from './highlight'
import { parseMarkdown, splitSettled } from './parse'
import { GitHubIcon, isBareUrlText, LocateIcon, parseGitHubUrl } from './richLinks'
import {
  type LocalFileRef,
  localFileSrc,
  parseInlineFilePath,
  parseLocalFileHref,
  safeImageSrc,
  safeLinkHref,
} from './safeUrl'

type WebPreview = React.ContextType<typeof WebPreviewContext>

type Ctx = {
  definitions: Map<string, Definition>
  streaming: boolean
  filesBase?: string
  preview?: WebPreview
  inLink?: boolean
}

/** `node` followed by a "Preview" button when `url` can be framed. */
/** Inline code with a run this long and no break opportunity (a hash, a long file name). */
const LONG_TOKEN = /[^\s/-]{32}/

function withPreview(node: ReactNode, url: string, ctx: Ctx, key: number): ReactNode {
  const { target, open, label } = ctx.preview ?? {}
  const href = target?.(url)
  if (!href || !open) return node
  return (
    <React.Fragment key={key}>
      {node}
      <button
        type="button"
        className="chipbtn link-preview"
        title={href}
        onClick={() => open(href)}
      >
        {label}
      </button>
    </React.Fragment>
  )
}

function collectDefinitions(root: Root, into = new Map<string, Definition>()) {
  const walk = (node: Nodes) => {
    if (node.type === 'definition') into.set(node.identifier, node)
    if ('children' in node) for (const child of node.children) walk(child)
  }
  walk(root)
  return into
}

function plainText(node: Nodes): string {
  if ('value' in node && typeof node.value === 'string') return node.value
  if ('children' in node) return node.children.map(plainText).join('')
  return ''
}

const inner = (html: string | undefined) => (html === undefined ? undefined : { __html: html })

export function CodeBlock({
  code,
  lang,
  streaming,
  highlightLine,
  highlightEndLine,
  jumpSeq,
}: {
  code: string
  lang: string | null | undefined
  streaming: boolean
  /** 1-based line number to highlight and scroll into view (used by Preview line jumps). */
  highlightLine?: number
  highlightEndLine?: number
  jumpSeq?: number
}) {
  // Held as the `{ __html }` object itself: React 19 rewrites innerHTML whenever that object is new,
  // which would drop a selection in the code on every render.
  const [html, setHtml] = useState(() => inner(streaming ? undefined : cachedHighlight(code, lang)))
  const [copied, setCopied] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (streaming) return
    const hit = cachedHighlight(code, lang)
    if (hit !== undefined) {
      setHtml(prev => (prev?.__html === hit ? prev : inner(hit)))
      return
    }
    let live = true
    highlight(code, lang).then(
      out => live && setHtml(inner(out)),
      () => live && setHtml(undefined),
    )
    return () => {
      live = false
    }
  }, [code, lang, streaming])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    for (const prev of root.querySelectorAll('.preview-line-hit')) {
      prev.classList.remove('preview-line-hit')
    }
    if (!highlightLine || highlightLine < 1) return
    const from = highlightLine
    const to = Math.max(from, highlightEndLine ?? from)
    const lines = root.querySelectorAll<HTMLElement>('.codeblock-body .line')
    let first: HTMLElement | undefined
    for (let n = from; n <= to; n++) {
      const el = lines[n - 1]
      if (el) {
        el.classList.add('preview-line-hit')
        first ??= el
      }
    }
    first?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [html, highlightLine, highlightEndLine, jumpSeq])

  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }

  // Markdown is rendered without the app's `t`; the page language is on <html>.
  const pageLang = typeof document === 'undefined' ? '' : document.documentElement.lang
  const copyLabel = translate(
    LANGS.some(l => l.id === pageLang) ? (pageLang as Lang) : 'en',
    copied ? 'copied' : 'copy',
  )

  const fallbackLines = !html && highlightLine && highlightLine >= 1 ? code.split('\n') : undefined

  return (
    <div className="codeblock" ref={rootRef}>
      <div className="codeblock-bar">
        <span>{lang ?? ''}</span>
        <button type="button" className="ghost" aria-label={copyLabel} onClick={copy}>
          {copied ? '✓' : '⧉'}
        </button>
      </div>
      {html ? (
        <div
          className="codeblock-body"
          // shiki escapes the code; the markup is its own spans.
          dangerouslySetInnerHTML={html}
        />
      ) : (
        <pre className="codeblock-body">
          <code>
            {fallbackLines
              ? fallbackLines.map((line, i) => (
                  <React.Fragment key={i}>
                    <span className="line">{line}</span>
                    {i < fallbackLines.length - 1 ? '\n' : ''}
                  </React.Fragment>
                ))
              : code}
          </code>
        </pre>
      )}
    </div>
  )
}

let mermaidReady: Promise<typeof import('mermaid').default> | undefined
let mermaidTheme: string | undefined
let mermaidQueue: Promise<unknown> = Promise.resolve()

// One at a time: the theme is mermaid's global config, so another diagram's
// initialize must not land between this one's initialize and render.
function renderMermaid(id: string, code: string, theme: 'dark' | 'default'): Promise<string> {
  const run = mermaidQueue.then(async () => {
    mermaidReady ??= import('mermaid').then(mod => mod.default)
    const mermaid = await mermaidReady
    if (mermaidTheme !== theme) {
      mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme })
      mermaidTheme = theme
    }
    return (await mermaid.render(id, code)).svg
  })
  mermaidQueue = run.catch(() => {})
  return run
}

function Mermaid({ code, streaming }: { code: string; streaming: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [svg, setSvg] = useState<{ screen: { __html: string }; print?: { __html: string } }>()
  const [failed, setFailed] = useState(false)
  // Drawn again in the other colors when the page turns light or dark; a dark
  // page also keeps a light copy, as a print is ink on white.
  const dark = useDark()
  useEffect(() => {
    if (streaming) return
    let live = true
    Promise.all([
      renderMermaid(`mermaid-${id}`, code, dark ? 'dark' : 'default'),
      dark ? renderMermaid(`mermaid-${id}-print`, code, 'default') : undefined,
    ]).then(
      ([screen, print]) => live && setSvg({ screen: { __html: screen }, print: print ? { __html: print } : undefined }),
      () => live && setFailed(true),
    )
    return () => {
      live = false
    }
  }, [code, id, streaming, dark])
  if (svg && !failed) {
    // Rendered with securityLevel 'strict', which sanitizes labels.
    if (!svg.print) return <div className="mermaid" dangerouslySetInnerHTML={svg.screen} />
    return (
      <>
        <div className="mermaid on-screen" dangerouslySetInnerHTML={svg.screen} />
        <div className="mermaid-print" dangerouslySetInnerHTML={svg.print} />
      </>
    )
  }
  return <CodeBlock code={code} lang="mermaid" streaming />
}

let katexReady: Promise<typeof import('katex').default> | undefined

function MathNode({ tex, display }: { tex: string; display: boolean }) {
  const [html, setHtml] = useState<{ __html: string }>()
  useEffect(() => {
    let live = true
    katexReady ??= Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => mod.default)
    katexReady.then(katex => {
      if (!live) return
      setHtml({
        __html: katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false,
          trust: false,
          strict: 'ignore',
        }),
      })
    })
    return () => {
      live = false
    }
  }, [tex, display])
  const Tag = display ? 'div' : 'span'
  if (!html) return <Tag className="math-src">{tex}</Tag>
  // KaTeX output with trust: false (no \href, \url or raw HTML commands).
  return <Tag className={display ? 'math-block' : undefined} dangerouslySetInnerHTML={html} />
}

function renderChildren(node: Parents, ctx: Ctx): ReactNode[] {
  return node.children.map((child, i) => renderNode(child as RootContent, ctx, i))
}

function renderTable(node: Table, ctx: Ctx, key: number): ReactNode {
  const [head, ...body] = node.children
  const align = (i: number) => node.align?.[i] ?? undefined
  return (
    <div className="table-wrap" key={key}>
      <table>
        {head && (
          <thead>
            <tr>
              {head.children.map((cell, i) => (
                <th key={i} style={{ textAlign: align(i) }}>
                  {renderChildren(cell, ctx)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.map((row, r) => (
            <tr key={r}>
              {row.children.map((cell, i) => (
                <td key={i} style={{ textAlign: align(i) }}>
                  {renderChildren(cell, ctx)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function renderListItem(node: ListItem, ctx: Ctx, key: number): ReactNode {
  // Tight list items wrap their text in a paragraph; unwrap it.
  const children = node.spread
    ? renderChildren(node, ctx)
    : node.children.flatMap((child, i) =>
        child.type === 'paragraph'
          ? renderChildren(child, ctx)
          : [renderNode(child, ctx, i)],
      )
  return (
    <li key={key} className={node.checked == null ? undefined : 'task'}>
      {node.checked != null && (
        <input type="checkbox" checked={node.checked} readOnly disabled />
      )}
      {children}
    </li>
  )
}

function renderFilePill(
  ref: LocalFileRef,
  label: ReactNode,
  key: number,
  ctx: Ctx,
  showLineBadge: boolean,
): ReactNode {
  const openFile = ctx.preview?.openFile
  if (!openFile) return <span key={key}>{label}</span>
  const canLocate = Boolean(
    ctx.preview?.revealInWorkspace && workspaceRelativePath(ref.path, ctx.preview?.cwd),
  )
  const lineTag =
    showLineBadge && ref.line
      ? ref.endLine && ref.endLine !== ref.line
        ? `L${ref.line}–${ref.endLine}`
        : `L${ref.line}`
      : undefined
  const title = ref.line
    ? `${ref.path}:${ref.line}${ref.endLine && ref.endLine !== ref.line ? `-${ref.endLine}` : ''}`
    : ref.path
  const locateLabel = ctx.preview?.revealInWorkspaceLabel ?? 'Locate in workspace'
  return (
    <span key={key} className="md-file-wrap">
      <button
        type="button"
        className="md-file-link"
        data-file-path={ref.path}
        data-file-line={ref.line}
        title={title}
        onClick={() => openFile(ref.path, ref.line, ref.endLine)}
      >
        <FileIcon name={baseName(ref.path)} size={13} />
        <span className="md-file-name">{label}</span>
        {lineTag && <span className="md-file-line mono">{lineTag}</span>}
      </button>
      {canLocate && (
        <button
          type="button"
          className="md-file-locate"
          aria-label={locateLabel}
          title={locateLabel}
          onClick={() => ctx.preview?.revealInWorkspace?.(ref.path)}
        >
          <LocateIcon size={12} />
        </button>
      )}
    </span>
  )
}

function renderLink(
  rawUrl: string | undefined,
  title: string | null | undefined,
  children: ReactNode[],
  plainLabel: string,
  key: number,
  ctx: Ctx,
): ReactNode {
  if (rawUrl && ctx.preview?.openFile) {
    const fileRef = parseLocalFileHref(rawUrl, ctx.preview.cwd)
    if (fileRef) {
      const hasLineInLabel = /(?:#L\d+|:\d+)\b/i.test(plainLabel)
      return renderFilePill(fileRef, children, key, ctx, !hasLineInLabel)
    }
  }
  const href = rawUrl ? safeLinkHref(rawUrl) : undefined
  if (!href) return <span key={key}>{children}</span>

  const gh = parseGitHubUrl(href)
  const compactGh = Boolean(gh && isBareUrlText(plainLabel, href))
  const openInBrowser = ctx.preview?.openInBrowser
  const canOpenInBrowser = Boolean(openInBrowser && ctx.preview?.browserCanOpen?.(href))
  const onBrowserClick = canOpenInBrowser
    ? (e: React.MouseEvent<HTMLAnchorElement>) => {
        if (e.metaKey || e.ctrlKey || e.altKey || e.button !== 0) return
        e.preventDefault()
        openInBrowser?.(href, { newTab: e.shiftKey })
      }
    : undefined
  const extLabel = ctx.preview?.openExternalLabel ?? 'Open in browser'
  const linkTitle =
    title ??
    (canOpenInBrowser && ctx.preview?.openInBrowserLabel
      ? `${href} · ${ctx.preview.openInBrowserLabel}`
      : gh
        ? href
        : undefined)

  if (gh) {
    return (
      <span key={key} className="gh-link-wrap">
        <a
          className={`gh-link gh-kind-${gh.kind}`}
          href={href}
          title={linkTitle}
          target="_blank"
          rel="noopener noreferrer nofollow"
          onClick={onBrowserClick}
        >
          <GitHubIcon kind={gh.kind} size={14} />
          {compactGh ? (
            <>
              <span className="gh-label">{gh.label}</span>
              {gh.detail && <span className="gh-detail">{gh.detail}</span>}
            </>
          ) : (
            <span className="gh-label">{children}</span>
          )}
          {!canOpenInBrowser && (
            <span className="gh-ext-glyph" aria-hidden="true">
              ↗
            </span>
          )}
        </a>
        {canOpenInBrowser && (
          <a
            className="gh-ext"
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            aria-label={extLabel}
            title={extLabel}
          >
            ↗
          </a>
        )}
      </span>
    )
  }

  if (canOpenInBrowser) {
    return (
      <span key={key} className="md-link-wrap">
        <a
          href={href}
          title={linkTitle}
          target="_blank"
          rel="noopener noreferrer nofollow"
          onClick={onBrowserClick}
        >
          {children}
        </a>
        <a
          className="md-ext"
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          aria-label={extLabel}
          title={extLabel}
        >
          ↗
        </a>
      </span>
    )
  }

  return withPreview(
    <a
      key={key}
      href={href}
      title={title ?? undefined}
      target="_blank"
      rel="noopener noreferrer nofollow"
    >
      {children}
    </a>,
    href,
    ctx,
    key,
  )
}

function renderImage(
  url: string,
  alt: string | null | undefined,
  key: number,
  ctx: Ctx,
): ReactNode {
  const src = safeImageSrc(localFileSrc(url, ctx.filesBase))
  if (!src) return <span key={key}>{alt || url}</span>
  return <img key={key} data-chat-image="" src={src} alt={alt ?? ''} loading="lazy" />
}

function renderNode(node: RootContent, ctx: Ctx, key: number): ReactNode {
  switch (node.type) {
    case 'paragraph':
      return <p key={key}>{renderChildren(node, ctx)}</p>
    case 'heading': {
      const Tag = `h${Math.min(node.depth + 1, 6)}` as 'h2'
      return <Tag key={key}>{renderChildren(node, ctx)}</Tag>
    }
    case 'thematicBreak':
      return <hr key={key} />
    case 'blockquote':
      return <blockquote key={key}>{renderChildren(node, ctx)}</blockquote>
    case 'list': {
      const Tag = node.ordered ? 'ol' : 'ul'
      return (
        <Tag key={key} start={node.ordered && node.start !== 1 ? (node.start ?? undefined) : undefined}>
          {node.children.map((item, i) => renderListItem(item, ctx, i))}
        </Tag>
      )
    }
    case 'listItem':
      return renderListItem(node, ctx, key)
    case 'table':
      return renderTable(node, ctx, key)
    case 'code':
      return node.lang === 'mermaid' ? (
        <Mermaid key={key} code={node.value} streaming={ctx.streaming} />
      ) : (
        <CodeBlock key={key} code={node.value} lang={node.lang} streaming={ctx.streaming} />
      )
    case 'math':
      return <MathNode key={key} tex={node.value} display />
    case 'inlineMath':
      return <MathNode key={key} tex={node.value} display={false} />
    case 'html':
      // Raw HTML in model output is shown as text, never parsed.
      return <span key={key}>{node.value}</span>
    case 'text':
      return node.value
    case 'emphasis':
      return <em key={key}>{renderChildren(node, ctx)}</em>
    case 'strong':
      return <strong key={key}>{renderChildren(node, ctx)}</strong>
    case 'delete':
      return <del key={key}>{renderChildren(node, ctx)}</del>
    case 'inlineCode': {
      if (!ctx.inLink && ctx.preview?.openFile) {
        const ref = parseInlineFilePath(node.value, ctx.preview.cwd, ctx.preview.knownFiles)
        if (ref) {
          return renderFilePill(ref, node.value, key, ctx, false)
        }
      }
      const codeEl = (
        <code key={key} className={LONG_TOKEN.test(node.value) ? 'long' : undefined}>
          {node.value}
        </code>
      )
      return ctx.inLink ? codeEl : withPreview(codeEl, node.value.trim(), ctx, key)
    }
    case 'break':
      return <br key={key} />
    case 'link': {
      const linkCtx = ctx.inLink ? ctx : { ...ctx, inLink: true }
      return renderLink(node.url, node.title, renderChildren(node, linkCtx), plainText(node), key, ctx)
    }
    case 'linkReference': {
      const def = ctx.definitions.get(node.identifier)
      const linkCtx = ctx.inLink ? ctx : { ...ctx, inLink: true }
      return renderLink(def?.url, def?.title, renderChildren(node, linkCtx), plainText(node), key, ctx)
    }
    case 'image':
      return renderImage(node.url, node.alt, key, ctx)
    case 'imageReference': {
      const def = ctx.definitions.get(node.identifier)
      return def ? renderImage(def.url, node.alt, key, ctx) : <span key={key}>{node.alt}</span>
    }
    case 'footnoteReference':
      return <sup key={key}>[{node.label ?? node.identifier}]</sup>
    case 'footnoteDefinition':
      return (
        <div key={key} className="footnote">
          <sup>[{node.label ?? node.identifier}]</sup> {renderChildren(node, ctx)}
        </div>
      )
    case 'definition':
      return null
    default:
      return 'children' in node ? (
        <span key={key}>{renderChildren(node as Parents, ctx)}</span>
      ) : 'value' in node ? (
        plainText(node)
      ) : null
  }
}

// Opening a session again draws the same replies; their parse trees are kept (oldest dropped first).
const PARSED_SIZE = 300
const PARSED_MAX_CHARS = 2_000_000
const parsed = new Map<string, Root>()
let parsedChars = 0

function parseSettled(text: string, keep: boolean): Root {
  const hit = parsed.get(text)
  if (hit) return hit
  const root = parseMarkdown(text)
  // A streaming reply's settled prefix grows paragraph by paragraph; only finished text is worth keeping.
  if (!keep || text.length > PARSED_MAX_CHARS / 2) return root
  while (parsed.size >= PARSED_SIZE || (parsed.size > 0 && parsedChars + text.length > PARSED_MAX_CHARS)) {
    const oldest = parsed.keys().next().value!
    parsed.delete(oldest)
    parsedChars -= oldest.length
  }
  parsed.set(text, root)
  parsedChars += text.length
  return root
}

const Settled = memo(function Settled({
  text,
  keep,
  filesBase,
  preview,
}: {
  text: string
  keep: boolean
  filesBase?: string
  preview: WebPreview
}) {
  const root = useMemo(() => parseSettled(text, keep), [text, keep])
  const ctx = useMemo(
    () => ({ definitions: collectDefinitions(root), streaming: false, filesBase, preview }),
    [root, filesBase, preview],
  )
  return <>{root.children.map((node, i) => renderNode(node, ctx, i))}</>
})

/**
 * Renders model Markdown. While streaming, the settled prefix is parsed once
 * and memoized; only the tail is re-parsed on each delta.
 */
export function Markdown({
  text,
  streaming = false,
  filesBase,
}: {
  text: string
  streaming?: boolean
  /** `/api/files/<session>`: local image paths load through it. */
  filesBase?: string
}) {
  const preview = useContext(WebPreviewContext)
  const { settled, tail } = useMemo(
    () => (streaming ? splitSettled(text) : { settled: text, tail: '' }),
    [text, streaming],
  )
  const tailRoot = useMemo(() => (tail ? parseMarkdown(tail) : undefined), [tail])
  const tailCtx = useMemo(
    () =>
      tailRoot
        ? { definitions: collectDefinitions(tailRoot), streaming: true, filesBase, preview }
        : undefined,
    [tailRoot, filesBase, preview],
  )
  return (
    <div className="markdown">
      {settled && <Settled text={settled} keep={!streaming} filesBase={filesBase} preview={preview} />}
      {tailRoot && tailCtx && tailRoot.children.map((node, i) => renderNode(node, tailCtx, i))}
    </div>
  )
}
