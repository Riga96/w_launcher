/**
 * parser.js — URL parsing, path building, and blacktoon domain helpers.
 *
 * Opening URLs always use http://blacktoon{siteNumber}.com + saved path.
 * Only the site number changes; episode paths stay fixed.
 */

/**
 * Extract blacktoon site number from a hostname.
 * Accepts blacktoon415.com and www.blacktoon415.com
 * @param {string} host
 * @returns {number | null}
 */
export function extractSiteNumber(host) {
  const normalized = (host || '').replace(/^www\./i, '');
  const match = normalized.match(/^blacktoon(\d+)\.com$/i);
  return match ? parseInt(match[1], 10) : null;
}

/**
 * Build blacktoon hostname from site number.
 * @param {number} siteNumber
 * @returns {string}
 */
export function buildBlacktoonDomain(siteNumber) {
  return `blacktoon${siteNumber}.com`;
}

/**
 * Build episode pathname.
 * @param {string} category
 * @param {string} workId
 * @param {string} episodeId
 * @returns {string}
 */
export function buildPath(category, workId, episodeId) {
  return `/${category}/${workId}/${episodeId}.html`;
}

/**
 * Build the URL used to open an episode (always http, no www).
 * @param {number} siteNumber
 * @param {string} path
 * @returns {string}
 */
export function normalizeBaseUrl(value) {
  try {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || !u.hostname.includes('.')) return null;
    return u.origin;
  } catch { return null; }
}

export function buildOpenUrl(baseUrl, path) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base || !/^\/webtoons\/\d+\/\d+\.html$/i.test(path)) throw new Error('Invalid episode URL');
  return base + path;
}

/**
 * Build path for a bookmark, falling back to legacy fields.
 * @param {object} bookmark
 * @returns {string}
 */
export function getBookmarkPath(bookmark) {
  if (bookmark.path) return bookmark.path;
  const category = bookmark.category || 'webtoons';
  return buildPath(category, bookmark.workId, bookmark.episodeId);
}

/**
 * Build open URL for a bookmark using the current site number.
 * @param {object} bookmark
 * @param {number} siteNumber
 * @returns {string}
 */
export function buildBookmarkOpenUrl(bookmark, siteNumber) {
  return buildOpenUrl(siteNumber, getBookmarkPath(bookmark));
}

/**
 * Build path for a specific episode on an existing bookmark.
 * @param {object} bookmark
 * @param {string} episodeId
 * @returns {string}
 */
export function buildPathForEpisode(bookmark, episodeId) {
  const category = bookmark.category || 'webtoons';
  return buildPath(category, bookmark.workId, episodeId);
}

/**
 * Parse a raw webtoon URL into structured parts.
 * @param {string} raw
 * @returns {object | null}
 */
export function parseWebtoonUrl(raw) {
  try {
    const url = new URL(raw.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (!/^\/webtoons\/\d+\/\d+\.html$/i.test(url.pathname)) return null;
    const host = url.host;
    const segments = url.pathname.split('/').filter(Boolean);
    const category = segments[0] || '';
    const workId = segments[1] || '';
    const episodeId = (segments[2] || '').replace(/\.html?$/i, '');
    if (!category || !workId || !episodeId) return null;

    const siteNumber = extractSiteNumber(host);
    const path = buildPath(category, workId, episodeId);

    return {
      origin: url.origin,
      domain: host,
      host,
      siteNumber,
      category,
      workId,
      episodeId,
      path: url.pathname,
      lastUrl: raw.trim(),
    };
  } catch {
    return null;
  }
}

/**
 * Parse a clipboard webtoon URL (strict webtoons path).
 * Accepts http/https and www prefix.
 * @param {string} raw
 * @returns {object | null}
 */
export function parseClipboardWebtoonUrl(raw) {
  try {
    const url = new URL(raw.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (!/^\/webtoons\/\d+\/\d+\.html$/i.test(url.pathname)) return null;
    const host = url.host;
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 3) return null;

    const [category, workId, episodeFile] = segments;
    if (category !== 'webtoons') return null;

    const episodeId = episodeFile.replace(/\.html?$/i, '');
    if (!workId || !episodeId) return null;

    const siteNumber = extractSiteNumber(host);
    const path = buildPath('webtoons', workId, episodeId);

    return {
      origin: url.origin,
      domain: host,
      host,
      siteNumber,
      category: 'webtoons',
      workId,
      episodeId,
      path: url.pathname,
      lastUrl: raw.trim(),
    };
  } catch {
    return null;
  }
}

/**
 * Normalize a domain string by stripping protocol, www, and path segments.
 * @param {string} value
 * @returns {string}
 */
export function normDomain(value) {
  return (value || '')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./i, '')
    .replace(/\/.*$/, '');
}

