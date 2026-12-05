import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import type { CliCommand, CliResult } from './cli-types.js';
import type { ProbeCleanupRequest } from './windows-probe-cleanup.js';

/** The command deadline includes helper setup. The first failure remains authoritative. */
export const PROBE_LATE_RELEASE_MS = 5_000;
const CLEANUP_MS = 2_000;

const SCRIPT = String.raw`
param($request)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$source=@'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;
public static class GoblinProbeJob {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public int cb; public string reserved, desktop, title; public int x,y,xsize,ysize,xcount,ycount,fill,flags;
    public short show,reservedBytes; public IntPtr reservedPointer,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] struct StartupEx { public Startup startup; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public int pid,tid; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
    public long processTime,jobTime; public uint flags; public UIntPtr minimum,maximum; public uint active;
    public UIntPtr affinity; public uint priority,scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a,b,c,d,e,f; }
  [StructLayout(LayoutKind.Sequential)] struct Limits { public BasicLimits basic; public IoCounters io; public UIntPtr a,b,c,d; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long a,b,c,d; public uint faults,total,active,terminated; }
  [StructLayout(LayoutKind.Sequential)] struct FileInfo { public uint attributes,c1,c2,a1,a2,w1,w2,volume,highSize,lowSize,links,highIndex,lowIndex; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateJobObject(IntPtr security,string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(SafeFileHandle job,int kind,ref Limits limits,uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(SafeFileHandle job,int kind,out Accounting accounting,uint size,IntPtr returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(SafeFileHandle job,uint code);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,bool inherit,uint flags,IntPtr environment,string directory,ref StartupEx startup,out ProcessInfo info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle handle,out FileInfo info);
  static readonly JavaScriptSerializer json=new JavaScriptSerializer();
  static void Send(object message) { Console.Out.WriteLine(json.Serialize(message)); Console.Out.Flush(); }
  static bool Empty(SafeFileHandle job) {
    Accounting accounting;
    return QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero) && accounting.active==0;
  }
  static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
  static string Quote(string value) {
    var text=new StringBuilder("\""); int slashes=0;
    foreach(char c in value) {
      if(c=='\\') { slashes++; continue; }
      if(c=='\"') { text.Append('\\',slashes*2+1); text.Append(c); }
      else { text.Append('\\',slashes); text.Append(c); }
      slashes=0;
    }
    text.Append('\\',slashes*2); return text.Append('"').ToString();
  }
  sealed class Capture {
    readonly object gate=new object(); readonly StringBuilder output=new StringBuilder(), stdout=new StringBuilder();
    public volatile bool overflow; bool frozen;
    public void Freeze() { lock(gate)frozen=true; }
    public Task Drain(Stream stream,bool isStdout) {
      return Task.Run(delegate {
        using(var reader=new StreamReader(stream,Encoding.UTF8,true,4096)) {
          var chars=new char[4096]; int retained=0,count;
          while((count=reader.Read(chars,0,chars.Length))>0)lock(gate) {
            if(frozen)continue;
            if(retained+count>65536)overflow=true;
            else { retained+=count; output.Append(chars,0,count); if(isStdout)stdout.Append(chars,0,count); }
          }
        }
      });
    }
    public string Output { get { lock(gate)return output.ToString(); } }
    public string Stdout { get { lock(gate)return stdout.ToString(); } }
  }
  static SafeFileHandle Guard(string path,string volume,string index) {
    string full=path.StartsWith(@"\\") ? @"\\?\UNC\"+path.Substring(2) : @"\\?\"+path;
    // FILE_TRAVERSE | FILE_READ_ATTRIBUTES participates in share-delete checks; attributes alone do not.
    var handle=CreateFile(full,0xa0,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero); FileInfo info;
    if(handle.IsInvalid || !GetFileInformationByHandle(handle,out info) || (info.attributes&0x400)!=0 || (info.attributes&0x10)==0
       || info.volume.ToString(System.Globalization.CultureInfo.InvariantCulture)!=volume
       || (((ulong)info.highIndex<<32)|info.lowIndex).ToString(System.Globalization.CultureInfo.InvariantCulture)!=index) {
      handle.Dispose(); throw new InvalidOperationException();
    }
    return handle;
  }
  public static void Run(string executable,string[] args,string directory,long deadline,int timeout,string[] route,string[] volumes,string[] indices) {
    SafeFileHandle job=null; AnonymousPipeServerStream output=null,error=null;
    IntPtr list=IntPtr.Zero,jobs=IntPtr.Zero,handles=IntPtr.Zero;
    bool initialized=false,created=false,sent=false; ProcessInfo child=new ProcessInfo();
    string failure=null; var capture=new Capture(); Task outRead=null,errRead=null;
    var guards=new List<SafeFileHandle>();
    var clock=Stopwatch.StartNew(); long allowance=Math.Min(timeout,Math.Max(0,deadline-Now()));
    try {
      if(clock.ElapsedMilliseconds>=allowance) { Send(new {kind="result",code=(int?)null,output="",stdout="",spawnError="timed out after "+timeout+" ms",started=false,released=true}); sent=true; return; }
      for(int i=0;i<route.Length;i++)guards.Add(Guard(route[i],volumes[i],indices[i]));
      job=CreateJobObject(IntPtr.Zero,null);
      var limits=new Limits {basic=new BasicLimits {flags=0x2000}}; // no breakaway, KILL_ON_JOB_CLOSE
      if(job.IsInvalid || !SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(Limits))))throw new InvalidOperationException();
      output=new AnonymousPipeServerStream(PipeDirection.In,HandleInheritability.Inheritable);
      error=new AnonymousPipeServerStream(PipeDirection.In,HandleInheritability.Inheritable);
      using(var input=CreateFile("NUL",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero)) {
        if(input.IsInvalid)throw new InvalidOperationException();
        IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
        if(size==IntPtr.Zero)throw new InvalidOperationException();
        list=Marshal.AllocHGlobal(size);
        if(!InitializeProcThreadAttributeList(list,2,0,ref size))throw new InvalidOperationException(); initialized=true;
        jobs=Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobs,job.DangerousGetHandle());
        if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x2000D),jobs,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero))throw new InvalidOperationException();
        var inherited=new[] {input.DangerousGetHandle(),output.ClientSafePipeHandle.DangerousGetHandle(),error.ClientSafePipeHandle.DangerousGetHandle()};
        handles=Marshal.AllocHGlobal(IntPtr.Size*3);
        for(int i=0;i<3;i++) {
          if(!SetHandleInformation(inherited[i],1,1))throw new InvalidOperationException();
          Marshal.WriteIntPtr(handles,i*IntPtr.Size,inherited[i]);
        }
        if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero))throw new InvalidOperationException();
        var start=new StartupEx {attributes=list,startup=new Startup {cb=Marshal.SizeOf(typeof(StartupEx)),flags=0x100,input=inherited[0],output=inherited[1],error=inherited[2]}};
        var command=new StringBuilder(Quote(executable)); foreach(string arg in args)command.Append(" "+Quote(arg));
        if(clock.ElapsedMilliseconds>=allowance)failure="timed out after "+timeout+" ms";
        // Inherit the helper's ordinary process environment; no environment values enter stdin/cmdlet binding.
        else if(!CreateProcess(null,command,IntPtr.Zero,IntPtr.Zero,true,0x08080404,IntPtr.Zero,directory,ref start,out child)) {
          int code=Marshal.GetLastWin32Error();
          failure=(code==2 || code==3) ? "ENOENT" : "probe process could not start";
        } else {
          created=true;
          if(ResumeThread(child.thread)==0xffffffff)throw new InvalidOperationException();
        }
      }
      output.DisposeLocalCopyOfClientHandle(); error.DisposeLocalCopyOfClientHandle();
      if(!created) { Send(new {kind="result",code=(int?)null,output="",stdout="",spawnError=failure,started=false,released=true}); sent=true; return; }
      outRead=capture.Drain(output,true); errRead=capture.Drain(error,false);
      while(true) {
        if(outRead.IsFaulted || errRead.IsFaulted || outRead.IsCanceled || errRead.IsCanceled) { failure="probe output unavailable"; break; }
        if(capture.overflow) { failure="probe output limit exceeded"; break; }
        if(clock.ElapsedMilliseconds>=allowance) { failure="timed out after "+timeout+" ms"; break; }
        if(WaitForSingleObject(child.process,0)==0 && Empty(job) && outRead.IsCompleted && errRead.IsCompleted) {
          uint exit; if(!GetExitCodeProcess(child.process,out exit))throw new InvalidOperationException();
          Send(new {kind="result",code=(int?)exit,output=capture.Output,stdout=capture.Stdout,started=true,released=true}); sent=true; return;
        }
        Thread.Sleep(10);
      }
      capture.Freeze();
      TerminateJobObject(job,1); // A request is never accepted as release evidence.
      long cleanup=clock.ElapsedMilliseconds+2000;
      while(clock.ElapsedMilliseconds<cleanup) {
        if(WaitForSingleObject(child.process,0)==0 && Empty(job) && outRead.IsCompleted && errRead.IsCompleted) {
          Send(new {kind="result",code=(int?)null,output=capture.Output,stdout=capture.Stdout,spawnError=failure,started=true,released=true}); sent=true; return;
        }
        Thread.Sleep(10);
      }
      Send(new {kind="result",code=(int?)null,output=capture.Output,stdout=capture.Stdout,spawnError=failure,terminationUnconfirmed=true,started=true,released=false}); sent=true;
      long late=clock.ElapsedMilliseconds+5000;
      while(clock.ElapsedMilliseconds<late) {
        if(WaitForSingleObject(child.process,0)==0 && Empty(job)) { Send(new {kind="released"}); return; }
        Thread.Sleep(25);
      }
    } catch {
      if(!sent)Send(new {kind="result",code=(int?)null,output="",stdout="",spawnError="probe containment unavailable",terminationUnconfirmed=created,started=created,released=!created});
    } finally {
      if(job!=null)job.Dispose();
      foreach(var guard in guards)guard.Dispose();
      if(child.thread!=IntPtr.Zero)CloseHandle(child.thread);
      if(child.process!=IntPtr.Zero)CloseHandle(child.process);
      if(initialized)DeleteProcThreadAttributeList(list);
      if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
      if(jobs!=IntPtr.Zero)Marshal.FreeHGlobal(jobs);
      if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);
      if(output!=null)output.Dispose(); if(error!=null)error.Dispose();
    }
  }
}
'@
try {
  # The packaged empty Win32 resource avoids csc's additional MAX_PATH-limited temp resource.
  $parameters=New-Object System.CodeDom.Compiler.CompilerParameters
  $parameters.GenerateInMemory=$true
  $parameters.Win32Resource=[string]$request.resource
  foreach($assembly in @('System.dll','System.Core.dll','System.Web.Extensions.dll')) {
    [void]$parameters.ReferencedAssemblies.Add($assembly)
  }
  Add-Type -TypeDefinition $source -CompilerParameters $parameters -ErrorAction Stop | Out-Null
} catch {
  # This catch covers setup only: Run has not been called and cannot have created a CLI.
  [Console]::Out.WriteLine('{"kind":"result","code":null,"output":"","stdout":"","spawnError":"probe containment unavailable","started":false,"released":true}')
  return
}
# Any unexpected failure after entry to Run stays ambiguous rather than claiming no creation.
[GoblinProbeJob]::Run($request.command,[string[]]@($request.args),$request.cwd,[long]$request.deadline,[int]$request.timeout,[string[]]@($request.route | ForEach-Object {$_.path}),[string[]]@($request.route | ForEach-Object {$_.dev}),[string[]]@($request.route | ForEach-Object {$_.ino}))
`;

