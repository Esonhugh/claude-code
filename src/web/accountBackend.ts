import { readFile, rm } from 'fs/promises'
import { installOAuthTokens } from '../cli/handlers/auth.js'
import { performLogout } from '../commands/logout/logout.js'
import {
  clearGeminiAuthCaches,
  getGeminiAuthPath,
  saveGeminiAuth,
} from '../services/gemini-auth/storage.js'
import { isOAuthTokenExpired } from '../services/oauth/client.js'
import { OAuthService } from '../services/oauth/index.js'
import { loginOpenAIWithOAuth } from '../services/openai-oauth/client.js'
import { getOpenAIAuthPath, saveOpenAIApiKey, saveOpenAIAuth } from '../services/openai-oauth/storage.js'
import type { OpenAIAuthDotJson } from '../services/openai-oauth/types.js'
import type { OAuthTokens } from '../services/oauth/types.js'
import {
  DEFAULT_GEMINI_BASE_URL,
  getAnthropicApiKeyWithSource,
  getApiKeyFromConfigOrMacOSKeychain,
  getAuthTokenSource,
  getChatGPTOAuthInfo,
  getClaudeAIOAuthTokens,
  getGeminiAuthInfo,
  getOauthAccountInfo,
  getOpenAIApiKey,
  getOpenAIAuthInfo,
  getSubscriptionName,
  isUsing3PServices,
  removeApiKey,
  saveApiKey,
} from '../utils/auth.js'
import {
  type AccountInfo,
  getGlobalConfig,
  resetGlobalConfigCache,
  saveGlobalConfig,
} from '../utils/config.js'
import { clearServedModelCatalogCache } from '../utils/model/servedModelCatalog.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { getInitialSettings, updateSettingsForSource } from '../utils/settings/settings.js'
import { getSecureStorage } from '../utils/secureStorage/index.js'
import { resetSettingsCache } from '../utils/settings/settingsCache.js'
import type { SettingsJson } from '../utils/settings/types.js'
import type {
  AccountBackend,
  AccountStatus,
  AuthProvider,
  KeyInfo,
  OAuthFlow,
  OAuthProvider,
  WebSettings,
} from './account.js'

const BASE_URL_ENV: Record<AuthProvider, string> = {
  anthropic: 'ANTHROPIC_BASE_URL',
  openai: 'OPENAI_BASE_URL',
  gemini: 'GEMINI_BASE_URL',
}
// Env credentials outrank stored ones, so a switch made from the page drops
// them from this process; sessions started afterwards inherit the result.
const ENV_CREDENTIALS: Record<AuthProvider, string[]> = {
  anthropic: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  openai: ['OPENAI_API_KEY', 'OPENAI_AUTH_TOKEN'],
  gemini: ['GEMINI_API_KEY'],
}
const OAUTH_SOURCES = new Set([
  'claude.ai',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CCR_OAUTH_TOKEN_FILE',
])

/** The last four characters, shown as `····wxyz`; nothing for a key too short to spare them. */
export function keyTail(key: string): string | undefined {
  return key.length < 12 ? undefined : key.slice(-4)
}

function clearAuthCaches(): void {
  getClaudeAIOAuthTokens.cache.clear?.()
  getApiKeyFromConfigOrMacOSKeychain.cache.clear?.()
  getOpenAIAuthInfo.cache.clear?.()
  getChatGPTOAuthInfo.cache.clear?.()
  getOpenAIApiKey.cache.clear?.()
  clearGeminiAuthCaches()
  clearServedModelCatalogCache()
}

function dropGlobalConfigEnvKeys(names: readonly string[]): void {
  try {
    const globalEnv = getGlobalConfig().env
    if (globalEnv && names.some(name => name in globalEnv)) {
      saveGlobalConfig(current => {
        if (!current.env) return current
        const nextEnv = { ...current.env }
        for (const name of names) delete nextEnv[name]
        return { ...current, env: Object.keys(nextEnv).length ? nextEnv : undefined }
      })
    }
  } catch {
    // Best-effort cleanup of legacy global config env keys.
  }
}

