/**
 * True when running inside a native Capacitor WebView (bundled app) rather than
 * a browser tab. In that mode the UI origin is localhost and the API server must
 * be chosen explicitly; in the normal web/PWA case the server serves the app.
 *
 * @returns {boolean}
 */
export function isNativeApp() {
  return typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.();
}
