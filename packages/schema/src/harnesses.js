/**
 * Canonical Harness Capability Rules — single source of truth across
 * @skilltome/schema, @skilltome/inspector, @skilltome/catalog, @skilltome/mcp-worker,
 * and @skilltome/web.
 *
 * Cursor and Grok Build are the same product (xAI acquired Cursor):
 * `grok-build` is the canonical key and `cursor` is kept strictly as a
 * backward-compatible alias for SkillEvaluator and older clients.
 * The legacy `grokbot` duplicate key is retired and never emitted.
 */

export const HARNESS_CAPABILITY_RULES = Object.freeze({
  'claude-code': Object.freeze({
    label: 'Claude',
    native: Object.freeze(['skill', 'mcp', 'plugin', 'agent', 'team']),
    adapted: Object.freeze(['grok-plugin-with-skill']),
    unsupported: Object.freeze(['grok-bot-template', 'grok-plugin-no-skill', 'routine']),
  }),
  chatgpt: Object.freeze({
    label: 'ChatGPT',
    native: Object.freeze(['remote-mcp', 'chatgpt-plugin']),
    adapted: Object.freeze(['skill', 'coding-agent']),
    unsupported: Object.freeze(['local-mcp', 'plugin', 'team', 'routine', 'grok-bot-template']),
  }),
  antigravity: Object.freeze({
    label: 'Antigravity',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'team', 'universal-plugin', 'antigravity-plugin']),
    adapted: Object.freeze(['portable-plugin-with-skill']),
    unsupported: Object.freeze(['hook-plugin', 'plugin-no-skill', 'grok-bot-template', 'routine']),
  }),
  codex: Object.freeze({
    label: 'Codex',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'team', 'codex-plugin']),
    adapted: Object.freeze(['portable-plugin-with-skill']),
    unsupported: Object.freeze(['hook-plugin', 'plugin-no-skill', 'grok-bot-template', 'routine']),
  }),
  'grok-bot': Object.freeze({
    label: 'Grokbot',
    native: Object.freeze(['grok-bot-template', 'grok-plugin', 'remote-mcp', 'routine']),
    adapted: Object.freeze([]),
    unsupported: Object.freeze(['skill', 'local-mcp', 'plugin', 'coding-agent', 'team']),
  }),
  'grok-build': Object.freeze({
    label: 'Grok Build (Cursor)',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'grok-plugin']),
    adapted: Object.freeze(['plugin-with-skill', 'team']),
    unsupported: Object.freeze(['grok-bot-template', 'routine', 'plugin-no-skill']),
  }),
  cursor: Object.freeze({
    label: 'Grok Build (Cursor)',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'grok-plugin']),
    adapted: Object.freeze(['plugin-with-skill', 'team']),
    unsupported: Object.freeze(['grok-bot-template', 'routine', 'plugin-no-skill']),
  }),
  opencode: Object.freeze({
    label: 'OpenCode',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'team']),
    adapted: Object.freeze(['plugin-with-skill']),
    unsupported: Object.freeze(['plugin-no-skill', 'grok-bot-template', 'routine']),
  }),
  'gemini-cli': Object.freeze({
    label: 'Gemini CLI',
    native: Object.freeze(['skill', 'mcp', 'coding-agent']),
    adapted: Object.freeze(['team', 'plugin-with-skill']),
    unsupported: Object.freeze(['plugin-no-skill', 'grok-bot-template', 'routine']),
  }),
  'copilot-cli': Object.freeze({
    label: 'Copilot CLI',
    native: Object.freeze(['skill', 'mcp', 'coding-agent', 'team']),
    adapted: Object.freeze(['plugin-with-skill']),
    unsupported: Object.freeze(['plugin-no-skill', 'grok-bot-template', 'routine']),
  }),
});

const EVALUATOR_HARNESS_IDS = Object.freeze([
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'gemini-cli',
  'copilot-cli',
]);

const CANONICAL_COMPAT_KEYS = Object.freeze([
  'claude-code',
  'codex',
  'cursor',
  'opencode',
  'gemini-cli',
  'copilot-cli',
  'chatgpt',
  'antigravity',
  'grok-bot',
  'grok-build',
]);

const STATUS_SEVERITY = Object.freeze({
  native: 0,
  adapted: 1,
  unsupported: 2,
});