function setSettingsProviderFlags(
  patch: Partial<Record<'CLAUDE_CODE_USE_OPENAI' | 'CLAUDE_CODE_USE_GEMINI', '1' | undefined>>,
): void {
  try {
    resetSettingsCache()
    const env = getInitialSettings().env
    const dirty = (Object.entries(patch) as [
      'CLAUDE_CODE_USE_OPENAI' | 'CLAUDE_CODE_USE_GEMINI',
      '1' | undefined,
    ][]).some(([key, value]) => env?.[key] !== value)
    if (dirty) {
      updateSettingsForSource('userSettings', { env: patch } as SettingsJson)
    }
  } catch {
    // Best-effort: process.env already reflects the switched provider.
  }
  const cleared = (Object.entries(patch) as [
    'CLAUDE_CODE_USE_OPENAI' | 'CLAUDE_CODE_USE_GEMINI',
    '1' | undefined,
  ][])
    .filter(([, value]) => value === undefined)
    .map(([key]) => key)
  if (cleared.length) dropGlobalConfigEnvKeys(cleared)
}

function useProvider(provider: AuthProvider): void {
  if (provider === 'openai') {
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    delete process.env.CLAUDE_CODE_USE_GEMINI
    setSettingsProviderFlags({
      CLAUDE_CODE_USE_OPENAI: '1',
      CLAUDE_CODE_USE_GEMINI: undefined,
    })
  } else if (provider === 'gemini') {
    process.env.CLAUDE_CODE_USE_GEMINI = '1'
    delete process.env.CLAUDE_CODE_USE_OPENAI
    setSettingsProviderFlags({
      CLAUDE_CODE_USE_OPENAI: undefined,
      CLAUDE_CODE_USE_GEMINI: '1',
    })
  } else {
    delete process.env.CLAUDE_CODE_USE_OPENAI
    delete process.env.CLAUDE_CODE_USE_GEMINI
    setSettingsProviderFlags({
      CLAUDE_CODE_USE_OPENAI: undefined,
      CLAUDE_CODE_USE_GEMINI: undefined,
    })
  }
}

function dropEnvCredentials(provider: AuthProvider): void {
  const names = ENV_CREDENTIALS[provider]
  for (const name of names) delete process.env[name]
  try {
    resetSettingsCache()
    const userEnv = getInitialSettings().env
    if (userEnv && names.some(name => name in userEnv)) {
      const patch = Object.fromEntries(names.map(name => [name, undefined])) as Record<string, undefined>
      updateSettingsForSource('userSettings', { env: patch } as unknown as SettingsJson)
    }
  } catch {
    // Best-effort cleanup of persisted settings.env credentials.
  }
  dropGlobalConfigEnvKeys(names)
}

/** The key `claude -p` would send: the env token/key first, then the `/login` one. */
function anthropicKey(): { key: string | null; source: string } | undefined {
  if (process.env.ANTHROPIC_AUTH_TOKEN) {
    return { key: process.env.ANTHROPIC_AUTH_TOKEN, source: 'ANTHROPIC_AUTH_TOKEN' }
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return { key: process.env.ANTHROPIC_API_KEY, source: 'ANTHROPIC_API_KEY' }
  }
  try {
    const { key, source } = getAnthropicApiKeyWithSource({ skipRetrievingKeyFromApiKeyHelper: true })
    if (source === 'none') return undefined
    const isStored = source === '/login managed key'
    return { key, source: isStored && readParked().anthropicKeyFromWeb ? 'web' : source }
  } catch {
    if (process.env.NODE_ENV !== 'test') {
      try {
        const saved = storedAnthropicKey()
        if (saved) return { key: saved, source: readParked().anthropicKeyFromWeb ? 'web' : 'config' }
      } catch {
        // Config access not yet enabled.
      }
    }
    return undefined
  }
}

function openaiKey(): { key: string; source: string } | undefined {
  if (process.env.OPENAI_AUTH_TOKEN) return { key: process.env.OPENAI_AUTH_TOKEN, source: 'OPENAI_AUTH_TOKEN' }
  if (process.env.OPENAI_API_KEY) return { key: process.env.OPENAI_API_KEY, source: 'OPENAI_API_KEY' }
  const info = getOpenAIAuthInfo()
  return info && !info.isChatGPT ? { key: info.accessToken, source: '~/.codex/auth.json' } : undefined
}

