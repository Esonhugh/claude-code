import { feature } from 'bun:bundle'
import { clearSystemPromptSectionState } from '../../bootstrap/state.js'
import type { QuerySource } from '../../constants/querySource.js'
import { clearSystemPromptSections } from '../../constants/systemPromptSections.js'
import { getUserContext } from '../../context.js'
import { clearSpeculativeChecks } from '../../tools/BashTool/bashPermissions.js'
import { clearClassifierApprovals } from '../../utils/classifierApprovals.js'
import { resetGetMemoryFilesCache } from '../../utils/claudemd.js'
import { clearBetaTracingState } from '../../utils/telemetry/betaSessionTracing.js'
import { resetMicrocompactState } from './microCompact.js'

/**
 * Run cleanup of caches and tracking state after compaction.
 * Call this after both auto-compact and manual /compact to free memory
 * held by tracking structures that are invalidated by compaction.
 *
 * Note: We intentionally do NOT clear invoked skill content here.
 * Skill content must survive across multiple compactions so that
 * createSkillAttachmentIfNeeded() can include the full skill text
 * in subsequent compaction attachments.
 *
 * querySource: pass the compacting query's source so we can skip
 * resets that would clobber main-thread module-level state. Subagents
 * (agent:*) run in the same process and share module-level state
 * (context-collapse store, getMemoryFiles one-shot hook flag,
 * getUserContext cache); resetting those when a SUBAGENT compacts
 * would corrupt the MAIN thread's state. All compaction callers should
 * pass querySource — undefined is only safe for callers that are
 * genuinely main-thread-only (/compact, /clear).
 *
 * agentId: pass the compacting query's agentId. A main-thread query with one
 * (a main session sent to the background) keeps its own Advisor carrier
 * (query.ts), so its compaction leaves the conversation's beta header latches
 * and Advisor alone, as official `Ime` resets sticky betas only for a query
 * that carries none of its own.
 */
export function runPostCompactCleanup(
  querySource?: QuerySource,
  agentId?: string,
): void {
  // Subagents (agent:*) run in the same process and share module-level
  // state with the main thread. Only reset main-thread module-level state
  // (cached microcompact, context-collapse, memory file cache, classifier
  // approvals, beta tracing) for main-thread compacts; as in official `Ime`,
  // the session messages cache is cleared for every compact.
  // Same startsWith pattern as isMainThread (index.ts:188).
  const isMainThreadCompact =
    querySource === undefined ||
    querySource.startsWith('repl_main_thread') ||
    querySource === 'sdk'

  if (isMainThreadCompact) resetMicrocompactState()
  if (feature('CONTEXT_COLLAPSE')) {
    if (isMainThreadCompact) {
      /* eslint-disable @typescript-eslint/no-require-imports */
      ;(
        require('../contextCollapse/index.js') as typeof import('../contextCollapse/index.js')
      ).resetContextCollapse()
      /* eslint-enable @typescript-eslint/no-require-imports */
    }
  }
  if (isMainThreadCompact) {
    // getUserContext is a memoized outer layer wrapping getClaudeMds() →
    // getMemoryFiles(). If only the inner getMemoryFiles cache is cleared,
    // the next turn hits the getUserContext cache and never reaches
    // getMemoryFiles(), so the armed InstructionsLoaded hook never fires.
    // Manual /compact already clears this explicitly at its call sites;
    // auto-compact and reactive-compact did not — this centralizes the
    // clear so all compaction paths behave consistently.
    getUserContext.cache.clear?.()
    resetGetMemoryFilesCache('compact')
    if (agentId === undefined) clearSystemPromptSections()
    else clearSystemPromptSectionState()
    clearClassifierApprovals()
    clearSpeculativeChecks()
    clearBetaTracingState()
  }
  if (feature('COMMIT_ATTRIBUTION')) {
    void import('../../utils/attributionHooks.js').then(m =>
      // @ts-ignore - recovered code
      m.sweepFileContentCache(),
    )
  }
  // Do NOT clear getSessionMessages here (#1762): the session .jsonl transcript
  // is append-only and keeps the same sessionId across compactions. Wiping the
  // recorded-UUID dedup set (especially from subagent compactions or >5MB
  // transcripts where cold reload truncates pre-boundary lines) causes
  // subsequent recordTranscript calls to re-append historical tool-call lists.
}
