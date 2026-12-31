/**
 * app.js — Saved-episode launcher entry point.
 *
 * Opens bookmarks via http://blacktoon{currentSiteNumber}.com + saved path.
 * Episode IDs are never incremented — only the saved path is opened.
 */

import {
  buildBookmarkOpenUrl,
  buildPath,
  buildOpenUrl,
  parseWebtoonUrl,
  parseClipboardWebtoonUrl,
  normDomain,
  normalizeBaseUrl,
  findBookmarkByWork,
  defaultWorkTitle,
  shouldReplaceImportedTitle,
  sanitizeImportedTitle,
  stripSiteTitleSuffix,
  parseShortcutClipboardJson,
  normalizeCoverUrl,
  parseShortcutPageTitle,
  isValidNickname,
} from './parser.js?v=2.3.0';
import {
  loadBookmarks,
  saveBookmarks as saveLocalBookmarks,
  createBookmark,
  applyBulkDomain,
  migrateDomain215,
  mergeImportedBookmarks,
  exportBookmarksJson,
  parseImportJson,
  initSettings,
  setCurrentSiteNumber,
} from './storage.js?v=2.3.0';
import { initCloudSync, scheduleCloudSync } from './cloud-sync.js?v=2.3.0';
import { getImage, putImage, deleteImage, imageKey, compressImage, blobToData, dataToBlob } from './local-covers.js?v=2.3.0';
import { openSaved, openInNewTab } from './launcher.js?v=2.3.0';
import { APP_VERSION, APP_VERSION_LABEL } from './version.js?v=2.3.0';
import { checkForUpdate, applyUpdate, showUpdateBanner } from './updater.js?v=2.3.0';
import {
  toast,
  renderList,
  fillForm,
  resetFormUi,
  populateEditForm,
  readFormValues,
  scrollToForm,
  setShortcutUrlText,
  setShortcutPanelOpen,
  copyToClipboard,
  clearPasteUrlInput,
  clearBulkDomainInput,
  syncSiteNumberInput,
  readSiteNumberInput,
  setAdvancedPanelOpen,
  focusDisplayEpisodeField,
  normalizeDisplayEpisode,
  clearRenderCache,
  forgetCoverImage,
  focusPasteInput,
  setPasteImportActive,
} from './ui.js?v=2.3.0';

/** @type {Array} In-memory bookmark store */
let data = [];

/** @type {number | null} Current blacktoon site number */
let currentSiteNumber = null;

/** @type {string | null} Id of bookmark currently being edited */
let editingId = null;

/** @type {boolean} Whether the shortcut guide panel is open */
let shortcutOpen = false;

/** @type {boolean} Whether the advanced manual section is open */
let advancedOpen = false;

/* ── Render bridge ── */

function render() {
  renderList(data, currentSiteNumber);
}

function saveBookmarks(bookmarks) {
  saveLocalBookmarks(bookmarks);
  scheduleCloudSync();
}

function persistAndRender() {
  saveBookmarks(data);
  render();
}

function requireSiteNumber() {
  if (currentSiteNumber == null) {
    toast('현재 사이트 주소를 먼저 설정해주세요.', 'info');
    return false;
  }
  return true;
}

function applySiteNumberFromParsed(parsed) {
  const base = normalizeBaseUrl(parsed.origin || parsed.lastUrl);
  if (!base || base === currentSiteNumber) return;
  if (currentSiteNumber && !confirm(`전체 작품의 기본 사이트 주소를 ${base}(으)로 변경할까요?`)) return;
  applyDomainToAll(base);
}

function applyDomainToAll(base) {
  const migrated = applyBulkDomain(data, base);
  saveBookmarks(migrated);
  setCurrentSiteNumber(base);
  data = migrated;
  currentSiteNumber = base;
  syncSiteNumberInput(base);
  if (editingId) {
    const editing = data.find((b) => b.id === editingId);
    if (editing) {
      document.getElementById('fDomain').value = editing.domain;
      document.getElementById('urlInput').value = editing.lastUrl;
    }
  }
  clearRenderCache();
  render();
}

/**
 * Apply parsed URL fields to a bookmark record.
 * title, nickname, and displayEpisode are never modified — preserved on re-import.
 * @param {object} bookmark
 * @param {object} parsed
 * @param {string} rawUrl
 */
function applyParsedToBookmark(bookmark, parsed, rawUrl) {
  const now = new Date().toISOString();

  bookmark.workId = parsed.workId;
  bookmark.episodeId = parsed.episodeId;
  bookmark.category = parsed.category;
  bookmark.path = parsed.path;
  bookmark.lastUrl = rawUrl;
  bookmark.domain = parsed.host || bookmark.domain;
  bookmark.updatedAt = now;
}

