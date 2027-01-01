/**
 * Sandbox types for the Claude Code Agent SDK
 *
 * This file is the single source of truth for sandbox configuration types.
 * Both the SDK and the settings validation import from here.
 */

import { z } from 'zod/v4'
import { lazySchema } from '../utils/lazySchema.js'

/**
 * Network configuration schema for sandbox.
 */
export const SandboxNetworkConfigSchema = lazySchema(() =>
  z
    .object({
      allowedDomains: z.array(z.string()).optional(),
      allowManagedDomainsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), only allowedDomains and WebFetch(domain:...) allow rules from managed settings are respected. ' +
            'User, project, local, and flag settings domains are ignored. Denied domains are still respected from all sources.',
        ),
      allowUnixSockets: z
        .array(z.string())
        .optional()
        .describe(
          'macOS only: Unix socket paths to allow. Ignored on Linux (seccomp cannot filter by path).',
        ),
      allowAllUnixSockets: z
        .boolean()
        .optional()
        .describe(
          'If true, allow all Unix sockets (disables blocking on both platforms).',
        ),
      allowLocalBinding: z.boolean().optional(),
      allowLocalPorts: z
        .array(z.number().int().min(1).max(65535))
        .optional()
        .describe(
          'macOS only: localhost TCP/UDP ports that sandboxed commands may connect to directly (official 2.1.352). Grants no binding or accepting.',
        ),
      allowMachLookup: z
        .array(z.string())
        .optional()
        .describe(
          'macOS only: Additional XPC/Mach service names to allow looking up. Supports trailing-wildcard prefix matching (e.g., "com.apple.coresimulator.*").',
        ),
      deniedDomains: z
        .array(z.string())
        .optional()
        .describe(
          'Domains that are always blocked, even if matched by allowedDomains. Supports the same wildcard syntax as allowedDomains. Merged from all settings sources regardless of allowManagedDomainsOnly.',
        ),
      strictAllowlist: z
        .boolean()
        .optional()
        .describe(
          'When true, the sandbox runtime deterministically denies hosts not in allowedDomains instead of prompting. Only honored from user, managed, or --settings settings.',
        ),
      tlsTerminate: z
        .object({
          caCertPath: z.string().optional(),
          caKeyPath: z.string().optional(),
          excludeDomains: z.array(z.string()).optional(),
          extraCaCertPaths: z.array(z.string()).optional(),
          maxTunnels: z.number().optional(),
          handshakeTimeoutMs: z.number().optional(),
        })
        .optional()
        .describe(
          '[EXPERIMENTAL] In-process TLS termination so the per-request filter can see HTTPS request bodies; required by credential masking. Omit both CA paths for an ephemeral CA. Only honored from user, managed, or --settings settings.',
        ),
      httpProxyPort: z.number().optional(),
      socksProxyPort: z.number().optional(),
      covers: z.enum(['commands', 'everything']).optional(),
      allow: z
        .array(
          z.union([
            z.string(),
            z.object({
              domain: z.union([z.string(), z.array(z.string()).min(1)]),
              path: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
              access: z.literal('read').optional(),
              when: z.array(z.string()).min(1).optional(),
            }),
          ]),
        )
        .optional(),
      ask: z
        .array(
          z.union([
            z.string(),
            z.object({
              domain: z.union([z.string(), z.array(z.string()).min(1)]),
              path: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
              access: z.literal('read').optional(),
            }),
          ]),
        )
        .optional(),
      deny: z
        .array(
          z.union([
            z.string(),
            z.object({
              domain: z.union([z.string(), z.array(z.string()).min(1)]),
              path: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
              access: z.literal('write').optional(),
            }),
          ]),
        )
        .optional(),
    })
    .optional(),
)

const CredentialMaskOptions = {
  mode: z.enum(['deny', 'mask']),
  extract: z.string().optional(),
  onExtractNoMatch: z.enum(['error', 'warn', 'deny']).optional(),
  decode: z.literal('jwt').optional(),
  maskClaims: z.array(z.string()).optional(),
  injectHosts: z.array(z.string()).optional(),
}

/**
 * Credential protection schema for sandbox. Only honored from user, managed,
 * or --settings settings.
 */
