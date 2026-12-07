import type { z } from 'zod/v4'
import { HOOK_EVENTS } from '../../entrypoints/sdk/coreTypes.js'
import { HookCommandSchema, HookMatcherSchema } from '../../schemas/hooks.js'
import { escapeControlCharacters } from '../sanitization.js'

// Official 2.1.329 sanitizes a plugin's hooks before its schema runs: bad entries are dropped with a note,
// but a PreToolUse/PermissionRequest hook it cannot load fails the plugin, since it may guard permissions.
export const GUARD_REASON = 'a PreToolUse/PermissionRequest hook that cannot be loaded may be what guards the permissions declared beside it, so nothing it sits in is applied until the entry is fixed or removed'

/** Fails the whole plugin, not just its hooks file. */
export class GuardHookError extends Error {}

const GUARD_EVENTS = new Set(['PreToolUse', 'PermissionRequest'])
const EVENTS: readonly string[] = HOOK_EVENTS

type Problem = { path: string; problem: string }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

const shown = (key: string) => escapeControlCharacters(key.replace(/\n/g, '\u2424').replace(/\t/g, '\u2409'))

export function describeValue(value: unknown): string {
  if (value === null || value === undefined) return String(value)
  if (Array.isArray(value)) return 'an array'
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`
}

function issues(error: z.ZodError): string {
  return error.issues.map(issue => (issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message)).join('; ')
}

function declaresGuard(value: unknown): boolean {
  return isRecord(value) && Object.entries(value).some(([key, child]) => GUARD_EVENTS.has(key) && child !== null && child !== undefined && !(Array.isArray(child) && child.length === 0))
}

function looksLikeMatcher(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (!('matcher' in value) && Object.keys(value).some(key => EVENTS.includes(key))) return false
  const hooks = value.hooks
  if (Array.isArray(hooks)) return hooks.length > 0
  return isRecord(hooks) && ('matcher' in value || typeof hooks.type === 'string')
}

function holdsGuard(value: unknown, depth = 3, matchersCount = true, inHooksList = false): boolean {
  if (declaresGuard(value)) return true
  if (matchersCount && looksLikeMatcher(value)) return true
  if (depth === 0 || !value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => holdsGuard(item, depth - 1, matchersCount, inHooksList))
  if (inHooksList && typeof (value as Record<string, unknown>).type === 'string') return false
  return Object.entries(value).some(([key, child]) => holdsGuard(child, depth - 1, matchersCount && !EVENTS.includes(key), key === 'hooks' && Array.isArray(child)))
}

/** Whether a hooks.json declares PreToolUse/PermissionRequest outside its "hooks" object. */
export function declaresGuardOutsideHooks(config: unknown): boolean {
  if (looksLikeMatcher(config)) return true
  if (!isRecord(config)) return false
  return declaresGuard(config) || Object.entries(config).some(([key, child]) => key !== 'hooks' && holdsGuard(child, 3, !EVENTS.includes(key)))
}

/** Whether a hooks value holds a guard hook anywhere, so a parse error in it fails the plugin. */
export function mentionsGuard(value: unknown): boolean {
  if (looksLikeMatcher(value)) return true
  if (Array.isArray(value)) return value.some(mentionsGuard)
  return declaresGuard(value)
}

function sanitizeMatchers(matchers: unknown[], event: string): { stripped: Problem[]; unloadable: Problem[] } {
  const guard = GUARD_EVENTS.has(event)
  const types = new Set(HookCommandSchema().options.map(option => option.shape.type.value as string))
  const dropped: Problem[] = []
  const guards: Problem[] = []
  for (let m = matchers.length - 1; m >= 0; m--) {
    const matcher = matchers[m]
    const drop = (problem: string) => {
      if (!guard) matchers.splice(m, 1)
      dropped.push({ path: `${m}`, problem })
    }
    if (holdsGuard(matcher, 3, false)) {
      ;(guard ? dropped : guards).push({ path: `${m}`, problem: 'holds PreToolUse/PermissionRequest hooks where a matcher was expected' })
      continue
    }
    if (!isRecord(matcher)) {
      drop(`Hook matcher must be an object; received ${describeValue(matcher)}`)
      continue
    }
    const entries = matcher.hooks
    if (!Array.isArray(entries)) {
      drop(`Hook matcher "hooks" must be an array of hook entries; received ${describeValue(entries)}`)
      continue
    }
    const bad: Problem[] = []
    for (let k = entries.length - 1; k >= 0; k--) {
      const problem = entryProblem(entries[k], types)
      if (problem === undefined) continue
      if (!guard) entries.splice(k, 1)
      bad.push({ path: `${m}.hooks.${k}`, problem })
    }
    const parsed = HookMatcherSchema().safeParse(guard ? { ...matcher, hooks: [] } : matcher)
    if (!parsed.success) {
      drop(`Invalid hook matcher (${issues(parsed.error)})`)
      continue
    }
    dropped.push(...bad)
  }
  dropped.reverse()
  guards.reverse()
  return guard ? { stripped: [], unloadable: dropped } : { stripped: dropped, unloadable: guards }
}

function entryProblem(entry: unknown, types: Set<string>): string | undefined {
  if (!isRecord(entry)) return `Hook entry must be an object; received ${describeValue(entry)}`
  const type = entry.type
  if (typeof type !== 'string') return type === undefined ? 'Hook entry has no "type"' : `Hook entry "type" must be a string; received ${describeValue(type)}`
  if (!types.has(type)) return `Unknown hook type "${shown(type)}"`
  const parsed = HookCommandSchema().safeParse(entry)
  return parsed.success ? undefined : `Invalid ${type} hook (${issues(parsed.error)})`
}

/** Drops the hooks official 2.1.329 ignores, in place; returns a note for each and the guard hooks it cannot load. */
export function sanitizePluginHooks(hooks: unknown): { notes: string[]; unloadableGuards: string[] } {
  if (looksLikeMatcher(hooks) || (Array.isArray(hooks) && hooks.some(looksLikeMatcher)))
    return { notes: [], unloadableGuards: [`hooks: must be an object mapping event names to matcher arrays; received ${Array.isArray(hooks) ? 'an array of matchers' : 'a single matcher'}`] }
  if (!isRecord(hooks)) return { notes: [], unloadableGuards: [] }
  const notes: string[] = []
  const unloadableGuards: string[] = []
  for (const [event, value] of Object.entries(hooks)) {
    const name = shown(event)
    if (!EVENTS.includes(event)) {
      if (holdsGuard(value, 3, !Array.isArray(value))) {
        unloadableGuards.push(`hooks.${name}: not a hook event, but it holds PreToolUse/PermissionRequest hooks`)
        continue
      }
      delete hooks[event]
      notes.push(`hooks.${name}: unknown hook event; entry ignored`)
      continue
    }
    if (!Array.isArray(value)) {
      if ((GUARD_EVENTS.has(event) && value !== null) || holdsGuard(value, 3, false)) {
        unloadableGuards.push(`hooks.${name}: must be an array of matchers; received ${describeValue(value)}`)
        continue
      }
      delete hooks[event]
      notes.push(`hooks.${name}: must be an array of matchers; received ${describeValue(value)}; entry ignored`)
      continue
    }
    const { stripped, unloadable } = sanitizeMatchers(value, event)
    for (const item of stripped) notes.push(`hooks.${name}.${item.path}: ${item.problem}; entry ignored`)
    for (const item of unloadable) unloadableGuards.push(`hooks.${name}.${item.path}: ${item.problem}`)
  }
  return { notes, unloadableGuards }
}