/**
 * Update an existing bookmark from parsed URL data.
 * @param {object} existing
 * @param {object} parsed
 * @param {string} [rawUrl]
 */
function updateBookmarkFromParsed(existing, parsed, rawUrl) {
  applySiteNumberFromParsed(parsed);
  applyParsedToBookmark(existing, parsed, rawUrl || parsed.lastUrl);
}

/**
 * Create and store a new bookmark from parsed URL data.
 * @param {object} parsed
 * @param {string} [rawUrl]
 * @returns {object}
 */
function createNewBookmarkFromParsed(parsed, rawUrl) {
  applySiteNumberFromParsed(parsed);

  const now = new Date().toISOString();

  const bookmark = createBookmark({
    title: defaultWorkTitle(parsed.workId),
    nickname: '',
    displayEpisode: '',
    favorite: false,
    domain: parsed.host || parsed.domain || '',
    category: parsed.category,
    workId: parsed.workId,
    episodeId: parsed.episodeId,
    path: parsed.path,
    lastUrl: rawUrl || parsed.lastUrl,
    updatedAt: now,
    history: [],
  });

  data.unshift(bookmark);
  return bookmark;
}

/**
 * Decode a URL parameter value (handles single/double encoding).
 * @param {string | null | undefined} value
 * @returns {string}
 */
function decodeParam(value) {
  if (value == null) return '';
  let result = String(value).trim();
  if (!result) return '';

  for (let i = 0; i < 3; i += 1) {
    try {
      const next = decodeURIComponent(result);
      if (next === result) break;
      result = next;
    } catch {
      break;
    }
  }

  return result;
}

/**
 * Import a webtoon URL, optionally applying a page title from launch params.
 * @param {string} rawUrl
 * @param {string | null | undefined} rawTitle
 * @returns {{ status: string, title?: string, isNew?: boolean, bookmarkId?: string }}
 */