function geminiKey(): { key: string; source: string; baseUrl: string } | undefined {
  const info = getGeminiAuthInfo()
  if (!info) return undefined
  return {
    key: info.apiKey,
    source: info.source === 'env' ? 'GEMINI_API_KEY' : '~/.gemini/auth.json',
    baseUrl: info.baseUrlSource === 'default' || info.baseUrl === DEFAULT_GEMINI_BASE_URL ? '' : info.baseUrl,
  }
}

function parkedKeyOf(provider: AuthProvider): keyof Pick<Parked, 'anthropicKey' | 'openaiKey' | 'geminiKey'> {
  return provider === 'anthropic' ? 'anthropicKey' : provider === 'openai' ? 'openaiKey' : 'geminiKey'
}

function keyInfo(
  provider: AuthProvider,
  found: { key: string | null; source: string; baseUrl?: string } | undefined,
): KeyInfo {
  const parked = readParked()[parkedKeyOf(provider)]
  found ??= parked ? { key: parked, source: 'saved' } : undefined
  const envBaseUrl = process.env[BASE_URL_ENV[provider]] ?? ''
  const effectiveBaseUrl =
    envBaseUrl && !(provider === 'gemini' && envBaseUrl.replace(/\/+$/, '') === DEFAULT_GEMINI_BASE_URL)
      ? envBaseUrl
      : found?.baseUrl ?? ''
  return {
    provider,
    base_url: effectiveBaseUrl,
    ...(found && { source: found.source, ...(found.key && { tail: keyTail(found.key) }) }),
  }
}

/**
 * The CLI uses one credential per provider: a Claude sign-in or an Anthropic key,
 * a ChatGPT sign-in or an OpenAI key in ~/.codex/auth.json, and a Gemini key in
 * ~/.gemini/auth.json. The page's Auth menu switches between them, so the one it
 * switches away from is parked here (in the secure store) and put back when the
 * page switches to it again.
 */
type Parked = {
  claude?: { oauth: OAuthTokens; account?: AccountInfo }
  anthropicKey?: string
  anthropicKeyFromWeb?: boolean
  chatgpt?: OpenAIAuthDotJson
  openaiKey?: string
  geminiKey?: string
}
const PARKED = 'webParkedCredentials'

type StoreData = Record<string, unknown> & { claudeAiOauth?: OAuthTokens; [PARKED]?: Parked }
const store = getSecureStorage as unknown as () => { read(): StoreData | null; update(data: StoreData): { success: boolean } }

function readParked(): Parked {
  return store().read()?.[PARKED] ?? {}
}

function writeParked(patch: Partial<Parked>): void {
  const data = store().read() ?? {}
  const next: Parked = { ...data[PARKED], ...patch }
  for (const k of Object.keys(next) as (keyof Parked)[]) if (next[k] === undefined) delete next[k]
  if (Object.keys(next).length) data[PARKED] = next
  else delete data[PARKED]
  if (!store().update(data).success) throw new Error('Could not save credentials')
}

function usableClaude(tokens: OAuthTokens | null | undefined): boolean {
  return !!tokens?.accessToken && (!!tokens.refreshToken || !isOAuthTokenExpired(tokens.expiresAt))
}

function storedAnthropicKey(): string | undefined {
  getApiKeyFromConfigOrMacOSKeychain.cache.clear?.()
  return getApiKeyFromConfigOrMacOSKeychain()?.key
}

async function readCodexAuth(): Promise<{ OPENAI_API_KEY?: string; auth_mode?: string; tokens?: unknown } | undefined> {
  try {
    return JSON.parse(await readFile(getOpenAIAuthPath(), 'utf-8'))
  } catch {
    return undefined
  }
}

