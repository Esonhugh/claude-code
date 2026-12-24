import { formatPluginDisplayName } from './uiNoticeText.js'
import type { PromptOrigin } from './promptAdapter.js'

export function formatPluginPrompt(
  text: string,
  origin: Extract<PromptOrigin, { kind: 'plugin' }>,
  midTurn = false,
): string {
  if (origin.asUser === true)
    return midTurn
      ? `The user sent a new message while you were working:\n${text}\n\nThis is how Claude Code surfaces messages the user sends mid-turn — within the running turn, often alongside the next tool result, rather than as a separate conversation turn. Address the message above as you continue this turn.`
      : text
  const name = formatPluginDisplayName(origin.name)
  return midTurn
    ? `The ${name} plugin sent a message while you were working:\n${text}\n\nThis is how Claude Code surfaces prompts a plugin submits mid-turn — within the running turn, often alongside the next tool result. Address the message above as you continue this turn.`
    : `The ${name} plugin sent a message:\n${text}\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns — it starts this turn in the user's place. Address the message above.`
}
