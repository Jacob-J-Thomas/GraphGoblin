using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using GraphGoblin.Desktop;

// Native public-interface checks. Only the caller-created disposable directory is touched.
public static class InstallerPrivacyChecks
{
    static readonly string[] Names = { "GraphGoblin.exe", "GraphGoblin.exe.json", "gateway.log", "gateway.log.1", "launcher.log", "launcher.log.1" };
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateHardLink(string link, string target, IntPtr security);

    static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    static string Id(string path)
    {
        using (var handle = NativeFiles.Open(path, NativeFiles.ReadAttributes, 7, NativeFiles.OpenExisting, NativeFiles.BackupSemantics | NativeFiles.OpenReparsePoint))
            return InstallerLogRoot.Identity(NativeFiles.Describe(handle));
    }
    static string Acl(string path, bool directory)
    {
        return (directory ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path)).GetSecurityDescriptorSddlForm(AccessControlSections.All);
    }
    static void Private(string path, bool directory)
    {
        var security = directory ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
        Check(security.AreAccessRulesProtected, "Inheritance remained enabled: " + path);
        string[] expected = { WindowsIdentity.GetCurrent().User.Value, "S-1-5-18", "S-1-5-32-544" };
        var rules = security.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>().ToArray();
        Check(rules.Length == 3 && rules.All(rule => !rule.IsInherited && rule.AccessControlType == AccessControlType.Allow &&
            rule.FileSystemRights == FileSystemRights.FullControl && expected.Contains(rule.IdentityReference.Value)), "The final ACL was not exactly the three private principals.");
        Check(expected.All(sid => rules.Count(rule => rule.IdentityReference.Value == sid) == 1), "A private principal was missing or duplicated.");
    }
    static void Refused(Action action)
    {
        try { action(); } catch (IOException) { return; }
        throw new Exception("Unsafe preparation was accepted.");
    }
    static void AddExtra(string path, bool directory)
    {
        var security = directory ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
        security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-32-545"), FileSystemRights.Modify,
            directory ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None,
            PropagationFlags.None, AccessControlType.Allow));
        if (directory) Directory.SetAccessControl(path, (DirectorySecurity)security);
        else File.SetAccessControl(path, (FileSecurity)security);
    }
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length == 3 && (args[0] == "--alias-refusal" || args[0] == "--managed-alias-refusal"))
            {
                string selected = args[1], target = args[2];
                string targetBefore = Acl(target, true);
                string selectedBefore = Acl(selected, true);
                string expected = Id(args[0] == "--alias-refusal" ? target : selected);
                Refused(() => InstallerLogRoot.Prepare(selected, expected));
                Check(Acl(target, true) == targetBefore && Acl(selected, true) == selectedBefore, "Alias refusal changed a target ACL.");
                Console.WriteLine("Native installer alias refusal passed.");
                return 0;
            }
            string work = Path.GetFullPath(args[0]);
            Check(Directory.Exists(work) && Directory.GetFileSystemEntries(work).Length == 0, "The fixture must be a new empty directory.");
            for (string ancestor = work; ancestor != null; ancestor = Path.GetDirectoryName(ancestor))
                Check((File.GetAttributes(ancestor) & FileAttributes.ReparsePoint) == 0, "The fixture has a reparse ancestor.");
            string parent = Directory.CreateDirectory(Path.Combine(work, "synthetic-parent")).FullName;
            AddExtra(parent, true);
            string root = Directory.CreateDirectory(Path.Combine(parent, "Launcher")).FullName;
            foreach (string name in Names) File.WriteAllText(Path.Combine(root, name), "synthetic " + name);
            string unrelated = Path.Combine(root, "unrelated.txt");
            File.WriteAllText(unrelated, "unrelated synthetic canary");
            string nested = Directory.CreateDirectory(Path.Combine(root, "unrelated-directory")).FullName;
            string nestedFile = Path.Combine(nested, "keep.txt");
            File.WriteAllText(nestedFile, "nested synthetic canary");
            var originalIds = Names.ToDictionary(name => name, name => Id(Path.Combine(root, name)));
            var originalBytes = Names.ToDictionary(name => name, name => File.ReadAllText(Path.Combine(root, name)));
            string parentAcl = Acl(parent, true), unrelatedAcl = Acl(unrelated, false), nestedAcl = Acl(nested, true), nestedFileAcl = Acl(nestedFile, false);
            Refused(() => LogRoot.Admit(root));
            string identity = Id(root);
            Check(InstallerLogRoot.Prepare(root, identity) == identity, "A reused root changed identity.");
            Private(root, true);
            foreach (string name in Names)
            {
                string file = Path.Combine(root, name);
                Private(file, false);
                Check(Id(file) == originalIds[name] && File.ReadAllText(file) == originalBytes[name], "A managed file's identity or content changed.");
                Check(LogRoot.Admit(root).Entry(name) != null, "Click-time entry admission failed.");
            }
            InstallerLogRoot.Validate(root, identity);
            Check(Acl(parent, true) == parentAcl && Acl(unrelated, false) == unrelatedAcl && Acl(nested, true) == nestedAcl && Acl(nestedFile, false) == nestedFileAcl,
                "An ancestor or unrelated descendant ACL was changed.");
            string privateAcl = Acl(root, true);
            Check(InstallerLogRoot.Prepare(root, identity) == identity && Acl(root, true) == privateAcl, "Reinstall was not idempotent.");
            Refused(() => InstallerLogRoot.Prepare(root, "absent"));
            Refused(() => InstallerLogRoot.Prepare(root, "00000000:0000000000000001"));
            Check(Acl(root, true) == privateAcl, "Identity refusal changed the ACL.");

            string fresh = Path.Combine(parent, "new-parent", "fresh-launcher");
            string freshId = InstallerLogRoot.Prepare(fresh, "absent");
            Private(fresh, true);
            InstallerLogRoot.Validate(fresh, freshId);
            string newFile = Path.Combine(fresh, "gateway.log");
            File.WriteAllText(newFile, "new inherited log");
            Check(LogRoot.Admit(fresh).Entry("gateway.log") != null, "New logs did not inherit private access.");

            foreach (string name in new[] { "gateway.log", "GraphGoblin.exe.json" })
            {
                string unsafeRoot = Directory.CreateDirectory(Path.Combine(parent, "hardlink-" + name)).FullName;
                string target = Path.Combine(work, "target-" + name);
                File.WriteAllText(target, "hardlink synthetic canary");
                Check(CreateHardLink(Path.Combine(unsafeRoot, name), target, IntPtr.Zero), "Hard-link fixture unavailable.");
                string rootBefore = Acl(unsafeRoot, true), targetBefore = Acl(target, false);
                Refused(() => InstallerLogRoot.Prepare(unsafeRoot, Id(unsafeRoot)));
                Check(Acl(unsafeRoot, true) == rootBefore && Acl(target, false) == targetBefore && File.ReadAllText(target) == "hardlink synthetic canary", "Hard-link refusal mutated a target.");
            }
            string directoryRoot = Directory.CreateDirectory(Path.Combine(parent, "directory-leaf")).FullName;
            Directory.CreateDirectory(Path.Combine(directoryRoot, "launcher.log"));
            string beforeDirectoryRefusal = Acl(directoryRoot, true);
            Refused(() => InstallerLogRoot.Prepare(directoryRoot, Id(directoryRoot)));
            Check(Acl(directoryRoot, true) == beforeDirectoryRefusal, "Unsafe-leaf preflight changed the root ACL.");
            // The actual stage executes GraphGoblin.exe while its file ACL is repaired.
            string runningStage = Path.GetDirectoryName(typeof(Program).Assembly.Location);
            Check(InstallerLogRoot.Prepare(runningStage, Id(runningStage)) == Id(runningStage), "The loaded staged launcher could not be privatized.");
            var start = new ProcessStartInfo(Path.Combine(runningStage, "GraphGoblin.exe"), "--prepare-install-log-root \"" + runningStage + "\" " + Id(runningStage)) {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true
            };
            using (var child = Process.Start(start))
            {
                if (!child.WaitForExit(10000))
                {
                    child.Kill();
                    child.WaitForExit(2000);
                    throw new Exception("The staged privacy command did not finish within its bound.");
                }
                string stdout = child.StandardOutput.ReadToEnd(), stderr = child.StandardError.ReadToEnd();
                Check(child.ExitCode == 0 && stdout.Trim() == Id(runningStage) && stderr == "", "The executing staged launcher could not prepare its own files.");
            }
            Console.WriteLine("Native installer privacy checks passed: repair, parity, exact scope, idempotence, creation, identity and unsafe-leaf refusal.");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