let coverEditingId = null, previewUrl = '', coverBusy = false;
const coverDialog = () => document.getElementById('coverDialog');
const coverStatus = message => { document.getElementById('coverDialogStatus').textContent=message; };
function releasePreview() { if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl=''; }
function closeCoverDialog() { if (coverBusy) return; coverDialog().close(); }
async function openCoverDialog(id) {
  const bookmark=data.find(b=>b.id===id);if(!bookmark)return;
  coverEditingId=id;releasePreview();coverStatus('');
  document.getElementById('coverWorkTitle').textContent=bookmark.title;
  document.getElementById('coverSearchLink').href='https://www.google.com/search?tbm=isch&q='+encodeURIComponent(bookmark.title+' 웹툰 표지');
  document.getElementById('coverLinkInput').value=bookmark.coverUrl||'';
  const img=document.getElementById('coverPreview');
  img.hidden=true;img.removeAttribute('src');img.onerror=()=>{img.hidden=true;};
  coverDialog().showModal();
  let src=normalizeCoverUrl(bookmark.coverUrl);
  try { if(bookmark.coverImageKey){const blob=await getImage(bookmark.coverImageKey);if(blob&&coverEditingId===id&&coverDialog().open){previewUrl=URL.createObjectURL(blob);src=previewUrl;}} }catch{}
  if(src&&coverEditingId===id&&coverDialog().open){img.src=src;img.hidden=false;}
}
async function replaceCover(id, fields) {
  const b=data.find(x=>x.id===id);if(!b)throw Error('Bookmark missing');
  const previous=b.coverImageKey;
  const next=data.map(x=>x.id===id?{...x,...fields}:x);
  saveBookmarks(next);data=next;render();
  if(previous&&previous!==fields.coverImageKey){forgetCoverImage(previous);await deleteImage(previous).catch(()=>{});}
}
async function saveCoverFile(file) {
  if(coverBusy||!coverEditingId||!file)return;
  const id=coverEditingId;coverBusy=true;coverStatus('이미지 압축 및 저장 중…');
  let key;
  try {
    const blob=await compressImage(file);key=imageKey();await putImage(key,blob);
    try{await replaceCover(id,{coverImageKey:key,coverUrl:''});}catch(e){await deleteImage(key).catch(()=>{});throw e;}
    coverStatus('표지 저장 완료');toast('표지 저장 완료');coverBusy=false;closeCoverDialog();
  }catch{coverStatus('이미지를 저장하지 못했어요. JPG 또는 PNG 파일을 선택해주세요.');}
  finally{coverBusy=false;}
}
async function pasteCoverImage() {
  if(coverBusy)return;
  try {
    if(navigator.clipboard?.read){const items=await navigator.clipboard.read();for(const item of items){const type=item.types.find(t=>t.startsWith('image/'));if(type){await saveCoverFile(await item.getType(type));return;}}}
  }catch{}
  document.getElementById('coverPasteArea').focus();
  coverStatus('붙여넣기 영역을 길게 눌러 이미지를 붙여넣거나 사진 보관함에서 선택해주세요.');
}
async function saveCoverLink() {
  if(coverBusy||!coverEditingId)return;
  const url=normalizeCoverUrl(document.getElementById('coverLinkInput').value);
  if(!url){coverStatus('HTTPS 이미지 주소를 입력해주세요.');return;}
  coverBusy=true;try{await replaceCover(coverEditingId,{coverUrl:url,coverImageKey:''});toast('표지 주소 저장 완료');coverBusy=false;closeCoverDialog();}catch{coverStatus('표지 저장 실패');}finally{coverBusy=false;}
}
async function removeCover() {
  if(coverBusy||!coverEditingId||!confirm('이 작품의 표지를 삭제할까요?'))return;
  coverBusy=true;try{await replaceCover(coverEditingId,{coverUrl:'',coverImageKey:''});coverBusy=false;closeCoverDialog();}catch{coverStatus('표지 삭제 실패');}finally{coverBusy=false;}
}
function setupCoverDialog() {
  const file=document.getElementById('coverFile');
  file.addEventListener('change',()=>{const selected=file.files[0];file.value='';saveCoverFile(selected);});
  coverDialog().addEventListener('paste',e=>{
    e.preventDefault();
    const item=[...(e.clipboardData?.items||[])].find(x=>x.kind==='file'&&x.type.startsWith('image/'));
    const blob=item?.getAsFile()||[...(e.clipboardData?.files||[])].find(x=>x.type.startsWith('image/'));
    if(blob)saveCoverFile(blob);else coverStatus('복사된 이미지가 없어요. 사진 보관함을 이용해주세요.');
  });
  coverDialog().addEventListener('cancel',e=>{if(coverBusy)e.preventDefault();});
  coverDialog().addEventListener('close',()=>{releasePreview();coverEditingId=null;});
}
function importWebtoonUrlWithTitle(rawUrl, rawTitle, rawCoverUrl = '') {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return { status: 'empty' };

  const parsed = parseClipboardWebtoonUrl(trimmed) || parseWebtoonUrl(trimmed);
  if (!parsed) return { status: 'invalid' };

  const hasImportedTitle = rawTitle != null && String(rawTitle).trim() !== '';
  const parsedPageTitle = hasImportedTitle
    ? parseShortcutPageTitle(decodeParam(rawTitle))
    : { workTitle: '', displayEpisode: '' };
  const importedTitle = parsedPageTitle.workTitle;
  const importedDisplayEpisode = parsedPageTitle.displayEpisode;
  const coverUrl = normalizeCoverUrl(rawCoverUrl);

  applySiteNumberFromParsed(parsed);
  const existing = findBookmarkByWork(data, parsed);

  if (existing) {
    const samePath = existing.path === parsed.path;
    applyParsedToBookmark(existing, parsed, trimmed);

    if (coverUrl && !existing.coverUrl && !existing.coverImageKey) existing.coverUrl = coverUrl;
    if (importedTitle && shouldReplaceImportedTitle(existing.title)) {
      existing.title = importedTitle;
    }
    if (importedDisplayEpisode) {
      existing.displayEpisode = normalizeDisplayEpisode(
        importedDisplayEpisode,
        parsed.episodeId
      );
    }

    persistAndRender();
    return {
      status: samePath ? 'already' : 'success',
      title: existing.title,
      bookmarkId: existing.id,
      isNew: false,
    };
  }

  const title = importedTitle || defaultWorkTitle(parsed.workId);
  const now = new Date().toISOString();

  const bookmark = createBookmark({
    title,
    nickname: '',
    displayEpisode: normalizeDisplayEpisode(importedDisplayEpisode, parsed.episodeId),
    coverUrl,
    favorite: false,
    domain: parsed.host || parsed.domain || '',
    category: parsed.category,
    workId: parsed.workId,
    episodeId: parsed.episodeId,
    path: parsed.path,
    lastUrl: trimmed,
    updatedAt: now,
    history: [],
  });

  data.unshift(bookmark);
  persistAndRender();
  return {
    status: 'success',
    title: bookmark.title,
    bookmarkId: bookmark.id,
    isNew: true,
  };
}