const HARNESS_ALIASES = Object.freeze({
  claude: 'claude-code',
  'claude-code': 'claude-code',
  'claude-desktop': 'claude-code',
  'claude-web': 'claude-code',
  chatgpt: 'chatgpt',
  openai: 'chatgpt',
  antigravity: 'antigravity',
  codex: 'codex',
  grokbot: 'grok-bot',
  'grok-bot': 'grok-bot',
  grok: 'grok-build',
  'grok-build': 'grok-build',
  cursor: 'grok-build',
  vscode: 'copilot-cli',
  'vs code': 'copilot-cli',
  copilot: 'copilot-cli',
  'copilot-cli': 'copilot-cli',
  gemini: 'gemini-cli',
  'gemini-cli': 'gemini-cli',
  opencode: 'opencode',
});

function detectSignals(manifest, files) {
  const safeFiles = Array.isArray(files) ? files : [];
  const type = String(manifest?.type || 'skill');
  const repo = String(manifest?.source?.repo || '');
  const remoteUrl = manifest?.source?.remoteUrl ?? manifest?.install?.remoteUrl ?? null;
  const marketplaceIds =
    manifest?.install?.marketplaceIds && typeof manifest.install.marketplaceIds === 'object'
      ? manifest.install.marketplaceIds
      : {};

  const isRemoteMcp =
    manifest?.source?.kind === 'remote-mcp' ||
    (type === 'mcp' && Boolean(remoteUrl) && !repo);
  const isMarketplaceListing = manifest?.source?.kind === 'marketplace-listing';

  const hasHooks = safeFiles.some((f) =>
    /(?:^|\/)(?:hooks\.json|\.claude\/settings\.json)$/i.test(String(f?.path || ''))
  );
  const hasClaudePluginManifest = safeFiles.some((f) =>
    /\.claude-plugin\/plugin\.json$/i.test(String(f?.path || ''))
  );
  const hasGrokPluginManifest = safeFiles.some((f) =>
    /\.grok-plugin\/plugin\.json$/i.test(String(f?.path || ''))
  );
  const hasCursorPluginManifest = safeFiles.some((f) =>
    /\.cursor-plugin\/plugin\.json$/i.test(String(f?.path || ''))
  );
  const hasCodexPluginManifest = safeFiles.some((f) =>
    /\.codex-plugin\/plugin\.json$/i.test(String(f?.path || ''))
  );
  const hasAntigravityPluginManifest = safeFiles.some((f) =>
    /\.(?:antigravity|agy)-plugin\/plugin\.json$/i.test(String(f?.path || ''))
  );
  const hasUniversalPluginManifest = safeFiles.some((f) => {
    const p = String(f?.path || '');
    return (
      /(?:^|\/)plugin\.json$/i.test(p) &&
      !/\.(?:claude|grok|cursor|codex|antigravity|agy)-plugin\//i.test(p)
    );
  });
  const hasSkillMd =
    safeFiles.length > 0
      ? safeFiles.some((f) => /(^|\/)SKILL\.md$/i.test(String(f?.path || '')))
      : manifest?.install?.hasSkillMd === true;

  const isGrokBotTemplate =
    (type === 'agent' || type === 'team') &&
    (Boolean(marketplaceIds['grok-bot-template']) || /grok-bot-templates/i.test(repo));
  const isOfficialGrokBotPlugin =
    type === 'plugin' && Boolean(marketplaceIds['grok-bot']);
  const isGrokBuildPlugin =
    type === 'plugin' &&
    (isOfficialGrokBotPlugin ||
      Boolean(marketplaceIds['grok-marketplace']) ||
      /xai-org\/plugin-marketplace|grokbot-plugin|grok-plugin/i.test(repo) ||
      hasGrokPluginManifest ||
      hasCursorPluginManifest);
  const isChatGptPlugin = type === 'plugin' && Boolean(marketplaceIds.chatgpt);
  const isCodexPlugin =
    type === 'plugin' && (Boolean(marketplaceIds.codex) || hasCodexPluginManifest);
  const isAntigravityPlugin =
    type === 'plugin' && (Boolean(marketplaceIds.antigravity) || hasAntigravityPluginManifest);

  return {
    type,
    isRemoteMcp,
    isMarketplaceListing,
    marketplaceIds,
    hasHooks,
    hasClaudePluginManifest,
    hasGrokPluginManifest,
    hasCursorPluginManifest,
    hasCodexPluginManifest,
    hasAntigravityPluginManifest,
    hasUniversalPluginManifest,
    hasSkillMd,
    isGrokBotTemplate,
    isOfficialGrokBotPlugin,
    isGrokBuildPlugin,
    isChatGptPlugin,
    isCodexPlugin,
    isAntigravityPlugin,
  };
}

