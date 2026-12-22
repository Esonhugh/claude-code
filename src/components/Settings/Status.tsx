import figures from 'figures'
import * as React from 'react'
import { Suspense, use } from 'react'
import { getSessionId } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import { useIsInsideModal } from '../../context/modalContext.js'
import { Box, Text, useTheme } from '../../ink.js'
import { stringWidth } from '../../ink/stringWidth.js'
import { type AppState, useAppState } from '../../state/AppState.js'
import { fetchUtilization, type Utilization } from '../../services/api/usage.js'
import { getSessionKind } from '../../utils/concurrentSessions.js'
import { getCwd } from '../../utils/cwd.js'
import { formatPeerAddress } from '../../utils/peerProtocol.js'
import { getCurrentSessionTitle } from '../../utils/sessionStorage.js'
import { getUdsMessagingSocketPath } from '../../utils/udsMessaging.js'
import {
  buildAccountProperties,
  buildAPIProviderProperties,
  buildFrontmatterDiagnostics,
  buildIDEProperties,
  buildInstallationDiagnostics,
  buildInstallationHealthDiagnostics,
  buildMcpProperties,
  buildMemoryDiagnostics,
  buildSandboxProperties,
  buildSettingSourcesProperties,
  type Diagnostic,
  getModelDisplayLabel,
  type Property,
} from '../../utils/status.js'
import type { ResolvedTheme } from '../../utils/theme.js'
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js'

type Props = {
  context: LocalJSXCommandContext
  diagnosticsPromise: Promise<Diagnostic[]>
  usagePromise: Promise<Utilization | null>
}

export function buildOpenAIProperties(
  utilization?: Utilization | null,
): Property[] {
  const account = utilization?.openai_account
  if (!account?.name && !account?.email) return []

  const value = account.name && account.email
    ? `${account.name} (${account.email})`
    : (account.name ?? account.email)

  return [{ label: 'OpenAI Account', value }]
}

export function buildPrimarySection(openAIUtilization?: Utilization | null): Property[] {
  const sessionId = getSessionId()
  const customTitle = getCurrentSessionTitle(sessionId)
  const nameValue = customTitle ?? <Text dimColor>/rename to add a name</Text>
  const messagingSocketPath = getUdsMessagingSocketPath()

  return [
    { label: 'Version', value: MACRO.VERSION },
    { label: 'Session name', value: nameValue },
    { label: 'Session ID', value: sessionId },
    { label: 'Session kind', value: getSessionKind() },
    {
      label: 'Peer address',
      value: messagingSocketPath
        ? formatPeerAddress(messagingSocketPath)
        : 'Not available',
    },
    { label: 'cwd', value: getCwd() },
    ...buildAccountProperties(),
    ...buildOpenAIProperties(openAIUtilization),
    ...buildAPIProviderProperties(),
  ]
}

export function buildSecondarySection({
  mainLoopModel,
  mcp,
  theme,
  ideInstallationStatus,
}: {
  mainLoopModel: AppState['mainLoopModel']
  mcp: AppState['mcp']
  theme: ResolvedTheme
  ideInstallationStatus: LocalJSXCommandContext['options']['ideInstallationStatus']
}): Property[] {
  const modelLabel = getModelDisplayLabel(mainLoopModel)

  return [
    { label: 'Model', value: modelLabel },
    ...buildIDEProperties(
      mcp.clients,
      ideInstallationStatus,
      theme,
    ),
    ...buildMcpProperties(mcp.clients, theme),
    ...buildSandboxProperties(),
    ...buildSettingSourcesProperties(),
    // The fork has no server-side auto mode classifier.
    { label: 'Auto mode server', value: 'Disabled' },
  ]
}

export async function buildDiagnostics(): Promise<Diagnostic[]> {
  return [
    ...(await buildInstallationDiagnostics()),
    ...(await buildInstallationHealthDiagnostics()),
    ...(await buildMemoryDiagnostics()),
    ...buildFrontmatterDiagnostics(),
  ]
}

export async function buildStatusUsage(): Promise<Utilization | null> {
  try {
    return await fetchUtilization()
  } catch {
    return null
  }
}