export const SandboxCredentialsConfigSchema = lazySchema(() =>
  z
    .object({
      preset: z
        .enum(['standard', 'default', 'none'])
        .optional()
        .describe(
          'Credential hiding preset (official 2.1.346). Defaults to masking local SSH and cloud credential paths (~/.ssh, ~/.aws, ~/.okta, etc.) in sandbox denyRead; set to "none" in trusted settings or re-open specific paths via sandbox.filesystem.allowRead.',
        ),
      files: z
        .array(
          z.object({
            path: z.string(),
            ...CredentialMaskOptions,
            maskDuplicates: z.boolean().optional(),
          }),
        )
        .optional()
        .describe(
          'Credential files or directories to protect. `deny` blocks reads inside the sandbox; `mask` substitutes a sentinel inside the sandbox and injects the real value at the proxy. On macOS `mask` degrades to `deny`.',
        ),
      envVars: z
        .array(
          z.object({
            name: z
              .string()
              .regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
            ...CredentialMaskOptions,
          }),
        )
        .optional()
        .describe(
          'Environment variables to protect. `deny` unsets the variable for sandboxed commands; `mask` substitutes a sentinel inside the sandbox and injects the real value at the proxy.',
        ),
      allowPlaintextInject: z.boolean().optional(),
      awsPairs: z
        .array(
          z.object({
            accessKeyIdVar: z.string(),
            secretAccessKeyVar: z.string(),
            sessionTokenVar: z.string().optional(),
          }),
        )
        .optional(),
      sigv4: z
        .object({
          streaming: z.enum(['passthrough', 'deny']).optional(),
          presigned: z.enum(['passthrough', 'deny']).optional(),
          sigv4a: z.enum(['passthrough', 'deny']).optional(),
        })
        .optional(),
    })
    .optional(),
)

/**
 * Filesystem configuration schema for sandbox.
 */
export const SandboxFilesystemConfigSchema = lazySchema(() =>
  z
    .object({
      allowWrite: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to allow writing within the sandbox. ' +
            'Merged with paths from Edit(...) allow permission rules.',
        ),
      denyWrite: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to deny writing within the sandbox. ' +
            'Merged with paths from Edit(...) deny permission rules.',
        ),
      denyRead: z
        .array(z.string())
        .optional()
        .describe(
          'Additional paths to deny reading within the sandbox. ' +
            'Merged with paths from Read(...) deny permission rules.',
        ),
      allowRead: z
        .array(z.string())
        .optional()
        .describe(
          'Paths to re-allow reading within denyRead regions. ' +
            'Takes precedence over denyRead for matching paths.',
        ),
      allowManagedReadPathsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (set in managed settings), only allowRead paths from policySettings are used.',
        ),
      disabled: z
        .boolean()
        .optional()
        .describe(
          'macOS and Linux/WSL only: skip filesystem isolation entirely while keeping network and seccomp isolation. ' +
            'Project and local settings are ignored; if managed settings configure sandbox.filesystem or a credentials.files deny entry, only managed settings can set this.',
        ),
      allow: z
        .array(
          z.union([
            z.string(),
            z.object({
              path: z.union([z.string(), z.array(z.string()).min(1)]),
            }),
          ]),
        )
        .optional(),
      deny: z
        .array(
          z.union([
            z.string(),
            z.object({
              path: z.union([z.string(), z.array(z.string()).min(1)]),
              access: z.literal('write').optional(),
            }),
          ]),
        )
        .optional(),
      ask: z
        .array(
          z.union([
            z.string(),
            z.object({
              path: z.union([z.string(), z.array(z.string()).min(1)]),
              access: z.literal('write').optional(),
            }),
          ]),
        )
        .optional(),
    })
    .optional(),
)

/**
 * Sandbox settings schema.
 */
