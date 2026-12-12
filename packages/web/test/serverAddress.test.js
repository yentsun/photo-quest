/**
 * @file Tests for parsing user-entered server addresses.
 */

import test from 'node:test';
import { parseServerAddress } from '../src/utils/serverAddress.js';

test('parseServerAddress', async (t) => {
  await t.test('adds http and the default port to a bare address', (t) => {
    t.assert.strictEqual(parseServerAddress('192.168.1.50', 7837), 'http://192.168.1.50:7837/');
    t.assert.strictEqual(parseServerAddress('  localhost  ', 7837), 'http://localhost:7837/');
  });

  await t.test('keeps an explicit port and scheme', (t) => {
    t.assert.strictEqual(parseServerAddress('192.168.1.50:9000', 7837), 'http://192.168.1.50:9000/');
    t.assert.strictEqual(parseServerAddress('https://home.example:8443', 7837), 'https://home.example:8443/');
  });

  await t.test('never adds the plain port to HTTPS or overrides a named port', (t) => {
    t.assert.strictEqual(parseServerAddress('https://home.example', 7837), 'https://home.example/');
    t.assert.strictEqual(parseServerAddress('https://home.example:443', 7837), 'https://home.example/');
    t.assert.strictEqual(parseServerAddress('http://192.168.1.50:80', 7837), 'http://192.168.1.50/');
  });

  await t.test('handles IPv6 hosts', (t) => {
    t.assert.strictEqual(parseServerAddress('[::1]', 7837), 'http://[::1]:7837/');
    t.assert.strictEqual(parseServerAddress('[::1]:9000', 7837), 'http://[::1]:9000/');
  });

  await t.test('drops path, query and hash', (t) => {
    t.assert.strictEqual(
      parseServerAddress('http://192.168.1.50:7837/media/12?x=1#top', 7837),
      'http://192.168.1.50:7837/',
    );
  });

  await t.test('leaves the port out when no default is supplied', (t) => {
    t.assert.strictEqual(parseServerAddress('192.168.1.50'), 'http://192.168.1.50/');
  });

  await t.test('rejects empty, malformed and non-http input', (t) => {
    t.assert.strictEqual(parseServerAddress('', 7837), null);
    t.assert.strictEqual(parseServerAddress('   ', 7837), null);
    t.assert.strictEqual(parseServerAddress('http://', 7837), null);
    t.assert.strictEqual(parseServerAddress('ftp://192.168.1.50', 7837), null);
    t.assert.strictEqual(parseServerAddress(null, 7837), null);
  });
});
