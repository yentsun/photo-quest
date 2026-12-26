/**
 * @file POST /open-folder -- Open a native OS folder picker dialog on the server
 * and return the selected path (native file picker, no text input).
 *
 * Uses the Windows Vista+ IFileOpenDialog with FOS_PICKFOLDERS (the Explorer
 * folder picker) rather than the legacy FolderBrowserDialog, because only the
 * former honors SetFolder() as the initial directory. The dialog opens on the
 * server machine, which is the same machine the user is working on in the
 * local-app use case.
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import { json } from '../src/http.js';

/* Start the picker in the signed-in user's home directory instead of the
 * filesystem root, so the user does not have to navigate down from C:\. */
export function homeDirectory() {
  try {
    return os.homedir();
  } catch {
    return '';
  }
}

const PICKER_CS = `
using System;
using System.Runtime.InteropServices;

public static class PhotoQuestFolderPicker {
    [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialog { }

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int alignment);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, out IntPtr ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItem ppv);

    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private static readonly Guid IID_IShellItem = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");

    /* Returns the chosen folder path, or "" on cancel/error. */
    public static string Pick(string title, string startPath) {
        try {
            var dialog = (IFileDialog)new FileOpenDialog();
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
            if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);
            if (!string.IsNullOrEmpty(startPath)) {
                IShellItem folder;
                Guid iid = IID_IShellItem;
                if (SHCreateItemFromParsingName(startPath, IntPtr.Zero, ref iid, out folder) == 0) {
                    dialog.SetFolder(folder);
                    dialog.SetDefaultFolder(folder);
                }
            }
            int hr = dialog.Show(IntPtr.Zero);
            if (hr != 0) return "";
            IShellItem result;
            dialog.GetResult(out result);
            if (result == null) return "";
            IntPtr namePtr;
            result.GetDisplayName(SIGDN_FILESYSPATH, out namePtr);
            string path = Marshal.PtrToStringUni(namePtr) ?? "";
            Marshal.FreeCoTaskMem(namePtr);
            return path;
        } catch {
            return "";
        }
    }
}
`;

/**
 * Build the PowerShell script that compiles the picker type and runs it.
 * The chosen path is written as the last output line, or empty when the
 * dialog was cancelled.
 */
export function buildPsScript(title, startPath) {
  const cs = PICKER_CS.replace(/`/g, '``').replace(/\$/g, '`$');
  const escapePs = (s) => String(s ?? '').replace(/'/g, "''");
  return [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    `$code = @'\n${cs}\n'@`,
    'Add-Type -TypeDefinition $code',
    `$path = [PhotoQuestFolderPicker]::Pick('${escapePs(title)}', '${escapePs(startPath)}')`,
    'if ($path) { $path } else { "" }',
  ].join('; ');
}

export default async (kojo, logger) => {
  kojo.ops.addHttpRoute({
    method: 'POST',
    pathname: '/open-folder',
  }, (req, res) => {
    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', buildPsScript('Select a media folder', homeDirectory())],
      { windowsHide: true },
    );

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