/**
 * Evaluates canonical harness compatibility strictly from manifest metadata,
 * materialized files, and optional SkillEvaluator coding-harness output.
 * Never emits the retired duplicate `grokbot` key.
 *
 * @param {object} manifest
 * @param {Array<{ path: string, text?: string }>} [files]
 * @param {Record<string, string> | null} [externalCompat]
 * @returns {Record<string, 'native' | 'adapted' | 'unsupported'>}
 */
export function evaluateHarnessCompat(manifest, files = [], externalCompat = null) {
  const s = detectSignals(manifest, files);

  if (s.isMarketplaceListing) {
    const mp = s.marketplaceIds;
    const grokBuildListed = Boolean(mp['grok-marketplace']) ? 'native' : 'unsupported';
    return {
      'claude-code': mp['claude-official'] ? 'native' : 'unsupported',
      codex: mp.codex ? 'native' : 'unsupported',
      cursor: grokBuildListed,
      opencode: 'unsupported',
      'gemini-cli': 'unsupported',
      'copilot-cli': 'unsupported',
      chatgpt: mp.chatgpt ? 'native' : 'unsupported',
      antigravity: mp.antigravity ? 'native' : 'unsupported',
      'grok-bot': mp['grok-bot-template'] || mp['grok-bot'] ? 'native' : 'unsupported',
      'grok-build': grokBuildListed,
    };
  }

  const compat = {};

  // claude-code
  if (s.type === 'skill' || s.type === 'mcp' || s.type === 'team') {
    compat['claude-code'] = 'native';
  } else if (s.type === 'agent') {
    compat['claude-code'] = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    if (s.hasClaudePluginManifest || s.marketplaceIds['claude-official']) {
      compat['claude-code'] = 'native';
    } else if (
      (s.isGrokBuildPlugin || s.hasCodexPluginManifest || s.hasAntigravityPluginManifest) &&
      !s.hasClaudePluginManifest
    ) {
      compat['claude-code'] = s.hasSkillMd ? 'adapted' : 'unsupported';
    } else {
      compat['claude-code'] = 'native';
    }
  } else if (s.type === 'routine') {
    compat['claude-code'] = 'unsupported';
  } else {
    compat['claude-code'] = 'unsupported';
  }

  // chatgpt
  if (s.isRemoteMcp || s.isChatGptPlugin) {
    compat.chatgpt = 'native';
  } else if (s.type === 'skill') {
    compat.chatgpt = 'adapted';
  } else if (s.type === 'agent' && !s.isGrokBotTemplate) {
    compat.chatgpt = 'adapted';
  } else {
    compat.chatgpt = 'unsupported';
  }

  // antigravity
  if (s.type === 'skill' || s.type === 'mcp' || s.type === 'team') {
    compat.antigravity = 'native';
  } else if (s.type === 'agent') {
    compat.antigravity = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    if (s.isAntigravityPlugin || (s.hasUniversalPluginManifest && !s.hasHooks)) {
      compat.antigravity = 'native';
    } else if (s.hasSkillMd && !s.hasHooks) {
      compat.antigravity = 'adapted';
    } else {
      compat.antigravity = 'unsupported';
    }
  } else {
    compat.antigravity = 'unsupported';
  }

  // codex
  if (s.type === 'skill' || s.type === 'mcp' || s.type === 'team') {
    compat.codex = 'native';
  } else if (s.type === 'agent') {
    compat.codex = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    if (s.isCodexPlugin || (s.hasUniversalPluginManifest && !s.hasHooks)) {
      compat.codex = 'native';
    } else if (s.hasSkillMd && !s.hasHooks) {
      compat.codex = 'adapted';
    } else {
      compat.codex = 'unsupported';
    }
  } else {
    compat.codex = 'unsupported';
  }

  // grok-bot (Cloud Grok Bot — strictly Bot Templates, Official numeric-ID Grok Plugins, Remote HTTP MCPs, Routines)
  if (s.isGrokBotTemplate || s.isOfficialGrokBotPlugin || s.isRemoteMcp || s.type === 'routine') {
    compat['grok-bot'] = 'native';
  } else {
    compat['grok-bot'] = 'unsupported';
  }

  // grok-build & cursor (unified product: Grok Build / Cursor)
  let grokBuildState = 'unsupported';
  if (s.type === 'skill' || s.type === 'mcp') {
    grokBuildState = 'native';
  } else if (s.type === 'agent') {
    grokBuildState = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    if (
      s.isGrokBuildPlugin ||
      s.hasCursorPluginManifest ||
      s.hasGrokPluginManifest ||
      (s.hasUniversalPluginManifest && !s.hasHooks)
    ) {
      grokBuildState = 'native';
    } else if (s.hasSkillMd) {
      grokBuildState = 'adapted';
    } else {
      grokBuildState = 'unsupported';
    }
  } else if (s.type === 'team') {
    grokBuildState = 'adapted';
  } else {
    grokBuildState = 'unsupported';
  }
  compat['grok-build'] = grokBuildState;
  compat.cursor = grokBuildState;

  // opencode
  if (s.type === 'skill' || s.type === 'mcp' || s.type === 'team') {
    compat.opencode = 'native';
  } else if (s.type === 'agent') {
    compat.opencode = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    compat.opencode = s.hasSkillMd ? 'adapted' : 'unsupported';
  } else {
    compat.opencode = 'unsupported';
  }

  // gemini-cli
  if (s.type === 'skill' || s.type === 'mcp') {
    compat['gemini-cli'] = 'native';
  } else if (s.type === 'agent') {
    compat['gemini-cli'] = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'team') {
    compat['gemini-cli'] = 'adapted';
  } else if (s.type === 'plugin') {
    compat['gemini-cli'] = s.hasSkillMd ? 'adapted' : 'unsupported';
  } else {
    compat['gemini-cli'] = 'unsupported';
  }

  // copilot-cli
  if (s.type === 'skill' || s.type === 'mcp' || s.type === 'team') {
    compat['copilot-cli'] = 'native';
  } else if (s.type === 'agent') {
    compat['copilot-cli'] = s.isGrokBotTemplate ? 'unsupported' : 'native';
  } else if (s.type === 'plugin') {
    compat['copilot-cli'] = s.hasSkillMd ? 'adapted' : 'unsupported';
  } else {
    compat['copilot-cli'] = 'unsupported';
  }

  // Merge SkillEvaluator output strictly for the 6 coding harnesses it actually checks
  // using worst-status wins (`unsupported` > `adapted` > `native`).
  if (externalCompat && typeof externalCompat === 'object') {
    for (const id of EVALUATOR_HARNESS_IDS) {
      const extState = externalCompat[id];
      if (!Object.hasOwn(STATUS_SEVERITY, extState)) continue;
      if (STATUS_SEVERITY[extState] > STATUS_SEVERITY[compat[id]]) {
        compat[id] = extState;
      }
    }
    if (STATUS_SEVERITY[compat.cursor] > STATUS_SEVERITY[compat['grok-build']]) {
      compat['grok-build'] = compat.cursor;
    }
  }

  // Guarantee exact canonical key order and zero legacy `grokbot` duplicate key
  const ordered = {};
  for (const key of CANONICAL_COMPAT_KEYS) {
    ordered[key] = compat[key];
  }
  return ordered;
}

