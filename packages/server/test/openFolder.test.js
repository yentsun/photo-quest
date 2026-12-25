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

  await t.test('compiles the Vista-style folder picker and passes the start path to SetFolder', (t) => {
    const script = buildPsScript('Select a media folder', 'C:\\Users\\work');
    t.assert.ok(script.includes('PhotoQuestFolderPicker'));
    t.assert.ok(script.includes('FOS_PICKFOLDERS'));
    t.assert.ok(script.includes('SetFolder'));
    t.assert.ok(script.includes("Pick('Select a media folder', 'C:\\Users\\work')"));
  });

  await t.test('escapes single quotes in the title and start path', (t) => {
    const script = buildPsScript("Select O'Brien's folder", "C:\\Users\\O'Brien");
    t.assert.ok(script.includes("Pick('Select O''Brien''s folder', 'C:\\Users\\O''Brien')"));
  });

  await t.test('passes an empty start path through unchanged', (t) => {
    const script = buildPsScript('Select a media folder', '');
    t.assert.ok(script.includes("Pick('Select a media folder', '')"));
  });
});