export interface WindowsProbeExecution {
  result: CliResult;
  /** Native creation fact; undefined means that the helper's outcome was ambiguous. */
  started: boolean | undefined;
  releaseConfirmed: boolean;
  /** Resolves true only after native Job accounting or a proven pre-creation failure. */
  released: Promise<boolean>;
  closed: Promise<void>;
}

/** Native containment is used only by readiness; the shared MCP runner is unchanged. */
export async function runWindowsProbe(
  cli: CliCommand,
  args: string[],
  timeoutMs: number,
  admission?: ProbeCleanupRequest,
): Promise<WindowsProbeExecution> {
  let release!: (value: boolean) => void;
  const released = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let close!: () => void;
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  return new Promise((resolve) => {
    let settled = false;
    let releaseConfirmed = false;
    let started: boolean | undefined;
    let lateEligible = false;
    let buffer = '';
    const decoder = new StringDecoder('utf8');
    const finish = (result: CliResult): void => {
      if (!settled) {
        settled = true;
        resolve({ result, started, released, releaseConfirmed, closed });
      }
    };
    const unavailable = (noStart = false): void => {
      if (noStart && !settled) {
        started = false;
        releaseConfirmed = true;
      }
      release(noStart);
      finish({
        code: null,
        output: '',
        stdout: '',
        spawnError: 'probe containment unavailable',
        ...(!noStart ? { terminationUnconfirmed: true as const } : {}),
      });
    };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(
        join(
          process.env.SystemRoot ?? 'C:\\Windows',
          'System32/WindowsPowerShell/v1.0/powershell.exe',
        ),
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false); $wire=([Console]::In.ReadToEnd() | ConvertFrom-Json); & ([scriptblock]::Create([string]$wire.script)) $wire.payload',
        ],
        {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          ...(cli.env ? { env: cli.env } : {}),
        },
      );
    } catch {
      // Synchronous spawn rejection created no helper, hence no CLI process.
      close();
      unavailable(true);
      return;
    }
    const timer = setTimeout(
      () => {
        child.kill();
        unavailable();
      },
      timeoutMs + CLEANUP_MS + PROBE_LATE_RELEASE_MS + 1_000,
    );
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      if (buffer.length > 4 * 1024 * 1024) {
        child.kill();
        unavailable();
        return;
      }
      for (;;) {
        const line = buffer.indexOf('\n');
        if (line < 0) break;
        const text = buffer.slice(0, line);
        buffer = buffer.slice(line + 1);
        try {
          const message: unknown = JSON.parse(text);
          if (!message || typeof message !== 'object' || !('kind' in message)) {
            unavailable();
            continue;
          }
          if (message.kind === 'released') {
            if (lateEligible && Object.keys(message).length === 1) release(true);
            else unavailable();
            continue;
          }
          if (
            message.kind !== 'result' ||
            !('code' in message) ||
            !(message.code === null || Number.isInteger(message.code)) ||
            !('output' in message) ||
            typeof message.output !== 'string' ||
            !('stdout' in message) ||
            typeof message.stdout !== 'string' ||
            !('released' in message) ||
            typeof message.released !== 'boolean' ||
            !('started' in message) ||
            typeof message.started !== 'boolean' ||
            ('spawnError' in message && typeof message.spawnError !== 'string') ||
            Object.keys(message).some(
              (key) =>
                ![
                  'kind',
                  'code',
                  'output',
                  'stdout',
                  'released',
                  'started',
                  'spawnError',
                  'terminationUnconfirmed',
                ].includes(key),
            ) ||
            ('spawnError' in message ? message.code !== null : !Number.isInteger(message.code)) ||
            (!message.released && !('spawnError' in message)) ||
            (!message.started &&
              (!message.released ||
                !('spawnError' in message) ||
                message.output !== '' ||
                message.stdout !== '')) ||
            ('terminationUnconfirmed' in message &&
              typeof message.terminationUnconfirmed !== 'boolean') ||
            (message.released &&
              'terminationUnconfirmed' in message &&
              message.terminationUnconfirmed) ||
            message.output.length > 131_072 ||
            message.stdout.length > 65_536
          ) {
            unavailable();
            continue;
          }
          started = message.started;
          if (message.released) {
            releaseConfirmed = true;
            release(true);
          }
          lateEligible =
            !message.released &&
            'terminationUnconfirmed' in message &&
            message.terminationUnconfirmed === true;
          finish({
            code: message.code as number | null,
            output: message.output,
            stdout: message.stdout,
            ...('spawnError' in message ? { spawnError: message.spawnError as string } : {}),
            ...('terminationUnconfirmed' in message && message.terminationUnconfirmed === true
              ? { terminationUnconfirmed: true as const }
              : {}),
          });
        } catch {
          unavailable();
        }
      }
    });
    child.stderr.resume();
    child.once('error', () => unavailable(child.pid === undefined));
    child.once('close', () => {
      clearTimeout(timer);
      close();
      release(false);
      if (!settled) unavailable();
    });
    child.stdin.on('error', () => {
      // A failed spawn's own error is the authoritative no-start observation.
      if (child.pid !== undefined) unavailable();
    });
    child.stdin.end(
      JSON.stringify({
        script: SCRIPT,
        payload: {
          resource: fileURLToPath(new URL('./probe-empty.res', import.meta.url)),
          command: cli.command,
          args: [...cli.prefix, ...args],
          cwd: cli.cwd,
          deadline: Date.now() + timeoutMs,
          timeout: timeoutMs,
          route: admission ? [...admission.ancestors, admission.directory] : [],
        },
      }),
    );
  });
}