/**
 * Resolves the compatibility state (`native` | `adapted` | `unsupported`) for a
 * catalog item against a harness id or friendly alias.
 */
export function getHarnessCompatState(item, harnessId) {
  const rawKey = String(harnessId || '').trim().toLowerCase();
  const key = HARNESS_ALIASES[rawKey] ?? rawKey;
  const compat = item?.audit?.harnessCompat ?? {};

  if (key && Object.hasOwn(compat, key) && Object.hasOwn(STATUS_SEVERITY, compat[key])) {
    return compat[key];
  }
  // Defensive fallback for un-recompiled payloads
  if (key === 'grok-build' && Object.hasOwn(compat, 'cursor') && Object.hasOwn(STATUS_SEVERITY, compat.cursor)) {
    return compat.cursor;
  }
  if (key === 'grok-bot' && Object.hasOwn(compat, 'grokbot') && Object.hasOwn(STATUS_SEVERITY, compat.grokbot)) {
    return compat.grokbot;
  }
  const evaluated = evaluateHarnessCompat(item, []);
  return evaluated[key] ?? 'unsupported';
}

/**
 * Returns true if the ability is compatible (`native`, or `adapted` when included)
 * with the requested harness id.
 */
export function isAbilityCompatibleWithHarness(
  item,
  harnessId,
  { includeAdapted = true } = {}
) {
  const state = getHarnessCompatState(item, harnessId);
  if (state === 'native') return true;
  if (state === 'adapted') return includeAdapted;
  return false;
}