/**
 * Import clipboard/pasted text (Shortcut JSON or plain URL).
 * @param {string} text
 * @returns {{ status: string, title?: string, isNew?: boolean, bookmarkId?: string }}
 */
function importFromClipboardText(text) {
  const shortcut = parseShortcutClipboardJson(text);
  if (shortcut) {
    return importWebtoonUrlWithTitle(shortcut.url, shortcut.title, shortcut.coverUrl);
  }
  return importWebtoonUrl(text);
}

/**
 * Import a webtoon URL (clipboard, paste input, shortcuts).
 * @param {string} rawUrl
 * @returns {{ status: string, title?: string, isNew?: boolean, bookmarkId?: string }}
 */
function importWebtoonUrl(rawUrl) {
  return importWebtoonUrlWithTitle(rawUrl, null);
}

/**
 * Show toast feedback for import result.
 * @param {{ status: string, title?: string, isNew?: boolean }} result
 */
function showImportResult(result) {
  if (result.status === 'empty') {
    toast('복사된 웹툰 링크가 없어요.', 'info');
    return;
  }
  if (result.status === 'invalid') {
    toast('웹툰 링크가 아니에요.', 'info');
    return;
  }
  if (result.status === 'already') {
    toast('이미 저장된 회차예요.');
    return;
  }
  if (result.isNew) {
    toast(`"${result.title}" 저장됨`);
    return;
  }
  toast(`"${result.title}" 회차 저장됨`);
}

/**
 * Parse a URL and fill form fields (same logic as the 분석 button).
 * @param {string} raw
 * @param {{ preserveTitle?: boolean }} [options]
 * @returns {object | null}
 */
function parseUrlIntoForm(raw, options = {}) {
  const trimmed = (raw || '').trim();
  const parsed = parseWebtoonUrl(trimmed);
  if (!parsed) return null;

  document.getElementById('urlInput').value = trimmed;
  document.getElementById('fDomain').value = parsed.host;
  document.getElementById('fCategory').value = parsed.category;
  document.getElementById('fWorkId').value = parsed.workId;
  document.getElementById('fEpisodeId').value = parsed.episodeId;

  if (!options.preserveTitle) {
    document.getElementById('fTitle').value = defaultWorkTitle(parsed.workId);
    document.getElementById('fNickname').value = '';
  }

  applySiteNumberFromParsed(parsed);
  return parsed;
}

/**
 * Save from the main paste input.
 */
function handlePasteSave() {
  const raw = document.getElementById('pasteUrl')?.value ?? '';
  const result = saveFromUrlText(raw, { promptEpisode: true });
  if (result.status === 'success' || result.status === 'already') {
    clearPasteUrlInput();
  }
}

/** Whether the next paste into pasteUrl should auto-save. */
let pasteImportArmed = false;

/** Prefetched clipboard read started on pointerdown (iOS user-gesture). */
let clipboardPrefetch = null;

/**
 * Open episode edit prompt after an existing work is updated via URL paste.
 * @param {{ status: string, bookmarkId?: string, isNew?: boolean }} result
 */
function promptEpisodeAfterImport(result) {
  if (result.status !== 'success' || result.isNew || !result.bookmarkId) return;
  const bookmark = data.find((x) => x.id === result.bookmarkId);
  if ((bookmark?.displayEpisode || '').trim()) return;
  handleQuickEditEpisode(result.bookmarkId);
}

/**
 * Save a URL string and show feedback.
 * @param {string} raw
 * @param {{ promptEpisode?: boolean }} [options]
 * @returns {{ status: string, title?: string, isNew?: boolean, bookmarkId?: string }}
 */
function saveFromUrlText(raw, options = {}) {
  const result = importFromClipboardText(raw);
  showImportResult(result);
  if (options.promptEpisode) {
    promptEpisodeAfterImport(result);
  }
  return result;
}

/**
 * Read clipboard text — tries multiple APIs (iOS PWA often blocks readText).
 * @returns {Promise<string>}
 */
async function readClipboardText() {
  try {
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (text?.trim()) return text;
    }
  } catch {
    /* blocked in standalone PWA */
  }

  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes('text/plain')) {
          const text = await (await item.getType('text/plain')).text();
          if (text?.trim()) return text;
        }
      }
      for (const item of items) {
        if (item.types.includes('text/uri-list')) {
          const text = await (await item.getType('text/uri-list')).text();
          const line = text.split('\n').find((row) => row.trim().startsWith('http'));
          if (line?.trim()) return line.trim();
        }
      }
    }
  } catch {
    /* blocked */
  }

  return '';
}

