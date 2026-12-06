import { type ComponentProps, createElement } from 'react'
import { z } from 'zod/v4'

import { MessageResponse } from '../../components/MessageResponse.js'
import { Text } from '../../ink.js'
import {
  forgetMemory,
  type ForgetResult,
  isReservedMemoryName,
  memoryExists,
  rememberMemory,
  type RememberResult,
} from '../../memdir/memoryStore.js'
import { MEMORY_TYPES } from '../../memdir/memoryTypes.js'
import { isAutoMemoryEnabled, isSqliteMemoryEnabled } from '../../memdir/paths.js'
import { buildTool, type ToolDef, type ValidationResult } from '../../Tool.js'
import { formatFileSize } from '../../utils/format.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { RECALL_TOOL_NAME } from '../RecallTool/constants.js'
import { REMEMBER_TOOL_NAME } from './constants.js'

/** Recall shows only this much of a memory file. */
const RECALL_BYTES = 4096

// One flat object rather than a union per action: the API takes a plain object schema,
// and validateInput reports which fields the chosen action needs (as LSPTool does).
const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z.enum(['remember', 'forget']).describe('remember: save a memory or replace one. forget: delete one.'),
    name: z
      .string()
      .describe('The memory\'s name: a short kebab-case slug, which is its file name without .md.'),
    description: z
      .string()
      .optional()
      .describe('remember: one specific line saying what the memory holds; recall uses it to judge relevance.'),
    type: z.enum(MEMORY_TYPES).optional().describe('remember: the kind of memory.'),
    body: z.string().optional().describe('remember: the full text of the memory.'),
    reason: z.string().optional().describe('forget: why the memory is deleted.'),
    replacedBy: z
      .string()
      .optional()
      .describe('forget: name of the memory that supersedes this one; links to the forgotten memory are pointed at it.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
type Input = z.infer<InputSchema>

type Output =
  | ({ action: 'remember'; name: string } & RememberResult)
  | ({ action: 'forget'; name: string; replacedBy?: string } & ForgetResult)

/** Models often pass the file name; the name is that without `.md`. */
function memoryName(raw: string): string {
  return raw.trim().replace(/\.md$/i, '')
}

function isMemoryName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !isReservedMemoryName(name)
}

function invalid(message: string): ValidationResult {
  return { result: false, message, errorCode: 1 }
}

const names = (list: string[]) => list.map(n => `\`${n}\``).join(', ')

