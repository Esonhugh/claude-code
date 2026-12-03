/**
 * The result page the OAuth callback listeners show in the browser, matching
 * the official Claude Code page: a pixel animation, a serif heading, and an
 * optional monospace detail box, in a light/dark palette. The page makes no
 * network requests; the official page additionally inlines its two fonts,
 * which this fork leaves to the system stack.
 */
import {
  BROKEN_LINK,
  CHECKMARK,
  type PixelPattern,
} from './oauthCallbackPixelFrames.js'

const PIXEL_CELL = 4
const PIXEL_COLOR = '#D97757'

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char)
}

/** A query parameter may repeat; OAuth uses the first value. */
export function firstQueryValue(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** Turns one frame of '#' cells into an SVG path, one unit per cell. */
function framePath(frame: readonly string[]): string {
  let path = ''
  frame.forEach((row, y) => {
    for (const match of row.matchAll(/#+/g)) {
      path += `M${match.index} ${y}h${match[0].length}v1h-${match[0].length}z`
    }
  })
  return path
}

/**
 * Renders the frame sequence as an infinitely looping SVG. Fill opacity of each
 * frame's path is animated discretely over the sequence; the resting frame is
 * shown as a static path when reduced motion is preferred.
 */
export function renderPixelgram(pattern: PixelPattern): string {
  const { width, height, frameRate, frames } = pattern
  const rest = frames[pattern.rest] === undefined ? 0 : pattern.rest
  const sequence = pattern.sequence
  const restingPath = framePath(frames[rest] ?? [])
  const open = `<svg class="pixelgram" viewBox="0 0 ${width} ${height}" width="${width * PIXEL_CELL}" height="${height * PIXEL_CELL}" fill="${PIXEL_COLOR}" shape-rendering="crispEdges" aria-hidden="true">`

  if (sequence.length < 2 || frames.length < 2) {
    return `${open}<path d="${restingPath}"/></svg>`
  }

  const duration = `${Number((sequence.length / frameRate).toFixed(4))}s`
  const moving = frames
    .map((frame, index) => {
      if (index !== rest && !sequence.includes(index)) return ''
      const values = sequence.map(step => (step === index ? 1 : 0)).join(';')
      const hidden = index === rest ? '' : ' fill-opacity="0"'
      return `<path d="${framePath(frame)}"${hidden}><animate attributeName="fill-opacity" calcMode="discrete" begin="0s" dur="${duration}" repeatCount="indefinite" values="${values}"/></path>`
    })
    .join('')

  return `${open}<g class="moving">${moving}</g><path class="resting" display="none" d="${restingPath}"/></svg>`
}

const PAGE_CSS = `*,*::before,*::after{box-sizing:border-box}
:root{color-scheme:light dark;--bg:#f9f9f7;--card:#fcfcfb;--ink:#0b0b0b;--ink2:#52514e;--line:rgba(11,11,11,.1)}
@media (prefers-color-scheme:dark){:root{--bg:#0b0b0b;--card:#151515;--ink:#f0efec;--ink2:#c3c2b7;--line:rgba(255,255,255,.1)}}
html,body{margin:0;padding:0}
body{min-height:100vh;background:var(--bg);color:var(--ink);font:15px/1.5 "anthropic-sans",ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;display:flex;align-items:center;justify-content:center;padding:48px 24px 14vh;text-align:center}
main{width:100%;max-width:480px}
.pixelgram{display:block;margin:27px auto 12px;overflow:visible}
@media (prefers-reduced-motion:reduce){.pixelgram .moving{display:none}.pixelgram .resting{display:inline}}
h1{font-family:"anthropic-serif",ui-serif,Charter,"Iowan Old Style",Georgia,serif;font-weight:400;font-size:34px;line-height:1.15;margin:0 0 10px;text-wrap:balance}
.sub{margin:0 auto;color:var(--ink2);max-width:44ch;text-wrap:pretty}
.detail{margin-top:24px;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px;font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink2);text-align:left;overflow-wrap:anywhere}
@media (max-width:520px){h1{font-size:27px}body{padding:32px 20px 14vh}}`

export type CallbackPage = {
  ok: boolean
  heading: string
  message: string
  detail?: string
}

export function renderCallbackPage({
  ok,
  heading,
  message,
  detail,
}: CallbackPage): string {
  const graphic = renderPixelgram(ok ? CHECKMARK : BROKEN_LINK)
  const detailBlock = detail ? `<div class="detail">${escapeHtml(detail)}</div>` : ''
  // Success closes the tab; failures stay open long enough to be read.
  const closeTab = ok
    ? '<script>setTimeout(function(){try{window.close()}catch(e){}},1500)</script>'
    : ''
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Claude Code</title><style>${PAGE_CSS}</style></head><body><main>${graphic}<h1>${escapeHtml(heading)}</h1><p class="sub">${escapeHtml(message)}</p>${detailBlock}</main>${closeTab}</body></html>`
}

export type CallbackQuery = {
  code?: string
  state?: string
  error?: string
  errorDescription?: string
  errorUri?: string
}

export type McpOAuthCallbackOutcome =
  | { type: 'not_found'; status: 404; html: string }
  | { type: 'state_mismatch'; status: 400; html: string }
  | { type: 'provider_error'; status: 200; html: string; error: string; errorUri?: string }
  | { type: 'code'; status: 200; html: string; code: string }

function notFoundPage(redirectUri: string): string {
  return renderCallbackPage({
    ok: false,
    heading: 'Not found',
    message: `This is the Claude Code MCP OAuth callback listener. It only handles /callback. If your OAuth provider redirected here, the registered redirect_uri must be ${redirectUri}.`,
  })
}

/**
 * Maps a callback request to the response the listener sends. The order of
 * checks — path, state, error, code — decides which page a request gets when
 * it is wrong in more than one way, so it matches the official listener.
 */
export function mcpOAuthCallbackResponse(
  pathname: string,
  query: CallbackQuery,
  expectedState: string,
  redirectUri: string,
): McpOAuthCallbackOutcome {
  if (pathname !== '/callback') {
    return { type: 'not_found', status: 404, html: notFoundPage(redirectUri) }
  }
  if (query.state !== expectedState) {
    return {
      type: 'state_mismatch',
      status: 400,
      html: renderCallbackPage({
        ok: false,
        heading: 'Authentication failed',
        message: 'Invalid state parameter. Close this tab and try again from Claude Code.',
      }),
    }
  }
  if (query.error) {
    return {
      type: 'provider_error',
      status: 200,
      html: renderCallbackPage({
        ok: false,
        heading: 'Authentication failed',
        message: 'Close this tab and try again from Claude Code.',
        detail: `${query.error}: ${query.errorDescription ?? ''}`,
      }),
      error: query.error,
      errorUri: query.errorUri,
    }
  }
  if (query.code) {
    return {
      type: 'code',
      status: 200,
      html: renderCallbackPage({
        ok: true,
        heading: 'Authentication successful',
        message: 'You can close this tab and return to Claude Code.',
      }),
      code: query.code,
    }
  }
  // Neither code nor error: not a callback this listener can use.
  return { type: 'not_found', status: 404, html: notFoundPage(redirectUri) }
}

export type XaaCallbackOutcome =
  | { type: 'not_found'; status: 404; html: '' }
  | { type: 'provider_error'; status: 400; html: string; message: string }
  | { type: 'state_mismatch'; status: 400; html: string }
  | { type: 'missing_code'; status: 400; html: string }
  | { type: 'code'; status: 200; html: string; code: string }

/** Same matrix for the XAA IdP listener, which checks error before state. */
export function xaaIdpCallbackResponse(
  pathname: string,
  query: CallbackQuery,
  expectedState: string,
): XaaCallbackOutcome {
  if (pathname !== '/callback') {
    return { type: 'not_found', status: 404, html: '' }
  }
  if (query.error) {
    const description = query.errorDescription
    return {
      type: 'provider_error',
      status: 400,
      html: renderCallbackPage({
        ok: false,
        heading: 'Sign-in failed',
        message: 'Close this tab and try again from Claude Code.',
        detail: `${query.error}: ${description ?? ''}`,
      }),
      message: `XAA IdP: ${query.error}${description ? ` — ${description}` : ''}`,
    }
  }
  if (query.state !== expectedState) {
    return {
      type: 'state_mismatch',
      status: 400,
      html: renderCallbackPage({
        ok: false,
        heading: 'Sign-in failed',
        message: 'State mismatch. Close this tab and try again.',
      }),
    }
  }
  if (!query.code) {
    return {
      type: 'missing_code',
      status: 400,
      html: renderCallbackPage({
        ok: false,
        heading: 'Sign-in failed',
        message: 'No authorization code received. Close this tab and try again.',
      }),
    }
  }
  return {
    type: 'code',
    status: 200,
    html: renderCallbackPage({
      ok: true,
      heading: 'Sign-in complete',
      message: 'You can close this tab and return to Claude Code.',
    }),
    code: query.code,
  }
}
