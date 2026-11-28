// Turns whatever the user pasted into a downloaded media file.
//
// How each kind of link is handled:
//   TikTok         -> tikwm.com's public API gives us the watermark-free MP4 (both tikwm and
//                     TikTok's CDN send CORS headers, so the browser can download it directly).
//   Other sites    -> a cobalt-compatible API, if one is configured in Settings.
//   Direct files   -> downloaded as-is; if the site blocks cross-site reads, through the optional proxy.
import config from './config.js';
import { readBody } from './util.js';

const SETTINGS_KEY = 'soundsticker.settings';

/** An error whose message is written for the person using the app. */
export class SourceError extends Error {}

export function getSettings() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  } catch {
    saved = {};
  }
  const merged = { ...config };
  for (const [key, value] of Object.entries(saved)) {
    if (typeof value === 'string' && value.trim()) merged[key] = value.trim();
  }
  return merged;
}

export function saveSettings(values) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(values));
}

export const isTikTok = (url) => /(^|\.)tiktok\.com$/i.test(url.hostname);

/**
 * Pull the first link out of the pasted text. TikTok's share button copies extra words around the
 * link, and people sometimes paste without "https://".
 */
export function parseLink(raw) {
  const text = String(raw || '').trim();
  let candidate = text.match(/https?:\/\/[^\s<>"'“”]+/i)?.[0];
  if (!candidate) {
    const bare = text.match(/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'“”]*/i)?.[0];
    if (bare) candidate = `https://${bare}`;
  }
  if (!candidate) {
    throw new SourceError("That doesn't look like a link. In TikTok tap Share → Copy link, then paste it here.");
  }
  candidate = candidate.replace(/[.,;:!?)\]]+$/, '');
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new SourceError('That link looks broken. Try copying it again.');
  }
  // TikTok links carry tracking parameters (web_id, sender_device...). The video ID is in the
  // path, so drop the rest before the link is sent anywhere.
  if (isTikTok(url)) {
    url.search = '';
    url.hash = '';
  }
  return url;
}

/**
 * Work out where the actual media file lives.
 * Returns { title, candidates: [url, ...], note } where candidates are tried in order.
 */
export async function resolveLink(url, settings = getSettings()) {
  if (isTikTok(url)) return resolveTikTok(url);
  if (settings.cobaltUrl) {
    try {
      return await resolveCobalt(url, settings);
    } catch (err) {
      // A direct file link can still work without the resolver.
      if (!looksLikeMediaFile(url)) throw err;
    }
  }
  return { title: fileNameFromUrl(url).replace(MEDIA_EXT, ''), candidates: [url.href], note: '' };
}

const MEDIA_EXT = /\.(mp4|m4v|mov|webm|mkv|mp3|m4a|aac|ogg|oga|opus|wav|flac|gif)$/i;

async function resolveTikTok(url) {
  let res;
  try {
    res = await fetch(`https://www.tikwm.com/api/?hd=1&url=${encodeURIComponent(url.href)}`, {
      referrerPolicy: 'no-referrer',
      credentials: 'omit',
    });
  } catch {
    throw new SourceError("Couldn't reach the TikTok lookup service. Check your connection and try again.");
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.code !== 0 || !json.data) {
    // The service's own wording ("Url parsing is failed!") isn't meant for people, so it goes
    // to the console and the user gets what to do next.
    const reason = String(json?.msg || `HTTP ${res.status}`);
    console.warn('TikTok lookup failed:', reason);
    if (res.status === 429 || /limit/i.test(reason)) {
      throw new SourceError('The TikTok lookup is busy right now. Wait a few seconds and try again.');
    }
    if (/pars|url/i.test(reason)) {
      throw new SourceError(
        "Couldn't find that TikTok. Check the link and that the video is public. Or save it from TikTok and upload it.",
      );
    }
    throw new SourceError(
      "The TikTok lookup didn't work. Wait a few seconds and try again. Or save the video from TikTok and upload it.",
    );
  }
  const d = json.data;
  const abs = (u) => (u ? new URL(u, 'https://www.tikwm.com').href : null);
  const slideshow = Array.isArray(d.images) && d.images.length > 0;
  return {
    title: (d.title || 'TikTok video').trim(),
    candidates: slideshow
      ? [abs(d.music)].filter(Boolean)
      : [abs(d.hdplay), abs(d.play), abs(d.wmplay)].filter(Boolean),
    note: slideshow ? 'This TikTok is a photo slideshow, so only its sound is available.' : '',
  };
}