export const RememberTool = buildTool({
  name: REMEMBER_TOOL_NAME,
  searchHint: 'save, correct or delete a saved memory',
  maxResultSizeChars: 20_000,
  strict: true,
  async description() {
    return 'Save, correct or delete a memory of this project'
  },
  async prompt() {
    const find = isSqliteMemoryEnabled()
      ? `Call ${RECALL_TOOL_NAME} first to learn whether a memory on the subject exists and what its name is`
      : 'Check the MEMORY.md index first to learn whether a memory on the subject exists and what its name is'
    return `Save, correct or delete a memory of this project. The tool writes the memory file, its frontmatter and its MEMORY.md index line, so memory files are not edited by hand.

- action "remember" saves one fact under \`name\`. A new name creates a memory. An existing name replaces that memory as a whole, so pass the complete corrected text, not a note about what changed. \`body\` is the fact itself; for feedback and project memories follow it with **Why:** and **How to apply:** lines, and link related memories with [[their-name]].
- action "forget" deletes the memory \`name\` because it is wrong or outdated, or because the user asks to forget it. Give the \`reason\`, and \`replacedBy\` when another memory supersedes it.

${find}: correct that memory instead of saving a second one, and forget one that turns out wrong instead of adding a note beside it. Replaced and forgotten versions are kept for 30 days, and the user can restore them.`
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  userFacingName() {
    return REMEMBER_TOOL_NAME
  },
  renderToolUseMessage({ action, name }) {
    return action && name ? `${action} "${memoryName(name)}"` : null
  },
  renderToolResultMessage(output) {
    const done = output.action === 'forget' ? 'Forgot' : output.replaced ? 'Replaced' : 'Saved'
    return createElement(
      MessageResponse,
      { height: 1 } as ComponentProps<typeof MessageResponse>,
      createElement(Text, null, `${done} ${output.name}`),
    )
  },
  isEnabled() {
    // Recall and Remember come as a pair: the index is what makes memory
    // searchable, so the tools exist only when SQLite memory mode is on.
    // Without it, MEMORY.md stays in context and memory files are read and
    // written with the ordinary file tools.
    return isAutoMemoryEnabled() && isSqliteMemoryEnabled()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return false
  },
  async validateInput(input: Input): Promise<ValidationResult> {
    const name = memoryName(input.name)
    if (!isMemoryName(name)) {
      return invalid(`"${input.name}" is not a memory name. Use a short kebab-case slug such as release-branch.`)
    }
    if (input.action === 'remember') {
      if (input.reason !== undefined || input.replacedBy !== undefined) {
        return invalid('reason and replacedBy belong to action "forget".')
      }
      if (!input.description?.trim() || !input.type || !input.body?.trim()) {
        return invalid('action "remember" needs description, type and body.')
      }
      return { result: true }
    }
    if (input.description !== undefined || input.type !== undefined || input.body !== undefined) {
      return invalid('description, type and body belong to action "remember".')
    }
    if (!input.reason?.trim()) return invalid('action "forget" needs a reason.')
    if (input.replacedBy !== undefined) {
      const replacedBy = memoryName(input.replacedBy)
      if (!isMemoryName(replacedBy) || replacedBy.toLowerCase() === name.toLowerCase()) {
        return invalid('replacedBy must be the name of another memory.')
      }
    }
    if (!(await memoryExists(name))) {
      return invalid(
        `This project has no memory named "${name}". Names are listed in ${isSqliteMemoryEnabled() ? `${RECALL_TOOL_NAME} results` : 'MEMORY.md'}; memories of other projects cannot be changed from here.`,
      )
    }
    return { result: true }
  },
  // Like Write and Edit inside the memory directory, which are allowed without asking.
  async checkPermissions(input) {
    return { behavior: 'allow', updatedInput: input }
  },
  async call(input) {
    const name = memoryName(input.name)
    if (input.action === 'forget') {
      const replacedBy = input.replacedBy === undefined ? undefined : memoryName(input.replacedBy)
      const result = await forgetMemory({ name, reason: input.reason!, replacedBy })
      return { data: { action: 'forget', name, replacedBy, ...result } }
    }
    const result = await rememberMemory({
      name,
      description: input.description!,
      type: input.type!,
      body: input.body!,
    })
    return { data: { action: 'remember', name, ...result } }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    const lines: string[] = []
    if (output.action === 'forget') {
      lines.push(
        `Forgot memory \`${output.name}\`. It is kept for 30 days and the user can restore it. A copy recalled earlier in this conversation no longer applies.`,
      )
      if (output.relinked.length > 0) {
        lines.push(`Links to it now point to \`${output.replacedBy}\` in: ${names(output.relinked)}.`)
      }
      if (output.linking.length > 0) lines.push(`Still linking to it: ${names(output.linking)}.`)
    } else {
      lines.push(
        output.replaced
          ? `Replaced memory \`${output.name}\`. The previous version is kept for 30 days.`
          : `Saved memory \`${output.name}\`.`,
      )
      if (output.bytes > RECALL_BYTES) {
        lines.push(
          `It is ${formatFileSize(output.bytes)}, and recall shows only the first ${formatFileSize(RECALL_BYTES)}: shorten it.`,
        )
      }
      if (output.similar.length > 0) {
        lines.push(
          `Other memories share words with it: ${names(output.similar)}. If one of them records the same fact, save the fact under one name and forget the other.`,
        )
      }
    }
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: lines.join('\n'),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
