import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk'
import type { OpenAITurnScope } from './openai-turn-scope.js'
import { randomUUID } from 'crypto'
import type { GoogleAuth } from 'google-auth-library'
import {
  checkAndRefreshOAuthTokenIfNeeded,
  getAnthropicApiKey,
  getApiKeyFromApiKeyHelper,
  getClaudeAIOAuthTokens,
  getConfiguredCustomHeadersHelper,
  getCustomHeadersFromHelper,
  getCustomHeadersFromHelperCached,
  getGeminiAuthInfo,
  getOpenAIApiKey,
  isClaudeAISubscriber,
  refreshAndGetAwsCredentials,
  refreshGcpCredentialsIfNeeded,
} from 'src/utils/auth.js'
import { getUserAgent } from 'src/utils/http.js'
import { getClientVersions } from '../../utils/settings/settings.js'
import { getSmallFastModel } from 'src/utils/model/model.js'
import {
  getAPIProvider,
  isFirstPartyAnthropicBaseUrl,
} from 'src/utils/model/providers.js'
import { getProxyFetchOptions } from 'src/utils/proxy.js'
import {
  getIsNonInteractiveSession,
  getSessionId,
} from '../../bootstrap/state.js'
import { getOauthConfig } from '../../constants/oauth.js'
import { isDebugToStdErr, logForDebugging } from '../../utils/debug.js'
import {
  getAWSRegion,
  getVertexRegionForModel,
  isEnvTruthy,
} from '../../utils/envUtils.js'
import { parseNumericEnvVar } from '../../utils/envValidation.js'
import { isAnt } from 'src/utils/userType.js'
import { checkAndRefreshOpenAITokenIfNeeded } from '../openai-oauth/refresh.js'
import {
  decodeRequestBody,
  patchCchInRequestBody,
} from './cchAttestation.js'
import { createGeminiCompatClient } from './gemini-compat.js'
import { createOpenAICompatClient } from './openai-compat.js'


/**
 * Environment variables for different client types:
 *
 * Direct API:
 * - ANTHROPIC_API_KEY: Required for direct API access
 *
 * AWS Bedrock:
 * - AWS credentials configured via aws-sdk defaults
 * - AWS_REGION or AWS_DEFAULT_REGION: Sets the AWS region for all models (default: us-east-1)
 * - ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION: Optional. Override AWS region specifically for the small fast model (Haiku)
 *
 * Foundry (Azure):
 * - ANTHROPIC_FOUNDRY_RESOURCE: Your Azure resource name (e.g., 'my-resource')
 *   For the full endpoint: https://{resource}.services.ai.azure.com/anthropic/v1/messages
 * - ANTHROPIC_FOUNDRY_BASE_URL: Optional. Alternative to resource - provide full base URL directly
 *   (e.g., 'https://my-resource.services.ai.azure.com')
 *
 * Authentication (one of the following):
 * - ANTHROPIC_FOUNDRY_API_KEY: Your Microsoft Foundry API key (if using API key auth)
 * - Azure AD authentication: If no API key is provided, uses DefaultAzureCredential
 *   which supports multiple auth methods (environment variables, managed identity,
 *   Azure CLI, etc.). See: https://docs.microsoft.com/en-us/javascript/api/@azure/identity
 *
 * Vertex AI:
 * - Model-specific region variables (highest priority):
 *   - VERTEX_REGION_CLAUDE_3_5_HAIKU: Region for Claude 3.5 Haiku model
 *   - VERTEX_REGION_CLAUDE_HAIKU_4_5: Region for Claude Haiku 4.5 model
 *   - VERTEX_REGION_CLAUDE_3_5_SONNET: Region for Claude 3.5 Sonnet model
 *   - VERTEX_REGION_CLAUDE_3_7_SONNET: Region for Claude 3.7 Sonnet model
 * - CLOUD_ML_REGION: Optional. The default GCP region to use for all models
 *   If specific model region not specified above
 * - ANTHROPIC_VERTEX_PROJECT_ID: Required. Your GCP project ID
 * - Standard GCP credentials configured via google-auth-library
 *
 * Priority for determining region:
 * 1. Hardcoded model-specific environment variables
 * 2. Global CLOUD_ML_REGION variable
 * 3. Default region from config
 * 4. Fallback region (us-east5)
 */

