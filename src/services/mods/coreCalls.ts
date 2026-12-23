// Every `<noun>.<method>` declared on `CoreEngineInterface` in mods-2.1.352.d.ts.
// Calls not implemented by this build remain listed here so `runtime.ts` refuses
// them by name (`$.<noun>.<method> is not available in this build`) instead of
// misreporting them as withdrawn plugin nouns or unknown host capabilities.
export const OFFICIAL_CORE_CALLS = [
  'agent.call', 'agent.limits', 'agent.list', 'agent.register', 'agent.spawn',
  'audio.play', 'audio.speak',
  'clock.after', 'clock.every', 'clock.now', 'clock.sleep',
  'command.list', 'command.register', 'command.run',
  'config.list', 'config.set',
  'env.get', 'env.set',
  'fs.ancestors', 'fs.copy', 'fs.exists', 'fs.list', 'fs.read', 'fs.remove', 'fs.rename', 'fs.stat', 'fs.write',
  'http.fetch', 'http.stream',
  'mcp.call', 'mcp.connect',
  'model.classify', 'model.complete', 'model.fork', 'model.stream',
  'process.close', 'process.end', 'process.hookEnv', 'process.open', 'process.read', 'process.run', 'process.send', 'process.signal', 'process.spawn',
  'prompt.compose', 'prompt.fill', 'prompt.media', 'prompt.paint', 'prompt.read', 'prompt.submit', 'prompt.suggest',
  'session.append', 'session.authorize', 'session.compact', 'session.cwd', 'session.id', 'session.identity', 'session.info', 'session.load', 'session.machine', 'session.messages', 'session.model', 'session.redact', 'session.repo', 'session.root', 'session.send', 'session.surface', 'session.surfaces', 'session.turns', 'session.usage', 'session.version', 'session.waitUntil',
  'settings.read',
  'state.get', 'state.set',
  'store.delete', 'store.get', 'store.keys', 'store.set',
  'telemetry.log', 'telemetry.mark',
  'theme.clear', 'theme.set',
  'tool.call', 'tool.check', 'tool.list', 'tool.register',
  'turn.abort',
  'ui.ask', 'ui.blit', 'ui.cancelNotify', 'ui.close', 'ui.copy', 'ui.focus', 'ui.invalidate', 'ui.log', 'ui.notice', 'ui.notify', 'ui.open', 'ui.panes', 'ui.place', 'ui.render', 'ui.resolve', 'ui.scroll', 'ui.selection', 'ui.status', 'ui.toast', 'ui.view',
  'vcs.detect', 'vcs.diff', 'vcs.isolate', 'vcs.list', 'vcs.release', 'vcs.status',
  'wasm.compile',
] as const

export const officialCoreCalls = new Set<string>(OFFICIAL_CORE_CALLS)
