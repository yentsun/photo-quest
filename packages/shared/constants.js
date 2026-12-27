/**
 * @file Application-wide constants shared across every package in the monorepo.
 *
 * The canonical values live in blood/shared.blood and are generated into
 * generated/data.js. This module re-exports the string dictionary plus the
 * non-string configuration constants.
 */

// Re-export all dictionary strings for backwards compatibility
export * from './dictionary/index.js';

export { toasterTimeout, slideshowInterval, HASH_VERSION } from './generated/data.js';
