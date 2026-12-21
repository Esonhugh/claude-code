import { Ajv2020 } from 'ajv/dist/2020.js'
import { errorMessage } from '../../utils/errors.js'
import { logMCPError } from '../../utils/log.js'

const VALID_MCP_TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,128}$/
const VALID_MCP_PROPERTY_NAME_RE = /^[a-zA-Z0-9_.-]{1,64}$/
const DRAFT_2020_12_SCHEMA_RE =
  /^https?:\/\/json-schema\.org\/draft\/2020-12\/schema#?$/i

const ROOT_COMBINATOR_KEYS = ['allOf', 'anyOf', 'oneOf'] as const
type RootCombinatorKey = (typeof ROOT_COMBINATOR_KEYS)[number]

let cachedAjv2020: Ajv2020 | undefined

function getAjv2020(): Ajv2020 {
  if (!cachedAjv2020) {
    cachedAjv2020 = new Ajv2020({
      allErrors: true,
      strict: false,
      validateFormats: false,
    })
  }
  return cachedAjv2020
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveLocalSchemaRef(
  branch: Record<string, unknown>,
  rootSchema: Record<string, unknown>,
  visited = new Set<string>(),
): Record<string, unknown> | null {
  const ref = branch.$ref
  if (typeof ref !== 'string') {
    return branch
  }
  if (visited.has(ref)) {
    return null
  }
  visited.add(ref)

  const defsMatch = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref)
  if (!defsMatch) {
    return null
  }
  const [, containerKey, rawDefName] = defsMatch
  const defName = decodeURIComponent(
    (rawDefName ?? '').replace(/~1/g, '/').replace(/~0/g, '~'),
  )
  const container = rootSchema[containerKey!]
  if (!isPlainObject(container) || !isPlainObject(container[defName])) {
    return null
  }
  const target = container[defName] as Record<string, unknown>
  const resolvedTarget =
    typeof target.$ref === 'string'
      ? resolveLocalSchemaRef(target, rootSchema, visited)
      : target
  if (!resolvedTarget) {
    return null
  }

  const { $ref: _droppedRef, ...overrides } = branch
  return { ...resolvedTarget, ...overrides }
}

function summarizeBranchForDescription(
  branch: Record<string, unknown>,
  index: number,
): string {
  const label =
    typeof branch.title === 'string' && branch.title.trim()
      ? branch.title.trim()
      : typeof branch.description === 'string' && branch.description.trim()
        ? branch.description.trim()
        : `Option ${index + 1}`

  const propKeys = isPlainObject(branch.properties)
    ? Object.keys(branch.properties)
    : []
  const reqKeys =
    Array.isArray(branch.required) &&
    branch.required.every(r => typeof r === 'string')
      ? (branch.required as string[])
      : []

  if (propKeys.length === 0 && reqKeys.length === 0) {
    return `${label} (no parameters)`
  }
  const paramsList = propKeys.length > 0 ? propKeys.join(', ') : reqKeys.join(', ')
  if (reqKeys.length > 0) {
    return `${label} (${paramsList}; required: ${reqKeys.join(', ')})`
  }
  return `${label} (${paramsList})`
}