/**
 * Try importing clipboard text immediately (best on user tap).
 * @returns {Promise<boolean>} whether import succeeded
 */
async function tryImportFromClipboard() {
  const text = (await readClipboardText()).trim();
  if (!text) return false;

  const result = saveFromUrlText(text);
  return result.status !== 'invalid' && result.status !== 'empty';
}

/**
 * Arm pasteUrl so the next paste auto-saves (iPhone fallback).
 */
function armPasteImport() {
  pasteImportArmed = true;
  setPasteImportActive(true);
  const input = document.getElementById('pasteUrl');
  if (input) {
    input.value = '';
    input.focus();
  }
  focusPasteInput();
  toast('입력란에 붙여넣기를 눌러주세요', 'info');
}

/**
 * Disarm auto-paste import mode.
 */
function disarmPasteImport() {
  pasteImportArmed = false;
  setPasteImportActive(false);
}

/**
 * Try saving from clipboard; on iPhone PWA fall back to one-tap paste.
 */
async function handleClipboardImport() {
  disarmPasteImport();

  if (clipboardPrefetch) {
    const prefetched = (await clipboardPrefetch).trim();
    clipboardPrefetch = null;
    if (prefetched) {
      const result = saveFromUrlText(prefetched);
      if (result.status !== 'invalid' && result.status !== 'empty') return;
    }
  }

  if (await tryImportFromClipboard()) return;

  // Retry while the user-gesture window may still be open (iOS PWA).
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (await tryImportFromClipboard()) return;

  armPasteImport();
}

/**
 * Complete armed paste import from pasteUrl input.
 * @param {HTMLInputElement} input
 */
function finishArmedPasteImport(input) {
  if (!pasteImportArmed) return;
  const raw = input.value.trim();
  if (!raw) return;
  if (!raw.startsWith('http') && !raw.startsWith('{')) return;

  const result = saveFromUrlText(raw);
  if (result.status !== 'invalid' && result.status !== 'empty') {
    clearPasteUrlInput();
    disarmPasteImport();
    input.blur();
  }
}

/**
 * Wire pasteUrl listeners and 웹툰 추가 button for iOS clipboard limits.
 */
function setupWebtoonImportUi() {
  const btn = document.querySelector('.clipboard-import-btn');
  const input = document.getElementById('pasteUrl');
  if (!input) return;

  if (btn) {
    btn.addEventListener('pointerdown', () => {
      clipboardPrefetch = readClipboardText();
    }, { passive: true });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      handleClipboardImport();
    });
  }

  input.addEventListener('paste', (e) => {
    if (!pasteImportArmed) return;

    const clip = e.clipboardData?.getData('text/plain')?.trim();
    if (clip) {
      e.preventDefault();
      input.value = clip;
    }

    window.setTimeout(() => {
      finishArmedPasteImport(input);
    }, 0);
  });

  input.addEventListener('input', () => {
    if (!pasteImportArmed) return;
    finishArmedPasteImport(input);
  });

  input.addEventListener('blur', () => {
    window.setTimeout(() => {
      if (pasteImportArmed && !input.value.trim()) {
        disarmPasteImport();
      }
    }, 200);
  });
}

/**
 * Save the site number from the settings input.
 */
function handleSaveSiteNumber() {
  const base = normalizeBaseUrl(readSiteNumberInput());
  if (!base) { toast('올바른 사이트 주소를 입력해주세요.', 'info'); return; }
  if (currentSiteNumber && currentSiteNumber !== base && !confirm('모든 작품의 기본 주소를 변경할까요?')) return;
  applyDomainToAll(base);
  toast('사이트 주소 저장됨');
}

/**
 * Toggle favorite flag on a bookmark.
 * @param {string} id
 */
function handleToggleFavorite(id) {
  const bookmark = data.find((x) => x.id === id);
  if (!bookmark) return;
  bookmark.favorite = !bookmark.favorite;
  persistAndRender();
}

/**
 * Parse URL from the form's URL input into fields.
 */
function handleParseUrl() {
  const parsed = parseUrlIntoForm(document.getElementById('urlInput').value, {
    preserveTitle: !!editingId,
  });
  if (!parsed) {
    alert('URL 형식을 확인해주세요.');
  }
}

