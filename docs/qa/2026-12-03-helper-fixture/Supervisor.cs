// Bounded outer containment modeled on NativeChecks.JobLaunch (#544).
// The single unnamed job handle is non-inheritable and closes with this process.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public static class QA794Supervisor
{
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long processTime, jobTime; public uint flags; public UIntPtr minimum, maximum;
        public uint active; public UIntPtr affinity; public uint priority, scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits basic; public IoCounters io; public UIntPtr processMemory, jobMemory, peakProcess, peakJob;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long userTime, kernelTime, periodUserTime, periodKernelTime; public uint faults, total, active, terminated;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out ExtendedLimits limits, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting accounting, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr process, uint milliseconds);

    static void Check(bool value, string message) { if (!value) throw new Exception(message); }
    static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
    public static int Main(string[] args)
    {
        try {
            Check(args.Length == 3, "Expected exact executable, disposable work directory and Node executable.");
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            Check(job != IntPtr.Zero, "Outer job creation failed.");
            var limits = new ExtendedLimits { basic = new BasicLimits { flags = 0x2000 } };
            Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))), "Kill-on-close setup failed.");
            ExtendedLimits readback;
            Check(QueryInformationJobObject(job, 9, out readback, (uint)Marshal.SizeOf(typeof(ExtendedLimits)), IntPtr.Zero) && readback.basic.flags == 0x2000 && readback.basic.active == 0, "Outer job readback failed.");
            Check(AssignProcessToJobObject(job, GetCurrentProcess()), "Outer job admission failed.");
            var start = new ProcessStartInfo(args[0], "--helper-checks " + Quote(args[1]) + " " + Quote(args[2])) {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = args[1],
                RedirectStandardOutput = true, RedirectStandardError = true
            };
            var clock = Stopwatch.StartNew();
            using (var child = Process.Start(start)) {
                IntPtr exactHandle = child.Handle;
                var stdout = Task.Run(() => child.StandardOutput.ReadToEnd());
                var stderr = Task.Run(() => child.StandardError.ReadToEnd());
                bool exited = child.WaitForExit(60000);
                if (!exited) child.Kill(); // exact retained process only; outer job owns every descendant
                Check(child.WaitForExit(5000) && WaitForSingleObject(exactHandle, 0) == 0, "Exact check process did not settle.");
                Check(Task.WaitAll(new Task[] { stdout, stderr }, 5000), "Check pipes did not settle.");
                Accounting after;
                Check(QueryInformationJobObject(job, 1, out after, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "Outer accounting failed.");
                Console.WriteLine(new JavaScriptSerializer().Serialize(new {
                    childExit = child.ExitCode, exactHandleSettled = true, withinBound = exited,
                    elapsedMs = clock.ElapsedMilliseconds, stdout = stdout.Result, stderr = stderr.Result,
                    outerFlags = readback.basic.flags, outerActiveLimit = readback.basic.active,
                    outerActiveAfter = after.active, outerTotal = after.total, outerTerminated = after.terminated
                }));
                Console.Out.Flush();
                Check(exited && after.active == 1, "A check exceeded its bound or left an owned descendant active.");
                // Closing this self-containing job here would end this process before reporting.
                // Normal exit (or the caller's exact-process timeout) closes its only handle.
                return 0;
            }
        } catch (Exception error) { Console.Error.WriteLine(error.Message); return 2; }
    }
}
