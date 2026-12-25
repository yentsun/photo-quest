/**
 * @file POST /open-folder -- Open a native OS folder picker dialog on the server
 * and return the selected path (native file picker, no text input).
 *
 * Uses PowerShell's FolderBrowserDialog (Windows). The dialog opens on the server
 * machine, which is the same machine the user is working on in the local-app use case.
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import { json } from '../src/http.js';

/* Start the picker in the signed-in user's home directory instead of the
 * filesystem root, so the user does not have to navigate down from C:\. */
function homeDirectory() {
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

/* Exposed so the home-directory default can be verified in tests. */
export { homeDirectory };

export function buildPsScript(startPath) {
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.ShowInTaskbar = $false',
    '$owner.Opacity = 0',
    '$owner.StartPosition = "CenterScreen"',
    '$owner.Size = New-Object System.Drawing.Size(1,1)',
    '$owner.Show()',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$d.Description = 'Select a media folder'",
    '$d.ShowNewFolderButton = $false',
    /* FolderBrowserDialog.SelectedPath only sets the initial selection when the
       path exists and is a directory; fall back to the default root otherwise. */
    `$start = '${startPath.replace(/'/g, "''")}'`,
    'if ($start -and (Test-Path -LiteralPath $start -PathType Container)) { $d.SelectedPath = $start }',
    '$d.ShowDialog($owner) | Out-Null',
    '$owner.Dispose()',
    'if ($d.SelectedPath) { $d.SelectedPath } else { "" }',
  ].join('; ');
}

export default async (kojo, logger) => {
  kojo.ops.addHttpRoute({
    method: 'POST',
    pathname: '/open-folder',
  }, (req, res) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', buildPsScript(homeDirectory())], { windowsHide: true });

    const chunks = [];
    ps.stdout.on('data', (chunk) => chunks.push(chunk));
    ps.on('close', () => {
      const selectedPath = Buffer.concat(chunks).toString('utf8').trim();
      json(res, 200, selectedPath ? { path: selectedPath } : { cancelled: true });
    });
    ps.on('error', (err) => {
      logger.error('open-folder dialog failed', err.message);
      json(res, 500, { error: 'Could not open folder dialog' });
    });
  });
};
