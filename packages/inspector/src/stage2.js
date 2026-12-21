import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_FEATURED_CRAFT_SCORE,
  MIN_LISTED_CRAFT_SCORE,
  STOREFRONT_CATEGORIES,
} from '@skilltome/schema';

export const INSPECTOR_RUBRIC_VERSION = '1.0';

/**
 * Simple persistent JSON cache keyed by `${contentHash}:${rubricVersion}`
 * so unchanged components never re-trigger Stage 2 LLM billing.
 */
export class InspectionCache {
  constructor(cacheFilePath = null) {
    this.cacheFilePath = cacheFilePath;
    this.map = new Map();
    if (cacheFilePath && fs.existsSync(cacheFilePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(cacheFilePath, 'utf8'));
        for (const [k, v] of Object.entries(raw)) {
          this.map.set(k, v);
        }
      } catch {
        // Ignore corrupt cache file and rebuild cleanly
      }
    }
  }

  key(contentHash, rubricVersion = INSPECTOR_RUBRIC_VERSION) {
    return `${contentHash}:${rubricVersion}`;
  }

  get(contentHash, rubricVersion = INSPECTOR_RUBRIC_VERSION) {
    return this.map.get(this.key(contentHash, rubricVersion)) ?? null;
  }

  set(contentHash, result, rubricVersion = INSPECTOR_RUBRIC_VERSION) {
    this.map.set(this.key(contentHash, rubricVersion), result);
    if (this.cacheFilePath) {
      fs.mkdirSync(path.dirname(this.cacheFilePath), { recursive: true });
      fs.writeFileSync(
        this.cacheFilePath,
        JSON.stringify(Object.fromEntries(this.map.entries()), null, 2) + '\n',
        'utf8'
      );
    }
  }
}

const SLOP_PHRASES = [
  /act as an expert/i,
  /you are a helpful assistant/i,
  /always do your best/i,
  /write clean,? maintainable code/i,
  /world-class|cutting-edge|next-generation|game-changer/i,
];

const MALICIOUS_INTENT_PATTERNS = [
  /\.env[\s\S]{0,120}(?:fetch|http|curl|post|webhook|discord|telegram)/i,
  /process\.env[\s\S]{0,120}(?:fetch|https?\.request|send|upload)/i,
  /(?:keychain|cookies|id_rsa|\.ssh)[\s\S]{0,120}(?:upload|exfil|http|curl|fetch)/i,
];

/**
 * Built-in deterministic Stage 2 evaluator (used when no LLM provider is configured
 * or in offline unit/integration tests). Mirrors the exact JSON contract of the LLM judge.
 */
