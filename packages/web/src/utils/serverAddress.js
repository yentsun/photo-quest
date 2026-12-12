/**
 * @file Parses a server address typed by the user into a base origin.
 *
 * The connect screen accepts both full URLs and the bare address printed under
 * the desktop QR code (`192.168.1.50`), so the scheme and the default server
 * port are filled in when the user leaves them out. Paths are dropped: the app
 * only needs the origin, and every API path is resolved against it.
 */

/**
 * Parse `input` into `protocol://host[:port]/`.
 *
 * @param {string} input - Full URL or bare host/IP, optionally with a port.
 * @param {number} [defaultPort] - Port applied when the input names none.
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
  if (!url.port && defaultPort) url.port = String(defaultPort);
  return url.origin + '/';
}
