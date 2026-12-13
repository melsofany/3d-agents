// Is a search result actually about the question?
//
// The old chain stopped at the first engine that returned rows, so an Arabic
// question came back as five unrelated Wikipedia articles and the character
// announced them as answers. This module scores a result against the question
// and the caller keeps walking the chain until something real turns up.

const DIACRITICS = /[\u0610-\u061A\u064B-\u0652\u0670\u06D6-\u06ED\u0640]/g;

// Words that say when, not what. They must not make a result relevant.
const WEAK = new Set([
  'النهارده', 'النهاردة', 'اليوم', 'دلوقتي', 'دلوقت', 'حاليا', 'الان', 'بكره', 'بكرة',
  'امبارح', 'امس', 'الصبح', 'بالليل', 'today', 'tonight', 'now', 'current', 'currently',
  'latest', 'recent', 'news', 'please'
]);

const STOP = new Set([
  'في', 'من', 'على', 'عن', 'الى', 'او', 'و', 'ثم', 'قد', 'ما', 'هو', 'هي', 'هل',
  'ايه', 'إيه', 'مين', 'فين', 'امتى', 'ازاي', 'كام', 'the', 'a', 'an', 'of', 'for',
  'in', 'on', 'at', 'and', 'or', 'is', 'are', 'was', 'to', 'with', 'about', 'how',
  'what', 'when', 'where', 'who'
]);

export function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The needle for a word: "الذهب" must still match a page that says "ذهب". */
function needle(word) {
  if (word.length >= 5 && word.startsWith('ال')) return word.slice(2);
  return word;
}

export function queryTokens(query, { includeWeak = false } = {}) {
  const out = [];
  for (const word of normalize(query).split(' ')) {
    if (!word || word.length < 2) continue;
    if (STOP.has(word)) continue;
    if (!includeWeak && WEAK.has(word)) continue;
    const n = needle(word);
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

export function scoreResult(result, tokens) {
  const title = normalize(result.title);
  const domain = normalize(result.domain || hostOf(result.url));
  const snippet = normalize(result.snippet);
  let strong = 0;
  let weak = 0;
  for (const tok of tokens) {
    if (title.includes(tok) || domain.includes(tok)) strong++;
    else if (snippet.includes(tok)) weak++;
  }
  return { strong, weak, matched: strong + weak, score: strong * 2 + weak };
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

/** How much of the question a result has to carry before we show it. */
function requiredMatches(count) {
  if (count <= 2) return count;
  return Math.ceil(count * 0.6);
}

export function isRelevant(found, tokenCount) {
  if (!tokenCount) return false;
  // The page itself has to name the thing: a snippet can mention any two words
  // by accident, and full-text search engines match exactly that way.
  if (found.strong < 1) return false;
  if (tokenCount === 1) return true;
  return found.matched >= requiredMatches(tokenCount);
}

/**
 * Keep the results that answer the question, strongest first, and at most
 * `perDomain` from one site so the screen is not one outlet repeated.
 */
export function filterResults(results, query, { perDomain = 2 } = {}) {
  let tokens = queryTokens(query);
  if (!tokens.length) tokens = queryTokens(query, { includeWeak: true });
  if (!tokens.length) return [];
  const perSite = new Map();
  const kept = [];
  for (const result of results || []) {
    const found = scoreResult(result, tokens);
    if (!isRelevant(found, tokens.length)) continue;
    const site = String(result.domain || hostOf(result.url) || '').toLowerCase();
    const seen = perSite.get(site) || 0;
    if (site && seen >= perDomain) continue;
    perSite.set(site, seen + 1);
    kept.push({ ...result, score: found.score });
  }
  kept.sort((a, b) => b.score - a.score);
  return kept;
}
