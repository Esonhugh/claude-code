import { describe, expect, test } from 'bun:test'
import {
  escapeHtml,
  mcpOAuthCallbackResponse,
  renderCallbackPage,
  renderPixelgram,
  xaaIdpCallbackResponse,
} from './oauthCallbackPage.js'
import { BROKEN_LINK, CHECKMARK } from './oauthCallbackPixelFrames.js'

const REDIRECT = 'http://localhost:3118/callback'

describe('renderPixelgram', () => {
  test('animates Checkmark over the sequence length', () => {
    const svg = renderPixelgram(CHECKMARK)
    expect(svg).toContain('<svg class="pixelgram" viewBox="0 0 20 20" width="80" height="80" fill="#D97757"')
    expect(svg).toContain('repeatCount="indefinite"')
    // 38 frames at 12 fps
    expect(svg).toContain('dur="3.1667s"')
    expect(svg).toContain('<g class="moving">')
    expect(svg).toContain('<path class="resting" display="none"')
  })

  test('BrokenLink is 20x20 at the same cell size', () => {
    const svg = renderPixelgram(BROKEN_LINK)
    expect(svg).toContain('viewBox="0 0 20 20"')
    expect(svg).toContain('width="80" height="80"')
  })
})

describe('renderCallbackPage', () => {
  test('success page offers to close the tab and needs no detail', () => {
    const html = renderCallbackPage({
      ok: true,
      heading: 'Authentication successful',
      message: 'You can close this tab and return to Claude Code.',
    })
    expect(html.startsWith('<!DOCTYPE html><html lang="en">')).toBe(true)
    expect(html).toContain('<title>Claude Code</title>')
    expect(html).toContain('<h1>Authentication successful</h1>')
    expect(html).not.toContain('class="detail"')
    expect(html).toContain('setTimeout(function(){try{window.close()}catch(e){}},1500)')
  })

  test('failure page keeps the tab open', () => {
    const html = renderCallbackPage({
      ok: false,
      heading: 'Authentication failed',
      message: 'Close this tab and try again from Claude Code.',
    })
    expect(html).not.toContain('window.close')
    expect(html).toContain('<g class="moving">')
  })

  test('detail is escaped', () => {
    const html = renderCallbackPage({
      ok: false,
      heading: 'Authentication failed',
      message: 'Close this tab.',
      detail: 'access_denied: <script>alert(1)</script>',
    })
    expect(html).toContain('<div class="detail">access_denied: &lt;script&gt;alert(1)&lt;/script&gt;</div>')
    expect(html).not.toContain('<script>alert(1)</script>')
  })

  test('escapeHtml covers quotes and ampersands', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })
})

describe('mcpOAuthCallbackResponse', () => {
  test('other paths get the 404 listener page with the redirect URI', () => {
    const outcome = mcpOAuthCallbackResponse('/oauth', { code: 'c', state: 's' }, 's', REDIRECT)
    expect(outcome.status).toBe(404)
    expect(outcome.type).toBe('not_found')
    if (outcome.type === 'not_found') {
      expect(outcome.html).toContain('<h1>Not found</h1>')
      expect(outcome.html).toContain(`registered redirect_uri must be ${REDIRECT}.`)
    }
  })

  test('state is checked before the provider error', () => {
    const outcome = mcpOAuthCallbackResponse(
      '/callback',
      { error: 'access_denied', state: 'wrong' },
      'expected',
      REDIRECT,
    )
    expect(outcome.type).toBe('state_mismatch')
    expect(outcome.status).toBe(400)
    if (outcome.type === 'state_mismatch') {
      expect(outcome.html).toContain('<h1>Authentication failed</h1>')
      expect(outcome.html).toContain('Invalid state parameter.')
    }
  })

  test('provider error is a 200 page with the error and description as detail', () => {
    const outcome = mcpOAuthCallbackResponse(
      '/callback',
      { error: 'access_denied', errorDescription: 'user said no', errorUri: 'https://example.com/e', state: 's' },
      's',
      REDIRECT,
    )
    expect(outcome.status).toBe(200)
    expect(outcome.type).toBe('provider_error')
    if (outcome.type === 'provider_error') {
      expect(outcome.error).toBe('access_denied')
      expect(outcome.errorUri).toBe('https://example.com/e')
      expect(outcome.html).toContain('<div class="detail">access_denied: user said no</div>')
    }
  })

  test('a code yields the success page', () => {
    const outcome = mcpOAuthCallbackResponse('/callback', { code: 'abc', state: 's' }, 's', REDIRECT)
    expect(outcome.status).toBe(200)
    expect(outcome.type).toBe('code')
    if (outcome.type === 'code') {
      expect(outcome.code).toBe('abc')
      expect(outcome.html).toContain('<h1>Authentication successful</h1>')
      expect(outcome.html).toContain('You can close this tab and return to Claude Code.')
    }
  })

  test('a callback with neither code nor error is a 404, not a success', () => {
    const outcome = mcpOAuthCallbackResponse('/callback', { state: 's' }, 's', REDIRECT)
    expect(outcome.status).toBe(404)
    expect(outcome.type).toBe('not_found')
  })
})

describe('xaaIdpCallbackResponse', () => {
  test('other paths get an empty 404', () => {
    const outcome = xaaIdpCallbackResponse('/', {}, 's')
    expect(outcome).toEqual({ type: 'not_found', status: 404, html: '' })
  })

  test('provider error is checked before state and is a 400', () => {
    const outcome = xaaIdpCallbackResponse(
      '/callback',
      { error: 'temporarily_unavailable', errorDescription: 'try later', state: 'wrong' },
      'expected',
    )
    expect(outcome.status).toBe(400)
    expect(outcome.type).toBe('provider_error')
    if (outcome.type === 'provider_error') {
      expect(outcome.message).toBe('XAA IdP: temporarily_unavailable — try later')
      expect(outcome.html).toContain('<h1>Sign-in failed</h1>')
      expect(outcome.html).toContain('temporarily_unavailable: try later')
    }
  })

  test('state mismatch is a 400 page', () => {
    const outcome = xaaIdpCallbackResponse('/callback', { state: 'wrong' }, 'expected')
    expect(outcome.status).toBe(400)
    if (outcome.type === 'state_mismatch') {
      expect(outcome.html).toContain('State mismatch. Close this tab and try again.')
    } else {
      throw new Error(`unexpected ${outcome.type}`)
    }
  })

  test('missing code is a 400 page', () => {
    const outcome = xaaIdpCallbackResponse('/callback', { state: 's' }, 's')
    expect(outcome.status).toBe(400)
    expect(outcome.type).toBe('missing_code')
    if (outcome.type === 'missing_code') {
      expect(outcome.html).toContain('No authorization code received.')
    }
  })

  test('success is a 200 page that closes the tab', () => {
    const outcome = xaaIdpCallbackResponse('/callback', { code: 'c', state: 's' }, 's')
    expect(outcome.status).toBe(200)
    if (outcome.type === 'code') {
      expect(outcome.html).toContain('<h1>Sign-in complete</h1>')
      expect(outcome.html).toContain('window.close()')
    } else {
      throw new Error(`unexpected ${outcome.type}`)
    }
  })
})