/**
 * Save or update a bookmark from the form.
 */
function handleSave() {
  const {
    title,
    nickname,
    displayEpisode,
    domain: rawDomain,
    coverUrl: rawCoverUrl,
    category,
    workId,
    episodeId,
    memo,
  } = readFormValues();
  const domain = normDomain(rawDomain);
  const coverUrl = normalizeCoverUrl(rawCoverUrl);
  if (rawCoverUrl && !coverUrl) { alert('표지 이미지의 HTTPS 주소를 확인해주세요.'); return; }

  if (!domain || !category || !workId || !episodeId) {
    alert('도메인, 카테고리, 작품ID, 회차ID를 입력해주세요.');
    return;
  }

  if (!isValidNickname(nickname)) {
    alert('약칭은 2~4글자로 입력해주세요.');
    return;
  }

  const resolvedTitle = stripSiteTitleSuffix(title) || defaultWorkTitle(workId);
  const resolvedDisplayEpisode = normalizeDisplayEpisode(displayEpisode, episodeId);

  const path = buildPath(category, workId, episodeId);
  const base = normalizeBaseUrl(rawDomain);
  if (!base || !/^\/webtoons?\/\d+\/\d+\.html$/i.test(path)) { alert('주소 또는 작품/회차 ID를 확인해주세요.'); return; }
  if (!currentSiteNumber) { currentSiteNumber = base; setCurrentSiteNumber(base); syncSiteNumberInput(base); }
  const now = new Date().toISOString();
  const openUrl = buildOpenUrl(base, path);

  if (editingId) {
    const bookmark = data.find((x) => x.id === editingId);
    if (bookmark) {
      Object.assign(bookmark, {
        title: resolvedTitle,
        nickname,
        displayEpisode: resolvedDisplayEpisode,
        coverUrl,
        domain,
        category,
        workId,
        episodeId,
        path,
        memo,
        lastUrl: openUrl,
        updatedAt: now,
      });
    }
    toast('수정 완료');
  } else {
    data.unshift(
      createBookmark({
        title: resolvedTitle,
        nickname,
        displayEpisode: resolvedDisplayEpisode,
        coverUrl,
        domain,
        category,
        workId,
        episodeId,
        path,
        memo,
        lastUrl: openUrl,
        updatedAt: now,
        history: [],
      })
    );
    toast(`"${resolvedTitle}" 저장됨`);
  }

  const wasEditing = Boolean(editingId);
  persistAndRender();
  resetForm();
  if (wasEditing) {
    advancedOpen = false;
    setAdvancedPanelOpen(false);
    document.activeElement?.blur();
    window.scrollTo(0, 0);
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }
}

/**
 * Reset the form and clear editing state.
 */
function resetForm() {
  editingId = null;
  resetFormUi();
}

/**
 * Enter edit mode for a bookmark.
 * @param {string} id
 */
function handleEdit(id) {
  const bookmark = data.find((x) => x.id === id);
  if (!bookmark) return;

  editingId = id;
  if (!advancedOpen) {
    advancedOpen = true;
    setAdvancedPanelOpen(true);
  }
  populateEditForm(
    bookmark,
    currentSiteNumber != null
      ? buildBookmarkOpenUrl(bookmark, currentSiteNumber)
      : bookmark.lastUrl || `${normalizeBaseUrl(bookmark.domain)}${bookmark.path}`
  );
  scrollToForm();
}

/**
 * Quick-edit displayEpisode from the list row.
 * @param {string} id
 */
function handleQuickEditEpisode(id) {
  const bookmark = data.find((x) => x.id === id);
  if (!bookmark) return;

  const current = bookmark.displayEpisode || '';
  const next = prompt('실제 회차를 입력하세요 (예: 82화)', current);
  if (next === null) return;

  bookmark.displayEpisode = normalizeDisplayEpisode(next.trim(), bookmark.episodeId);
  bookmark.updatedAt = new Date().toISOString();
  persistAndRender();
  toast('회차 저장됨');
}

/**
 * Open edit form focused on displayEpisode.
 * @param {string} id
 */
function handleEditEpisode(id) {
  handleEdit(id);
  focusDisplayEpisodeField();
}

/**
 * Delete a bookmark after confirmation.
 * @param {string} id
 */
