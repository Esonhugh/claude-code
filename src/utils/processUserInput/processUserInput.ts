import type { ModCallerChain } from '../../services/mods/callerChain.js'
import { feature } from 'bun:bundle'
import type {
  Base64ImageSource,
  ContentBlockParam,
  ImageBlockParam,
} from '@anthropic-ai/sdk/resources/messages.mjs'
import { createHash, randomUUID } from 'crypto'
import { setPromptId } from '../../bootstrap/state.js'
import type { QuerySource } from 'src/constants/querySource.js'
import { logEvent } from 'src/services/analytics/index.js'
import {
  runModPromptSubmit,
  type PromptAttachment,
  type PromptSubmitMetadata,
  type PromptSubmitResult,
} from '../../services/mods/promptAdapter.js'
import { getContentText } from 'src/utils/messages.js'
import { formatPluginPrompt } from '../../services/mods/pluginPrompt.js'
import { formatPeerPrompt } from '../peerProtocol.js'
import { createToolCatalogForContext } from '../../services/mods/toolCatalog.js'
import { createModToolHost } from '../../services/mods/toolHost.js'
import { logForDebugging } from '../debug.js'
import { hasPermissionsToUseTool } from '../permissions/permissions.js'
import {
  findCommand,
  getCommandName,
  isBridgeSafeCommand,
  type LocalJSXCommandContext,
} from '../../commands.js'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { IDESelection } from '../../hooks/useIdeSelection.js'
import type { SetToolJSXFn, ToolUseContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'
import type { PermissionMode } from '../../types/permissions.js'
import {
  isValidImagePaste,
  type PromptInputMode,
} from '../../types/textInputTypes.js'
import {
  type AgentMentionAttachment,
  createAttachmentMessage,
  getAttachmentMessages,
} from '../attachments.js'
import type { PastedContent } from '../config.js'
import type { EffortValue } from '../effort.js'
import { toArray } from '../generators.js'
import type { UserPromptSubmitAttachment } from '../../entrypoints/agentSdkTypes.js'
import {
  executeUserPromptSubmitHooks,
  getUserPromptSubmitHookBlockingMessage,
} from '../hooks.js'
import {
  createImageMetadataText,
  maybeResizeAndDownsampleImageBlock,
} from '../imageResizer.js'
import { storeImages } from '../imageStore.js'
import {
  buildLargeToolResultMessage,
  generatePreview,
  persistToolResult,
  PREVIEW_SIZE_BYTES,
} from '../toolResultStorage.js'
import {
  createCommandInputMessage,
  createSystemMessage,
  createUserMessage,
} from '../messages.js'
import { queryCheckpoint } from '../queryProfiler.js'
import { parseSlashCommand } from '../slashCommandParsing.js'
import {
  hasUltraplanKeyword,
  replaceUltraplanKeyword,
} from '../ultraplan/keyword.js'
import {
  hasUltracodeKeyword,
  isUltracodeKeywordTriggerEnabled,
} from '../ultracodeOrchestration.js'
import { processTextPrompt } from './processTextPrompt.js'
export type ProcessUserInputContext = ToolUseContext & LocalJSXCommandContext

export type ProcessUserInputBaseResult = {
  messages: Message[]
  shouldQuery: boolean
  /** Receipt from core admission, not a middleware's post-next return value. */
  admission?: PromptSubmitResult
  /** Command execution is deferred until the active turn has finished. */
  deferred?: boolean
  allowedTools?: string[]
  model?: string
  effort?: EffortValue
  // Output text for non-interactive mode (e.g., forked commands)
  // When set, this is used as the result in -p mode instead of empty string
  resultText?: string
  /** Raw author answer retained when command display includes plugin attribution. */
  commandRunText?: string
  /** Final command hook status for the owning author receipt. */
  commandExitCode?: number
  /** Notes returned by the command, excluding transcript caveats. */
  commandContext?: readonly string[]
  // When set, prefills or submits the next input after command completes
  // Used by /discover to chain into the selected feature's command
  nextInput?: string
  submitNextInput?: boolean
}

export async function processUserInput({
  input,
  preExpansionInput,
  mode,
  setToolJSX,
  context,
  pastedContents,
  ideSelection,
  messages,
  setUserInputOnProcessing,
  uuid,
  isAlreadyProcessing,
  querySource,
  canUseTool,
  skipSlashCommands,
  bridgeOrigin,
  isMeta,
  skipAttachments,
  skipHooks,
  promptSubmitMetadata,
  promptSubmitCallerChain,
  onPromptAdmission,
  deferCommands,
}: {
  input: string | Array<ContentBlockParam>
  /**
   * Input before [Pasted text #N] expansion. Used for ultraplan keyword
   * detection so pasted content containing the word cannot trigger. Falls
   * back to the string `input` when unset.
   */
  preExpansionInput?: string
  mode: PromptInputMode
  setToolJSX: SetToolJSXFn
  context: ProcessUserInputContext
  pastedContents?: Record<number, PastedContent>
  ideSelection?: IDESelection
  messages?: Message[]
  setUserInputOnProcessing?: (prompt?: string) => void
  uuid?: string
  isAlreadyProcessing?: boolean
  querySource?: QuerySource
  canUseTool?: CanUseToolFn
  /**
   * When true, input starting with `/` is treated as plain text.
   * Used for remotely-received messages (bridge/CCR) that should not
   * trigger local slash commands or skills.
   */
  skipSlashCommands?: boolean
  /**
   * When true, slash commands matching isBridgeSafeCommand() execute even
   * though skipSlashCommands is set. See QueuedCommand.bridgeOrigin.
   */
  bridgeOrigin?: boolean
  /**
   * When true, the resulting UserMessage gets `isMeta: true` (user-hidden,
   * model-visible). Propagated from `QueuedCommand.isMeta` for queued
   * system-generated prompts.
   */
  isMeta?: boolean
  skipAttachments?: boolean
  skipHooks?: boolean
  /** Stamped at ingress and retained while queued; unstamped is unclassified. */
  promptSubmitMetadata?: PromptSubmitMetadata
  promptSubmitCallerChain?: ModCallerChain
  onPromptAdmission?: (result: ProcessUserInputBaseResult) => void
  deferCommands?: boolean
}): Promise<ProcessUserInputBaseResult> {
  const inputString = typeof input === 'string' ? input : null
  // Immediately show the user input prompt while we are still processing the input.
  // Skip for isMeta (system-generated prompts like scheduled tasks) — those
  // should run invisibly.
  if (mode === 'prompt' && inputString !== null && !isMeta) {
    setUserInputOnProcessing?.(inputString)
  }

  queryCheckpoint('query_process_user_input_base_start')

  // Input from the person ends the refusal of plugin input that their Stop began.
  const personKind = promptSubmitMetadata?.origin.kind
  if (personKind === 'composer' || personKind === 'sdk' || personKind === 'bridge')
    context.mods?.notePersonInput()

  if (promptSubmitMetadata) context = {
    ...context,
    modCommand: {
      origin: promptSubmitMetadata.origin,
      presentation: context.modCommand?.presentation ?? {
        columns: process.stdout.columns ?? 80,
        isFullscreen: false,
      },
    },
  }
  const appState = context.getAppState()
  const isRemoteShellInput = Boolean(context.runRemoteShellCommand)

  // UserPromptSubmit screens a skill or custom command before it expands, so a
  // blocking hook also stops the shell commands embedded in it (2.1.299).
  let screened: ProcessUserInputBaseResult | undefined
  let screenedPromptId: string | undefined
  let screenedContext: Message[] = []
  if (!skipHooks && !isRemoteShellInput && !deferCommands && expandsPromptCommand()) {
    screenedPromptId = randomUUID()
    setPromptId(screenedPromptId)
    screened = await screenPromptCommand(getContentText(input) || '')
    if (!screened.shouldQuery) {
      onPromptAdmission?.(screened)
      return screened
    }
  }

  const { isRegularPrompt, ...result } = await processUserInputBase(
    input,
    mode,
    setToolJSX,
    context,
    promptSubmitMetadata?.origin.kind === 'plugin' ? undefined : pastedContents,
    promptSubmitMetadata?.origin.kind === 'plugin' ? undefined : ideSelection,
    messages,
    uuid,
    isAlreadyProcessing,
    querySource,
    canUseTool,
    appState.toolPermissionContext.mode,
    skipSlashCommands,
    bridgeOrigin,
    isMeta,
    skipAttachments || isRemoteShellInput || promptSubmitMetadata?.origin.kind === 'plugin',
    preExpansionInput,
    deferCommands,
    screenedPromptId,
  )
  queryCheckpoint('query_process_user_input_base_end')

  // A `!` command Claude responds to still skips UserPromptSubmit, like 2.1.311.
  if (!result.shouldQuery || isRemoteShellInput || skipHooks || screened || mode === 'bash') {
    if (screened && result.shouldQuery) {
      result.messages.unshift(...screenedContext)
      result.messages.push(...screened.messages)
    }
    applyPluginPromptOrigin(result)
    if (!result.deferred) onPromptAdmission?.(result)
    return result
  }

  const promptMessage = result.messages.find(message => message.type === 'user')
  // Only the regular prompt branch is rewriteable. Commands have already
  // executed in base, including bridge-safe slash and keyword routing.
  const snapshot =
    isRegularPrompt && promptMessage?.type === 'user'
      ? context.mods?.capture({
          toolCatalog: () => createToolCatalogForContext(context),
          toolHost: () => createModToolHost(context, canUseTool ?? context.canUseTool ?? hasPermissionsToUseTool),
        })
      : undefined
  const pendingAsks = new Map<Message[], { finish(accepted: boolean): void }>()
  try {
    if (!snapshot || !snapshot.hasHooks('prompt.submit'))
      return await admitClassicPrompt()
    const content = promptMessage!.message.content
    const text =
      typeof content === 'string'
        ? content
        : content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n')
    const attachments: PromptAttachment[] = []
    if (Array.isArray(content)) {
      for (const block of content) {
        if (
          block.type !== 'image' &&
          block.type !== 'audio' &&
          block.type !== 'document'
        )
          continue
        const source = block.source
        attachments.push({
          type: block.type,
          ...(source &&
          typeof source === 'object' &&
          'media_type' in source &&
          typeof source.media_type === 'string'
            ? { mediaType: source.media_type }
            : {}),
        })
      }
    }
    // Paste names are not present in API content blocks; add only their public
    // descriptors, never the image data or filesystem path.
    const pastedImages = Object.values(pastedContents ?? {}).filter(
      isValidImagePaste,
    )
    for (let index = 0; index < pastedImages.length; index++) {
      const descriptor =
        attachments[attachments.length - pastedImages.length + index]
      if (descriptor && pastedImages[index]?.filename)
        descriptor.filename = pastedImages[index]!.filename
    }
    let entries = 0
    const { outcome, submissions } = await runModPromptSubmit({
      snapshot,
      admit: admitPrompt,
      callerChain: promptSubmitCallerChain,
      signal: context.abortController.signal,
      input: {
        text,
        ...(attachments.length ? { attachments } : {}),
        ...(promptSubmitMetadata ?? {
          origin: { kind: 'unclassified' },
          wait: false,
        }),
        ...(attachments.length || !promptSubmitMetadata?.attachments
          ? {}
          : { attachments: promptSubmitMetadata.attachments }),
        ...(promptMessage!.isMeta ? { isMeta: true as const } : {}),
      },
      core: async entered => {
        const submitted = {
          ...result,
          messages:
            entries++ === 0
              ? [...result.messages]
              : result.messages.map(message => ({
                  ...message,
                  uuid: randomUUID(),
                })),
        }
        const promptIndex = result.messages.indexOf(promptMessage!)
        let rewrittenContent = content
        // A meta prompt that starts a turn takes no text rewrite (2.1.303).
        if (entered.text !== text && promptMessage!.isMeta)
          logForDebugging('prompt.submit: a meta prompt starting a turn takes no rewrite; its text is kept')
        else if (entered.text !== text) {
          if (typeof content === 'string') rewrittenContent = entered.text
          else {
            // Rewrite text once, retaining every non-text block and its order.
            let written = false
            rewrittenContent = content.flatMap(block => {
              if (block.type !== 'text') return [block]
              if (written) return []
              written = true
              return [{ ...block, text: entered.text }]
            })
            if (!written)
              rewrittenContent = [
                { type: 'text', text: entered.text },
                ...rewrittenContent,
              ]
          }
        }
        submitted.messages[promptIndex] = {
          ...promptMessage!,
          uuid: submitted.messages[promptIndex]!.uuid,
          message: { ...promptMessage!.message, content: rewrittenContent },
        }
        if (entered.context?.length) {
          submitted.messages.splice(
            promptIndex + 1,
            0,
            createAttachmentMessage({
              type: 'hook_additional_context',
              content: await persistModPromptContext(
                entered.context,
                context.abortController.signal,
              ),
              hookName: 'prompt.submit',
              toolUseID: `hook-${randomUUID()}`,
              hookEvent: 'UserPromptSubmit',
              modEvent: 'prompt.submit',
            }),
          )
        }
        return runHooksWithAsk(submitted, entered.text, entered.context)
      },
    })
    const last = submissions.at(-1)
    const messages = submissions.flatMap(submitted => submitted.messages)
    // A drop passed back from a classic hook's block or stop is already shown.
    if (
      outcome.drop !== undefined &&
      !submissions.some(submitted => submitted.admission?.drop === outcome.drop)
    )
      messages.push(createSystemMessage(outcome.drop, 'warning'))
    if (!last) {
      const admission = outcome.drop !== undefined
        ? outcome
        : { drop: 'a hook answered without passing the prompt on' }
      const refused = { ...result, messages, shouldQuery: false, admission }
      admitPrompt(refused)
      return refused
    }
    return {
      ...(last ?? result),
      messages,
      shouldQuery: outcome.drop === undefined && !!last?.shouldQuery,
    }
  } finally {
    for (const ask of pendingAsks.values()) ask.finish(false)
    snapshot?.release()
  }

  // prompt.submit sees a prompt command's typed text before it expands. Like
  // 2.1.329 its drop and context apply; a text rewrite is logged, not applied.
  async function screenPromptCommand(text: string): Promise<ProcessUserInputBaseResult> {
    const screen = () => runClassicHooks({ messages: [], shouldQuery: true }, text)
    const snapshot = context.mods?.capture({
      toolCatalog: () => createToolCatalogForContext(context),
      toolHost: () => createModToolHost(context, canUseTool ?? context.canUseTool ?? hasPermissionsToUseTool),
    })
    try {
      if (!snapshot?.hasHooks('prompt.submit')) return await screen()
      const { outcome, submissions } = await runModPromptSubmit({
        snapshot,
        callerChain: promptSubmitCallerChain,
        signal: context.abortController.signal,
        input: { text, ...(promptSubmitMetadata ?? { origin: { kind: 'unclassified' }, wait: false }) },
        core: async entered => {
          if (entered.text !== text)
            logForDebugging(`prompt.submit: text rewritten by a hook (${text.length} -> ${entered.text.length} chars)`)
          if (entered.context?.length) screenedContext = [createAttachmentMessage({
            type: 'hook_additional_context',
            content: await persistModPromptContext(entered.context, context.abortController.signal),
            hookName: 'prompt.submit',
            toolUseID: `hook-${randomUUID()}`,
            hookEvent: 'UserPromptSubmit',
            modEvent: 'prompt.submit',
          })]
          return screen()
        },
      })
      const last = submissions.at(-1)
      const messages = submissions.flatMap(submitted => submitted.messages)
      if (outcome.drop !== undefined && !submissions.some(submitted => submitted.admission?.drop === outcome.drop))
        messages.push(createSystemMessage(outcome.drop, 'warning'))
      if (!last) {
        const drop = outcome.drop ?? 'a hook answered without passing the prompt on'
        return { messages, shouldQuery: false, admission: { drop } }
      }
      return { ...last, messages, shouldQuery: outcome.drop === undefined && last.shouldQuery }
    } finally {
      snapshot?.release()
    }
  }

  function expandsPromptCommand(): boolean {
    const text =
      typeof input === 'string'
        ? input
        : input.at(-1)?.type === 'text'
          ? (input.at(-1) as { text: string }).text
          : null
    if (mode !== 'prompt' || !text?.startsWith('/')) return false
    const parsed = parseSlashCommand(text)
    const command = parsed
      ? findCommand(parsed.commandName, context.options.commands)
      : undefined
    return (
      command?.type === 'prompt' &&
      (!skipSlashCommands || (!!bridgeOrigin && isBridgeSafeCommand(command)))
    )
  }

  function admitPrompt(settled: ProcessUserInputBaseResult): void {
    if (isRegularPrompt && !context.agentId)
      context.abortController.signal.throwIfAborted()
    const ask = pendingAsks.get(settled.messages)
    pendingAsks.delete(settled.messages)
    ask?.finish(settled.shouldQuery)
    applyPluginPromptOrigin(settled)
    onPromptAdmission?.(settled)
  }

  function applyPluginPromptOrigin(settled: ProcessUserInputBaseResult): void {
    const origin = settled.admission?.origin ?? promptSubmitMetadata?.origin
    if (!isRegularPrompt || !settled.shouldQuery || (origin?.kind !== 'plugin' && origin?.kind !== 'peer')) return
    const index = settled.messages.findIndex(message => message.type === 'user')
    const message = settled.messages[index]
    if (message?.type !== 'user') return
    let content = message.message.content
    const plugin = origin.kind === 'plugin' ? origin : undefined
    if (!plugin?.asUser) {
      const text = typeof content === 'string' ? content : content.flatMap(block =>
        block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
      ).join('\n')
      // An idle peer delivery becomes its own turn; frame it like the mid-turn
      // attachment so the model never reads it as the user's words.
      // An agent inside this session (SendMessage to "main") is a named teammate peer.
      const isAgentMessage = origin.kind === 'peer' && 'teammate' in origin && origin.teammate !== undefined
      const framed = plugin ? formatPluginPrompt(text, plugin) : formatPeerPrompt(text, false, isAgentMessage)
      if (typeof content === 'string') content = framed
      else {
        let written = false
        content = content.flatMap(block => {
          if (block.type !== 'text') return [block]
          if (written) return []
          written = true
          return [{ ...block, text: framed }]
        })
        if (!written) content = [{ type: 'text', text: framed }, ...content]
      }
    }
    settled.messages = [...settled.messages]
    settled.messages[index] = { ...message, ...(plugin && { origin: plugin }), message: { ...message.message, content } }
  }

  async function admitClassicPrompt(): Promise<ProcessUserInputBaseResult> {
    const settled = await runHooksWithAsk(result, getContentText(input) || '')
    if (isRegularPrompt) {
      const content = promptMessage?.type === 'user' ? promptMessage.message.content : input
      settled.admission = settled.shouldQuery
        ? {
            text: typeof content === 'string'
              ? content
              : content.flatMap(block =>
                  block.type === 'text' && 'text' in block && typeof block.text === 'string'
                    ? [block.text]
                    : [],
                ).join('\n'),
            origin: promptSubmitMetadata?.origin ?? { kind: 'unclassified' },
          }
        : { drop: settled.resultText ?? 'Prompt blocked by UserPromptSubmit hook' }
    }
    admitPrompt(settled)
    return settled
  }

  async function runHooksWithAsk(
    submitted: ProcessUserInputBaseResult,
    text: string,
    modContext: readonly string[] = [],
  ): Promise<ProcessUserInputBaseResult> {
    // Ask is fitted against Mod context but attached separately: changing
    // entered.context here would invalidate prompt.submit's immutable receipt.
    const ask = isRegularPrompt && !context.agentId
      ? context.diff?.beginAsk(modContext)
      : undefined
    let pendingAdmission = false
    try {
      if (isRegularPrompt && !context.agentId)
        context.abortController.signal.throwIfAborted()
      const settled = await runClassicHooks(submitted, text)
      if (isRegularPrompt && !context.agentId)
        context.abortController.signal.throwIfAborted()
      if (settled.shouldQuery && ask) {
        settled.messages.push(createAttachmentMessage({
          type: 'hook_additional_context',
          content: [ask.text],
          hookName: 'prompt.submit',
          toolUseID: `hook-${randomUUID()}`,
          hookEvent: 'UserPromptSubmit',
        }))
        // The adapter shallow-copies results before admission; messages retain
        // identity, including when several next calls are in flight together.
        pendingAsks.set(settled.messages, ask)
        pendingAdmission = true
      }
      return settled
    } finally {
      if (!pendingAdmission) ask?.finish(false)
    }
  }

function extractUserPromptSubmitAttachments(
  content:
    | string
    | readonly { type: string; source?: unknown; title?: unknown }[],
  pastedContents?: Record<number, PastedContent>,
): UserPromptSubmitAttachment[] | undefined {
  const attachments: UserPromptSubmitAttachment[] = []
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type !== 'image' && block.type !== 'document') continue
      const source = block.source
      const mediaType =
        source &&
        typeof source === 'object' &&
        'media_type' in source &&
        typeof source.media_type === 'string'
          ? source.media_type
          : undefined
      const title =
        block.type === 'document' &&
        'title' in block &&
        typeof block.title === 'string' &&
        block.title
          ? block.title
          : undefined
      attachments.push({
        type: block.type as 'image' | 'document',
        ...(mediaType ? { media_type: mediaType } : {}),
        ...(title ? { filename: title } : {}),
      })
    }
  }
  const pastedImages = Object.values(pastedContents ?? {}).filter(
    isValidImagePaste,
  )
  const imageSlots: UserPromptSubmitAttachment[] = attachments.filter(
    a => a.type === 'image',
  )
  if (imageSlots.length === 0 && pastedImages.length > 0) {
    for (const img of pastedImages) {
      attachments.push({
        type: 'image',
        ...(img.mediaType ? { media_type: img.mediaType } : {}),
        ...(img.filename ? { filename: img.filename } : {}),
        ...(img.sourcePath ? { file_path: img.sourcePath } : {}),
      })
    }
  } else {
    for (let i = 0; i < pastedImages.length; i++) {
      const slot = imageSlots[imageSlots.length - pastedImages.length + i]
      const img = pastedImages[i]
      if (!slot || !img) continue
      if (img.filename) slot.filename = img.filename
      if (img.sourcePath) slot.file_path = img.sourcePath
      if (!slot.media_type && img.mediaType) slot.media_type = img.mediaType
    }
  }
  return attachments.length > 0 ? attachments : undefined
}

  async function runClassicHooks(
    result: ProcessUserInputBaseResult,
    inputMessage: string,
  ): Promise<ProcessUserInputBaseResult> {
    // Execute UserPromptSubmit hooks and handle blocking
    queryCheckpoint('query_hooks_start')

    const submittedUserMsg = result.messages.find(m => m.type === 'user')
    const hookAttachments = extractUserPromptSubmitAttachments(
      submittedUserMsg?.type === 'user'
        ? submittedUserMsg.message.content
        : input,
      promptSubmitMetadata?.origin.kind === 'plugin'
        ? undefined
        : pastedContents,
    )

    for await (const hookResult of executeUserPromptSubmitHooks(
      inputMessage,
      appState.toolPermissionContext.mode,
      context,
      context.requestPrompt,
      undefined,
      hookAttachments,
    )) {
      // We only care about the result
      // @ts-ignore - recovered code
      if (hookResult.message?.type === 'progress') {
        continue
      }

      // Return only a system-level error message, erasing the original user input
      if (hookResult.blockingError) {
        const blockingMessage = getUserPromptSubmitHookBlockingMessage(
          hookResult.blockingError,
        )
        // Like official 2.1.329, the result names the dropped prompt too, and
        // the line says how the prompt ended (SDK prompt_submit_outcome).
        const blockedText = `${blockingMessage}\n\nOriginal prompt: ${input}`
        const { blockingError, command } = hookResult.blockingError
        const commandPrefix = `[${command}]: `
        const reason = (
          blockingError.startsWith(commandPrefix)
            ? blockingError.slice(commandPrefix.length)
            : blockingError
        ).trim()
        return {
          messages: [
            // TODO: Make this an attachment message
            {
              ...createSystemMessage(blockedText, 'warning', undefined, true),
              promptSubmitEnding: {
                ending: { kind: 'blocked_by_hook', ...(reason && { reason }) },
                promptKept: false,
              },
            },
          ],
          shouldQuery: false,
          resultText: blockedText,
          allowedTools: result.allowedTools,
        }
      }

      // If preventContinuation is set, stop processing but keep the original
      // prompt in context.
      if (hookResult.preventContinuation) {
        const message = hookResult.stopReason
          ? `Operation stopped by hook: ${hookResult.stopReason}`
          : 'Operation stopped by hook'
        result.messages.push(
          createUserMessage({
            content: message,
          }),
        )
        result.shouldQuery = false
        result.resultText = message
        return result
      }

      // Collect additional contexts
      if (
        hookResult.additionalContexts &&
        hookResult.additionalContexts.length > 0
      ) {
        result.messages.push(
          createAttachmentMessage({
            type: 'hook_additional_context',
            content: hookResult.additionalContexts.map(applyTruncation),
            hookName: 'UserPromptSubmit',
            toolUseID: `hook-${randomUUID()}`,
            hookEvent: 'UserPromptSubmit',
          }),
        )
      }

      // TODO: Clean this up
      if (hookResult.message) {
        // @ts-ignore - recovered code
        switch (hookResult.message.attachment.type) {
          case 'hook_success':
            // @ts-ignore - recovered code
            if (!hookResult.message.attachment.content) {
              // Skip if there is no content
              break
            }
            // @ts-ignore - recovered code
            result.messages.push({
              ...hookResult.message,
              attachment: {
                // @ts-ignore - recovered code
                ...hookResult.message.attachment,
                // @ts-ignore - recovered code
                content: applyTruncation(hookResult.message.attachment.content),
              },
            })
            break
          default:
            // @ts-ignore - recovered code
            result.messages.push(hookResult.message)
            break
        }
      }
    }
    queryCheckpoint('query_hooks_end')

    // Happy path: onQuery will clear userInputOnProcessing via startTransition
    // so it resolves in the same frame as deferredMessages (no flicker gap).
    // Error paths are handled by handlePromptSubmit's finally block.
    return result
  }
}