function flattenRootCombinators(
  rawSchema: Record<string, unknown>,
  originalDescription: string | undefined,
):
  | {
      ok: true
      schema: Record<string, unknown>
      description: string | undefined
    }
  | { ok: false; reason: string } {
  const activeCombinators = ROOT_COMBINATOR_KEYS.filter(
    key => Object.hasOwn(rawSchema, key) && rawSchema[key] !== undefined,
  )
  if (activeCombinators.length === 0) {
    return { ok: true, schema: rawSchema, description: originalDescription }
  }

  const mergedProps: Record<string, unknown> = {}
  if (rawSchema.properties !== undefined) {
    if (!isPlainObject(rawSchema.properties)) {
      return { ok: false, reason: 'root properties must be an object' }
    }
    Object.assign(mergedProps, rawSchema.properties)
  }

  let baseRequired: string[] = []
  if (rawSchema.required !== undefined) {
    if (
      !Array.isArray(rawSchema.required) ||
      !rawSchema.required.every(item => typeof item === 'string')
    ) {
      return { ok: false, reason: 'root required must be an array of strings' }
    }
    baseRequired = [...rawSchema.required]
  }

  const allOfRequired = new Set<string>(baseRequired)
  const guidanceBlocks: string[] = []

  for (const combinatorKey of activeCombinators) {
    const branches = rawSchema[combinatorKey]
    if (!Array.isArray(branches) || branches.length === 0) {
      return {
        ok: false,
        reason: `root ${combinatorKey} must be a non-empty array of object schemas`,
      }
    }

    const branchSummaries: string[] = []
    for (let i = 0; i < branches.length; i++) {
      const rawBranch = branches[i]
      if (!isPlainObject(rawBranch)) {
        return {
          ok: false,
          reason: `root ${combinatorKey}[${i}] is not a schema object`,
        }
      }
      const branch = resolveLocalSchemaRef(rawBranch, rawSchema)
      if (!branch) {
        return {
          ok: false,
          reason: `root ${combinatorKey}[${i}] $ref could not be resolved to a local object schema`,
        }
      }
      if (branch.type !== undefined && branch.type !== 'object') {
        return {
          ok: false,
          reason: `root ${combinatorKey}[${i}] has non-object type ${JSON.stringify(branch.type)}`,
        }
      }
      if (branch.enum !== undefined || branch.const !== undefined) {
        return {
          ok: false,
          reason: `root ${combinatorKey}[${i}] is a scalar enum/const branch, cannot flatten to an object`,
        }
      }
      // Nested root combinator inside a branch that has no properties/required
      if (
        branch.properties === undefined &&
        branch.required === undefined &&
        (Object.hasOwn(branch, 'anyOf') ||
          Object.hasOwn(branch, 'oneOf') ||
          Object.hasOwn(branch, 'allOf'))
      ) {
        const nested = flattenRootCombinators(
          {
            ...branch,
            ...(isPlainObject(rawSchema.$defs) && !isPlainObject(branch.$defs)
              ? { $defs: rawSchema.$defs }
              : {}),
            ...(isPlainObject(rawSchema.definitions) &&
            !isPlainObject(branch.definitions)
              ? { definitions: rawSchema.definitions }
              : {}),
          },
          undefined,
        )
        if (!nested.ok) {
          return nested
        }
        if (isPlainObject(nested.schema.properties)) {
          for (const [k, v] of Object.entries(nested.schema.properties)) {
            if (!Object.hasOwn(mergedProps, k)) {
              mergedProps[k] = v
            }
          }
        }
        if (
          combinatorKey === 'allOf' &&
          Array.isArray(nested.schema.required)
        ) {
          for (const req of nested.schema.required) {
            if (typeof req === 'string') allOfRequired.add(req)
          }
        }
        branchSummaries.push(summarizeBranchForDescription(nested.schema, i))
        continue
      }

      if (branch.properties !== undefined) {
        if (!isPlainObject(branch.properties)) {
          return {
            ok: false,
            reason: `root ${combinatorKey}[${i}].properties must be an object`,
          }
        }
        for (const [propName, propSchema] of Object.entries(branch.properties)) {
          if (!Object.hasOwn(mergedProps, propName)) {
            mergedProps[propName] = propSchema
          }
        }
      }

      if (branch.required !== undefined) {
        if (
          !Array.isArray(branch.required) ||
          !branch.required.every(item => typeof item === 'string')
        ) {
          return {
            ok: false,
            reason: `root ${combinatorKey}[${i}].required must be an array of strings`,
          }
        }
        if (combinatorKey === 'allOf') {
          for (const req of branch.required) {
            allOfRequired.add(req)
          }
        }
      }

      branchSummaries.push(summarizeBranchForDescription(branch, i))
    }

    const headerByKind: Record<RootCombinatorKey, string> = {
      allOf: 'Parameter groups (all apply)',
      anyOf: 'Parameter groups (provide at least one variant)',
      oneOf: 'Parameter groups (provide exactly one variant)',
    }
    guidanceBlocks.push(
      `${headerByKind[combinatorKey]}: ${branchSummaries.join(' | ')}`,
    )
  }

  const finalRequired =
    activeCombinators.includes('allOf')
      ? [...allOfRequired]
      : baseRequired

  const flattenedSchema: Record<string, unknown> = {
    ...(typeof rawSchema.$schema === 'string' && { $schema: rawSchema.$schema }),
    ...(typeof rawSchema.title === 'string' && { title: rawSchema.title }),
    ...(typeof rawSchema.description === 'string' && {
      description: rawSchema.description,
    }),
    ...(isPlainObject(rawSchema.$defs) && { $defs: rawSchema.$defs }),
    ...(isPlainObject(rawSchema.definitions) && {
      definitions: rawSchema.definitions,
    }),
    type: 'object',
    properties: mergedProps,
    ...(finalRequired.length > 0 && { required: finalRequired }),
  }

  const guidance = guidanceBlocks.join('\n')
  const updatedDescription = originalDescription?.trim()
    ? `${guidance}\n\n${originalDescription}`
    : guidance

  return {
    ok: true,
    schema: flattenedSchema,
    description: updatedDescription,
  }
}

function findInvalidPatternRegex(
  node: unknown,
  seen = new Set<unknown>(),
): string | null {
  if (!isPlainObject(node) && !Array.isArray(node)) {
    return null
  }
  if (seen.has(node)) {
    return null
  }
  seen.add(node)

  if (Array.isArray(node)) {
    for (const item of node) {
      const err = findInvalidPatternRegex(item, seen)
      if (err) return err
    }
    return null
  }

  if (typeof node.pattern === 'string') {
    try {
      new RegExp(node.pattern)
    } catch (e) {
      return `invalid regular expression in pattern ${JSON.stringify(node.pattern)}: ${errorMessage(e)}`
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === 'const' || key === 'enum' || key === 'default' || key === 'examples') {
      continue
    }
    const err = findInvalidPatternRegex(value, seen)
    if (err) return err
  }
  return null
}

