/**
 * @file Parses a server address typed by the user into a base origin.
 *
 * The connect screen accepts both full URLs and the bare address printed under
 * the desktop QR code (`192.168.1.50`), so the scheme and the default server
 * port are filled in when the user leaves them out. Paths are dropped: the app
 * only needs the origin, and every API path is resolved against it.
 */

/**
 * True when the URL's authority already names a port. `URL.port` cannot be used
 * for this: it reports an empty port for the scheme defaults (80/443), so an
 * explicit `:443` would otherwise look like "no port" and get the default.
 *
 * @param {string} value - Absolute URL input.
 * @returns {boolean}
 */
function hasExplicitPort(value) {
  const authority = value.slice(value.indexOf('://') + 3).split(/[/?#]/, 1)[0];
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  if (host.startsWith('[')) return /^\[[^\]]*\]:\d+$/.test(host);
  return /:\d+$/.test(host);
}

/**
 * Parse `input` into `protocol://host[:port]/`.
 *
 * @param {string} input - Full URL or bare host/IP, optionally with a port.
 * @param {number} [defaultPort] - Port applied to a plain-HTTP input without one.
 * @returns {string|null} Normalized base origin, or null when unparseable.
 */
export function parseServerAddress(input, defaultPort) {
  if (typeof input !== 'string') return null;
  let value = input.trim();
  if (!value) return null;
  /* A bare host/IP is the common case (it is what the QR code and the address
     bar show), so assume plain HTTP when no scheme was given. */
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  /* Only the plain-HTTP server gets the app's port filled in, and only when the
     input names no port: an HTTPS reverse proxy keeps its own default port. */
  if (url.protocol === 'http:' && defaultPort && !hasExplicitPort(value)) {
    url.port = String(defaultPort);
  }
  return url.origin + '/';
}
