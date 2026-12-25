/**
 * @file Tests for the /open-folder dialog script.
 */

import test from 'node:test';
import os from 'node:os';
import { buildPsScript, homeDirectory } from '../endpoints/36_post_open_folder.js';

test('open-folder dialog starts in the user home directory', async (t) => {
  await t.test('uses the signed-in user home directory, not the filesystem root', (t) => {
    const home = homeDirectory();
    t.assert.equal(home, os.homedir());
    t.assert.ok(home.length > 0);
  });

  await t.test('sets FolderBrowserDialog.SelectedPath to the supplied start path', (t) => {
    const script = buildPsScript('C:\\Users\\work');
    t.assert.ok(script.includes("$start = 'C:\\Users\\work'"));
    t.assert.ok(script.includes('$d.SelectedPath = $start'));
  });

  await t.test('escapes single quotes in the start path', (t) => {
    const script = buildPsScript("C:\\Users\\O'Brien");
    t.assert.ok(script.includes("$start = 'C:\\Users\\O''Brien'"));
  });

  await t.test('leaves the default root when no start path is supplied', (t) => {
    const script = buildPsScript('');
    t.assert.ok(script.includes("$start = ''"));
  });
});