function PropertyValue({
  value,
}: {
  value: Property['value']
}): React.ReactNode {
  if (Array.isArray(value)) {
    return (
      <Box flexWrap="wrap" columnGap={1} flexShrink={99}>
        {value.map((item, i) => {
          return (
            <Text key={i}>
              {item}
              {i < value.length - 1 ? ',' : ''}
            </Text>
          )
        })}
      </Box>
    )
  }

  if (typeof value === 'string') {
    return <Text>{value}</Text>
  }

  return value
}

export function Status({
  context,
  diagnosticsPromise,
  usagePromise,
}: Props): React.ReactNode {
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const mcp = useAppState(s => s.mcp)
  const [theme] = useTheme()
  const [statusUsage, setStatusUsage] = React.useState<Utilization | null>(null)

  React.useEffect(() => {
    let mounted = true
    usagePromise.then(value => {
      if (mounted) setStatusUsage(value)
    })
    return () => {
      mounted = false
    }
  }, [usagePromise])

  // Sections are synchronous — compute in render so they're never empty.
  // diagnosticsPromise is created once in Settings.tsx so it resolves once
  // per pane invocation instead of re-fetching on every tab switch (Tab
  // unmounts children when not selected, which was causing the flash).
  const sections = React.useMemo(
    () => [
      buildPrimarySection(statusUsage),
      buildSecondarySection({
        mainLoopModel,
        mcp,
        theme,
        ideInstallationStatus: context.options.ideInstallationStatus,
      }),
    ],
    [mainLoopModel, mcp, theme, context, statusUsage],
  )

  // flexGrow so the "Esc to cancel" footer pins to the bottom of the
  // Modal's inner ScrollBox when content is short. The ScrollBox content
  // wrapper has flexGrow:1 (fills at least the viewport), so this stretches
  // to match. Without it, short Status content floats at the top and the
  // footer sits mid-modal with 2-3 trailing blank rows below. Outside a
  // Modal (non-fullscreen), leave layout alone — no ScrollBox to fill.
  const grow = useIsInsideModal() ? 1 : undefined
  // One label column across both sections, like 2.1.311's table.
  const labelWidth =
    Math.max(
      0,
      ...sections.flat().map(({ label }) =>
        label === undefined ? 0 : stringWidth(label) + 1,
      ),
    ) + 2

  return (
    <Box flexDirection="column" flexGrow={grow}>
      <Box flexDirection="column" gap={1} flexGrow={grow}>
        {sections.map(
          (properties, i) =>
            properties.length > 0 && (
              <Box key={i} flexDirection="column">
                {properties.map(({ label, value }, j) => (
                  <Box key={j} flexDirection="row" flexShrink={0}>
                    {label !== undefined && (
                      <Box width={labelWidth} flexShrink={0}>
                        <Text bold>{label}:</Text>
                      </Box>
                    )}
                    <PropertyValue value={value} />
                  </Box>
                ))}
              </Box>
            ),
        )}

        <Suspense fallback={null}>
          <Diagnostics promise={diagnosticsPromise} />
        </Suspense>
      </Box>
      <Text dimColor>
        <ConfigurableShortcutHint
          action="confirm:no"
          context="Settings"
          fallback="Esc"
          description="cancel"
        />
      </Text>
    </Box>
  )
}

export function Diagnostics({
  promise,
}: {
  promise: Promise<Diagnostic[]>
}): React.ReactNode {
  const diagnostics = use(promise)
  if (diagnostics.length === 0) return null
  return (
    <Box flexDirection="column" paddingBottom={1}>
      <Text bold>System diagnostics</Text>
      {diagnostics.map((diagnostic, i) => (
        <Box key={i} flexDirection="row" gap={1} paddingX={1}>
          <Box flexShrink={0}>
            <Text color="error">{figures.warning}</Text>
          </Box>
          {typeof diagnostic === 'string' ? (
            <Text wrap="wrap-trim">{diagnostic}</Text>
          ) : (
            diagnostic
          )}
        </Box>
      ))}
    </Box>
  )
}
