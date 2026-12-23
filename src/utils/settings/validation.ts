import type { ConfigScope } from 'src/services/mcp/types.js'
import type { ZodError, ZodIssue } from 'zod/v4'
import { jsonParse } from '../slowOperations.js'
import { plural } from '../stringUtils.js'
import { HOOK_EVENTS } from '../../entrypoints/agentSdkTypes.js'
import { HookCommandSchema, HookMatcherSchema } from '../../schemas/hooks.js'
import { validatePermissionRule } from './permissionValidation.js'
import { generateSettingsJSONSchema } from './schemaOutput.js'
import type { SettingsJson } from './types.js'
import { ClientVersionSchema, SettingsSchema } from './types.js'
import { getValidationTip } from './validationTips.js'

/**
 * Helper type guards for specific Zod v4 issue types
 * In v4, issue types have different structures than v3
 */
function isInvalidTypeIssue(issue: ZodIssue): issue is ZodIssue & {
  code: 'invalid_type'
  expected: string
  input: unknown
} {
  return issue.code === 'invalid_type'
}

function isInvalidValueIssue(issue: ZodIssue): issue is ZodIssue & {
  code: 'invalid_value'
  values: unknown[]
  input: unknown
} {
  return issue.code === 'invalid_value'
}

function isUnrecognizedKeysIssue(
  issue: ZodIssue,
): issue is ZodIssue & { code: 'unrecognized_keys'; keys: string[] } {
  return issue.code === 'unrecognized_keys'
}

function isTooSmallIssue(issue: ZodIssue): issue is ZodIssue & {
  code: 'too_small'
  minimum: number | bigint
  origin: string
} {
  return issue.code === 'too_small'
}

/** Field path in dot notation (e.g., "permissions.defaultMode", "env.DEBUG") */
export type FieldPath = string

export type ValidationError = {
  /** Relative file path */
  file?: string
  /** Field path in dot notation */
  path: FieldPath
  /** Human-readable error message */
  message: string
  /** Expected value or type */
  expected?: string
  /** The actual invalid value that was provided */
  invalidValue?: unknown
  /** Suggestion for fixing the error */
  suggestion?: string
  /** Link to relevant documentation */
  docLink?: string
  /** 'warning': only this entry was skipped; the rest of the file loaded */
  severity?: 'warning'
  /** MCP-specific metadata - only present for MCP configuration errors */
  mcpErrorMetadata?: {
    /** Which configuration scope this error came from */
    scope: ConfigScope
    /** The server name if error is specific to a server */
    serverName?: string
    /** Severity of the error */
    severity?: 'fatal' | 'warning'
    /** Set when the server entry was skipped (not loaded) because of this error */
    skipReason?: 'invalid_config' | 'unknown_type' | 'url_missing_type'
  }
}

export type SettingsWithErrors = {
  settings: SettingsJson
  errors: ValidationError[]
}

/**
 * Format a Zod validation error into human-readable validation errors
 */
/**
 * Get the type string for an unknown value (for error messages)
 */