function handleToggleCompleted(id) {
  const bookmark = data.find(b => b.id === id);
  if (!bookmark) return;
  const completed = bookmark.completed !== true;
  const next = data.map(b => b.id === id ? {...b, completed} : b);
  try { saveBookmarks(next); } catch { toast('저장에 실패했어요.', 'info'); return; }
  data = next;
  render();
  toast(bookmark.archived === true ? (completed ? '보관함에 완독 표시했어요.' : '완독 표시를 해제했어요.') : (completed ? '완독 탭으로 이동했어요.' : '읽는 중 목록으로 이동했어요.'));
}

function handleToggleArchived(id) {
  const bookmark = data.find(b => b.id === id);
  if (!bookmark) return;
  const archived = bookmark.archived !== true;
  const next = data.map(b => b.id === id ? {...b, archived} : b);
  try { saveBookmarks(next); } catch { toast('저장에 실패했어요.', 'info'); return; }
  data = next;
  render();
  toast(archived ? '보관함으로 이동했어요.' : (bookmark.completed === true ? '완독 탭으로 이동했어요.' : '읽는 중 목록으로 이동했어요.'));
}

function handleDelete(id) {
  const bookmark = data.find((x) => x.id === id);
  if (!bookmark || !confirm(`"${bookmark.title}"을 삭제할까요?`)) return;
  const next = data.filter((x) => x.id !== id);
  saveBookmarks(next);data=next;render();
  if(bookmark.coverImageKey){forgetCoverImage(bookmark.coverImageKey);deleteImage(bookmark.coverImageKey).catch(()=>{});}
}

/**
 * Open the saved episode path for a bookmark.
 * @param {string} id
 */
function handleOpenSaved(id) {
  const bookmark = data.find((x) => x.id === id);
  if (!bookmark || !requireSiteNumber()) return;

  const result = openSaved(bookmark, currentSiteNumber);
  if (!result) return;

  openInNewTab(result.url);
  toast(`"${bookmark.title}" — ${result.label}`);
}

/**
 * Apply a new domain to all bookmarks and update site number if blacktoon.
 */
function handleBulkDomain() {
  const base = normalizeBaseUrl(document.getElementById('bulkDomain').value);
  if (!base) { alert('올바른 새 사이트 주소를 입력해주세요.'); return; }
  if (!confirm('모든 작품의 기본 주소를 바꿀까요?')) return;
  applyDomainToAll(base);
  clearBulkDomainInput();
  toast(`북마크 ${data.length}개 도메인 변경 완료`);
}

/**
 * Export bookmarks as JSON download.
 */
async function handleBackup() {
  try {
    const snapshot=data.map(b=>({...b}));
    for(const b of snapshot){if(b.coverImageKey){const blob=await getImage(b.coverImageKey);if(!blob)throw Error('Missing image');b.coverImageData=await blobToData(blob);delete b.coverImageKey;}}
    exportBookmarksJson(snapshot);
  }catch{alert('표지를 포함한 백업에 실패했어요. 기존 데이터는 변경되지 않았습니다.');}
}

/**
 * Restore bookmarks from a JSON file upload.
 * @param {Event} event
 */
function handleRestore(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async () => {
    const staged=[];
    try {
      const imported=parseImportJson(reader.result);
      const merge=confirm('기존 기록에 합칠까요? 취소를 누르면 덮어씌워집니다.');
      for(const b of imported){
        const embedded=b.coverImageData;
        delete b.coverImageData;delete b.coverImageKey;
        if(embedded){const blob=await compressImage(dataToBlob(embedded));const key=imageKey();await putImage(key,blob);staged.push(key);b.coverImageKey=key;}
        else if(merge){const existing=data.find(x=>x.id===b.id);if(existing?.coverImageKey&&!b.coverUrl)b.coverImageKey=existing.coverImageKey;}
      }
      const next=mergeImportedBookmarks(data,imported,merge);
      const oldKeys=data.map(b=>b.coverImageKey).filter(Boolean);
      saveBookmarks(next);data=next;staged.length=0;
      currentSiteNumber=initSettings(data)??currentSiteNumber;syncSiteNumberInput(currentSiteNumber);render();
      for(const key of oldKeys){if(!data.some(b=>b.coverImageKey===key)){forgetCoverImage(key);await deleteImage(key).catch(()=>{});}}
      toast('복원 완료');
    }catch{for(const key of staged)await deleteImage(key).catch(()=>{});alert('JSON 또는 표지 복원에 실패했어요.');}
  };
  reader.readAsText(file);
  event.target.value = '';
}

/**
 * Clear all bookmarks after confirmation.
 */
