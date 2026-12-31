/**
 * storage.js — localStorage persistence, settings, migration, import/export.
 *
 * Bookmarks use key webtoon_bookmarks_v1 (unchanged).
 * Global currentSiteNumber lives in webtoon_settings_v1.
 */

import {
  buildPath,
  extractSiteNumber,
  normDomain,
  normalizeBaseUrl,
  stripSiteTitleSuffix,
} from './parser.js?v=2.3.0';

/** @type {string} Unchanged storage key — do not rename. */
export const STORAGE_KEY = 'webtoon_bookmarks_v1';

/** @type {string} Settings storage key. */
export const SETTINGS_KEY = 'webtoon_settings_v1';

/**
 * Default values for fields added in newer versions.
 * Only applied when a field is missing; existing values are never overwritten.
 */
const BOOKMARK_DEFAULTS = {
  favorite: false,
  completed: false,
  archived: false,
  history: [],
  nickname: '',
  badgeColor: '',
  path: '',
  lastUrl: '',
  displayEpisode: '',
};

/**
 * Migrate a single bookmark to the current schema.
 * @param {object} bookmark
 * @returns {object}
 */
export function migrateBookmark(bookmark) {
  const migrated = { ...bookmark };
  const cleanedTitle = stripSiteTitleSuffix(migrated.title);
  if (cleanedTitle) migrated.title = cleanedTitle;

  for (const [key, defaultValue] of Object.entries(BOOKMARK_DEFAULTS)) {
    if (migrated[key] === undefined || migrated[key] === null) {
      migrated[key] = Array.isArray(defaultValue) ? [] : defaultValue;
    }
  }

  if (!migrated.path && migrated.workId && migrated.episodeId) {
    const category = migrated.category || 'webtoons';
    migrated.path = buildPath(category, migrated.workId, migrated.episodeId);
  }

  if (!migrated.updatedAt) {
    migrated.updatedAt = new Date().toISOString();
  }

  // Clear displayEpisode if it looks like an internal URL episode ID.
  migrated.displayEpisode = normalizeDisplayEpisode(migrated.displayEpisode, migrated.episodeId);

  return migrated;
}

/**
 * Normalize displayEpisode before saving to localStorage.
 * @param {string} value
 * @param {string} episodeId
 * @returns {string}
 */
function normalizeDisplayEpisode(value, episodeId) {
  const trimmed = String(value ?? '').trim();
  const id = String(episodeId || '').trim();
  if (!trimmed) return '';
  if (id && (trimmed === id || trimmed === `${id}화`)) return '';
  if (/^\d{6,}화?$/.test(trimmed)) return '';
  return trimmed;
}

/**
 * Migrate an array of bookmarks.
 * @param {Array} bookmarks
 * @returns {Array}
 */
export function migrateAll(bookmarks) {
  return bookmarks.map(migrateBookmark);
}

/**
 * Whether a bookmark record is missing fields from the current schema.
 * @param {object} bookmark
 * @returns {boolean}
 */
function bookmarkNeedsMigration(bookmark) {
  if (!bookmark.updatedAt) return true;
  const cleanedTitle = stripSiteTitleSuffix(bookmark.title);
  if (cleanedTitle && cleanedTitle !== bookmark.title) return true;
  if (!bookmark.path && bookmark.workId && bookmark.episodeId) return true;
  if (bookmark.displayEpisode === undefined || bookmark.displayEpisode === null) return true;
  const sanitized = normalizeDisplayEpisode(bookmark.displayEpisode, bookmark.episodeId);
  if (sanitized !== String(bookmark.displayEpisode ?? '').trim()) return true;
  return Object.keys(BOOKMARK_DEFAULTS).some(
    (key) => bookmark[key] === undefined || bookmark[key] === null
  );
}

/**
 * Load app settings from localStorage.
 * @returns {{ currentSiteNumber?: number }}
 */
export function loadSettings() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Save app settings to localStorage.
 * @param {object} settings
 */
export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/**
 * Get the current blacktoon site number.
 * @returns {number | null}
 */
export function getCurrentSiteNumber() {
  return normalizeBaseUrl(loadSettings().baseUrl);
}

export function setCurrentSiteNumber(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized) saveSettings({ ...loadSettings(), baseUrl: normalized });
}

export function inferSiteNumberFromBookmarks(bookmarks) {
  for (const bookmark of [...bookmarks].sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))) {
    const base = normalizeBaseUrl(bookmark.lastUrl || bookmark.domain);
    if (base) return base;
  }
  return null;
}

