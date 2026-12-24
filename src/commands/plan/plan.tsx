import * as React from 'react'
import type { LocalJSXCommandContext } from '../../commands.js'
import { Box, Text } from '../../ink.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { getExternalEditor } from '../../utils/editor.js'
import { toIDEDisplayName } from '../../utils/ide.js'
import { logPermissionModeChange } from '../../utils/permissions/PermissionUpdate.js'
import { transitionPermissionMode } from '../../utils/permissions/permissionSetup.js'
import { getPlan, getPlanFilePath } from '../../utils/plans.js'
import { isPlanModeAvailable, PLAN_MODE_DISABLED_MESSAGE } from '../../utils/planModeV2.js'
import { editFileInEditor } from '../../utils/promptEditor.js'
import { renderToString } from '../../utils/staticRender.js'

function PlanDisplay({
  planContent,
  planPath,
  editorName,
}: {
  planContent: string
  planPath: string
  editorName: string | undefined
}): React.ReactNode {
  return (
    <Box flexDirection="column">
      <Text bold>Current Plan</Text>
      <Text dimColor>{planPath}</Text>
      <Box marginTop={1}>
        <Text>{planContent}</Text>
      </Box>
      {editorName && (
        <Box marginTop={1}>
          <Text dimColor>&quot;/plan open&quot;</Text>
          <Text dimColor> to edit this plan in </Text>
          <Text bold dimColor>
            {editorName}
          </Text>
        </Box>
      )}
    </Box>
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext,
  args: string,
): Promise<React.ReactNode> {
  const { getAppState, setAppState } = context
  const appState = getAppState()
  const currentMode = appState.toolPermissionContext.mode

  // If not in plan mode, enable it
  if (currentMode !== 'plan') {
    if (!isPlanModeAvailable()) {
      onDone(PLAN_MODE_DISABLED_MESSAGE)
      return null
    }
    if (context.requestPermissionModeChange) {
      const result = await context.requestPermissionModeChange('plan')
      if (result.success === false) {
        onDone(`Plan mode was not enabled: ${result.error}`)
        return null
      }
    } else {
      setAppState(prev => ({
        ...prev,
        toolPermissionContext: {
          ...transitionPermissionMode(
            prev.toolPermissionContext.mode,
            'plan',
            prev.toolPermissionContext,
          ),
          mode: 'plan',
        },
      }))
    }
    logPermissionModeChange('command', currentMode, 'plan', '/plan')
    const description = args.trim()
    if (description && description !== 'open') {
      onDone('Enabled plan mode', { shouldQuery: true })
    } else {
      onDone('Enabled plan mode')
    }
    return null
  }

  // Already in plan mode - show the current plan
  if (context.requestPermissionModeChange) {
    onDone('Already in plan mode on the remote host.')
    return null
  }
  const planContent = getPlan()
  const planPath = getPlanFilePath()

  if (!planContent) {
    onDone('Already in plan mode. No plan written yet.')
    return null
  }

  // If user typed "/plan open", open in editor
  const argList = args.trim().split(/\s+/)
  if (argList[0] === 'open') {
    const result = await editFileInEditor(planPath)
    if (result.error) {
      onDone(`Failed to open plan in editor: ${result.error}`)
    } else {
      onDone(`Opened plan in editor: ${planPath}`)
    }
    return null
  }

  const editor = getExternalEditor()
  const editorName = editor ? toIDEDisplayName(editor) : undefined

  const display = (
    <PlanDisplay
      planContent={planContent}
      planPath={planPath}
      editorName={editorName}
    />
  )

  // Render to string and pass to onDone like local commands do
  const output = await renderToString(display)
  onDone(output)
  return null
}
