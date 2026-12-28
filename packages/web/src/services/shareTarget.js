/**
 * @file Bridge to the native Android share target plugin.
 *
 * The native shell receives ACTION_SEND / ACTION_SEND_MULTIPLE intents, queues
 * shared media and links, and exposes them through the `ShareTarget` plugin.
 * Uploads run natively so large videos stream straight to the server without
 * passing base64 through the WebView bridge.
 */

import { registerPlugin } from '@capacitor/core';
import { isNativeApp } from '../utils/platform.js';
import { resolveApiUrl } from '../config/apiBase.js';

const ShareTarget = registerPlugin('ShareTarget');

/** True when the native share target plugin is available in this shell. */
export function isShareTargetAvailable() {
  return isNativeApp() && window.Capacitor?.isPluginAvailable?.('ShareTarget') === true;
}

/** Return the queued share items that have not been processed yet. */
export async function getPendingShares() {
  if (!isShareTargetAvailable()) return [];
  const result = await ShareTarget.getPending();
  return Array.isArray(result?.items) ? result.items : [];
}

/** Upload one queued share item to the configured Photo Quest server. */
export async function uploadSharedItem(item) {
  const uploadUrl = resolveApiUrl('/media/upload');
  return ShareTarget.upload({ id: item.id, uploadUrl });
}

/** Remove a processed item from the native queue. */
export async function removeSharedItem(id) {
  return ShareTarget.remove({ id });
}

/** Listen for new shares arriving while the app is already open. */
export function onShareReceived(listener) {
  if (!isShareTargetAvailable()) return Promise.resolve({ remove: async () => {} });
  return ShareTarget.addListener('shareReceived', listener);
}