function createStderrLogger(): ClientOptions['logger'] {
  return {
    error: (msg, ...args) =>
      // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
      console.error('[Anthropic SDK ERROR]', msg, ...args),
    // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
    warn: (msg, ...args) => console.error('[Anthropic SDK WARN]', msg, ...args),
    // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
    info: (msg, ...args) => console.error('[Anthropic SDK INFO]', msg, ...args),
    debug: (msg, ...args) =>
      // biome-ignore lint/suspicious/noConsole:: intentional console output -- SDK logger must use console
      console.error('[Anthropic SDK DEBUG]', msg, ...args),
  }
}

export async function getAnthropicClient({
  apiKey,
  maxRetries,
  model,
  fetchOverride,
  source,
  openAITurnScope,
}: {
  apiKey?: string
  maxRetries: number
  model?: string
  fetchOverride?: ClientOptions['fetch']
  source?: string
  openAITurnScope?: OpenAITurnScope
}): Promise<Anthropic> {
  const containerId = process.env.CLAUDE_CODE_CONTAINER_ID
  const remoteSessionId = process.env.CLAUDE_CODE_REMOTE_SESSION_ID
  const clientApp = process.env.CLAUDE_AGENT_SDK_CLIENT_APP
  const customHeaders = await resolveCustomHeaders(getIsNonInteractiveSession())
  const isClaudeAIOAuth =
    getAPIProvider() === 'firstParty' && isClaudeAISubscriber()
  const versions = getClientVersions()
  const defaultHeaders: { [key: string]: string } = mergeHeadersCaseInsensitive(
    {
      'x-app': 'cli',
      'User-Agent': getUserAgent(
        isClaudeAIOAuth
          ? versions.ClaudeOAuthClientVersion
          : versions.ClaudeApiClientVersion,
      ),
      // Anthropic SDK identity; third-party compat clients are not that SDK.
      ...(getAPIProvider() !== 'openai' &&
        getAPIProvider() !== 'gemini' && {
          'X-Stainless-Package-Version': versions.ClaudeSDKVersion,
        }),
      'X-Claude-Code-Session-Id': getSessionId(),
      ...(isClaudeAIOAuth && {
        'X-Stainless-Lang': 'js',
        'X-Stainless-Runtime': 'node',
        'X-Stainless-Runtime-Version': 'v26.12.1',
        'X-Stainless-Retry-Count': '0',
        'X-Stainless-Timeout': '600',
      }),
    },
    customHeaders,
  )
  if (containerId) {
    defaultHeaders['x-claude-remote-container-id'] = containerId
  }
  if (remoteSessionId) {
    defaultHeaders['x-claude-remote-session-id'] = remoteSessionId
  }
  // SDK consumers can identify their app/library for backend analytics
  if (clientApp) {
    defaultHeaders['x-client-app'] = clientApp
  }

  const hasCustomAuthorization = Object.keys(customHeaders).some(
    k => k.toLowerCase() === 'authorization',
  )
  // Log API client configuration for HFI debugging
  logForDebugging(
    `[API:request] Creating client, ANTHROPIC_CUSTOM_HEADERS present: ${!!process.env.ANTHROPIC_CUSTOM_HEADERS}, customHeadersHelper present: ${!!getConfiguredCustomHeadersHelper()}, has Authorization header: ${hasCustomAuthorization}`,
  )

  // Add additional protection header if enabled via env var
  const additionalProtectionEnabled = isEnvTruthy(
    process.env.CLAUDE_CODE_ADDITIONAL_PROTECTION,
  )
  if (additionalProtectionEnabled) {
    defaultHeaders['x-anthropic-additional-protection'] = 'true'
  }

  logForDebugging('[API:auth] OAuth token check starting')
  await checkAndRefreshOAuthTokenIfNeeded()
  logForDebugging('[API:auth] OAuth token check complete')

  if (!isClaudeAISubscriber()) {
    await configureApiKeyHeaders(defaultHeaders, getIsNonInteractiveSession())
  }

  const resolvedFetch = buildFetch(fetchOverride, source)

  const parsedApiTimeout = parseNumericEnvVar(process.env.API_TIMEOUT_MS)
  const parsedStreamIdleTimeout = parseNumericEnvVar(
    process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS,
  )
  const defaultSdkTimeout = Math.max(
    600 * 1000,
    parsedStreamIdleTimeout > 0 ? parsedStreamIdleTimeout : 0,
  )
  if (process.env.CLAUDE_CODE_SSH_PROXY_TOKEN) {
    defaultHeaders['x-claude-ssh-proxy-token'] =
      process.env.CLAUDE_CODE_SSH_PROXY_TOKEN
  }

  const ARGS = {
    defaultHeaders,
    maxRetries,
    timeout: parsedApiTimeout > 0 ? parsedApiTimeout : defaultSdkTimeout,
    dangerouslyAllowBrowser: true,
    fetchOptions: getProxyFetchOptions({
      forAnthropicAPI: true,
    }) as ClientOptions['fetchOptions'],
    ...(resolvedFetch && {
      fetch: resolvedFetch,
    }),
  }
  if (getAPIProvider() === 'openai') {
    const openAITunnel = Boolean(
      process.env.CLAUDE_CODE_OPENAI_UNIX_SOCKET ||
        process.env.CLAUDE_CODE_SSH_PROXY_URL,
    )
    if (!openAITunnel) {
      logForDebugging('[API:auth] OpenAI OAuth token check starting')
      await checkAndRefreshOpenAITokenIfNeeded()
      logForDebugging('[API:auth] OpenAI OAuth token check complete')
    }
    const openaiKey = openAITunnel
      ? process.env.CLAUDE_CODE_SSH_PROXY_TOKEN || 'ssh-openai-placeholder'
      : getOpenAIApiKey()
    if (!openaiKey) {
      throw new Error(
        'CLAUDE_CODE_USE_OPENAI=1 but no OpenAI OAuth credentials found. ' +
        'Run /login in an interactive session to sign in with OpenAI.',
      )
    }
    logForDebugging('[API:auth] Using OpenAI-compatible client')
    return createOpenAICompatClient({
      apiKey: openaiKey,
      maxRetries,
      timeout: ARGS.timeout,
      defaultHeaders,
      promptCacheKey: openAITurnScope?.identity.promptCacheKey ?? getSessionId(),
      turnScope: openAITurnScope,
      enableWebSocket: true,
    })
  }
  if (getAPIProvider() === 'gemini') {
    const geminiTunnel = Boolean(
      process.env.CLAUDE_CODE_GEMINI_UNIX_SOCKET ||
        process.env.CLAUDE_CODE_SSH_PROXY_URL,
    )
    const geminiAuth = geminiTunnel ? null : getGeminiAuthInfo()
    if (!geminiTunnel && !geminiAuth) {
      throw new Error(
        'CLAUDE_CODE_USE_GEMINI=1 but no Gemini API key found. ' +
          'Set GEMINI_API_KEY or run /login in an interactive session to configure Gemini.',
      )
    }
    logForDebugging('[API:auth] Using Gemini-compatible client')
    return createGeminiCompatClient({
      apiKey: geminiTunnel
        ? process.env.CLAUDE_CODE_SSH_PROXY_TOKEN || 'ssh-gemini-placeholder'
        : geminiAuth!.apiKey,
      baseUrl: geminiTunnel ? undefined : geminiAuth!.baseUrl,
      maxRetries,
      timeout: ARGS.timeout,
      defaultHeaders,
      fetchOverride: resolvedFetch as typeof fetch | undefined,
      sessionKey: getSessionId(),
    })
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)) {
    const { AnthropicBedrock } = await import('@anthropic-ai/bedrock-sdk')
    // Use region override for small fast model if specified
    const awsRegion =
      model === getSmallFastModel() &&
      process.env.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION
        ? process.env.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION
        : getAWSRegion()

    // @ts-ignore - recovered code
    const bedrockArgs: ConstructorParameters<typeof AnthropicBedrock>[0] = {
      ...ARGS,
      awsRegion,
      ...(isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH) && {
        skipAuth: true,
      }),
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }

    // Add API key authentication if available
    if (process.env.AWS_BEARER_TOKEN_BEDROCK) {
      bedrockArgs.skipAuth = true
      // Add the Bearer token for Bedrock API key authentication
      bedrockArgs.defaultHeaders = {
        ...bedrockArgs.defaultHeaders,
        Authorization: `Bearer ${process.env.AWS_BEARER_TOKEN_BEDROCK}`,
      }
    } else if (!isEnvTruthy(process.env.CLAUDE_CODE_SKIP_BEDROCK_AUTH)) {
      // Refresh auth and get credentials with cache clearing
      const cachedCredentials = await refreshAndGetAwsCredentials()
      if (cachedCredentials) {
        // @ts-ignore - recovered code
        bedrockArgs.awsAccessKey = cachedCredentials.accessKeyId
        bedrockArgs.awsSecretKey = cachedCredentials.secretAccessKey
        bedrockArgs.awsSessionToken = cachedCredentials.sessionToken
      }
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicBedrock(bedrockArgs) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_FOUNDRY)) {
    const { AnthropicFoundry } = await import('@anthropic-ai/foundry-sdk')
    // Determine Azure AD token provider based on configuration
    // SDK reads ANTHROPIC_FOUNDRY_API_KEY by default
    let azureADTokenProvider: (() => Promise<string>) | undefined
    if (!process.env.ANTHROPIC_FOUNDRY_API_KEY) {
      if (isEnvTruthy(process.env.CLAUDE_CODE_SKIP_FOUNDRY_AUTH)) {
        // Mock token provider for testing/proxy scenarios (similar to Vertex mock GoogleAuth)
        azureADTokenProvider = () => Promise.resolve('')
      } else {
        // Use real Azure AD authentication with DefaultAzureCredential
        const {
          DefaultAzureCredential: AzureCredential,
          getBearerTokenProvider,
        } = await import('@azure/identity')
        azureADTokenProvider = getBearerTokenProvider(
          new AzureCredential(),
          'https://cognitiveservices.azure.com/.default',
        )
      }
    }

    const foundryArgs: ConstructorParameters<typeof AnthropicFoundry>[0] = {
      ...ARGS,
      ...(azureADTokenProvider && { azureADTokenProvider }),
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicFoundry(foundryArgs) as unknown as Anthropic
  }
  if (isEnvTruthy(process.env.CLAUDE_CODE_USE_VERTEX)) {
    // Refresh GCP credentials if gcpAuthRefresh is configured and credentials are expired
    // This is similar to how we handle AWS credential refresh for Bedrock
    if (!isEnvTruthy(process.env.CLAUDE_CODE_SKIP_VERTEX_AUTH)) {
      await refreshGcpCredentialsIfNeeded()
    }

    const [{ AnthropicVertex }, { GoogleAuth }] = await Promise.all([
      import('@anthropic-ai/vertex-sdk'),
      import('google-auth-library'),
    ])
    // TODO: Cache either GoogleAuth instance or AuthClient to improve performance
    // Currently we create a new GoogleAuth instance for every getAnthropicClient() call
    // This could cause repeated authentication flows and metadata server checks
    // However, caching needs careful handling of:
    // - Credential refresh/expiration
    // - Environment variable changes (GOOGLE_APPLICATION_CREDENTIALS, project vars)
    // - Cross-request auth state management
    // See: https://github.com/googleapis/google-auth-library-nodejs/issues/390 for caching challenges

    // Prevent metadata server timeout by providing projectId as fallback
    // google-auth-library checks project ID in this order:
    // 1. Environment variables (GCLOUD_PROJECT, GOOGLE_CLOUD_PROJECT, etc.)
    // 2. Credential files (service account JSON, ADC file)
    // 3. gcloud config
    // 4. GCE metadata server (causes 12s timeout outside GCP)
    //
    // We only set projectId if user hasn't configured other discovery methods
    // to avoid interfering with their existing auth setup

    // Check project environment variables in same order as google-auth-library
    // See: https://github.com/googleapis/google-auth-library-nodejs/blob/main/src/auth/googleauth.ts
    const hasProjectEnvVar =
      process.env['GCLOUD_PROJECT'] ||
      process.env['GOOGLE_CLOUD_PROJECT'] ||
      process.env['gcloud_project'] ||
      process.env['google_cloud_project']

    // Check for credential file paths (service account or ADC)
    // Note: We're checking both standard and lowercase variants to be safe,
    // though we should verify what google-auth-library actually checks
    const hasKeyFile =
      process.env['GOOGLE_APPLICATION_CREDENTIALS'] ||
      process.env['google_application_credentials']

    const googleAuth = isEnvTruthy(process.env.CLAUDE_CODE_SKIP_VERTEX_AUTH)
      ? ({
          // Mock GoogleAuth for testing/proxy scenarios
          getClient: () => ({
            getRequestHeaders: () => ({}),
          }),
        } as unknown as GoogleAuth)
      : new GoogleAuth({
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
          // Only use ANTHROPIC_VERTEX_PROJECT_ID as last resort fallback
          // This prevents the 12-second metadata server timeout when:
          // - No project env vars are set AND
          // - No credential keyfile is specified AND
          // - ADC file exists but lacks project_id field
          //
          // Risk: If auth project != API target project, this could cause billing/audit issues
          // Mitigation: Users can set GOOGLE_CLOUD_PROJECT to override
          ...(hasProjectEnvVar || hasKeyFile
            ? {}
            : {
                projectId: process.env.ANTHROPIC_VERTEX_PROJECT_ID,
              }),
        })

    const vertexArgs: ConstructorParameters<typeof AnthropicVertex>[0] = {
      ...ARGS,
      region: getVertexRegionForModel(model),
      // @ts-ignore - recovered code
      googleAuth,
      ...(isDebugToStdErr() && { logger: createStderrLogger() }),
    }
    // we have always been lying about the return type - this doesn't support batching or models
    return new AnthropicVertex(vertexArgs) as unknown as Anthropic
  }

  // Determine authentication method based on available tokens
  const clientConfig: ConstructorParameters<typeof Anthropic>[0] = {
    apiKey: isClaudeAISubscriber() ? null : apiKey || getAnthropicApiKey(),
    authToken: isClaudeAISubscriber()
      ? getClaudeAIOAuthTokens()?.accessToken
      : undefined,
    // Set baseURL from OAuth config when using staging OAuth
    ...(isAnt() &&
    isEnvTruthy(process.env.USE_STAGING_OAUTH)
      ? { baseURL: getOauthConfig().BASE_API_URL }
      : {}),
    ...ARGS,
    ...(isDebugToStdErr() && { logger: createStderrLogger() }),
  }

  return new Anthropic(clientConfig)
}