/**
 * Default auto-generated title for a new work.
 * @param {string} workId
 * @returns {string}
 */
export function defaultWorkTitle(workId) {
  return `webtoons-${workId}`;
}

/**
 * Whether a bookmark title is empty or the auto-generated default.
 * @param {string} title
 * @param {string} workId
 * @returns {boolean}
 */
export function isAutoGeneratedTitle(title, workId) {
  const trimmed = (title || '').trim();
  if (!trimmed) return true;
  return trimmed === defaultWorkTitle(workId);
}

/**
 * Try to parse iPhone Shortcut clipboard JSON.
 * @param {string} text
 * @returns {{ url: string, title: string } | null}
 */
export function normalizeCoverUrl(value) {
  try {
    const u = new URL(String(value || '').trim());
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch { return ''; }
}

export function parseShortcutClipboardJson(text) {
  const trimmed = (text || '').trim();
  if (!trimmed.startsWith('{')) return null;

  try {
    const obj = JSON.parse(trimmed);
    const url = String(obj.url || obj.URL || '').trim();
    if (!url) return null;
    const title = String(obj.title || obj.Title || '').trim();
    return { url, title, coverUrl: normalizeCoverUrl(obj.coverUrl) };
  } catch {
    return null;
  }
}

/**
 * Whether an imported title should replace the stored bookmark title.
 * @param {string} currentTitle
 * @returns {boolean}
 */
export function shouldReplaceImportedTitle(currentTitle) {
  const trimmed = (currentTitle || '').trim();
  if (!trimmed) return true;
  return trimmed.startsWith('webtoons-');
}

/**
 * Strip site suffix starting at " BlackToon".
 * @param {string} title
 * @returns {string}
 */
export function stripSiteTitleSuffix(title) {
  let text = String(title || '').trim();
  // Only strip known site brands or promotional phrases at a suffix boundary.
  const promo = /(?:\s*[-–—|·:：]\s*|\s+)(?:무료\s*웹툰|웹툰\s*미리보기|웹툰\s*다시보기|무료\s*만화|웹툰\s*무료보기)(?:\s|$|[-–—|])/i;
  const idx = text.search(promo);
  if (idx >= 0) text = text.slice(0, idx).trim();
  const brand = /(?:\s+|\s*[-–—|·]\s*)(?:(?:Black\s*Toon|GR\s*Toon|Gorae\s*Toon|Whale\s*Toon|블랙툰|그린툰|고래툰)(?:\s+|$))+$/i;
  while (brand.test(text)) text = text.replace(brand,'').trim();
  return text.replace(/\s+[-–—|·]+\s*$/,'').trim();
}

/**
 * Parse a Shortcut/Safari page title into work title and display episode.
 * @param {string} rawTitle
 * @returns {{ workTitle: string, displayEpisode: string }}
 */
export function parseShortcutPageTitle(rawTitle) {
  const text = stripSiteTitleSuffix(rawTitle);
  if (!text) return { workTitle: '', displayEpisode: '' };

  const matches = [...text.matchAll(/(\d+화)/g)];
  if (!matches.length) {
    return { workTitle: text.trim(), displayEpisode: '' };
  }

  const displayEpisode = matches[matches.length - 1][1];
  const lastIndex = text.lastIndexOf(displayEpisode);
  const workTitle = (
    text.slice(0, lastIndex) + text.slice(lastIndex + displayEpisode.length)
  ).trim();

  return { workTitle, displayEpisode };
}

/**
 * Remove episode suffixes from an imported page title.
 * @param {string} title
 * @returns {string}
 */
export function sanitizeImportedTitle(title) {
  return parseShortcutPageTitle(title).workTitle;
}

/**
 * Validate nickname length (2–4 chars when provided).
 * @param {string} nickname
 * @returns {boolean}
 */
export function isValidNickname(nickname) {
  if (!nickname) return true;
  const len = nickname.length;
  return len >= 2 && len <= 4;
}

/**
 * Find a bookmark that matches the parsed URL's category and workId.
 * @param {Array} bookmarks
 * @param {{ category: string, workId: string }} parsed
 * @returns {object | undefined}
 */
export function findBookmarkByWork(bookmarks, parsed) {
  return bookmarks.find(
    (b) => b.category === parsed.category && b.workId === parsed.workId
  );
}

/** @deprecated Use buildOpenUrl — kept for legacy call sites during migration */
export function makeUrl(domain, category, workId, episodeId) {
  const siteNumber = extractSiteNumber(domain.replace(/^www\./i, ''));
  const path = buildPath(category, workId, episodeId);
  return buildOpenUrl(normalizeBaseUrl(domain), path);
}
