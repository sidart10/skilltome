/**
 * Shared catalog text search for the MCP Worker, REST API, CLI, and storefront.
 *
 * Agents and people type phrases ("convert a pdf", "video editing"), so each query is
 * split into words and matched per word. Items matching every word win; when none do,
 * the items matching the most words are returned instead of nothing.
 */
const STOP_WORDS = new Set(
  ('a an and any are as at be best by can do find for from get give good help how i in into is it ' +
    'make me my need of on or please show some something that the this to tool use using want what with you your').split(' ')
);

const FIELD_WEIGHTS = { name: 8, tags: 5, tagline: 4, category: 3, body: 1 };

/**
 * Everyday words mapped to the words the catalog uses for the same thing. One-way, so a
 * precise query stays precise; a synonym counts half as much as the word that was typed.
 */
const SYNONYMS = {
  'presentation powerpoint ppt pptx deck keynote slideshow': 'slides slide presentation powerpoint deck',
  'spreadsheet excel xls xlsx csv sheet': 'spreadsheet sheets excel csv',
  'photo picture pic illustration': 'image photo picture',
  'movie film clip youtube': 'video film',
  'music song sound': 'audio music',
  'todo reminder': 'task todo',
  'cv resume': 'resume cv career',
  'mail email': 'email mail gmail outlook inbox',
  'money expense receipt': 'expense finance budget receipt',
  'subtitle caption': 'subtitle caption',
  'transcribe transcript transcription': 'transcriber transcription transcript',
  'scrape scraper scraping crawl crawler': 'scraping crawl firecrawl extract browser',
  'diagram graph visualization plot': 'chart diagram visualization',
  'logo': 'logo brand branding',
  'ad ads advertising advert': 'ads advertising marketing campaign',
  'crm': 'crm sales hubspot salesforce',
  'website webpage homepage': 'website site landing frontend',
  'study school homework education': 'learning academy education',
  'trip vacation holiday': 'trip travel itinerary',
  'animation': 'animation motion',
};

const tokenize = (text) => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Trims common English endings so "editing", "editor", and "edits" all match "edit". */
function stem(word) {
  for (const suffix of ['ing', 'ers', 'ors', 'er', 'or', 'es', 'ed', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

const synonymsByStem = new Map();
for (const [typed, targets] of Object.entries(SYNONYMS)) {
  for (const word of typed.split(' ')) synonymsByStem.set(stem(word), targets.split(' '));
}

/** Synonyms match whole words only (allowing a plural), so "ad" can never reach "adapter". */
function fieldHasSynonym(field, term) {
  return (synonymsByStem.get(term) ?? []).some((w) => field.includes(` ${w} `) || field.includes(` ${w}s `));
}

/** Short words must start a word ("ai" must not match "email"); longer ones may appear inside one. */
function fieldHasTerm(field, term) {
  return term.length <= 3 ? field.includes(` ${term}`) : field.includes(term);
}

function buildFields(item, extraText) {
  const sf = item.storefront ?? {};
  const pad = (...parts) => ` ${tokenize(parts.flat().filter(Boolean).join(' ')).join(' ')} `;
  return {
    name: pad(item.id, sf.displayName),
    tags: pad(sf.tags ?? []),
    tagline: pad(sf.tagline),
    category: pad(sf.category, item.type),
    body: pad(sf.plainSummary, sf.highlights ?? [], item.source?.repo, item.source?.vendor, extraText),
  };
}

/**
 * Returns the items matching `query`, most relevant first. An empty query returns
 * every item in its original order. Ties keep the input order.
 * @param {any[]} items
 * @param {string} query
 * @param {{ getExtraText?: (item: any) => string }} [options]
 * @returns {any[]}
 */
export function searchAbilities(items, query, { getExtraText = () => '' } = {}) {
  const list = items ?? [];
  if (!String(query ?? '').trim()) return [...list];

  const words = [...new Set(tokenize(query))];
  const meaningful = words.filter((w) => !STOP_WORDS.has(w));
  const terms = [...new Set((meaningful.length > 0 ? meaningful : words).map(stem))];
  if (terms.length === 0) return [];
  const phrase = ` ${words.join(' ')} `;

  let bestCoverage = 0;
  const scored = [];
  for (const item of list) {
    const fields = buildFields(item, getExtraText(item));
    let coverage = 0;
    let score = 0;
    for (const term of terms) {
      let termScore = 0;
      for (const [key, weight] of Object.entries(FIELD_WEIGHTS)) {
        if (fieldHasTerm(fields[key], term)) termScore += weight;
        else if (fieldHasSynonym(fields[key], term)) termScore += weight / 2;
      }
      if (termScore > 0) coverage += 1;
      score += termScore;
    }
    if (coverage === 0) continue;
    if (fields.name.includes(phrase)) score += 20;
    bestCoverage = Math.max(bestCoverage, coverage);
    scored.push({ item, coverage, score });
  }

  return scored
    .filter((entry) => entry.coverage === bestCoverage)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}
