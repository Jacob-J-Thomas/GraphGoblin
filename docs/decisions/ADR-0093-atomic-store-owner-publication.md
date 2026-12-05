# ADR-0093: Atomic complete store-owner publication

Date: 2026-11-29. Status: Accepted engineering refinement under #618's owner-refined scope.

This supersedes only the main-record creation and failed-record reservation details in
[ADR-0091](ADR-0091-bounded-startup-ownership-cleanup.md). Its causal cleanup reporting, SQLite
close policy and recovery-directory rules remain, as do the identity and guarded-reclamation
rules in [ADR-0069](ADR-0069-windows-lock-process-identity.md).

## Context

Creating the final owner file with `open(path, 'wx')` before writing it exposes empty or partial
bytes. A process termination there can strand an unverifiable record. A complete dead-owner
record is recoverable, but malformed bytes cannot establish that a writer exited.

Staging followed by ordinary Node rename is insufficient: rename can replace an unexpected
destination on supported platforms. The existing exclusive reclamation guard serializes
conforming acquisitions, but is not an atomic no-replace filesystem operation.

## Decision

Both data-directory and database leases use the same publisher. While holding the existing
`.reclaim` guard, acquisition checks the existing owner using unchanged death, self-PID and
Windows-creation-identity rules. It exclusively creates a unique sibling
`<lock-path>.<UUID>.tmp`, writes the complete record, captures any requested file attestation and
closes the handle once. Nothing publishes if write, attestation or close fails.

Publication first creates a hard link from the complete staging file to the final name. The
operation fails if the destination exists. After success it removes the staging name once, so
the final record has one link and retains its attested physical identity. An unexpected
destination is never replaced by publication.

On Windows, any hard-link failure except `EEXIST` or `ENOENT` admits one hidden, profile-free
invocation of the system Windows PowerShell executable. Admission does not guess which error a
particular filesystem driver uses for unavailable hard links. Fixed
PowerShell code calls `MoveFileExW` with flags zero through an in-memory .NET declaration. Zero
omits both `MOVEFILE_REPLACE_EXISTING` and `MOVEFILE_COPY_ALLOWED`: the operation refuses an
existing destination and cannot copy across volumes. Both names are siblings in the already
resolved owner directory. Paths pass through dedicated environment values, never interpolated
command text. The helper has a five-second timeout and a 128-byte output bound; its response is
one exact closed success marker (`GG_MOVE:OK`) or a disjoint numeric native failure
(`GG_MOVE:ERROR:<code>`). The C# wrapper captures the native error immediately after a false
return, before returning to PowerShell; false with error zero is still a failure. Timeout, start
failure, native failure and invalid output fail acquisition. The original link and helper
failures remain inspectable, and a native failure retains its numeric code. There is no
publication retry. A successful move response grants no lease until the public record's bytes
exactly equal this acquisition's complete record. Mismatch, absence or a verification-read
failure enters the same ownership-safe failure cleanup while the guard remains held.

On other platforms, unavailable hard-link publication refuses with the path and an explicit
unsupported-publication explanation and guidance to use storage that supports hard links or
move the stopped store there. Both the data directory and the database's directory require
hard-link support on those platforms. This is an operational upgrade requirement for stores
that previously started without it: update configured paths after a move and preserve the
database's association with its master key and artifacts. No partial-file or overwriting
fallback is used. Actual filesystem and mount configuration determine support; this does not
claim universal support for FAT, exFAT, network filesystems or container mounts.

A lost helper result can follow a completed move. Before releasing the reclamation guard, a
failed publication checks the final and staging paths separately by exact complete-token bytes,
removing only this acquisition's records. A failed staging unlink is never retried. Existing
identity-checked partial-record cleanup applies only to unpublished staging bytes. Cleanup
errors remain behind the original failure. An unverified or unremoved final record retains its
in-process reservation. Retained unpublished staging bytes are reported by their staging path
but do not reserve the final owner name; subsequent acquisition ignores them. A helper that
outlives a terminated parent can only publish complete bytes naming that dead parent and cannot
overwrite a successor.

Arbitrary pre-existing unreadable owner records remain unverifiable. The current file protocol
has no independent evidence that identifies their owner or establishes that no GraphGoblin holds
that store. Neither taking the reclamation guard, enumerating process names, nor a file timestamp
supplies that proof. Refusal names the exact path and missing evidence; no manual-deletion advice
is given. Existing complete records with proven dead owners continue to be reclaimed automatically.
Malformed bytes are never treated as proof of death.

## Alternatives and consequences

- Ordinary rename under the guard: rejected because an unexpected destination could be replaced.
- Copy into an exclusively created final file: rejected because it exposes partial bytes.
- Require hard links everywhere: rejected for Windows filesystems that support an exclusive move
  but lack hard links. Other unsupported platforms fail closed until a qualified native method
  exists.
- Change the public lock to a nonempty directory: not selected because it changes the lock layout,
  reset's ownership entries and Mac file-attestation contract unnecessarily.
- Automatically remove malformed legacy records: rejected without independent ownership proof.

The final record's name, JSON, permissions, physical attestation and release contract remain.
There is no dependency, stored-data format, schema migration or reset change. No owner store is
changed by implementation; operators of unsupported storage must satisfy the requirement above.
Ignored crash staging debris can remain. This addresses interrupted process writes; it does not
promise power-loss durability of directory entries or protection from arbitrary concurrent
filesystem mutation.

Native Windows evidence exercises real process termination and contention for both leases, and
real `MoveFileExW` no-replace/identity behavior on NTFS after simulated unavailable-hardlink
errors. Physical FAT/exFAT/network and macOS qualification are separate evidence, not inferred
from that simulation. The existing diagrams' gateway, storage and launcher boundaries remain:
this is an internal one-shot ownership operation using the already required Windows PowerShell
facility, with no new application, supported runtime, package dependency or service transport.

## Primary references

- [MoveFileExW flags and failures](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw).
- [.NET two-argument File.Move refuses an existing destination](https://learn.microsoft.com/en-us/dotnet/api/system.io.file.move?view=netframework-4.8.1).
- [Implementation evidence](../qa/2026-11-29-atomic-store-ownership/README.md).