async function persistModPromptContext(
  context: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  async function persist(content: string): Promise<string> {
    signal.throwIfAborted()
    const id = `mods-prompt-context-${createHash('sha256').update(content).digest('hex')}`
    const saved = await persistToolResult(content, id)
    signal.throwIfAborted()
    return 'error' in saved
      ? `[prompt.submit context persistence failed: ${saved.error}. Full context was not saved; showing only the head.]\n${generatePreview(content, PREVIEW_SIZE_BYTES).preview}`
      : buildLargeToolResultMessage(saved)
  }
  signal.throwIfAborted()
  if (context.reduce((total, item) => total + item.length, 0) > 200_000)
    return [await persist(JSON.stringify(context))]
  const persisted = await Promise.all(context.map(item => item.length > 100_000 ? persist(item) : item))
  signal.throwIfAborted()
  return persisted
}

const MAX_HOOK_OUTPUT_LENGTH = 10000

function applyTruncation(content: string): string {
  if (content.length > MAX_HOOK_OUTPUT_LENGTH) {
    return `${content.substring(0, MAX_HOOK_OUTPUT_LENGTH)}… [output truncated - exceeded ${MAX_HOOK_OUTPUT_LENGTH} characters]`
  }
  return content
}

async function processUserInputBase(
  input: string | Array<ContentBlockParam>,
  mode: PromptInputMode,
  setToolJSX: SetToolJSXFn,
  context: ProcessUserInputContext,
  pastedContents?: Record<number, PastedContent>,
  ideSelection?: IDESelection,
  messages?: Message[],
  uuid?: string,
  isAlreadyProcessing?: boolean,
  querySource?: QuerySource,
  canUseTool?: CanUseToolFn,
  permissionMode?: PermissionMode,
  skipSlashCommands?: boolean,
  bridgeOrigin?: boolean,
  isMeta?: boolean,
  skipAttachments?: boolean,
  preExpansionInput?: string,
  deferCommands?: boolean,
  promptId?: string,
): Promise<ProcessUserInputBaseResult & { isRegularPrompt?: boolean }> {
  let inputString: string | null = null
  let precedingInputBlocks: ContentBlockParam[] = []

  // Collect image metadata texts for isMeta message
  const imageMetadataTexts: string[] = []

  // Normalized view of `input` with image blocks resized. For string input
  // this is just `input`; for array input it's the processed blocks. We pass
  // this (not raw `input`) to processTextPrompt so resized/normalized image
  // blocks actually reach the API — otherwise the resize work above is
  // discarded for the regular prompt path. Also normalizes bridge inputs
  // where iOS may send `mediaType` instead of `media_type` (mobile-apps#5825).
  let normalizedInput: string | ContentBlockParam[] = input

  if (typeof input === 'string') {
    inputString = input
  } else if (input.length > 0) {
    queryCheckpoint('query_image_processing_start')
    const processedBlocks: ContentBlockParam[] = []
    for (const block of input) {
      if (block.type === 'image') {
        const resized = await maybeResizeAndDownsampleImageBlock(block)
        // Collect image metadata for isMeta message
        if (resized.dimensions) {
          const metadataText = createImageMetadataText(resized.dimensions)
          if (metadataText) {
            imageMetadataTexts.push(metadataText)
          }
        }
        processedBlocks.push(resized.block)
      } else {
        processedBlocks.push(block)
      }
    }
    normalizedInput = processedBlocks
    queryCheckpoint('query_image_processing_end')
    // Extract the input string from the last content block if it is text,
    // and keep track of the preceding content blocks
    const lastBlock = processedBlocks[processedBlocks.length - 1]
    if (lastBlock?.type === 'text') {
      inputString = lastBlock.text
      precedingInputBlocks = processedBlocks.slice(0, -1)
    } else {
      precedingInputBlocks = processedBlocks
    }
  }

  if (inputString === null && mode !== 'prompt') {
    throw new Error(`Mode: ${mode} requires a string input.`)
  }

  // Extract and convert image content to content blocks early
  // Keep track of IDs in order for message storage
  const imageContents = pastedContents
    ? Object.values(pastedContents).filter(isValidImagePaste)
    : []
  const imagePasteIds = imageContents.map(img => img.id)

  // Store images to disk so Claude can reference the path in context
  // (for manipulation with CLI tools, uploading to PRs, etc.)
  const storedImagePaths = pastedContents
    ? await storeImages(pastedContents)
    : new Map<number, string>()

  // Resize pasted images to ensure they fit within API limits (parallel processing)
  queryCheckpoint('query_pasted_image_processing_start')
  const imageProcessingResults = await Promise.all(
    imageContents.map(async pastedImage => {
      const imageBlock: ImageBlockParam = {
        type: 'image',
        source: {
          type: 'base64',
          media_type: (pastedImage.mediaType ||
            'image/png') as Base64ImageSource['media_type'],
          data: pastedImage.content,
        },
      }
      logEvent('tengu_pasted_image_resize_attempt', {
        original_size_bytes: pastedImage.content.length,
      })
      const resized = await maybeResizeAndDownsampleImageBlock(imageBlock)
      return {
        resized,
        originalDimensions: pastedImage.dimensions,
        sourcePath:
          pastedImage.sourcePath ?? storedImagePaths.get(pastedImage.id),
      }
    }),
  )
  // Collect results preserving order
  const imageContentBlocks: ContentBlockParam[] = []
  for (const {
    resized,
    originalDimensions,
    sourcePath,
  } of imageProcessingResults) {
    // Collect image metadata for isMeta message (prefer resized dimensions)
    if (resized.dimensions) {
      const metadataText = createImageMetadataText(
        resized.dimensions,
        sourcePath,
      )
      if (metadataText) {
        imageMetadataTexts.push(metadataText)
      }
    } else if (originalDimensions) {
      // Fall back to original dimensions if resize didn't provide them
      const metadataText = createImageMetadataText(
        originalDimensions,
        sourcePath,
      )
      if (metadataText) {
        imageMetadataTexts.push(metadataText)
      }
    } else if (sourcePath) {
      // If we have a source path but no dimensions, still add source info
      imageMetadataTexts.push(`[Image source: ${sourcePath}]`)
    }
    imageContentBlocks.push(resized.block)
  }
  queryCheckpoint('query_pasted_image_processing_end')

  // Bridge-safe slash command override: mobile/web clients set bridgeOrigin
  // with skipSlashCommands still true (defense-in-depth against exit words and
  // immediate-command fast paths). Resolve the command here — if it passes
  // isBridgeSafeCommand, clear the skip so the gate below opens. If it's a
  // known-but-unsafe command (local-jsx UI or terminal-only), short-circuit
  // with a helpful message rather than letting the model see raw "/config".
  let effectiveSkipSlash = skipSlashCommands
  if (bridgeOrigin && inputString !== null && inputString.startsWith('/')) {
    const parsed = parseSlashCommand(inputString)
    const cmd = parsed
      ? findCommand(parsed.commandName, context.options.commands)
      : undefined
    if (cmd) {
      if (isBridgeSafeCommand(cmd)) {
        effectiveSkipSlash = false
      } else {
        const msg = `/${getCommandName(cmd)} isn't available over Remote Control.`
        return {
          messages: [
            createUserMessage({ content: inputString, uuid }),
            createCommandInputMessage(
              `<local-command-stdout>${msg}</local-command-stdout>`,
            ),
          ],
          shouldQuery: false,
          resultText: msg,
        }
      }
    }
    // Unknown /foo or unparseable — fall through to plain text, same as
    // pre-#19134. A mobile user typing "/shrug" shouldn't see "Unknown skill".
  }

  // Ultraplan keyword — route through /ultraplan. Detect on the
  // pre-expansion input so pasted content containing the word cannot
  // trigger a CCR session; replace with "plan" in the expanded input so
  // the CCR prompt receives paste contents and stays grammatical. See
  // keyword.ts for the quote/path exclusions. Interactive prompt mode +
  // non-slash-prefixed only:
  // headless/print mode filters local-jsx commands out of context.options,
  // so routing to /ultraplan there yields "Unknown skill" — and there's no
  // rainbow animation in print mode anyway.
  // Runs before attachment extraction so this path matches the slash-command
  // path below (no await between setUserInputOnProcessing and setAppState —
  // React batches both into one render, no flash).
  if (
    feature('ULTRAPLAN') &&
    mode === 'prompt' &&
    !context.options.isNonInteractiveSession &&
    inputString !== null &&
    !effectiveSkipSlash &&
    !inputString.startsWith('/') &&
    !context.getAppState().ultraplanSessionUrl &&
    !context.getAppState().ultraplanLaunching &&
    hasUltraplanKeyword(preExpansionInput ?? inputString)
  ) {
    if (deferCommands) return { messages: [], shouldQuery: false, deferred: true }
    logEvent('tengu_ultraplan_keyword', {})
    const rewritten = replaceUltraplanKeyword(inputString).trim()
    const { processSlashCommand } = await import('./processSlashCommand.js')
    const slashResult = await processSlashCommand(
      `/ultraplan ${rewritten}`,
      precedingInputBlocks,
      imageContentBlocks,
      [],
      context,
      setToolJSX,
      uuid,
      isAlreadyProcessing,
      canUseTool,
    )
    return addImageMetadataMessage(slashResult, imageMetadataTexts)
  }

  // For slash commands, attachments will be extracted within getMessagesForSlashCommand
  const shouldExtractAttachments =
    !skipAttachments &&
    inputString !== null &&
    (mode !== 'prompt' || effectiveSkipSlash || !inputString.startsWith('/'))

  queryCheckpoint('query_attachment_loading_start')
  const attachmentMessages = shouldExtractAttachments
    ? await toArray(
        getAttachmentMessages(
          inputString,
          context,
          ideSelection ?? null,
          [], // queuedCommands - handled by query.ts for mid-turn attachments
          messages,
          querySource,
        ),
      )
    : []
  queryCheckpoint('query_attachment_loading_end')

  // Bash commands
  if (inputString !== null && mode === 'bash') {
    if (deferCommands) return { messages: [], shouldQuery: false, deferred: true }
    const { processBashCommand } = await import('./processBashCommand.js')
    return addImageMetadataMessage(
      await processBashCommand(
        inputString,
        precedingInputBlocks,
        attachmentMessages,
        context,
        setToolJSX,
      ),
      imageMetadataTexts,
    )
  }

  // Slash commands
  // Skip for remote bridge messages — input from CCR clients is plain text
  if (
    inputString !== null &&
    !effectiveSkipSlash &&
    inputString.startsWith('/')
  ) {
    if (deferCommands) return { messages: [], shouldQuery: false, deferred: true }
    const { processSlashCommand } = await import('./processSlashCommand.js')
    const slashResult = await processSlashCommand(
      inputString,
      precedingInputBlocks,
      imageContentBlocks,
      attachmentMessages,
      context,
      setToolJSX,
      uuid,
      isAlreadyProcessing,
      canUseTool,
      undefined,
      promptId,
    )
    return addImageMetadataMessage(slashResult, imageMetadataTexts)
  }

  const shouldTriggerUltracodeKeyword =
    inputString !== null &&
    mode === 'prompt' &&
    !effectiveSkipSlash &&
    isUltracodeKeywordTriggerEnabled(context.getAppState().settings) &&
    hasUltracodeKeyword(preExpansionInput ?? inputString)

  if (shouldTriggerUltracodeKeyword) {
    attachmentMessages.push(
      createAttachmentMessage({ type: 'workflow_keyword_request' }),
    )
  }

  // Log agent mention queries for analysis
  if (inputString !== null && mode === 'prompt') {
    const trimmedInput = inputString.trim()

    const agentMention = attachmentMessages.find(
      // @ts-ignore - recovered code
      (m): m is AttachmentMessage<AgentMentionAttachment> =>
        // @ts-ignore - recovered code
        m.attachment.type === 'agent_mention',
    )

    if (agentMention) {
      const agentMentionString = `@agent-${agentMention.attachment.agentType}`
      const isSubagentOnly = trimmedInput === agentMentionString
      const isPrefix =
        trimmedInput.startsWith(agentMentionString) && !isSubagentOnly

      // Log whenever users use @agent-<name> syntax
      logEvent('tengu_subagent_at_mention', {
        is_subagent_only: isSubagentOnly,
        is_prefix: isPrefix,
      })
    }
  }

  // Regular user prompt
  const promptResult: ProcessUserInputBaseResult = processTextPrompt(
    normalizedInput,
    imageContentBlocks,
    imagePasteIds,
    attachmentMessages,
    uuid,
    permissionMode,
    isMeta,
  )
  if (shouldTriggerUltracodeKeyword) {
    logEvent('tengu_ultracode_keyword', {})
    promptResult.effort = 'ultracode'
  }
  return {
    ...addImageMetadataMessage(promptResult, imageMetadataTexts),
    isRegularPrompt: true,
  }
}

// Adds image metadata texts as isMeta message to result
function addImageMetadataMessage(
  result: ProcessUserInputBaseResult,
  imageMetadataTexts: string[],
): ProcessUserInputBaseResult {
  if (imageMetadataTexts.length > 0) {
    result.messages.push(
      createUserMessage({
        content: imageMetadataTexts.map(text => ({ type: 'text', text })),
        isMeta: true,
      }),
    )
  }
  return result
}