async function resolveCobalt(url, settings) {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (settings.cobaltApiKey) headers.Authorization = `Api-Key ${settings.cobaltApiKey}`;
  let res;
  try {
    res = await fetch(`${settings.cobaltUrl.replace(/\/+$/, '')}/`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: url.href, downloadMode: 'auto', videoQuality: '720' }),
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new SourceError("Couldn't reach the resolver set in Settings.");
  }
  const j = await res.json().catch(() => null);
  if (!j) throw new SourceError(`The resolver gave an unexpected answer (HTTP ${res.status}).`);
  if (j.status === 'tunnel' || j.status === 'redirect') {
    return { title: (j.filename || fileNameFromUrl(url)).replace(/\.[^.]+$/, ''), candidates: [j.url], note: '' };
  }
  if (j.status === 'picker') {
    const video = j.picker?.find((p) => p.type === 'video');
    const candidates = [video?.url, j.audio].filter(Boolean);
    if (candidates.length) {
      return { title: fileNameFromUrl(url), candidates, note: video ? '' : 'Only the sound of this post is available.' };
    }
  }
  throw new SourceError(`The resolver couldn't handle that link (${j.error?.code || j.status || 'unknown error'}).`);
}

/**
 * Download the first candidate that works. Each one is tried directly first, then through the
 * proxy if one is configured.
 */
export async function downloadMedia(candidates, { onProgress, settings = getSettings() } = {}) {
  let lastError = null;
  for (const candidate of candidates) {
    const attempts = [candidate];
    if (settings.proxyUrl) {
      attempts.push(`${settings.proxyUrl.replace(/\/+$/, '')}/?url=${encodeURIComponent(candidate)}`);
    }
    for (const attempt of attempts) {
      try {
        return await fetchFile(attempt, candidate, onProgress);
      } catch (err) {
        lastError = err;
        if (err instanceof NotAMediaFile) break; // the proxy would fetch the same web page
      }
    }
  }
  if (lastError instanceof SourceError) throw lastError;
  // fetch() throws the same TypeError for "offline" and for "this site blocks other websites",
  // so the message covers both.
  throw new SourceError(
    settings.proxyUrl
      ? "Couldn't download that file, even through the proxy. Check the link, or save the file to your phone and upload it."
      : "That site doesn't let other websites download its files. Save the video to your phone and use “Upload” instead.",
  );
}

class NotAMediaFile extends SourceError {}

async function fetchFile(fetchUrl, originalUrl, onProgress) {
  const res = await fetch(fetchUrl, { referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!res.ok) throw new SourceError(`The file server refused the download (HTTP ${res.status}).`);
  const type = (res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type.startsWith('text/') || type === 'application/json') {
    throw new NotAMediaFile(
      'That link opens a web page, not a video or audio file. TikTok links work directly; for other sites, save the video to your phone and upload it (or add a resolver in Settings).',
    );
  }
  const total = Number(res.headers.get('Content-Length')) || 0;
  const buffer = await readBody(res, (got) => onProgress?.(got, total));
  return new File([buffer], fileNameFromUrl(new URL(originalUrl)), { type });
}

function looksLikeMediaFile(url) {
  return MEDIA_EXT.test(url.pathname);
}

/** A readable name for a link: the file name if it has one ("song.mp3"), otherwise the site. */
function fileNameFromUrl(url) {
  const last = url.pathname.split('/').filter(Boolean).pop() || '';
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    /* keep it encoded */
  }
  // CDN paths like /oEpK3SfkQIzw.../ aren't names; fall back to the site.
  return /\.[a-z0-9]{2,5}$/i.test(name) ? name : `File from ${url.hostname.replace(/^www\./, '')}`;
}
