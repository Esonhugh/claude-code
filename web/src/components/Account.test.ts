import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import {
  AccountCard,
  ApiKeyDialog,
  LoginGate,
  baseHost,
  isValidApiKeyInput,
  isValidBaseUrl,
  keyName,
  type AccountApi,
} from './Account'
import type { T } from './ui'

;(globalThis as { React?: unknown }).React ??= React

const t: T = ((key: string, vars?: Record<string, string>) =>
  vars ? `${key}:${JSON.stringify(vars)}` : key) as T

function makeApi(overrides: Partial<AccountApi> = {}): AccountApi {
  return {
    account: {
      kind: 'apikey',
      provider: 'anthropic',
      source: '/login managed key',
      keys: [
        { provider: 'anthropic', base_url: 'https://gateway.example', source: '/login managed key', tail: 'wxyz' },
        { provider: 'openai', base_url: '', source: undefined },
        { provider: 'gemini', base_url: 'https://gemini-proxy.example/', source: '~/.gemini/auth.json', tail: 'abcd' },
      ],
      oauth: ['anthropic'],
    },
    flash: undefined,
    login: () => {},
    useKey: () => {},
    submitCode: async () => {},
    cancel: async () => {},
    logout: async () => {},
    saveKey: async () => {},
    removeKey: async () => {},
    copied: () => {},
    ...overrides,
  }
}

describe('Account UI helpers and components', () => {
  it('validates gateway base URLs and token68 API keys consistently with server schemas', () => {
    expect(isValidBaseUrl('')).toBe(true)
    expect(isValidBaseUrl('http://127.0.0.1:8787')).toBe(true)
    expect(isValidBaseUrl('https://api.openai.com/v1')).toBe(true)
    expect(isValidBaseUrl('ftp://invalid.example')).toBe(false)
    expect(isValidBaseUrl('https://user:pw@invalid.example')).toBe(false)
    expect(isValidBaseUrl('https://invalid.example/?q=1')).toBe(false)
    expect(isValidBaseUrl('https://invalid.example/#hash')).toBe(false)

    expect(isValidApiKeyInput('')).toBe(true)
    expect(isValidApiKeyInput('sk-ant-api03-abc_123')).toBe(true)
    expect(isValidApiKeyInput('gw.id_01:secret+tok/v1=')).toBe(true)
    expect(isValidApiKeyInput('bad space')).toBe(false)
    expect(isValidApiKeyInput('bad";quote')).toBe(false)
    expect(isValidApiKeyInput('a'.repeat(513))).toBe(false)

    expect(baseHost('anthropic', '')).toBe('api.anthropic.com')
    expect(baseHost('openai', '')).toBe('api.openai.com/v1')
    expect(baseHost('gemini', 'https://gemini-proxy.example///')).toBe('gemini-proxy.example')
    expect(keyName('gemini')).toBe('Gemini API key')
  })

  it('renders AccountCard signed-in, signed-out, and flash status states', () => {
    const signedOutHtml = renderToStaticMarkup(
      React.createElement(AccountCard, {
        t,
        api: makeApi({ account: { kind: null, provider: 'anthropic', keys: [], oauth: [] }, flash: 'savedAndUsing' }),
        onKeyDialog: () => {},
        onDialog: () => {},
      }),
    )
    expect(signedOutHtml).toContain('acctSignedOut')
    expect(signedOutHtml).toContain('role="status">savedAndUsing')

    const claudeHtml = renderToStaticMarkup(
      React.createElement(AccountCard, {
        t,
        api: makeApi({
          account: {
            kind: 'claude',
            provider: 'anthropic',
            name: 'Alice',
            plan: 'Claude Max',
            keys: [],
            oauth: ['anthropic'],
          },
        }),
        onKeyDialog: () => {},
        onDialog: () => {},
      }),
    )
    expect(claudeHtml).toContain('>A</span>')
    expect(claudeHtml).toContain('<b>Alice</b>')
    expect(claudeHtml).toContain('<small>Claude Max</small>')
  })

  it('renders ApiKeyDialog with provider switch radios, saved tail hint, remove button, and Base URL input', () => {
    const renderWithDocument = (element: React.ReactElement) => {
      const origDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
      try {
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: { activeElement: null },
        })
        return renderToStaticMarkup(element)
      } finally {
        if (origDoc) Object.defineProperty(globalThis, 'document', origDoc)
        else Reflect.deleteProperty(globalThis, 'document')
      }
    }

    const html = renderWithDocument(
      React.createElement(ApiKeyDialog, {
        t,
        api: makeApi(),
        provider: 'anthropic',
        onClose: () => {},
      }),
    )
    expect(html).toContain('id="apikey-form"')
    expect(html).toContain('role="radio" aria-checked="true">Anthropic</button>')
    expect(html).toContain('role="radio" aria-checked="false">OpenAI</button>')
    expect(html).toContain('role="radio" aria-checked="false">Gemini</button>')
    expect(html).toContain('id="ak-key"')
    expect(html).toContain('apiKeyKeep:{&quot;tail&quot;:&quot;wxyz&quot;}')
    expect(html).toContain('id="ak-base"')
    expect(html).toContain('value="https://gateway.example"')
    expect(html).toContain('removeKey')

    const unsetOpenAiHtml = renderWithDocument(
      React.createElement(ApiKeyDialog, {
        t,
        api: makeApi(),
        provider: 'openai',
        onClose: () => {},
      }),
    )
    expect(unsetOpenAiHtml).toContain('placeholder="sk-…"')
    expect(unsetOpenAiHtml).not.toContain('removeKey')
  })

  it('renders LoginGate signed-out options and OAuth manual-code fallback forms', () => {
    const signedOutGate = renderToStaticMarkup(
      React.createElement(LoginGate, {
        t,
        api: makeApi({ account: { kind: null, provider: 'anthropic', keys: [], oauth: [] } }),
        onKeyDialog: () => {},
      }),
    )
    expect(signedOutGate).toContain('signInClaude')
    expect(signedOutGate).toContain('signInChatgpt')
    expect(signedOutGate).toContain('Anthropic API key')
    expect(signedOutGate).toContain('OpenAI API key')
    expect(signedOutGate).toContain('Gemini API key')

    const pendingChatgptGate = renderToStaticMarkup(
      React.createElement(LoginGate, {
        t,
        api: makeApi({
          account: {
            kind: null,
            provider: 'openai',
            keys: [],
            oauth: [],
            pending: {
              provider: 'openai',
              url: 'https://auth.openai.com/oauth/authorize?state=s',
              manual_url: 'https://auth.openai.com/oauth/authorize?state=s',
            },
          },
        }),
        onKeyDialog: () => {},
      }),
    )
    expect(pendingChatgptGate).toContain('id="login-manual"')
    expect(pendingChatgptGate).toContain('id="login-code"')
    expect(pendingChatgptGate).toContain('http://localhost:1455/auth/callback?code=…')
  })

  it('provides apiKeyInvalid translations in all locales', async () => {
    for (const lang of ['en', 'zh-Hans', 'zh-Hant']) {
      const source = await Bun.file(new URL(`../locales/${lang}.json`, import.meta.url)).text()
      const messages = JSON.parse(source) as Record<string, string>
      expect(messages.apiKeyInvalid).toBeTruthy()
      expect(source.match(/^  "apiKeyInvalid":/gm)).toHaveLength(1)
    }
  })
})