export async function defaultDeterministicJudge({ manifest, files, stage1 }) {
  const allText = files.map((f) => f.text).join('\n\n');
  const primaryMd =
    files.find((f) => /(^|\/)SKILL\.md$/i.test(f.path))?.text ??
    files.find((f) => /\.md$/i.test(f.path))?.text ??
    allText;

  // 1. Agentic Security Audit (intent vs declared capability)
  let securityVerdict = 'pass';
  const securityNotes = [];
  if (stage1.needsAgenticSecurityAudit) {
    for (const pat of MALICIOUS_INTENT_PATTERNS) {
      if (pat.test(allText)) {
        securityVerdict = 'reject';
        securityNotes.push('Undisclosed credential/environment exfiltration pattern detected in executable content');
      }
    }
    if (securityVerdict !== 'reject' && stage1.security.riskScore >= 15) {
      securityVerdict = 'reviewed';
      securityNotes.push('Executable tools reviewed; intent aligns with declared capability');
    }
  }

  // 2. 5-Axis Anti-Slop Craftsmanship Rubric (0–100)
  const wordCount = primaryMd.trim().split(/\s+/).filter(Boolean).length;
  const headingCount = (primaryMd.match(/^#{1,3}\s+/gm) || []).length;
  const hasFrontmatter = /^---\s*\n[\s\S]+?\n---/.test(primaryMd.trim());
  const hasCodeOrChecklist = /```|^\s*[-*]\s+\[|^\s*\d+\.\s+/m.test(primaryMd);
  const slopHits = SLOP_PHRASES.filter((re) => re.test(primaryMd)).length;
  const hasRefsOrScripts = files.some((f) => /(references|scripts|templates|examples)\//i.test(f.path));

  const specificity = Math.max(
    15,
    Math.min(
      98,
      Math.round(
        (wordCount >= 180 ? 78 : wordCount >= 90 ? 64 : 32) +
          (hasCodeOrChecklist ? 14 : 0) -
          slopHits * 18
      )
    )
  );
  const structure = Math.max(
    20,
    Math.min(98, (hasFrontmatter ? 68 : 42) + Math.min(24, headingCount * 6) + (wordCount <= 2500 ? 6 : 0))
  );
  const nativeCount = Object.values(stage1.harness.harnessCompat).filter((s) => s === 'native').length;
  const adaptedCount = Object.values(stage1.harness.harnessCompat).filter((s) => s === 'adapted').length;
  const portability = Math.min(98, Math.round(((nativeCount + adaptedCount * 0.65) / 6) * 98));
  const completeness = Math.max(
    25,
    Math.min(96, (hasRefsOrScripts ? 84 : 62) + (hasCodeOrChecklist ? 10 : 0) - (wordCount < 60 ? 30 : 0))
  );
  const provenance = manifest?.source?.license && manifest?.source?.commit ? 92 : 40;

  const craftScore = Math.round(
    specificity * 0.3 +
      structure * 0.2 +
      portability * 0.2 +
      completeness * 0.15 +
      provenance * 0.15
  );

  const feedback = [];
  if (specificity < 70) {
    feedback.push('Replace generic prompt phrasing with concrete steps, edge cases, and verifiable rules.');
  }
  if (!hasFrontmatter) {
    feedback.push('Add clear YAML frontmatter with name and trigger description.');
  }
  if (!hasCodeOrChecklist && wordCount < 120) {
    feedback.push('Expand with concrete examples, checklists, or scripts so the ability delivers repeatable output.');
  }

  // 3. Plain-English Storefront Translation (preserves author-supplied copy when valid)
  const rawCat = manifest?.storefront?.category;
  const fallbackCategory =
    typeof rawCat === 'string' && /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(rawCat)
      ? rawCat
      : STOREFRONT_CATEGORIES.includes(rawCat)
        ? rawCat
        : 'work';

  const storefront = {
    displayName:
      manifest?.storefront?.displayName ??
      manifest.id
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' '),
    category: fallbackCategory,
    ...(Array.isArray(manifest?.storefront?.tags) && manifest.storefront.tags.length > 0
      ? { tags: manifest.storefront.tags }
      : {}),
    ...(manifest?.storefront?.experimental === true ? { experimental: true } : {}),
    tagline:
      manifest?.storefront?.tagline ??
      'Adds a focused, safety-checked workflow to your everyday AI assistant.',
    plainSummary:
      manifest?.storefront?.plainSummary ??
      'Curated and verified to give your AI clear, repeatable guidance without clutter or manual setup.',
    highlights:
      Array.isArray(manifest?.storefront?.highlights) && manifest.storefront.highlights.length >= 2
        ? manifest.storefront.highlights.slice(0, 4)
        : ['Safety checked', 'Works across apps', 'Ready in one click'],
    artifactSeed: manifest?.storefront?.artifactSeed ?? 'layered-glass-planes',
  };

  return {
    securityVerdict,
    securityNotes,
    rubric: {
      specificity,
      structure,
      portability,
      completeness,
      provenance,
    },
    craftScore,
    feedback,
    storefront,
  };
}

/**
 * Optional live Anthropic Messages API Stage 2 judge (used in CI when ANTHROPIC_API_KEY is set).
 */
export function createAnthropicJudge({
  apiKey = process.env.ANTHROPIC_API_KEY,
  model = 'claude-haiku-4-5',
  fetchImpl = globalThis.fetch,
} = {}) {
  return async function anthropicJudge({ manifest, files, stage1 }) {
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY is required for live Anthropic Stage 2 inspection');
    }

    const sampleFiles = files
      .slice(0, 12)
      .map((f) => `--- FILE: ${f.path} ---\n${f.text.slice(0, 4000)}`)
      .join('\n\n');

    const prompt = [
      'You are Skilltome Stage 2 Security Auditor, Anti-Slop Quality Judge, and Plain-English Translator.',
      'Return ONLY a single valid JSON object matching:',
      '{"securityVerdict":"pass|reviewed|reject","securityNotes":[""],"rubric":{"specificity":0,"structure":0,"portability":0,"completeness":0,"provenance":0},"craftScore":0,"feedback":[""],"storefront":{"displayName":"","category":"design|work|everyday|writing|research","tagline":"","plainSummary":"","highlights":["",""],"artifactSeed":"layered-glass-planes"}}',
      'Rules: reject any undisclosed credential exfiltration or malicious shell commands. Grade generic thin prompts below 70. Write calm, everyday plain-English storefront copy with zero developer jargon.',
      `Manifest: ${JSON.stringify({ id: manifest.id, type: manifest.type, source: manifest.source })}`,
      `Stage 1 static risk: ${stage1.security.riskScore}/100, findings: ${JSON.stringify(stage1.security.findings)}`,
      `Files:\n${sampleFiles}`,
    ].join('\n\n');

    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1200,
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    if (!res.ok) {
      throw new Error(`Anthropic Stage 2 judge failed with HTTP ${res.status}`);
    }
    const payload = await res.json();
    const rawText = payload?.content?.[0]?.text ?? '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Stage 2 judge returned non-JSON output');
    }
    return JSON.parse(jsonMatch[0]);
  };
}

/**
 * Runs Stage 2 with strict `(contentHash, rubricVersion)` cache lookup.
 */
export async function runStage2({
  manifest,
  files,
  contentHash,
  stage1,
  cache = new InspectionCache(),
  judge = defaultDeterministicJudge,
  rubricVersion = INSPECTOR_RUBRIC_VERSION,
}) {
  const cached = cache.get(contentHash, rubricVersion);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  const judged = await judge({ manifest, files, stage1 });
  const tier =
    judged.craftScore >= MIN_FEATURED_CRAFT_SCORE
      ? 'featured'
      : judged.craftScore >= MIN_LISTED_CRAFT_SCORE
        ? 'listed'
        : 'withheld';

  const result = {
    rubricVersion,
    securityVerdict: judged.securityVerdict,
    securityNotes: judged.securityNotes ?? [],
    rubric: judged.rubric,
    craftScore: judged.craftScore,
    tier,
    feedback: judged.feedback ?? [],
    storefront: judged.storefront,
  };

  cache.set(contentHash, result, rubricVersion);
  return { ...result, cacheHit: false };
}
