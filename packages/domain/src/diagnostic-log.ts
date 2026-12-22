const LOG_LEVEL = '(?:TRACE|DEBUG|INFO|WARN|ERROR)';
/**
 * One span of a record's context: a name and any fields in braces, which can hold spaces and one
 * level of nested braces, for example `turn{id=1 model=x}` or `request{body=Body { len: 2 }}`.
 */
const SPAN = '[^\\s{}:]+(?:\\{(?:[^{}]|\\{[^{}]*\\})*\\})?';

/**
 * A record of a CLI's diagnostic log, as Rust's `tracing` writes it: a timestamp, a level, any span
 * context and the target that logged it, for example
 * `2026-12-21T15:52:11.467174Z ERROR rmcp::transport::worker: worker quit with fatal: …`. Without a
 * timestamp the level must be followed by any spans (`turn{id=1 model=x}:`) and then a module path.
 * Such a record comes from a subsystem, often an MCP server's transport, and is not the outcome of
 * the command or turn it accompanies: an MCP server's own sign-in failure is not the harness being
 * signed out. A CLI's own errors are printed without this format (`Error: …`, `ERROR: …`).
 */
const LOG_RECORD = new RegExp(
  `^(?:\\d{4}-\\d{2}-\\d{2}T\\S+\\s+${LOG_LEVEL}\\s|${LOG_LEVEL}\\s+(?:${SPAN}:\\s*)*\\w+(?:::\\w+)+:\\s)`,
);

/**
 * A line that continues the record before it, as a multi-line message such as Rust's `anyhow`
 * error chain prints it: an indented line, a blank line, or `Caused by:`. Read before trimming,
 * since the indentation is what marks it.
 */
const CONTINUATION = /^(?:\s|Caused by:|$)/;

/** Whether one line of CLI output starts a diagnostic log record, never evidence of an outcome. */
export function isDiagnosticLogRecord(line: string): boolean {
  return LOG_RECORD.test(line.trim());
}

/**
 * CLI output without its diagnostic log records; every other line is kept, in order. A record
 * runs on over the lines that continue it (`CONTINUATION`), so the cause chain of a subsystem's
 * error, such as `Caused by:` and `    1: HTTP status client error (401 Unauthorized)`, is part
 * of the record and not evidence either.
 */
export function withoutDiagnosticLogRecords(text: string): string {
  let inRecord = false;
  return text
    .split(/\r?\n/)
    .filter((line) => {
      inRecord = isDiagnosticLogRecord(line) || (inRecord && CONTINUATION.test(line));
      return !inRecord;
    })
    .join('\n');
}
