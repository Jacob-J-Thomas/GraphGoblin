import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export interface ProbeCleanupRequest {
  /** Physical route, root first; Windows volume serials and file indices are decimal strings. */
  ancestors: { path: string; dev: string; ino: string }[];
  directory: { path: string; dev: string; ino: string };
  record: { path: string; dev: string; ino: string; text: string };
}

export type ProbeCleanupOutcome = 'removed' | 'held' | 'changed' | 'failed' | 'unavailable';

/** One bounded helper per recovery pass, never a process census or a PID kill. */
export const PROBE_CLEANUP_TIMEOUT_MS = 5_000;
const execute = promisify(execFile);

/*
 * Windows sharing checks are symmetric. An exclusive read/delete directory handle refuses an
 * existing cwd/directory user and prevents a new one until the same object is deleted. Keep
 * physical ancestor handles with traversal access and without delete sharing, so they participate
 * in share-delete checks. Compare volume and index, reject every reparse attribute, and delete
 * through the checked handle. This does not infer release from parent death or output EOF.
 * PowerShell is the existing Windows host facility; no compiler/runtime is installed.
 */
const SCRIPT = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$source=@'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class GoblinProbeCleanup {
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public uint attributes, c1, c2, a1, a2, w1, w2, volume, highSize, lowSize, links, highIndex, lowIndex;
  }
  [StructLayout(LayoutKind.Sequential)] struct Disposition {
    [MarshalAs(UnmanagedType.U1)] public bool delete;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetFileInformationByHandle(SafeFileHandle handle, int kind, ref Disposition info, uint size);
  static string LongPath(string path) {
    return path.StartsWith(@"\\") ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
  }
  static SafeFileHandle Open(string path, uint access, uint share) {
    return CreateFile(LongPath(path), access, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
  }
  static bool Matches(SafeFileHandle handle, string volume, string index, bool directory) {
    Info info;
    return GetFileInformationByHandle(handle, out info)
      && (info.attributes & 0x400) == 0
      && ((info.attributes & 0x10) != 0) == directory
      && (directory || info.links == 1)
      && info.volume.ToString(System.Globalization.CultureInfo.InvariantCulture) == volume
      && ((((ulong)info.highIndex << 32) | info.lowIndex).ToString(System.Globalization.CultureInfo.InvariantCulture) == index);
  }
  static bool Delete(SafeFileHandle handle) {
    var disposition = new Disposition { delete = true };
    return SetFileInformationByHandle(handle, 4, ref disposition, 1);
  }
  public static string Remove(string[] parents, string[] volumes, string[] indices, string directory, string directoryVolume, string directoryIndex,
      string record, string recordVolume, string recordIndex, string expected) {
    var held = new List<SafeFileHandle>();
    try {
      for (int i=0; i<parents.Length; i++) {
        // FILE_TRAVERSE | FILE_READ_ATTRIBUTES, SHARE_READ | SHARE_WRITE: attributes alone
        // do not participate in the MS-FSA share-delete checks.
        var parent=Open(parents[i], 0xa0, 3); held.Add(parent);
        if (parent.IsInvalid || !Matches(parent, volumes[i], indices[i], true)) return "changed";
      }
      using (var marker=Open(record, 0x80010000, 0)) {
        if (marker.IsInvalid) {
          int error=Marshal.GetLastWin32Error();
          if(error!=2 && error!=3)return error==32 ? "held" : "failed";
          using(var missing=Open(directory,0x80,3)) {
            if(missing.IsInvalid) { int absent=Marshal.GetLastWin32Error(); if(absent==2 || absent==3)return "removed"; }
            return "changed";
          }
        }
        if (!Matches(marker, recordVolume, recordIndex, false)) return "changed";
        using (var stream=new FileStream(marker, FileAccess.Read, 4096, false)) {
          if (stream.Length>4096) return "changed";
          var bytes=new byte[(int)stream.Length]; int count=0;
          while (count<bytes.Length) { int read=stream.Read(bytes,count,bytes.Length-count); if(read==0)return "changed"; count+=read; }
          if(new UTF8Encoding(false,true).GetString(bytes)!=expected)return "changed";
          using (var leaf=Open(directory, 0x80010000, 0)) {
            if(leaf.IsInvalid) {
              int error=Marshal.GetLastWin32Error();
              if(error!=2 && error!=3)return error==32 ? "held" : "failed";
            } else {
              if(!Matches(leaf,directoryVolume,directoryIndex,true))return "changed";
              if(!Delete(leaf))return Marshal.GetLastWin32Error()==145 ? "changed" : "failed";
            }
          }
          // Empty-directory deletion succeeded (or it was already missing). Keep proof on failure.
          return Delete(marker) ? "removed" : "failed";
        }
      }
    } catch { return "unavailable"; }
    finally { foreach(var handle in held)handle.Dispose(); }
  }
}
'@
try {
  $request=([Console]::In.ReadToEnd() | ConvertFrom-Json)
  # Read-only packaged resource; no new runtime scratch resource or shortened TEMP path.
  $parameters=New-Object System.CodeDom.Compiler.CompilerParameters
  $parameters.GenerateInMemory=$true
  $parameters.Win32Resource=[string]$request.resource
  [void]$parameters.ReferencedAssemblies.Add('System.dll')
  Add-Type -TypeDefinition $source -CompilerParameters $parameters -ErrorAction Stop | Out-Null
  $results=@(foreach($entry in $request.entries) {
    $paths=[string[]]@($entry.ancestors | ForEach-Object {$_.path})
    $indices=[string[]]@($entry.ancestors | ForEach-Object {$_.ino})
    $volumes=[string[]]@($entry.ancestors | ForEach-Object {$_.dev})
    [GoblinProbeCleanup]::Remove($paths,$volumes,$indices,$entry.directory.path,$entry.directory.dev,$entry.directory.ino,$entry.record.path,$entry.record.dev,$entry.record.ino,$entry.record.text)
  })
  [Console]::Out.Write((ConvertTo-Json -InputObject $results -Compress))
} catch { [Console]::Out.Write('[]') }
`;

export async function cleanupWindowsProbes(
  requests: ProbeCleanupRequest[],
): Promise<ProbeCleanupOutcome[]> {
  if (!requests.length) return [];
  const unavailable = (): ProbeCleanupOutcome[] => requests.map(() => 'unavailable');
  if (process.platform !== 'win32') return unavailable();
  try {
    const child = execute(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(SCRIPT, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, timeout: PROBE_CLEANUP_TIMEOUT_MS, maxBuffer: 16_384 },
    );
    child.child.stdin?.end(
      JSON.stringify({
        resource: fileURLToPath(new URL('./probe-empty.res', import.meta.url)),
        entries: requests,
      }),
    );
    const { stdout } = await child;
    const result: unknown = JSON.parse(stdout);
    const outcomes = new Set(['removed', 'held', 'changed', 'failed', 'unavailable']);
    return Array.isArray(result) &&
      result.length === requests.length &&
      result.every((item: unknown) => typeof item === 'string' && outcomes.has(item))
      ? (result as ProbeCleanupOutcome[])
      : unavailable();
  } catch {
    return unavailable();
  }
}