async function readGeminiAuth(): Promise<{ GEMINI_API_KEY?: string; GEMINI_BASE_URL?: string } | undefined> {
  try {
    const parsed = JSON.parse(await readFile(getGeminiAuthPath(), 'utf-8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    return parsed as { GEMINI_API_KEY?: string; GEMINI_BASE_URL?: string }
  } catch {
    return undefined
  }
}

/** Moves the stored Claude sign-in aside, so a stored key becomes what sessions use. */
function parkClaude(): void {
  const data = store().read() ?? {}
  if (!data.claudeAiOauth) return
  writeParked({ claude: { oauth: data.claudeAiOauth, account: getGlobalConfig().oauthAccount } })
  const after = store().read() ?? {}
  delete after.claudeAiOauth
  store().update(after)
  saveGlobalConfig(current => ({ ...current, oauthAccount: undefined }))
}

async function parkAnthropicKey(): Promise<void> {
  const key = storedAnthropicKey()
  if (!key) return
  writeParked({ anthropicKey: key })
  await removeApiKey()
}

async function parkCodexAuth(): Promise<void> {
  const auth = await readCodexAuth()
  if (auth?.OPENAI_API_KEY) writeParked({ openaiKey: auth.OPENAI_API_KEY })
  else if (auth?.auth_mode === 'chatgpt') writeParked({ chatgpt: auth as OpenAIAuthDotJson })
}

/** Providers whose OAuth sign-in is stored or parked and still usable (unexpired, or refreshable). */
function savedOAuth(): OAuthProvider[] {
  const saved: OAuthProvider[] = []
  const parked = readParked()
  if (usableClaude(getClaudeAIOAuthTokens()) || usableClaude(parked.claude?.oauth)) saved.push('anthropic')
  if (getChatGPTOAuthInfo() || parked.chatgpt?.tokens?.access_token) saved.push('openai')
  return saved
}

async function status(): Promise<AccountStatus> {
  clearAuthCaches()
  const anthropic = anthropicKey()
  const openai = openaiKey()
  const gemini = geminiKey()
  const keys = [keyInfo('anthropic', anthropic), keyInfo('openai', openai), keyInfo('gemini', gemini)]
  const oauth = savedOAuth()
  const apiProvider = getAPIProvider()
  if (apiProvider === 'gemini') {
    if (gemini) return { kind: 'apikey', provider: 'gemini', source: gemini.source, keys, oauth }
    return { kind: null, provider: 'gemini', keys, oauth }
  }
  if (apiProvider === 'openai') {
    const chatgpt = getChatGPTOAuthInfo()
    if (openai) return { kind: 'apikey', provider: 'openai', source: openai.source, keys, oauth }
    if (chatgpt) {
      return {
        kind: 'chatgpt',
        provider: 'openai',
        name: chatgpt.accountName ?? chatgpt.email,
        plan: chatgpt.planDisplayName ? `ChatGPT ${chatgpt.planDisplayName}` : 'ChatGPT',
        keys,
        oauth,
      }
    }
    return { kind: null, provider: 'openai', keys, oauth }
  }
  if (anthropic?.source === 'ANTHROPIC_API_KEY') {
    return { kind: 'apikey', provider: 'anthropic', source: anthropic.source, keys, oauth }
  }
  const token = getAuthTokenSource()
  if (OAUTH_SOURCES.has(token.source)) {
    const account = getOauthAccountInfo()
    return {
      kind: 'claude',
      provider: 'anthropic',
      name: account?.displayName ?? account?.emailAddress,
      plan: getSubscriptionName(),
      keys,
      oauth,
    }
  }
  if (anthropic) return { kind: 'apikey', provider: 'anthropic', source: anthropic.source, keys, oauth }
  // The rest of what `claude auth status` counts as logged in: ANTHROPIC_AUTH_TOKEN, an apiKeyHelper, a cloud provider.
  if (token.hasToken) return { kind: 'apikey', provider: 'anthropic', source: token.source, keys, oauth }
  if (isUsing3PServices()) return { kind: 'apikey', provider: 'anthropic', source: apiProvider, keys, oauth }
  return { kind: null, provider: 'anthropic', keys, oauth }
}

async function useApiKey(provider: AuthProvider, key: string | undefined): Promise<void> {
  const parked = readParked()[parkedKeyOf(provider)]
  // Without a new key this is a switch to the key already in use, or the parked one.
  const next = key || parked
  if (next && provider === 'anthropic') {
    parkClaude()
    await saveApiKey(next)
    writeParked({ anthropicKey: undefined, ...(key ? { anthropicKeyFromWeb: true } : {}) })
  } else if (next && provider === 'openai') {
    if ((await readCodexAuth())?.auth_mode === 'chatgpt') await parkCodexAuth()
    await saveOpenAIApiKey(next)
    writeParked({ openaiKey: undefined })
  } else if (next && provider === 'gemini') {
    const existing = await readGeminiAuth()
    const baseUrl = process.env.GEMINI_BASE_URL || existing?.GEMINI_BASE_URL
    await saveGeminiAuth({ apiKey: next, ...(baseUrl ? { baseUrl } : {}) })
    writeParked({ geminiKey: undefined })
  }
  if (next) dropEnvCredentials(provider)
  useProvider(provider)
  clearAuthCaches()
}

async function removeStoredApiKey(provider: AuthProvider): Promise<void> {
  writeParked({
    [parkedKeyOf(provider)]: undefined,
    ...(provider === 'anthropic' ? { anthropicKeyFromWeb: undefined } : {}),
  })
  if (provider === 'anthropic') {
    await removeApiKey()
  } else if (provider === 'gemini') {
    await rm(getGeminiAuthPath(), { force: true })
  } else {
    const auth = await readCodexAuth()
    if (auth && !auth.tokens && auth.OPENAI_API_KEY) {
      // auth.json holds only the key here; a ChatGPT login stays.
      await rm(getOpenAIAuthPath(), { force: true })
    }
  }
  dropEnvCredentials(provider)
  clearAuthCaches()
}

async function setBaseUrl(provider: AuthProvider, url: string): Promise<void> {
  const name = BASE_URL_ENV[provider]
  const envChanged = (process.env[name] ?? '') !== url
  if (envChanged) {
    // `undefined` deletes the key (updateSettingsForSource's merge rule).
    const { error } = updateSettingsForSource('userSettings', {
      env: { [name]: url || undefined },
    } as SettingsJson)
    if (error) throw error
    if (url) process.env[name] = url
    else delete process.env[name]
  }
  dropGlobalConfigEnvKeys([name])
  if (provider === 'gemini') {
    const existing = await readGeminiAuth()
    if (existing?.GEMINI_API_KEY) {
      const target = url || DEFAULT_GEMINI_BASE_URL
      if (existing.GEMINI_BASE_URL !== target) {
        await saveGeminiAuth({ apiKey: existing.GEMINI_API_KEY, baseUrl: url || undefined })
      }
    }
  }
  clearAuthCaches()
}

function startOAuth(provider: OAuthProvider): OAuthFlow {
  let gotUrls!: (urls: { url: string; manualUrl: string }) => void
  const urls = new Promise<{ url: string; manualUrl: string }>(resolve => {
    gotUrls = resolve
  })
  const finish = () => {
    dropEnvCredentials(provider)
    useProvider(provider)
    clearAuthCaches()
  }
  if (provider === 'anthropic') {
    const service = new OAuthService()
    const done = service
      .startOAuthFlow(
        async (manualUrl, automaticUrl) => gotUrls({ url: automaticUrl ?? manualUrl, manualUrl }),
        { loginWithClaudeAi: true, skipBrowserOpen: true },
      )
      .then(async tokens => {
        // installOAuthTokens clears the store and the key first, like `/login`.
        const parked = readParked()
        const key = storedAnthropicKey()
        await installOAuthTokens(tokens)
        writeParked({ ...parked, ...(key && { anthropicKey: key }), claude: undefined })
      })
      .then(finish)
      .finally(() => service.cleanup())
    return {
      urls: Promise.race([urls, done.then(() => Promise.reject(new Error('Login ended early')))]),
      done,
      submit: code => {
        const [authorizationCode, state] = code.split('#')
        if (!authorizationCode || !state) throw new Error('Paste the whole code, including the part after #')
        service.handleManualAuthCodeInput({ authorizationCode, state })
      },
      cancel: () => service.cleanup(),
    }
  }
  let submit!: (url: string) => void
  let cancel!: () => void
  const manualCallback = new Promise<string>((resolve, reject) => {
    submit = resolve
    cancel = () => reject(new Error('Login cancelled'))
  })
  manualCallback.catch(() => {})
  // The login rewrites auth.json; a key saved there is parked when it succeeds.
  const keyBefore = readCodexAuth().then(auth => auth?.OPENAI_API_KEY)
  const done = loginOpenAIWithOAuth({
    openBrowser: async () => {},
    onAuthUrl: url => gotUrls({ url, manualUrl: url }),
    manualCallback,
  })
    .then(async () => writeParked({ openaiKey: (await keyBefore) ?? readParked().openaiKey, chatgpt: undefined }))
    .then(finish)
  return {
    urls: Promise.race([urls, done.then(() => Promise.reject(new Error('Login ended early')))]),
    done,
    submit,
    cancel,
  }
}

async function useOAuth(provider: OAuthProvider): Promise<void> {
  if (!savedOAuth().includes(provider)) throw new Error('No saved sign-in for this provider')
  const parked = readParked()
  if (provider === 'anthropic' && parked.claude) {
    await parkAnthropicKey()
    const data = store().read() ?? {}
    data.claudeAiOauth = parked.claude.oauth
    if (!store().update(data).success) throw new Error('Could not save credentials')
    saveGlobalConfig(current => ({ ...current, oauthAccount: parked.claude!.account }))
    writeParked({ claude: undefined })
  } else if (provider === 'openai' && parked.chatgpt && !getChatGPTOAuthInfo()) {
    await parkCodexAuth()
    await saveOpenAIAuth(parked.chatgpt)
    writeParked({ chatgpt: undefined })
  }
  // Same end state as finishing a new login for `provider`.
  dropEnvCredentials(provider)
  useProvider(provider)
  clearAuthCaches()
}

async function logout(): Promise<void> {
  const apiProvider = getAPIProvider()
  const provider: AuthProvider =
    apiProvider === 'gemini' ? 'gemini' : apiProvider === 'openai' ? 'openai' : 'anthropic'
  if (provider === 'openai') await rm(getOpenAIAuthPath(), { force: true })
  else if (provider === 'gemini') await rm(getGeminiAuthPath(), { force: true })
  else {
    // Signing out drops the active sign-in only; the parked ones stay switchable.
    const parked = readParked()
    delete parked.anthropicKeyFromWeb
    await performLogout({ clearOnboarding: false })
    writeParked(parked)
  }
  dropEnvCredentials(provider)
  clearAuthCaches()
}

async function readSettings(): Promise<WebSettings> {
  resetSettingsCache()
  resetGlobalConfigCache()
  const settings = getInitialSettings()
  return {
    uiName: settings.uiName ?? '',
    features: {
      autoCompact: getGlobalConfig().autoCompactEnabled !== false,
      gitInstructions: settings.includeGitInstructions === true,
      memoryExtraction: (settings.memory?.extraction ?? 'off') !== 'off',
      agentSummary: (settings.agentSummary ?? 'full') !== 'off',
      promptSuggestions: settings.promptSuggestionEnabled !== false,
    },
    daybreak: settings.daybreak ?? 'off',
  }
}

const writeSettings: AccountBackend['writeSettings'] = async ({ uiName, features = {}, daybreak }) => {
  const patch: SettingsJson = {}
  if (daybreak !== undefined) patch.daybreak = daybreak
  if (uiName !== undefined) patch.uiName = uiName || undefined
  if (features.gitInstructions !== undefined) patch.includeGitInstructions = features.gitInstructions
  if (features.memoryExtraction !== undefined) {
    patch.memory = { extraction: features.memoryExtraction ? 'sessionEnd' : 'off' }
  }
  if (features.agentSummary !== undefined) patch.agentSummary = features.agentSummary ? 'full' : 'off'
  if (features.promptSuggestions !== undefined) patch.promptSuggestionEnabled = features.promptSuggestions
  if (Object.keys(patch).length) {
    const { error } = updateSettingsForSource('userSettings', patch)
    if (error) throw error
  }
  const autoCompact = features.autoCompact
  if (autoCompact !== undefined) {
    saveGlobalConfig(current => ({ ...current, autoCompactEnabled: autoCompact }))
  }
}

/** The account and settings calls `/login`, `/logout` and `/config` make, in this process. */
export function localAccountBackend(): AccountBackend {
  return {
    status,
    useApiKey,
    removeApiKey: removeStoredApiKey,
    setBaseUrl,
    startOAuth,
    useOAuth,
    logout,
    readSettings,
    writeSettings,
    usage: async () => (await import('../cli/hostControlRequests.js')).buildUsageResponse(),
  }
}