function handleClearAll() {
  if (!confirm('정말로 모든 북마크를 삭제하시겠습니까?')) return;
  const keys=data.map(b=>b.coverImageKey).filter(Boolean);
  saveBookmarks([]);data=[];render();
  for(const key of keys){forgetCoverImage(key);deleteImage(key).catch(()=>{});}
  toast('전체 삭제됨', 'info');
}

/**
 * Toggle the iPhone shortcut guide section.
 */
function toggleShortcut() {
  shortcutOpen = !shortcutOpen;
  setShortcutPanelOpen(shortcutOpen);
}

/**
 * Toggle the advanced manual section.
 */
function openLibrarySettings() {
  advancedOpen = true;
  setAdvancedPanelOpen(true);
  document.getElementById('librarySettings').scrollIntoView({behavior:'smooth',block:'start'});
}

function toggleAdvanced() {
  advancedOpen = !advancedOpen;
  setAdvancedPanelOpen(advancedOpen);
}

/**
 * Copy the shortcut URL template to clipboard.
 */
function copyShortcutUrl() {
  copyToClipboard(`${location.origin}${location.pathname}?wdata=`);
}

/**
 * Extract a webtoon URL from launch query params (Shortcuts / Share Target).
 * @param {URLSearchParams} params
 * @returns {string | null}
 */
function extractLaunchUrl(params) {
  const direct = params.get('url');
  if (direct?.trim()) return direct.trim();

  const text = params.get('text') || params.get('title') || '';
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  return match ? match[0] : null;
}

/**
 * Handle launch query params (?wurl=&wtitle= or legacy ?url=).
 */
function handleUrlParam() {
  const params = new URLSearchParams(location.search);

  const wdata = params.get('wdata');
  if (wdata?.trim()) {
    history.replaceState({}, '', location.pathname);
    saveFromUrlText(parseShortcutClipboardJson(wdata) ? wdata : decodeParam(wdata));
    return;
  }

  const wurl = params.get('wurl');

  if (wurl?.trim()) {
    history.replaceState({}, '', location.pathname);
    const decodedUrl = decodeParam(wurl);
    const decodedTitle = params.has('wtitle') ? decodeParam(params.get('wtitle')) : null;
    const result = importWebtoonUrlWithTitle(decodedUrl, decodedTitle);
    showImportResult(result);
    return;
  }

  const raw = extractLaunchUrl(params);
  if (!raw) return;

  history.replaceState({}, '', location.pathname);
  saveFromUrlText(decodeParam(raw));
}

/* ── Expose handlers for inline onclick attributes ── */

const publicApi = {
  handleClipboardImport,
  handlePasteSave,
  handleSaveSiteNumber,
  handleParseUrl,
  handleSave,
  resetForm,
  handleEdit,
  handleEditEpisode,
  handleQuickEditEpisode,
  handleDelete,
  handleOpenSaved,
  handleToggleFavorite,
  handleToggleCompleted,
  handleToggleArchived,
  handleBulkDomain,
  handleBackup,
  handleRestore,
  handleClearAll,
  toggleShortcut,
  toggleAdvanced,
  openLibrarySettings,
  openCoverDialog,
  closeCoverDialog,
  pasteCoverImage,
  saveCoverLink,
  removeCover,
  copyShortcutUrl,
  render,
  handleApplyUpdate: applyUpdate,
};

Object.assign(window, publicApi);

/* ── Initialization ── */

function init() {
  data = loadBookmarks();
  const migration = migrateDomain215(data);
  data = migration.bookmarks;
  currentSiteNumber = initSettings(data);
  syncSiteNumberInput(currentSiteNumber);
  clearRenderCache();
  setupWebtoonImportUi();
  setupCoverDialog();
  handleUrlParam();
  render();
  initCloudSync({
    snapshot: () => ({bookmarks:data,site_url:currentSiteNumber||''}),
    apply: snapshot => {
      saveLocalBookmarks(snapshot.bookmarks);
      data=snapshot.bookmarks;
      if(snapshot.site_url){currentSiteNumber=snapshot.site_url;setCurrentSiteNumber(currentSiteNumber);syncSiteNumberInput(currentSiteNumber);}
      clearRenderCache();render();
    }
  });

  setShortcutUrlText(`${location.origin}${location.pathname}?wdata=[Shortcut JSON]`);

  const footer = document.querySelector('.app-footer');
  if (footer) footer.textContent = APP_VERSION_LABEL;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register(`service-worker.js?v=${APP_VERSION}`, { updateViaCache: 'none' })
      .catch(() => {});
  }

  checkForUpdate(APP_VERSION).then((remoteVersion) => {
    if (remoteVersion) showUpdateBanner();
  });
}

init();
