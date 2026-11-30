import figures from 'figures'
import * as React from 'react'
import { useEffect } from 'react'
import { Box, Text } from '../../ink.js'
import { errorMessage } from '../../utils/errors.js'
import { logError } from '../../utils/log.js'
import { type ValidationResult, validateComponentsDirectory, validateManifest } from '../../utils/plugins/validatePlugin.js'
import { plural } from '../../utils/stringUtils.js'

type Props = {
  onComplete: (result?: string) => void
  path?: string
}

export function ValidatePlugin({ onComplete, path }: Props): React.ReactNode {
  useEffect(() => {
    async function runValidation() {
      // If no path provided, show usage
      if (!path) {
        onComplete(
          'Usage: /plugin validate <path>\n\n' +
            'Validate a plugin or marketplace manifest, or the skills, agents,\n' +
            'and commands in a directory.\n\n' +
            'Examples:\n' +
            '  /plugin validate .claude-plugin/plugin.json\n' +
            '  /plugin validate /path/to/plugin-directory\n' +
            '  /plugin validate .claude/skills\n' +
            '  /plugin validate .claude\n' +
            '  /plugin validate .\n\n' +
            'When given a directory, validates .claude-plugin/marketplace.json\n' +
            'or .claude-plugin/plugin.json (both, and the plugin, if both exist).\n' +
            'With no manifest, the components are validated instead: a directory\n' +
            'named skills, agents, or commands validates its own; a directory\n' +
            'named .claude validates the ones inside it; any other directory\n' +
            'validates the ones under .claude, plus its top-level ones if a\n' +
            '.claude-plugin directory or a skills/<name>/SKILL.md marks it as a\n' +
            'plugin checkout.\n\n' +
            'Or from the command line:\n' +
            '  claude plugin validate <path>',
        )
        return
      }

      try {
        const manifest = await validateManifest(path)
        const found = manifest.errors[0]?.code === 'NO_MANIFEST' ? await validateComponentsDirectory(path) : null
        const components = found?.components ? found.results : null
        const shown: ValidationResult[] = components ?? [manifest, ...(found?.results ?? [])]
        const result = {
          success: shown.every(r => r.success),
          warnings: shown.flatMap(r => r.warnings),
        }

        let output = components
          ? `Validating components in: ${manifest.filePath}\n\n`
          : `Validating ${manifest.fileType} manifest: ${manifest.filePath}\n\n`

        for (const shownResult of shown) {
          if (shownResult !== manifest) output += `Validating ${shownResult.fileType}: ${shownResult.filePath}\n\n`
          if (shownResult.errors.length > 0) {
            output += `${figures.cross} Found ${shownResult.errors.length} ${plural(shownResult.errors.length, 'error')}:\n\n`
            shownResult.errors.forEach(error => {
              output += `  ${figures.pointer} ${error.path}: ${error.message}\n`
            })
            output += '\n'
          }
          if (shownResult.warnings.length > 0) {
            output += `${figures.warning} Found ${shownResult.warnings.length} ${plural(shownResult.warnings.length, 'warning')}:\n\n`
            shownResult.warnings.forEach(warning => {
              output += `  ${figures.pointer} ${warning.path}: ${warning.message}\n`
            })
            output += '\n'
          }
        }

        // Show success or failure
        if (result.success) {
          if (result.warnings.length > 0) {
            output += `${figures.tick} Validation passed with warnings\n`
          } else {
            output += `${figures.tick} Validation passed\n`
          }

          // Exit with code 0 (success)
          process.exitCode = 0
        } else {
          output += `${figures.cross} Validation failed\n`

          // Exit with code 1 (validation failure)
          process.exitCode = 1
        }

        onComplete(output)
      } catch (error) {
        // Exit with code 2 (unexpected error)
        process.exitCode = 2

        logError(error)

        onComplete(
          `${figures.cross} Unexpected error during validation: ${errorMessage(error)}`,
        )
      }
    }

    void runValidation()
  }, [onComplete, path])

  return (
    <Box flexDirection="column">
      <Text>Running validation...</Text>
    </Box>
  )
}