async function configureApiKeyHeaders(
  headers: Record<string, string>,
  isNonInteractiveSession: boolean,
): Promise<void> {
  const token =
    process.env.ANTHROPIC_AUTH_TOKEN ||
    (await getApiKeyFromApiKeyHelper(isNonInteractiveSession))
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
}

function mergeHeadersCaseInsensitive(
  base: Record<string, string>,
  override: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...base }
  for (const [name, value] of Object.entries(override)) {
    for (const existing of Object.keys(merged)) {
      if (existing.toLowerCase() === name.toLowerCase()) {
        delete merged[existing]
      }
    }
    merged[name] = value
  }
  return merged
}

function parseStaticCustomHeaders(): Record<string, string> {
  const customHeaders: Record<string, string> = {}
  const customHeadersEnv = process.env.ANTHROPIC_CUSTOM_HEADERS

  if (!customHeadersEnv) return customHeaders

  // Split by newlines to support multiple headers
  const headerStrings = customHeadersEnv.split(/\n|\r\n/)

  for (const headerString of headerStrings) {
    if (!headerString.trim()) continue

    // Parse header in format "Name: Value" (curl style). Split on first `:`
    // then trim — avoids regex backtracking on malformed long header lines.
    const colonIdx = headerString.indexOf(':')
    if (colonIdx === -1) continue
    const name = headerString.slice(0, colonIdx).trim()
    const value = headerString.slice(colonIdx + 1).trim()
    if (name) {
      for (const existing of Object.keys(customHeaders)) {
        if (existing.toLowerCase() === name.toLowerCase()) {
          delete customHeaders[existing]
        }
      }
      customHeaders[name] = value
    }
  }

  return customHeaders
}

