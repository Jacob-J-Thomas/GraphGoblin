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
  ])('recognises %j as a log record', (line) => {
    expect(isDiagnosticLogRecord(line)).toBe(true);
  });

  it.each([
    'Error: Not logged in',
    'Not logged in',
    'ERROR: {"status":401,"error":{"message":"Credentials expired"}}',
    'ERROR something failed: without a module path',
    'error: unexpected argument --foo',
    'Logged in using ChatGPT',
    'API Error: 401 Authentication failed',
    'Reading prompt from stdin...',
    '2027-01-01 is not a record',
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
});
