/**
 * Canonical curated Skilltome Starter Kits.
 * Hyphenated slugs guarantee zero collision with random 8-char alphanumeric user kit slugs.
 */
export const STARTER_KITS = Object.freeze([
  Object.freeze({
    slug: 'founder-kit',
    name: 'Indie Founder Kit',
    badge: 'Product & Launch',
    tagline:
      'Turn rough ideas into crisp specs, build plans, research briefs, meeting notes, and launch-ready rollouts.',
    artifactSeed: 'concentric-halo-disc',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'product-spec-writer',
      'generate-dev-plan',
      'meeting-intelligence',
      'research-dossier',
      'team-updates',
      'product-launch-squad',
    ]),
  }),
  Object.freeze({
    slug: 'video-creator-kit',
    name: 'Video & Podcast Creator Kit',
    badge: 'Video & Audio',
    tagline:
      'Transcribe interviews, plan shotlists, produce episodes, cut Remotion shorts, and process media end to end.',
    artifactSeed: 'frosted-orb-ring',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'audio-transcriber',
      'storyboard-shotlist-director',
      'podcast-episode-producer',
      'remotion-shorts-skill',
      'ffmpeg-media-mcp',
      'video-production-crew',
    ]),
  }),
  Object.freeze({
    slug: 'maker-3d-kit',
    name: '3D Printing & Maker Kit',
    badge: '3D & Hardware',
    tagline:
      'Parametric OpenSCAD modeling, Blender automation, print failure troubleshooting, and printer monitoring.',
    artifactSeed: 'faceted-crystal-cube',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'openscad-parametric-maker',
      'print-failure-diagnostician',
      'maker-cad-to-print-crew',
      'openscad-server-mcp',
      'blender-rust-mcp',
      'octoeverywhere-3d-mcp',
    ]),
  }),
  Object.freeze({
    slug: 'engineering-kit',
    name: 'Full-Stack Engineering Kit',
    badge: 'Engineering & QA',
    tagline:
      'Test-first builds, CI debugging, Sentry triage, browser verification, threat modeling, and security review.',
    artifactSeed: 'translucent-hex-prism',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'ci-failure-fixer',
      'test-first-builder',
      'sentry-error-triage',
      'browser-pilot',
      'threat-model-review',
      'security-and-code-trio',
    ]),
  }),
  Object.freeze({
    slug: 'design-studio-kit',
    name: 'Design & UI Craft Kit',
    badge: 'Design & Frontend',
    tagline:
      'Declarative layouts, Figma system rules, interactive prototypes, component harmony, and speed audits.',
    artifactSeed: 'sculpted-wave-ribbon',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'declarative-design-skill',
      'interactive-page-maker',
      'figma-system-rules',
      'figma-to-interface',
      'component-harmony',
      'speed-auditor',
    ]),
  }),
  Object.freeze({
    slug: 'research-everyday-kit',
    name: 'Everyday Chief of Staff Kit',
    badge: 'Research & Life',
    tagline:
      'Deep research dossiers, live documentation lookups, trip itineraries, receipt organization, and daily triage.',
    artifactSeed: 'layered-glass-planes',
    ownerName: 'Skilltome Curated',
    abilityIds: Object.freeze([
      'research-dossier',
      'deep-research-council',
      'live-docs-lookup',
      'personal-chief-of-staff',
      'trip-itinerary-architect',
      'personal-receipt-organizer',
    ]),
  }),
]);

const STARTER_KITS_BY_SLUG = new Map(STARTER_KITS.map((k) => [k.slug, k]));

export function getStarterKitBySlug(slug) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return null;
  return STARTER_KITS_BY_SLUG.get(clean) ?? null;
}

export function resolveStarterKit(kitDef, catalog, publicBaseUrl = 'https://skilltome.xyz') {
  const base = String(publicBaseUrl || 'https://skilltome.xyz').replace(/\/+$/, '');
  const byId = new Map((catalog?.items || []).map((item) => [item.id, item]));
  const abilityIds = [];
  const items = [];
  for (const id of kitDef.abilityIds || []) {
    const found = byId.get(id);
    if (found) {
      abilityIds.push(id);
      items.push(found);
    }
  }
  return {
    id: `starter:${kitDef.slug}`,
    slug: kitDef.slug,
    name: kitDef.name,
    badge: kitDef.badge,
    tagline: kitDef.tagline,
    artifactSeed: kitDef.artifactSeed,
    isPublic: true,
    isCurated: true,
    ownerName: kitDef.ownerName || 'Skilltome Curated',
    shareUrl: `${base}/kit?id=${encodeURIComponent(kitDef.slug)}`,
    abilityIds,
    items,
    updatedAt: catalog?.generatedAt ? Date.parse(catalog.generatedAt) || 0 : 0,
  };
}