export const SandboxSettingsSchema = lazySchema(() =>
  z
    .object({
      enabled: z.boolean().optional(),
      limits: z.enum(['all', 'network']).optional(),
      failIfUnavailable: z
        .boolean()
        .optional()
        .describe(
          'Exit with an error at startup if sandbox.enabled is true but the sandbox cannot start ' +
            '(missing dependencies, unsupported platform, or platform not in enabledPlatforms). ' +
            'When false (default), a warning is shown and commands run unsandboxed. ' +
            'Intended for managed-settings deployments that require sandboxing as a hard gate.',
        ),
      // Note: enabledPlatforms is an undocumented setting read via .passthrough()
      // It restricts sandboxing to specific platforms (e.g., ["macos"]).
      //
      // Added to unblock NVIDIA enterprise rollout: they want to enable
      // autoAllowBashIfSandboxed but only on macOS initially, since Linux/WSL
      // sandbox support is newer and less battle-tested. This allows them to
      // set enabledPlatforms: ["macos"] to disable sandbox (and auto-allow)
      // on other platforms until they're ready to expand.
      autoAllowBashIfSandboxed: z.boolean().optional(),
      allowUnsandboxedCommands: z
        .boolean()
        .optional()
        .describe(
          'Allow commands to run outside the sandbox via the dangerouslyDisableSandbox parameter. ' +
            'When false, the dangerouslyDisableSandbox parameter is completely ignored and all commands must run sandboxed. ' +
            'Default: true.',
        ),
      network: SandboxNetworkConfigSchema(),
      filesystem: SandboxFilesystemConfigSchema(),
      credentials: SandboxCredentialsConfigSchema(),
      allowAppleEvents: z
        .boolean()
        .optional()
        .describe('macOS only: let sandboxed commands send Apple Events.'),
      allowNewRepositories: z
        .boolean()
        .optional()
        .describe(
          'macOS only: let sandboxed commands run git init or git clone to create new git repositories inside writable project directories while keeping existing .git/hooks and .git/config protected (official 2.1.346).',
        ),
      allowManagedExcludedCommandsOnly: z
        .boolean()
        .optional()
        .describe(
          'When true (and set in managed settings), only sandbox.excludedCommands from managed/policy settings are respected; user, project, local, and flag excludedCommands are ignored (official 2.1.341).',
        ),
      bwrapPath: z
        .string()
        .optional()
        .describe('Linux/WSL, managed settings only: path to the bubblewrap binary.'),
      socatPath: z
        .string()
        .optional()
        .describe('Linux/WSL, managed settings only: path to the socat binary.'),
      ignoreViolations: z.record(z.string(), z.array(z.string())).optional(),
      enableWeakerNestedSandbox: z.boolean().optional(),
      allowNestedUserNamespaces: z
        .boolean()
        .optional()
        .describe(
          "Linux/WSL only: Let sandboxed commands create user namespaces of their own, which the sandbox refuses by default. Needed by tools that sandbox themselves that way, such as Chromium's and Electron's sandbox, a nested bubblewrap, and `unshare`. " +
            '**Removes code-execution isolation** — in any folder a hostile command may write, it can then bypass filesystem.denyWrite, filesystem.denyRead, credentials.files entries and the paths the sandbox always write-protects (such as .claude/settings.json, git hooks and git config), and so plant code that later runs outside the sandbox; while autoAllowBashIfSandboxed is on, the command that plants it needs no approval. ' +
            'Default: false. Only honored from user, managed/policy, or CLI (--settings) settings — true from project settings (.claude/settings.json and .claude/settings.local.json) is ignored (false there still applies).',
        ),
      enableWeakerNetworkIsolation: z
        .boolean()
        .optional()
        .describe(
          'macOS only: Allow access to com.apple.trustd.agent in the sandbox. ' +
            'Needed for Go-based CLI tools (gh, gcloud, terraform, etc.) to verify TLS certificates ' +
            'when using httpProxyPort with a MITM proxy and custom CA. ' +
            '**Reduces security** — opens a potential data exfiltration vector through the trustd service. Default: false',
        ),
      excludedCommands: z.array(z.string()).optional(),
      ripgrep: z
        .object({
          command: z.string(),
          args: z.array(z.string()).optional(),
        })
        .optional()
        .describe('Custom ripgrep configuration for bundled ripgrep support'),
    })
    .passthrough(),
)

// Inferred types from schemas
export type SandboxSettings = z.infer<ReturnType<typeof SandboxSettingsSchema>>
export type SandboxNetworkConfig = NonNullable<
  z.infer<ReturnType<typeof SandboxNetworkConfigSchema>>
>
export type SandboxFilesystemConfig = NonNullable<
  z.infer<ReturnType<typeof SandboxFilesystemConfigSchema>>
>
export type SandboxIgnoreViolations = NonNullable<
  SandboxSettings['ignoreViolations']
>
