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
    static DirectoryInfo OwnedDirectory(string path)
    {
        Check(!Directory.Exists(path), "An owned fixture directory must be new.");
        var security = new DirectorySecurity();
        security.SetOwner(WindowsIdentity.GetCurrent().User);
        security.SetAccessRuleProtection(false, false);
        security.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        var created = System.IO.Directory.CreateDirectory(path, security);
        var inherited = Directory.GetAccessControl(path);
        inherited.SetAccessRuleProtection(false, true);
        Directory.SetAccessControl(path, inherited);
        return created;
    }
    static void OwnedWrite(string path, string text)
    {
        var security = new FileSecurity();
        security.SetOwner(WindowsIdentity.GetCurrent().User);
        security.SetAccessRuleProtection(false, false);
        security.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl, AccessControlType.Allow));
        using (var stream = new FileStream(path, FileMode.CreateNew, FileSystemRights.WriteData, FileShare.Read, 4096, FileOptions.None, security))
        {
            byte[] bytes = System.Text.Encoding.UTF8.GetBytes(text);
            stream.Write(bytes, 0, bytes.Length);
        }
        var inherited = File.GetAccessControl(path);
        inherited.SetAccessRuleProtection(false, true);
        File.SetAccessControl(path, inherited);
    }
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
        Check(security.GetOwner(typeof(SecurityIdentifier)).Value == WindowsIdentity.GetCurrent().User.Value, "A created private entry was not owned by the current user.");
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
            if (args.Length == 2 && args[0] == "--identity") { Console.WriteLine(Id(args[1])); return 0; }
            if (args.Length == 3 && args[0] == "--interrupt")
            {
                string interrupted = OwnedDirectory(args[1]).FullName;
                AddExtra(interrupted, true);
                OwnedWrite(Path.Combine(interrupted, "gateway.log"), "interrupted synthetic canary");
                InstallerLogRoot.Prepare(interrupted, Id(interrupted), phase => { if (phase == args[2]) Environment.Exit(23); });
                throw new Exception("The interruption checkpoint was not reached.");
            }
            if (args.Length == 3 && args[0] == "--recovery-refusal")
            {
                string interrupted = args[1];
                string[] before = Directory.GetFiles(interrupted).OrderBy(path => path).ToArray();
                var bytes = before.ToDictionary(path => path, path => File.ReadAllBytes(path));
                try { InstallerLogRoot.Prepare(interrupted, Id(interrupted)); throw new Exception("Interrupted work was silently admitted."); }
                catch (InstallerPrivacyRecovery) { }
                Check(before.SequenceEqual(Directory.GetFiles(interrupted).OrderBy(path => path)) && before.All(path => File.ReadAllBytes(path).SequenceEqual(bytes[path])), "Recovery refusal changed retained bytes.");
                string original = args[2] == "copied" ? Path.Combine(interrupted, "gateway.log") : before.Single(path => path.EndsWith(".previous"));
                Check(File.ReadAllText(original) == "interrupted synthetic canary", "The original was not retained after interruption.");
                foreach (string copy in before.Where(path => path.EndsWith(".new"))) Private(copy, false);
                Console.WriteLine("Native interruption retained originals and private copies; retry refused.");
                return 0;
            }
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
            string parent = OwnedDirectory(Path.Combine(work, "synthetic-parent")).FullName;
            AddExtra(parent, true);
            string tokenOwner = WindowsIdentity.GetCurrent().Owner.Value;
            if (tokenOwner != WindowsIdentity.GetCurrent().User.Value)
            {
                // No token or owner mutation: an elevated runner naturally creates these with
                // its default group owner. They must remain outside the repair authorization.
                string groupRoot = Directory.CreateDirectory(Path.Combine(parent, "default-group-owner")).FullName;
                string groupRootAcl = Acl(groupRoot, true);
                Check(Directory.GetAccessControl(groupRoot).GetOwner(typeof(SecurityIdentifier)).Value == tokenOwner, "The default group-owner fixture was not created as expected.");
                Refused(() => InstallerLogRoot.Prepare(groupRoot, Id(groupRoot)));
                Check(Acl(groupRoot, true) == groupRootAcl, "A group-owned root was changed.");
                string groupLeafRoot = OwnedDirectory(Path.Combine(parent, "default-group-owned-leaf")).FullName;
                string groupLeaf = Path.Combine(groupLeafRoot, "gateway.log");
                File.WriteAllText(groupLeaf, "group-owned synthetic canary");
                string groupLeafRootAcl = Acl(groupLeafRoot, true), groupLeafAcl = Acl(groupLeaf, false);
                Refused(() => InstallerLogRoot.Prepare(groupLeafRoot, Id(groupLeafRoot)));
                Check(Acl(groupLeafRoot, true) == groupLeafRootAcl && Acl(groupLeaf, false) == groupLeafAcl, "A group-owned leaf was changed.");
            }
            string root = OwnedDirectory(Path.Combine(parent, "Launcher")).FullName;
            foreach (string name in Names) OwnedWrite(Path.Combine(root, name), "synthetic " + name);
            string unrelated = Path.Combine(root, "unrelated.txt");
            OwnedWrite(unrelated, "unrelated synthetic canary");
            string nested = OwnedDirectory(Path.Combine(root, "unrelated-directory")).FullName;
            string nestedFile = Path.Combine(nested, "keep.txt");
            OwnedWrite(nestedFile, "nested synthetic canary");
            var originalIds = Names.ToDictionary(name => name, name => Id(Path.Combine(root, name)));
            var originalBytes = Names.ToDictionary(name => name, name => File.ReadAllText(Path.Combine(root, name)));
            var originalWrites = Names.ToDictionary(name => name, name => File.GetLastWriteTimeUtc(Path.Combine(root, name)));
            var originalCreation = Names.ToDictionary(name => name, name => File.GetCreationTimeUtc(Path.Combine(root, name)));
            string parentAcl = Acl(parent, true), unrelatedAcl = Acl(unrelated, false), nestedAcl = Acl(nested, true), nestedFileAcl = Acl(nestedFile, false);
            Refused(() => LogRoot.Admit(root));
            string identity = Id(root);
            Check(InstallerLogRoot.Prepare(root, identity) == identity, "A reused root changed identity.");
            Private(root, true);
            foreach (string name in Names)
            {
                string file = Path.Combine(root, name);
                Private(file, false);
                Check(Id(file) != originalIds[name] && File.ReadAllText(file) == originalBytes[name], "An unprivate file was not replaced losslessly.");
                Check(File.GetLastWriteTimeUtc(file) == originalWrites[name] && File.GetCreationTimeUtc(file) == originalCreation[name], "A copied file lost its basic timestamps.");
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
            OwnedWrite(newFile, "new inherited log");
            Check(LogRoot.Admit(fresh).Entry("gateway.log") != null, "New logs did not inherit private access.");

            foreach (string name in new[] { "gateway.log", "GraphGoblin.exe.json" })
            {
                string unsafeRoot = OwnedDirectory(Path.Combine(parent, "hardlink-" + name)).FullName;
                string target = Path.Combine(work, "target-" + name);
                OwnedWrite(target, "hardlink synthetic canary");
                Check(CreateHardLink(Path.Combine(unsafeRoot, name), target, IntPtr.Zero), "Hard-link fixture unavailable.");
                string rootBefore = Acl(unsafeRoot, true), targetBefore = Acl(target, false);
                Refused(() => InstallerLogRoot.Prepare(unsafeRoot, Id(unsafeRoot)));
                Check(Acl(unsafeRoot, true) == rootBefore && Acl(target, false) == targetBefore && File.ReadAllText(target) == "hardlink synthetic canary", "Hard-link refusal mutated a target.");
            }
            string directoryRoot = OwnedDirectory(Path.Combine(parent, "directory-leaf")).FullName;
            OwnedDirectory(Path.Combine(directoryRoot, "launcher.log"));
            string beforeDirectoryRefusal = Acl(directoryRoot, true);
            Refused(() => InstallerLogRoot.Prepare(directoryRoot, Id(directoryRoot)));
            Check(Acl(directoryRoot, true) == beforeDirectoryRefusal, "Unsafe-leaf preflight changed the root ACL.");
            foreach (string name in Names)
            {
                string heldRoot = OwnedDirectory(Path.Combine(parent, "exclusive-" + name)).FullName;
                string heldPath = Path.Combine(heldRoot, name);
                OwnedWrite(heldPath, "exclusive synthetic canary");
                string before = Acl(heldRoot, true);
                using (var held = new FileStream(heldPath, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                    Refused(() => InstallerLogRoot.Prepare(heldRoot, Id(heldRoot)));
                Check(Acl(heldRoot, true) == before && File.ReadAllText(heldPath) == "exclusive synthetic canary", "Exclusive refusal changed a source or root ACL.");
            }
            string lateRoot = OwnedDirectory(Path.Combine(parent, "late-hardlink")).FullName;
            string lateFile = Path.Combine(lateRoot, "gateway.log"), lateAlias = Path.Combine(work, "late-alias.log");
            OwnedWrite(lateFile, "late-link synthetic canary");
            string oldAcl = Acl(lateFile, false), oldId = Id(lateFile);
            InstallerLogRoot.Prepare(lateRoot, Id(lateRoot), phase => {
                if (phase == "copied") Check(CreateHardLink(lateAlias, lateFile, IntPtr.Zero), "Late-link fixture did not create its link.");
            });
            Check(Acl(lateAlias, false) == oldAcl && Id(lateAlias) == oldId && File.ReadAllText(lateAlias) == "late-link synthetic canary", "Late alias security or bytes changed.");
            Check(Id(lateFile) != oldId && File.ReadAllText(lateFile) == "late-link synthetic canary", "Late-link repair did not publish a lossless private replacement.");
            Private(lateFile, false);
            Check(LogRoot.Admit(lateRoot).Entry("gateway.log") != null, "Late-link replacement failed click-time admission.");

            string streamRoot = OwnedDirectory(Path.Combine(parent, "named-stream")).FullName;
            string streamFile = Path.Combine(streamRoot, "gateway.log");
            OwnedWrite(streamFile, "default stream canary");
            using (var streamHandle = NativeFiles.Open(streamFile + ":synthetic", NativeFiles.GenericWrite, 7, NativeFiles.CreateNew, 0))
            using (var stream = new FileStream(streamHandle, FileAccess.Write)) stream.WriteByte(42);
            string streamRootAcl = Acl(streamRoot, true), streamFileAcl = Acl(streamFile, false);
            Refused(() => InstallerLogRoot.Prepare(streamRoot, Id(streamRoot)));
            Check(Acl(streamRoot, true) == streamRootAcl && Acl(streamFile, false) == streamFileAcl && File.ReadAllText(streamFile) == "default stream canary", "Named-stream refusal changed its source.");
            using (var streamHandle = NativeFiles.Open(streamFile + ":synthetic", NativeFiles.GenericRead, 7, NativeFiles.OpenExisting, 0))
            using (var stream = new FileStream(streamHandle, FileAccess.Read)) Check(stream.ReadByte() == 42, "A named stream was lost.");
            string unusualRoot = OwnedDirectory(Path.Combine(parent, "unusual-attribute")).FullName;
            string unusualFile = Path.Combine(unusualRoot, "launcher.log");
            OwnedWrite(unusualFile, "readonly synthetic canary");
            File.SetAttributes(unusualFile, FileAttributes.ReadOnly);
            string unusualAcl = Acl(unusualRoot, true);
            Refused(() => InstallerLogRoot.Prepare(unusualRoot, Id(unusualRoot)));
            Check(Acl(unusualRoot, true) == unusualAcl && File.GetAttributes(unusualFile) == FileAttributes.ReadOnly, "Unusual attributes were not preserved.");
            string largeRoot = OwnedDirectory(Path.Combine(parent, "copy-byte-limit")).FullName;
            string largeFile = Path.Combine(largeRoot, "gateway.log");
            OwnedWrite(largeFile, "");
            using (var file = File.OpenWrite(largeFile)) file.SetLength(16 * 1024 * 1024 + 1);
            string largeAcl = Acl(largeRoot, true);
            Refused(() => InstallerLogRoot.Prepare(largeRoot, Id(largeRoot)));
            Check(Acl(largeRoot, true) == largeAcl && new FileInfo(largeFile).Length == 16 * 1024 * 1024 + 1, "A copy-limit refusal changed its source.");
            foreach (string phase in new[] { "copied", "original-moved" })
            {
                string interrupted = OwnedDirectory(Path.Combine(parent, "rollback-" + phase)).FullName;
                string original = Path.Combine(interrupted, "gateway.log");
                OwnedWrite(original, "rollback synthetic canary");
                string originalAcl = Acl(original, false), originalId = Id(original);
                Refused(() => InstallerLogRoot.Prepare(interrupted, Id(interrupted), at => { if (at == phase) throw new IOException("synthetic interruption"); }));
                Check(Id(original) == originalId && Acl(original, false) == originalAcl && File.ReadAllText(original) == "rollback synthetic canary" &&
                    Directory.GetFiles(interrupted).Length == 1, "Rollback did not restore the exact original and clean its private copy.");
            }
            string ambiguous = OwnedDirectory(Path.Combine(parent, "ambiguous-rollback")).FullName;
            string ambiguousFile = Path.Combine(ambiguous, "gateway.log");
            OwnedWrite(ambiguousFile, "retained original canary");
            string ambiguousId = Id(ambiguousFile), ambiguousAcl = Acl(ambiguousFile, false);
            try
            {
                InstallerLogRoot.Prepare(ambiguous, Id(ambiguous), at => {
                    if (at == "original-moved") { OwnedWrite(ambiguousFile, "unexpected inserted canary"); throw new IOException("synthetic ambiguous interruption"); }
                });
                throw new Exception("An ambiguous rollback was reported as successful.");
            }
            catch (InstallerPrivacyRecovery) { }
            string retained = Directory.GetFiles(ambiguous).Single(path => path.EndsWith(".previous"));
            Check(Id(retained) == ambiguousId && Acl(retained, false) == ambiguousAcl && File.ReadAllText(retained) == "retained original canary" &&
                File.ReadAllText(ambiguousFile) == "unexpected inserted canary", "Ambiguous rollback overwrote an unexpected entry or lost the original.");
            Check(Directory.GetFiles(ambiguous).Any(path => path.EndsWith(".new")), "Ambiguous recovery lost the private copy.");
            try { InstallerLogRoot.Prepare(ambiguous, Id(ambiguous)); throw new Exception("Ambiguous recovery was silently retried."); }
            catch (InstallerPrivacyRecovery) { }
            // Stages are private at creation; executing their already-private files needs no copy.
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
            Console.WriteLine("Native default owner category: " + (tokenOwner == WindowsIdentity.GetCurrent().User.Value ? "current-user; group-owner cases require hosted runner" : "group; strict root and leaf refusals passed"));
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