export function getCustomHeaders(): Record<string, string> {
  const staticHeaders = parseStaticCustomHeaders()
  const cachedDynamic = getCustomHeadersFromHelperCached()
  if (!cachedDynamic) return staticHeaders
  return mergeHeadersCaseInsensitive(staticHeaders, cachedDynamic)
}

async function resolveCustomHeaders(
  isNonInteractiveSession = getIsNonInteractiveSession(),
): Promise<Record<string, string>> {
  const staticHeaders = parseStaticCustomHeaders()
  const dynamicHeaders = await getCustomHeadersFromHelper(
    isNonInteractiveSession,
  )
  if (Object.keys(dynamicHeaders).length === 0) {
    return staticHeaders
  }
  return mergeHeadersCaseInsensitive(staticHeaders, dynamicHeaders)
}

export const CLIENT_REQUEST_ID_HEADER = 'x-client-request-id'

export function buildFetch(
  fetchOverride: ClientOptions['fetch'],
  source: string | undefined,
): ClientOptions['fetch'] {
  // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
  const inner = fetchOverride ?? globalThis.fetch
  // Only send to the first-party API — Bedrock/Vertex/Foundry don't log it
  // and unknown headers risk rejection by strict proxies (inc-4029 class).
  const patchCchAttestation = getAPIProvider() === 'firstParty'
  const injectClientRequestId =
    patchCchAttestation && isFirstPartyAnthropicBaseUrl()
  return (input, init) => {
    // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
    const headers = new Headers(init?.headers)
    // Generate a client-side request ID so timeouts (which return no server
    // request ID) can still be correlated with server logs by the API team.
    // Callers that want to track the ID themselves can pre-set the header.
    if (injectClientRequestId && !headers.has(CLIENT_REQUEST_ID_HEADER)) {
      headers.set(CLIENT_REQUEST_ID_HEADER, randomUUID())
    }
    try {
      // eslint-disable-next-line eslint-plugin-n/no-unsupported-features/node-builtins
      const url = input instanceof Request ? input.url : String(input)
      const id = headers.get(CLIENT_REQUEST_ID_HEADER)
      logForDebugging(
        `[API REQUEST] ${new URL(url).pathname}${id ? ` ${CLIENT_REQUEST_ID_HEADER}=${id}` : ''} source=${source ?? 'unknown'}`,
      )
    } catch {
      // never let logging crash the fetch
    }
    let body = init?.body
    if (patchCchAttestation && body) {
      try {
        const decodedBody = decodeRequestBody(body)
        if (decodedBody !== null) {
          body = patchCchInRequestBody(decodedBody)
        }
      } catch (error) {
        logForDebugging(
          `[API:request] Failed to patch cch attestation: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    return inner(input, { ...init, headers, body })
  }
}