/**
 * Load bookmarks from localStorage with automatic migration.
 * @returns {Array}
 */
export function loadBookmarks() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || '[]';
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const migrated = migrateAll(parsed);

    if (JSON.stringify(migrated) !== JSON.stringify(parsed)) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
    }

    return migrated;
  } catch {
    return [];
  }
}

/**
 * Initialize settings, migrating site number from legacy bookmark domains.
 * @param {Array} bookmarks
 * @returns {number | null}
 */
export function initSettings(bookmarks) {
  const settings = loadSettings();
  const current = normalizeBaseUrl(settings.baseUrl);
  if (current) return current;
  const inferred = inferSiteNumberFromBookmarks(bookmarks) || (typeof settings.currentSiteNumber === 'number' ? `https://blacktoon${settings.currentSiteNumber}.com` : null);
  if (inferred) setCurrentSiteNumber(inferred);
  return inferred;
}

/**
 * Save bookmarks to localStorage.
 * @param {Array} bookmarks
 */
export function saveBookmarks(bookmarks) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(bookmarks));
}

/**
 * Add or update a history entry for an episode visit.
 * @param {Array} history
 * @param {{ episodeId: string, url: string, viewedAt: string }} entry
 * @returns {Array}
 */
export function upsertHistory(history, entry) {
  const idx = history.findIndex((h) => h.episodeId === entry.episodeId);
  if (idx === -1) return [...history, entry];
  const copy = [...history];
  copy[idx] = { ...copy[idx], url: entry.url, viewedAt: entry.viewedAt };
  return copy;
}

/**
 * Generate a unique bookmark id.
 * @returns {string}
 */
export function createBookmarkId() {
  return globalThis.crypto?.randomUUID?.() || Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
}

/**
 * Create a new bookmark object with defaults and initial history.
 * @param {object} fields
 * @returns {object}
 */
export function createBookmark(fields) {
  const now = new Date().toISOString();
  return migrateBookmark({
    id: createBookmarkId(),
    updatedAt: now,
    history: [],
    favorite: false,
    nickname: '',
    badgeColor: '',
    path: '',
    lastUrl: '',
    ...fields,
  });
}

/**
 * Apply a new domain to every bookmark (bulk domain switch).
 * Updates path only when domain contains a blacktoon site number.
 * @param {Array} bookmarks
 * @param {string} domain
 * @returns {Array}
 */
export function applyBulkDomain(bookmarks, domain) {
  const base = normalizeBaseUrl(domain);
  if (!base) throw new Error('Invalid site address');
  const host = new URL(base).host;
  return bookmarks.map((b) => {
    const path = b.path || buildPath(b.category || 'webtoons', b.workId, b.episodeId);
    let lastUrl = base + path;
    try {
      const previous = new URL(b.lastUrl);
      if (previous.pathname === path) lastUrl += previous.search + previous.hash;
    } catch { /* legacy bookmark */ }
    return { ...b, domain: host, lastUrl };
  });
}

/**
 * One-time address migration for v2.3.0. Never repeat on subsequent launches.
 * Persist bookmarks before marking the migration complete.
 */
export function migrateDomain215(bookmarks) {
  const settings = loadSettings();
  if (settings.domainMigration215 === true) return { bookmarks, applied: false };
  const base = 'https://007.grtoon.com';
  const migrated = applyBulkDomain(bookmarks, base);
  saveBookmarks(migrated);
  saveSettings({ ...settings, baseUrl: base, domainMigration215: true });
  return { bookmarks: migrated, applied: true };
}

/**
 * Merge imported bookmarks with existing data or replace entirely.
 * @param {Array} existing
 * @param {Array} imported
 * @param {boolean} merge
 * @returns {Array}
 */
export function mergeImportedBookmarks(existing, imported, merge) {
  const migrated = migrateAll(imported);
  if (!merge) return migrated;
  return [
    ...migrated,
    ...existing.filter((item) => !migrated.some((i) => i.id === item.id)),
  ];
}

/**
 * Download bookmarks as a JSON backup file.
 * @param {Array} bookmarks
 */
export function exportBookmarksJson(bookmarks) {
  const blob = new Blob([JSON.stringify(bookmarks, null, 2)], {
    type: 'application/json',
  });
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = 'webtoon-bookmarks.json';
  anchor.click();
}

/**
 * Parse a JSON backup file into bookmark objects.
 * @param {string} text
 * @returns {Array}
 */
export function parseImportJson(text) {
  const arr = JSON.parse(text);
  if (!Array.isArray(arr)) throw new Error('Invalid format');
  return migrateAll(arr);
}
