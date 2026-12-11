const INSTAGRAM_HOSTNAMES = new Set(['instagram.com', 'www.instagram.com']);
const YOUTUBE_HOSTNAMES = new Set([
  'm.youtube.com',
  'music.youtube.com',
  'www.youtube.com',
  'youtu.be',
  'youtube.com',
]);

export interface SharedLinkPayload {
  url: string;
  title: string;
}

const isSupportedProtocol = (url: URL): boolean =>
  (url.protocol === 'http:' || url.protocol === 'https:') &&
  !url.username &&
  !url.password;

const isInstagramPost = (url: URL): boolean => {
  if (!INSTAGRAM_HOSTNAMES.has(url.hostname.toLowerCase())) return false;
  const pathParts = url.pathname.split('/').filter(Boolean);
  return (pathParts[0] === 'p' || pathParts[0] === 'reel') && Boolean(pathParts[1]);
};

const isYoutubeWatch = (url: URL): boolean =>
  YOUTUBE_HOSTNAMES.has(url.hostname.toLowerCase()) &&
  url.pathname.replace(/\/+$/, '') === '/watch';

const isYoutubeShort = (url: URL): boolean => {
  if (!YOUTUBE_HOSTNAMES.has(url.hostname.toLowerCase())) return false;
  const pathParts = url.pathname.split('/').filter(Boolean);
  return pathParts[0] === 'shorts' && Boolean(pathParts[1]);
};

const isShortYoutubeUrl = (url: URL): boolean => {
  if (url.hostname.toLowerCase() !== 'youtu.be') return false;
  return Boolean(url.pathname.split('/').filter(Boolean)[0]);
};

export const normalizeSharedLinkUrl = (rawUrl: string): string | null => {
  const trimmedUrl = rawUrl.trim();
  if (!trimmedUrl) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedUrl);
  } catch {
    return null;
  }

  if (!isSupportedProtocol(parsedUrl)) return null;

  if (isInstagramPost(parsedUrl)) {
    parsedUrl.search = '';
    parsedUrl.hash = '';
    return parsedUrl.href;
  }

  if (isYoutubeWatch(parsedUrl)) {
    const videoId = parsedUrl.searchParams.get('v')?.trim();
    if (!videoId) return parsedUrl.href;
    parsedUrl.search = `?v=${encodeURIComponent(videoId)}`;
    parsedUrl.hash = '';
    return parsedUrl.href;
  }

  if (isYoutubeShort(parsedUrl) || isShortYoutubeUrl(parsedUrl)) {
    parsedUrl.search = '';
    parsedUrl.hash = '';
    return parsedUrl.href;
  }

  return parsedUrl.href;
};

const trimUrlPunctuation = (candidate: string): string =>
  candidate.replace(/[.,!?;:)\]}]+$/g, '');

export const extractUrlFromText = (text: string): string | null => {
  const candidates = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  for (const candidate of candidates) {
    const normalizedUrl = normalizeSharedLinkUrl(trimUrlPunctuation(candidate));
    if (normalizedUrl) return normalizedUrl;
  }
  return null;
};

export const readSharedLinkPayload = (search: string): SharedLinkPayload | null => {
  const parameters = new URLSearchParams(search);
  const sharedUrl = parameters.get('shared_url') ?? '';
  const sharedText = parameters.get('shared_text') ?? '';
  const normalizedUrl =
    normalizeSharedLinkUrl(sharedUrl) ?? extractUrlFromText(sharedText);

  if (!normalizedUrl) return null;

  return {
    url: normalizedUrl,
    title: (parameters.get('shared_title') ?? '').trim(),
  };
};

export const getExternalLinkHref = (rawUrl: string): string => {
  if (!/Android/i.test(navigator.userAgent)) return rawUrl;

  try {
    const url = new URL(rawUrl);

    if (
      !isSupportedProtocol(url) ||
      !INSTAGRAM_HOSTNAMES.has(url.hostname)
    ) {
      return rawUrl;
    }

    return (
      `intent://${url.host}${url.pathname}${url.search}` +
      `#Intent;scheme=${url.protocol.slice(0, -1)};` +
      `package=com.android.chrome;` +
      `S.browser_fallback_url=${encodeURIComponent(url.href)};end`
    );
  } catch {
    return rawUrl;
  }
};