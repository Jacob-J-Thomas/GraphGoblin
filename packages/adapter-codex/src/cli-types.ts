export interface CliCommand {
  command: string;
  /** Arguments placed before the subcommand, e.g. the launcher script when running through node. */
  prefix: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface CliResult {
  code: number | null;
  /** stdout and stderr together, in arrival order: preflight reads diagnostics from either. */
  output: string;
  /** stdout alone, for machine-readable output (the MCP listing's JSON). */
  stdout: string;
  /**
   * Set when the process could not be started at all (missing binary, permissions), and for the
   * first failure of one that did start: its deadline or cancellation.
   */
  spawnError?: string;
  /**
   * After a deadline or cancellation, the child this call started did not close within
   * `CLI_CLEANUP_ALLOWANCE_MS`: it, or a process holding its output, may still be running.
   * `spawnError` keeps the first failure. A fact for callers, never text for a client.
   */
  terminationUnconfirmed?: true;
}

/** `signal` ends the call early (the per-turn MCP listing passes the turn's own signal). */
export type CliRunner = (
  cli: CliCommand,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<CliResult>;