/**
 * Validates and normalizes an individual MCP tool's name, description, and
 * `inputSchema` across all model providers (no GrowthBook gate).
 *
 * Returns `{ inputSchema, description }` when valid, or `null` (after logging
 * via `logMCPError`) when this single tool must be excluded.
 */
export function validateAndNormalizeMcpToolSchema({
  serverName,
  toolName,
  modelToolName,
  fullyQualifiedName,
  description,
  inputSchema,
}: {
  serverName: string
  toolName: string
  modelToolName: string
  fullyQualifiedName: string
  description?: string
  inputSchema: unknown
}): {
  inputSchema: Record<string, unknown>
  description: string | undefined
} | null {
  for (const candidateName of new Set([modelToolName, fullyQualifiedName])) {
    if (!VALID_MCP_TOOL_NAME_RE.test(candidateName)) {
      logMCPError(
        serverName,
        `Excluding MCP tool "${toolName}": tool name "${candidateName}" (${candidateName.length} chars) must match /^[a-zA-Z0-9_-]{1,128}$/`,
      )
      return null
    }
  }

  if (!isPlainObject(inputSchema)) {
    logMCPError(
      serverName,
      `Excluding MCP tool "${toolName}": inputSchema must be a JSON Schema object`,
    )
    return null
  }

  if (inputSchema.type !== undefined && inputSchema.type !== 'object') {
    logMCPError(
      serverName,
      `Excluding MCP tool "${toolName}": inputSchema.type must be "object" (got ${JSON.stringify(inputSchema.type)})`,
    )
    return null
  }

  const flattened = flattenRootCombinators(inputSchema, description)
  if (flattened.ok === false) {
    logMCPError(
      serverName,
      `Excluding MCP tool "${toolName}": ${flattened.reason}`,
    )
    return null
  }

  const schema = flattened.schema
  if (schema.type !== 'object') {
    logMCPError(
      serverName,
      `Excluding MCP tool "${toolName}": inputSchema.type must be "object"`,
    )
    return null
  }

  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      logMCPError(
        serverName,
        `Excluding MCP tool "${toolName}": inputSchema.properties must be an object`,
      )
      return null
    }
    for (const [propName, propValue] of Object.entries(schema.properties)) {
      if (!VALID_MCP_PROPERTY_NAME_RE.test(propName)) {
        logMCPError(
          serverName,
          `Excluding MCP tool "${toolName}": property name "${propName}" (${propName.length} chars) must match /^[a-zA-Z0-9_.-]{1,64}$/`,
        )
        return null
      }
      if (typeof propValue !== 'boolean' && !isPlainObject(propValue)) {
        logMCPError(
          serverName,
          `Excluding MCP tool "${toolName}": schema for property "${propName}" must be an object or boolean`,
        )
        return null
      }
    }
  }

  if (schema.required !== undefined) {
    if (
      !Array.isArray(schema.required) ||
      !schema.required.every(item => typeof item === 'string')
    ) {
      logMCPError(
        serverName,
        `Excluding MCP tool "${toolName}": inputSchema.required must be an array of strings`,
      )
      return null
    }
  }

  const regexError = findInvalidPatternRegex(schema)
  if (regexError) {
    logMCPError(serverName, `Excluding MCP tool "${toolName}": ${regexError}`)
    return null
  }

  const schemaDialect = schema.$schema
  if (schemaDialect !== undefined && typeof schemaDialect !== 'string') {
    logMCPError(
      serverName,
      `Excluding MCP tool "${toolName}": inputSchema.$schema must be a string`,
    )
    return null
  }

  const shouldValidateDraft202012 =
    schemaDialect === undefined ||
    (typeof schemaDialect === 'string' &&
      DRAFT_2020_12_SCHEMA_RE.test(schemaDialect))

  if (shouldValidateDraft202012) {
    // Strip top-level $id before Ajv compile so sibling tools sharing an $id
    // never collide in the shared Ajv2020 instance cache.
    const { $id: _droppedId, ...schemaForAjv } = schema
    const ajv = getAjv2020()
    const metaValid = ajv.validateSchema(schemaForAjv)
    if (!metaValid) {
      logMCPError(
        serverName,
        `Excluding MCP tool "${toolName}": invalid JSON Schema (Draft 2020-12): ${ajv.errorsText(ajv.errors)}`,
      )
      return null
    }
    try {
      ajv.compile(schemaForAjv)
    } catch (error) {
      logMCPError(
        serverName,
        `Excluding MCP tool "${toolName}": failed to compile JSON Schema: ${errorMessage(error)}`,
      )
      return null
    }
  }

  return {
    inputSchema: schema,
    description: flattened.description,
  }
}
