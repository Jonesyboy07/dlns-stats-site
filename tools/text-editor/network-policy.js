const CDN_ORIGIN = 'https://cdn.dlns-stats.co.uk';
const CDN_TYPES = new Set(['image', 'stylesheet', 'font', 'media']);

export function isPreviewUrl(value, origin) {
  try {
    const url = new URL(value);
    return Boolean(origin) && url.origin === origin && url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isCdnAsset(details) {
  try {
    const url = new URL(details.url);
    return url.origin === CDN_ORIGIN && details.method === 'GET' &&
      CDN_TYPES.has(details.resourceType) &&
      ['/public/', '/static/', '/__site_assets/'].some((prefix) => url.pathname.startsWith(prefix));
  } catch {
    return false;
  }
}

export function removePrivateHeaders(headers) {
  for (const name of Object.keys(headers)) {
    if (['authorization', 'cookie', 'origin', 'referer', 'x-dlns-preview-token'].includes(name.toLowerCase())) {
      delete headers[name];
    }
  }
  return headers;
}