function getReceivedType(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function extractReceivedFromMessage(msg: string): string | undefined {
  const match = msg.match(/received (\w+)/)
  return match ? match[1] : undefined
}

/**
 * The stderr report a text-mode -p run prints for settings problems, like
 * 2.1.311 (the interactive REPL shows a dialog instead). Undefined when none.
 */
export function formatSettingsLoadReport(errors: ValidationError[]): string | undefined {
  const own = errors.filter(e => !e.mcpErrorMetadata)
  const failedFiles = new Set(own.filter(e => e.severity !== 'warning').map(e => e.file))
  const notLoaded = own.filter(e => failedFiles.has(e.file))
  const skipped = own.filter(e => !failedFiles.has(e.file))
  const list = (group: ValidationError[]): string =>
    [...new Set(group.map(e => e.file ?? ''))]
      .map(file => [file, group.filter(e => (e.file ?? '') === file)] as const)
      .flatMap(([file, entries]) => [
        ...entries.slice(0, 10).map(e => `  ${file}${e.path ? ` (${e.path})` : ''}: ${e.message}`),
        ...(entries.length > 10 ? [`  … and ${entries.length - 10} more in ${file}`] : []),
      ])
      .join('\n')
  const parts: string[] = []
  if (notLoaded.length > 0) {
    parts.push(
      `These settings files did not load, so nothing in them is in effect, including hooks and permission rules. Each loads again once the problem listed for it is fixed:\n${list(notLoaded)}`,
    )
  }
  if (skipped.length > 0) {
    parts.push(`These settings entries were skipped; the rest of each file is in effect:\n${list(skipped)}`)
  }
  return parts.length > 0 ? `${parts.join('\n')}\n` : undefined
}

export function formatZodError(
  error: ZodError,
  filePath: string,
): ValidationError[] {
  return error.issues.map((issue): ValidationError => {
    const path = issue.path.map(String).join('.')
    let message = issue.message
    let expected: string | undefined

    let enumValues: string[] | undefined
    let expectedValue: string | undefined
    let receivedValue: unknown
    let invalidValue: unknown

    if (isInvalidValueIssue(issue)) {
      enumValues = issue.values.map(v => String(v))
      expectedValue = enumValues.join(' | ')
      receivedValue = undefined
      invalidValue = undefined
    } else if (isInvalidTypeIssue(issue)) {
      expectedValue = issue.expected
      const receivedType = extractReceivedFromMessage(issue.message)
      receivedValue = receivedType ?? getReceivedType(issue.input)
      invalidValue = receivedType ?? getReceivedType(issue.input)
    } else if (isTooSmallIssue(issue)) {
      expectedValue = String(issue.minimum)
    } else if (issue.code === 'custom' && 'params' in issue) {
      const params = issue.params as { received?: unknown }
      receivedValue = params.received
      invalidValue = receivedValue
    }

    const tip = getValidationTip({
      path,
      code: issue.code,
      expected: expectedValue,
      received: receivedValue,
      enumValues,
      message: issue.message,
      value: receivedValue,
    })

    if (isInvalidValueIssue(issue)) {
      expected = enumValues?.map(v => `"${v}"`).join(', ')
      message = `Invalid value. Expected one of: ${expected}`
    } else if (isInvalidTypeIssue(issue)) {
      const receivedType =
        extractReceivedFromMessage(issue.message) ??
        getReceivedType(issue.input)
      if (
        issue.expected === 'object' &&
        receivedType === 'null' &&
        path === ''
      ) {
        message = 'Invalid or malformed JSON'
      } else {
        message = `Expected ${issue.expected}, but received ${receivedType}`
      }
    } else if (isUnrecognizedKeysIssue(issue)) {
      const keys = issue.keys.join(', ')
      message = `Unrecognized ${plural(issue.keys.length, 'field')}: ${keys}`
    } else if (isTooSmallIssue(issue)) {
      message = `Number must be greater than or equal to ${issue.minimum}`
      expected = String(issue.minimum)
    }

    return {
      file: filePath,
      path,
      message,
      expected,
      invalidValue,
      suggestion: tip?.suggestion,
      docLink: tip?.docLink,
    }
  })
}

/**
 * Validates that settings file content conforms to the SettingsSchema.
 * This is used during file edits to ensure the resulting file is valid.
 */
export function validateSettingsFileContent(content: string):
  | {
      isValid: true
    }
  | {
      isValid: false
      error: string
      fullSchema: string
    } {
  try {
    // Parse the JSON first
    const jsonData = jsonParse(content)

    // Validate against SettingsSchema in strict mode
    const result = SettingsSchema().strict().safeParse(jsonData)

    if (result.success) {
      return { isValid: true }
    }

    // Format the validation error in a helpful way
    const errors = formatZodError(result.error, 'settings')
    const errorMessage =
      'Settings validation failed:\n' +
      errors.map(err => `- ${err.path}: ${err.message}`).join('\n')

    return {
      isValid: false,
      error: errorMessage,
      fullSchema: generateSettingsJSONSchema(),
    }
  } catch (parseError) {
    return {
      isValid: false,
      error: `Invalid JSON: ${parseError instanceof Error ? parseError.message : 'Unknown parsing error'}`,
      fullSchema: generateSettingsJSONSchema(),
    }
  }
}

/**
 * Filters invalid permission rules from raw parsed JSON data before schema validation.
 * This prevents one bad rule from poisoning the entire settings file.
 * Returns warnings for each filtered rule.
 */
export function filterInvalidPermissionRules(
  data: unknown,
  filePath: string,
): ValidationError[] {
  if (!data || typeof data !== 'object') return []
  const obj = data as Record<string, unknown>
  if (!obj.permissions || typeof obj.permissions !== 'object') return []
  const perms = obj.permissions as Record<string, unknown>

  const warnings: ValidationError[] = []
  for (const key of ['allow', 'deny', 'ask'] as const) {
    const rules = perms[key]
    if (!Array.isArray(rules)) continue

    perms[key] = rules.filter(rule => {
      if (typeof rule !== 'string') {
        warnings.push({
          file: filePath,
          path: `permissions.${key}`,
          message: `Non-string value in ${key} array was removed`,
          invalidValue: rule,
        })
        return false
      }
      const result = validatePermissionRule(rule, key)
      if (!result.valid) {
        let message = `Invalid permission rule "${rule}" was skipped`
        if (result.error) message += `: ${result.error}`
        if (result.suggestion) message += `. ${result.suggestion}`
        warnings.push({
          file: filePath,
          path: `permissions.${key}`,
          message,
          invalidValue: rule,
        })
        return false
      }
      return true
    })
  }
  return warnings
}

// A PreToolUse/PermissionRequest hook may be what guards the permissions in
// the same file, so a malformed one still rejects the whole file.
const GUARD_HOOK_EVENTS = new Set(['PreToolUse', 'PermissionRequest'])

function holdsGuardHooks(value: unknown, depth = 3): boolean {
  if (depth === 0 || !value || typeof value !== 'object') return false
  if (Array.isArray(value))
    return value.some(item => holdsGuardHooks(item, depth - 1))
  return Object.entries(value).some(
    ([key, child]) =>
      GUARD_HOOK_EVENTS.has(key) || holdsGuardHooks(child, depth - 1),
  )
}

const VERSION_NUMBER_FIELDS = [
  'ClaudeOAuthClientVersion',
  'ClaudeApiClientVersion',
  'CodexVersion',
  'ClaudeSDKVersion',
] as const

/**
 * Drops an invalid versionNumber object or invalid fields inside it before
 * schema validation, so a bad version string falls back to its built-in
 * default instead of rejecting the whole settings file. Returns a warning for
 * each dropped value.
 */
export function filterInvalidVersionNumber(
  data: unknown,
  filePath: string,
): ValidationError[] {
  if (!data || typeof data !== 'object') return []
  const settings = data as Record<string, unknown>
  const versionNumber = settings.versionNumber
  if (versionNumber === undefined) return []
  if (
    !versionNumber ||
    typeof versionNumber !== 'object' ||
    Array.isArray(versionNumber)
  ) {
    delete settings.versionNumber
    return [
      {
        file: filePath,
        path: 'versionNumber',
        message:
          'versionNumber must be an object. It was ignored and built-in versions are used.',
        invalidValue: versionNumber,
      },
    ]
  }
  const fields = versionNumber as Record<string, unknown>
  const warnings: ValidationError[] = []
  for (const field of VERSION_NUMBER_FIELDS) {
    if (fields[field] === undefined) continue
    if (ClientVersionSchema().safeParse(fields[field]).success) continue
    warnings.push({
      file: filePath,
      path: `versionNumber.${field}`,
      message: `Invalid ${field} was ignored; the built-in default is used. Use a nonempty version without whitespace or HTTP control characters.`,
      invalidValue: fields[field],
    })
    delete fields[field]
  }
  return warnings
}

/**
 * Drops unknown hook events and malformed hook matchers/entries before schema
 * validation so one bad entry doesn't reject the whole settings file
 * (official 2.1.101 / 2.1.122). Guard events are left for the schema to
 * reject. Returns a warning for each dropped entry.
 */
export function filterInvalidHooks(
  data: unknown,
  filePath: string,
): ValidationError[] {
  if (!data || typeof data !== 'object') return []
  const hooks = (data as Record<string, unknown>).hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return []
  const events = hooks as Record<string, unknown>
  const known = new Set<string>(HOOK_EVENTS)
  const warnings: ValidationError[] = []
  const warn = (path: string, message: string, invalidValue?: unknown) =>
    warnings.push({
      file: filePath,
      path,
      message,
      invalidValue,
      docLink: 'https://code.claude.com/docs/en/hooks',
    })

  for (const [event, matchers] of Object.entries(events)) {
    if (!known.has(event)) {
      if (holdsGuardHooks(matchers)) continue
      delete events[event]
      warn(
        `hooks.${event}`,
        `Unknown hook event "${event}" was ignored. Valid events: ${HOOK_EVENTS.join(', ')}`,
        event,
      )
      continue
    }
    if (GUARD_HOOK_EVENTS.has(event)) continue
    if (!Array.isArray(matchers)) {
      if (holdsGuardHooks(matchers)) continue
      delete events[event]
      warn(
        `hooks.${event}`,
        `Hook event "${event}" must be an array of matchers. This entry was ignored.`,
        matchers,
      )
      continue
    }
    for (let i = matchers.length - 1; i >= 0; i--) {
      const matcher = matchers[i]
      if (holdsGuardHooks(matcher)) continue
      const entries =
        matcher && typeof matcher === 'object'
          ? (matcher as { hooks?: unknown }).hooks
          : undefined
      if (Array.isArray(entries)) {
        for (let j = entries.length - 1; j >= 0; j--) {
          if (HookCommandSchema().safeParse(entries[j]).success) continue
          warn(
            `hooks.${event}.${i}.hooks.${j}`,
            'Invalid hook entry was ignored',
            entries[j],
          )
          entries.splice(j, 1)
        }
      }
      if (HookMatcherSchema().safeParse(matcher).success) continue
      matchers.splice(i, 1)
      warn(`hooks.${event}.${i}`, 'Invalid hook matcher was ignored', matcher)
    }
  }
  return warnings
}
