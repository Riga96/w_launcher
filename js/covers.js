// Public metadata only; no reading URLs, IDs or history sent to the provider.
import { normalizeCoverUrl } from './parser.js?v=2.2.0';
const endpoint = 'https://korea-webtoon-api-cc7dda2f0d77.herokuapp.com/webtoons';
export const titleKey = title => String(title || '').normalize('NFKC').replace(/\s+/g,'').toLowerCase();
export function selectCover(rows,title) {
  const matches = rows.filter(row => titleKey(row.title) === titleKey(title));
  const works = new Map();
  for (const row of matches) {
    const images = Array.isArray(row.thumbnail) ? row.thumbnail : [row.thumbnail];
    const cover = images.map(normalizeCoverUrl).find(Boolean);
    if (cover) works.set(String(row.provider)+':'+String(row.id),cover);
  }
  const urls = [...new Set(works.values())];
  return urls.length === 1 ? urls[0] : '';
}
export async function lookupCover(title) {
  if (!titleKey(title) || /^webtoons-\d+$/i.test(title)) return '';
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(endpoint+'?perPage=100&keyword='+encodeURIComponent(title), {signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if (!response.ok) throw new Error('Metadata unavailable');
    const body = await response.json();
    if (!Array.isArray(body.webtoons)) throw new Error('Invalid metadata');
    if (body.isLastPage === false) return '';
    return selectCover(body.webtoons,title);
  } finally { clearTimeout(timeout); }
}
