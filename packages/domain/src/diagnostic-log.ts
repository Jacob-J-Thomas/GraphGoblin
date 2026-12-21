const LOG_LEVEL = '(?:TRACE|DEBUG|INFO|WARN|ERROR)';

/**
 * A record of a CLI's diagnostic log, as Rust's `tracing` writes it: a timestamp, a level, any span
 * context and the target that logged it, for example
 * `2026-12-21T15:52:11.467174Z ERROR rmcp::transport::worker: worker quit with fatal: …`. Without a
 * timestamp the level must be followed by a module path. Such a record comes from a subsystem,
 * often an MCP server's transport, and is not the outcome of the command or turn it accompanies:
 * an MCP server's own sign-in failure is not the harness being signed out. A CLI's own errors are
 * printed without this format (`Error: …`, `ERROR: …`).
 */
const LOG_RECORD = new RegExp(
  `^(?:\\d{4}-\\d{2}-\\d{2}T\\S+\\s+${LOG_LEVEL}\\s|${LOG_LEVEL}\\s+(?:\\S+:\\s+)*\\w+(?:::\\w+)+:\\s)`,
);

/** Whether one line of CLI output is a diagnostic log record, never evidence of an outcome. */
export function isDiagnosticLogRecord(line: string): boolean {
  return LOG_RECORD.test(line.trim());
}

/** CLI output without its diagnostic log records; every other line is kept, in order. */
export function withoutDiagnosticLogRecords(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !isDiagnosticLogRecord(line))
    .join('\n');
}
