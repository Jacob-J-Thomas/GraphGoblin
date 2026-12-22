import { describe, expect, it } from 'vitest';
import { isDiagnosticLogRecord, withoutDiagnosticLogRecords } from './diagnostic-log.js';

/** An MCP server transport's OAuth failure as the Codex CLI logs it (synthetic host). */
const MCP_AUTH_LOG_RECORD =
  '2027-01-01T15:52:11.467174Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when AuthRequired(AuthRequiredError { www_authenticate_header: "Bearer resource_metadata=\\"https://mcp.example.com/.well-known/oauth-protected-resource\\"" })';

describe('diagnostic log records', () => {
  it.each([
    MCP_AUTH_LOG_RECORD,
    '2027-01-01T15:52:11Z  WARN session{id=7}: codex_rmcp_client::rmcp_client: 401 Unauthorized',
    '2027-01-01T15:52:11.1+00:00 ERROR codex_core: login required for mcp.example.com',
    '2027-01-01T15:52:11Z DEBUG codex_core::config: not logged in to mcp.example.com',
    'ERROR rmcp::transport::worker: AuthRequired: not logged in to https://mcp.example.com',
    'INFO session: codex_core::mcp: starting mcp.example.com',
    '  2027-01-01T15:52:11Z TRACE rmcp: indented record',
    // Spans whose fields are separated by spaces, chained spans and nested braces.
    'ERROR turn{id=1 model=x}: codex_core::turn: not logged in to mcp.example.com',
    'WARN turn{id=1 model=x}:mcp{server="docs" url=https://mcp.example.com}: rmcp::transport: 401 Unauthorized',
    'ERROR request{body=Body { len: 2 } attempt=1}: codex_core::client: login required',
  ])('recognises %j as a log record', (line) => {
    expect(isDiagnosticLogRecord(line)).toBe(true);
  });

  it.each([
    'Error: Not logged in',
    'Not logged in',
    'ERROR: {"status":401,"error":{"message":"Credentials expired"}}',
    'ERROR: The usage limit has been reached',
    'ERROR something failed: without a module path',
    'ERROR config{a b}: without a module path',
    'error: unexpected argument --foo',
    'error turn{id=1 model=x}: codex_core::turn: lowercase is not a level',
    'Logged in using ChatGPT',
    'API Error: 401 Authentication failed',
    'Reading prompt from stdin...',
    '2027-01-01 is not a record',
    '2027-01-01T15:52:11Z Not logged in',
    '',
  ])('keeps %j as output', (line) => {
    expect(isDiagnosticLogRecord(line)).toBe(false);
  });

  it('removes only the log records and keeps every other line in order', () => {
    expect(
      withoutDiagnosticLogRecords(
        `Reading prompt from stdin...\r\n${MCP_AUTH_LOG_RECORD}\nError: Not logged in\n`,
      ),
    ).toBe('Reading prompt from stdin...\nError: Not logged in\n');
    expect(withoutDiagnosticLogRecords(MCP_AUTH_LOG_RECORD)).toBe('');
  });

  it('treats the lines that continue a record as part of it', () => {
    // A Rust `anyhow` error chain: its cause lines are indented, blank or `Caused by:`.
    const chain = [
      '2027-01-01T15:52:11.467174Z ERROR codex_core::mcp_connection_manager: MCP client for docs failed to start',
      '',
      'Caused by:',
      '    0: handshaking with MCP server failed',
      '    1: HTTP status client error (401 Unauthorized) for url (https://mcp.example.com/mcp)',
      '\t2: not logged in',
    ].join('\r\n');
    expect(withoutDiagnosticLogRecords(chain)).toBe('');
    // The first line that is not indented, blank or `Caused by:` ends the record.
    expect(
      withoutDiagnosticLogRecords(
        `Reading prompt from stdin...\n${chain}\nError: Not logged in\n  hint: run codex login\n`,
      ),
    ).toBe('Reading prompt from stdin...\nError: Not logged in\n  hint: run codex login\n');
    // Indented and `Caused by:` lines with no record before them are output like any other.
    expect(withoutDiagnosticLogRecords('Caused by:\n    1: 401 Unauthorized')).toBe(
      'Caused by:\n    1: 401 Unauthorized',
    );
  });
});
