import { randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, posix } from 'node:path';
import {
  cliFailureState,
  readinessDetail,
  readinessFailure,
  readinessMessage,
  withoutDiagnosticLogRecords,
} from '@graphgoblin/domain';
import type { HarnessReadinessState, PromptSubmission } from '@graphgoblin/contracts';
import type {
  HarnessEvent,
  HarnessPreflight,
  HarnessPort,
  HarnessResult,
  HarnessSession,
  HarnessStartRequest,
} from '@graphgoblin/engine';
import { subscriptionEnvironment } from './environment.js';
import { ClaudeHarnessError, abortError } from './errors.js';
import {
  claudeLaunch,
  claudePolicy,
  isQualifiedClaudePlatform,
  launchArgs,
  policyArgs,
  resolvedClaudeSettings,
  CLAUDE_MODEL,
  SUPPRESSION_ARGS,
  type ClaudePolicy,
} from './policy.js';
import {
  ClaudeAccumulator,
  JsonLines,
  authCategory,
  validClaudeSessionId,
  installedClaudeVersion,
  verifyInstalledCapabilities,
  claudeGateInput,
  claudeInput,
  claudePromptRecord,
} from './protocol.js';
import {
  declaredCollisions,
  exclusionSettings,
  launchEnvironment,
  managedSettingsFiles,
  mcpStartupMs,
  oversizedLaunch,
  ownPluginExclusions,
  sweepStaleMcpConfigs,
  writeMcpConfig,
  type McpConfigFile,
} from './tool-access.js';
import {
  runClaudeProcess,
  type ClaudeCliRunner,
  type ClaudeProcessResult,
  type ClaudeStartRefusal,
} from './process.js';
import { EventQueue } from './queue.js';
import { claudeModelCapabilities } from './models.js';
import { discoverPosixClaude, type ClaudeDiscoverySeams } from './discovery.js';
export interface ClaudeHarnessOptions {
  /** User-installed native executable; never installed, downloaded, or substituted by this adapter. */
  binary?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  preflightTimeoutMs?: number;
  maxOutputBytes?: number;
  /** Deterministic process transport injection; no provider call is needed for unit tests. */
  runner?: ClaudeCliRunner;
  /** POSIX discovery observations; injected in tests. */
  discovery?: ClaudeDiscoverySeams;
  /** Admin-managed Claude settings files read for plugin exclusion; injected in tests. */
  managedSettings?: readonly string[];
  /** Extra wait beyond the MCP startup timeout before a gated turn gives up; injected in tests. */
  mcpGateSlackMs?: number;
  /** Folder for private MCP configuration and the stale-folder sweep; injected in tests. */
  temporaryDirectory?: string;
}
/** Slack beyond the MCP startup timeout for the CLI to report MCP status before the prompt. */
const MCP_GATE_SLACK_MS = 30_000;
export interface ClaudeHarnessPreflight extends HarnessPreflight {
  authMethod: 'claude.ai' | null;
  supportedPolicies: ClaudePolicy[];
}
function failureState(error: unknown): Exclude<HarnessReadinessState, 'ready'> {
  const failure = error;
  if (!(failure instanceof ClaudeHarnessError)) return 'unknown';
  switch (failure.code) {
    case 'HARNESS_NOT_INSTALLED':
      return 'cli-missing';
    case 'HARNESS_CLI_INCOMPATIBLE':
    case 'HARNESS_UNSUPPORTED_POLICY':
      return 'cli-incompatible';
    case 'HARNESS_NOT_AUTHENTICATED':
      return 'auth';
    case 'HARNESS_QUOTA_EXHAUSTED':
      return 'quota';
    case 'HARNESS_TRANSPORT_FAILED':
      return 'transport';
    default:
      return 'unknown';
  }
}
/** Fresh names tried before a run of name collisions fails the check. */
const PROBE_DIRECTORY_ATTEMPTS = 4;
/**
 * A fresh, exclusively created, empty directory for the version, help and auth checks. Not
 * `fs.mkdtemp`: on Windows it hands its prefix to the OS without the long-path namespace and fails
 * with ENAMETOOLONG from 248 characters (247 still works), while `mkdir` and starting the CLI there
 * still work up to the 258-character working-directory limit (#102,
 * docs/qa/2026-10-19-wp-f5-launch-diagnosis.md). A name that already exists is never reused or
 * removed; a few fresh names are tried instead.
 */
async function probeDirectory(): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const directory = join(tmpdir(), `gg-claude-probe-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(directory, { mode: 0o700 });
      return directory;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        attempt === PROBE_DIRECTORY_ATTEMPTS
      )
        throw error;
    }
  }
}
/** Windows starts no process in a working directory longer than this (#102, #364). */
const WINDOWS_WORKING_DIRECTORY_LIMIT = 258;
/**
 * A check whose process the runner established as refused at start or whose output was lost
 * (#364). It is not an option failure, so the help check keeps its fixed detail. Module-private:
 * callers see an ordinary `HARNESS_TURN_FAILED` with the same message and retriability.
 */
class CheckProcessFailure extends ClaudeHarnessError {
  constructor(message: string) {
    super('HARNESS_TURN_FAILED', message);
  }
}
/**
 * A refused start, worded from what the runner established (#364). A spawn `ENOENT` alone does not
 * say whether the executable or the working directory failed, so only an established absence is
 * reported as a missing CLI, and only the turn's own working directory is configuration; the
 * temporary check folder is not. Otherwise the cause stays unknown: the message names both
 * operands, or the Windows limit as a fact about the path's length. Messages are fixed text.
 */
function startFailure(
  code: NonNullable<ClaudeProcessResult['spawnCode']>,
  refusal: ClaudeStartRefusal | undefined,
  cwd: string,
  probe: boolean,
  platform: NodeJS.Platform,
): ClaudeHarnessError {
  if (refusal === 'executable-missing')
    return new ClaudeHarnessError(
      'HARNESS_NOT_INSTALLED',
      // POSIX searches PATH and the documented locations unless GG_CLAUDE_BINARY names a file.
      platform !== 'win32'
        ? probe
          ? 'Claude CLI was not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY.'
          : 'The Claude executable was not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY; install the Claude CLI or set GG_CLAUDE_BINARY'
        : probe
          ? 'Claude CLI was not found at the configured path.'
          : 'The Claude executable was not found at its configured path; install the Claude CLI or correct its path',
    );
  if (refusal) {
    const state = refusal === 'working-directory-missing' ? 'does not exist' : 'is not a folder';
    return probe
      ? new CheckProcessFailure(
          `Claude CLI could not be started because its temporary check folder ${state}.`,
        )
      : new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          `Claude could not be started because the working directory ${state}; check the working directory setting`,
        );
  }
  const limit = WINDOWS_WORKING_DIRECTORY_LIMIT;
  // Only Windows refuses a start for the working directory's length.
  const long = platform === 'win32' && resolve(cwd).length > limit;
  if (probe)
    return new CheckProcessFailure(
      long
        ? `Claude CLI could not be started (${code}) from its temporary check folder, whose path (from TEMP or TMP) is longer than the ${limit} characters Windows allows for a working directory.`
        : `Claude CLI could not be started (${code}).`,
    );
  return new ClaudeHarnessError(
    'HARNESS_TURN_FAILED',
    long
      ? `Claude could not be started (${code}); the working directory path is longer than the ${limit} characters Windows allows`
      : `Claude could not be started (${code}); check the Claude executable's path and permissions and the working directory`,
  );
}
/**
 * Turns and no-turn probes share the failure order. A probe's messages are single detail
 * sentences about the check (preflight adds the one next step).
 */
function checkOutcome(
  result: ClaudeProcessResult,
  signal: AbortSignal,
  cwd: string,
  probe: boolean,
  platform: NodeJS.Platform,
): void {
  if (result.terminationUnconfirmed)
    throw new ClaudeHarnessError(
      'HARNESS_TERMINATION_UNCONFIRMED',
      probe
        ? 'Claude CLI check process did not confirm that it stopped.'
        : 'Claude process termination was not confirmed; stop the installed CLI before retrying',
    );
  if (signal.aborted || result.aborted) throw abortError();
  if (result.spawnCode)
    throw startFailure(result.spawnCode, result.startRefusal, cwd, probe, platform);
  if (result.timedOut)
    throw new ClaudeHarnessError(
      'HARNESS_TIMEOUT',
      probe ? 'Claude CLI did not answer before the check deadline.' : 'Claude process timed out',
      true,
    );
  if (result.overflow)
    throw new ClaudeHarnessError(
      'HARNESS_OUTPUT_LIMIT',
      probe
        ? 'Claude CLI printed more output than the check accepts.'
        : 'Claude process output exceeded the configured limit',
    );
  if (result.callbackError) throw result.callbackError;
  // Lost check output is incomplete evidence: no state is inferred from its stdout or stderr.
  if (probe && result.outputFailed)
    throw new CheckProcessFailure('Claude CLI check output could not be read.');
  if (probe && result.exitCode !== 0 && result.failureState && result.failureState !== 'unknown') {
    const codes: Partial<
      Record<HarnessReadinessState, ConstructorParameters<typeof ClaudeHarnessError>[0]>
    > = {
      auth: 'HARNESS_NOT_AUTHENTICATED',
      quota: 'HARNESS_QUOTA_EXHAUSTED',
      transport: 'HARNESS_TRANSPORT_FAILED',
      'cli-incompatible': 'HARNESS_CLI_INCOMPATIBLE',
    };
    throw new ClaudeHarnessError(
      codes[result.failureState] ?? 'HARNESS_TURN_FAILED',
      readinessDetail('claude', result.failureState),
      result.failureState === 'transport',
    );
  }
  if (probe && (result.stdinFailed || result.exitCode !== 0))
    throw new ClaudeHarnessError(
      'HARNESS_TURN_FAILED',
      result.exitCode === null
        ? 'Claude CLI check stopped without an exit code.'
        : `Claude CLI check exited with code ${result.exitCode}.`,
    );
  if (result.stdinFailed || result.outputFailed || result.exitCode !== 0)
    throw new ClaudeHarnessError('HARNESS_TURN_FAILED', 'Claude turn failed');
}
/** Structural current HarnessPort implementation; additive HarnessId integration follows the issue 98 cutover. */
export class ClaudeHarness implements HarnessPort {
  readonly id = 'claude' as const;
  private readonly runner: ClaudeCliRunner;
  private readonly platform: NodeJS.Platform;
  private readonly environment: NodeJS.ProcessEnv;
  constructor(private readonly options: ClaudeHarnessOptions = {}) {
    this.runner = options.runner ?? runClaudeProcess;
    this.platform = options.platform ?? process.platform;
    this.environment = subscriptionEnvironment(options.env ?? process.env, this.platform);
    // Keep discovery, managed tool checks and the CLI on the same service account.
    if (this.platform === 'linux' && this.environment.HOME === undefined) {
      try {
        this.environment.HOME = homedir();
      } catch {
        // A service UID without a home should fail harness inspection, not gateway construction.
      }
    }
    for (const value of [options.preflightTimeoutMs, options.maxOutputBytes])
      if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0))
        throw new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          'Claude process bounds must be positive integers',
        );
  }
  /**
   * The configured executable, else the platform's discovery. Windows keeps its fixed native
   * installer path. Linux and macOS search on every check and turn, so an install or upgrade after the
   * gateway started is picked up without a restart (#813).
   */
  private binary(): string {
    if (this.options.binary) {
      if (this.platform === 'linux' && !posix.isAbsolute(this.options.binary))
        throw new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          'GG_CLAUDE_BINARY must be an absolute path on Linux',
        );
      return this.options.binary;
    }
    if (this.platform === 'win32')
      return join(
        this.options.env?.USERPROFILE ?? process.env.USERPROFILE ?? homedir(),
        '.local',
        'bin',
        'claude.exe',
      );
    const env = this.platform === 'linux' ? this.environment : (this.options.env ?? process.env);
    // An unset HOME asks os.homedir() for the account's home; a set but empty HOME stays empty
    // there too. Discovery never searches a home that is not absolute.
    return discoverPosixClaude(
      this.platform === 'linux' ? 'linux' : 'darwin',
      env.PATH,
      env.HOME || homedir(),
      this.options.discovery,
    ).binary;
  }
  private supportedPolicies(): ClaudePolicy[] {
    return (['read-only', 'danger-full-access'] as const).map((sandbox) =>
      claudePolicy({ sandbox, approval: 'never' }, this.platform),
    );
  }
  private async inspect(
    signal: AbortSignal,
    launchPolicy = false,
  ): Promise<{
    facts: ClaudeHarnessPreflight;
    failures: unknown[];
    /** The executable every check used; a turn launches this same file. */
    binary: string;
  }> {
    const facts: ClaudeHarnessPreflight = {
      state: 'unknown',
      ok: false,
      problems: [],
      authMethod: null,
      models: claudeModelCapabilities(),
      supportedPolicies: [],
    };
    const failures: unknown[] = [];
    // Platforms without a qualified launch policy cannot execute this native adapter.
    facts.supportedPolicies = this.supportedPolicies();
    if (this.platform === 'linux' && !posix.isAbsolute(this.environment.HOME ?? ''))
      throw new ClaudeHarnessError(
        'HARNESS_INVALID_CONFIGURATION',
        'The Linux Claude account needs an absolute HOME',
      );
    const binary = this.binary();
    const cwd = await probeDirectory();
    const run = async (args: string[], authStatus = false): Promise<string> => {
      if (signal.aborted) throw abortError();
      const result = await this.runner({
        binary,
        args,
        cwd,
        env: this.environment,
        signal,
        timeoutMs: this.options.preflightTimeoutMs ?? 15000,
        maxOutputBytes: 128 * 1024,
        classifyDiagnostics: true,
      });
      // Auth status can confirm sign-out in JSON or text, even on exit 0. Interpret it only here;
      // timeout/start/termination failures remain authoritative and turn output is never inferred.
      let auth: unknown;
      if (authStatus) {
        try {
          auth = JSON.parse(result.stdout);
        } catch {
          /* No structured status. */
        }
      }
      let signOutDetail: string | undefined;
      if (
        typeof auth === 'object' &&
        auth !== null &&
        (('loggedIn' in auth && auth.loggedIn === false) ||
          ('authMethod' in auth &&
            typeof auth.authMethod === 'string' &&
            auth.authMethod !== '' &&
            auth.authMethod !== 'claude.ai'))
      ) {
        signOutDetail =
          'loggedIn' in auth && auth.loggedIn === false
            ? 'Claude is not signed in.'
            : 'Claude is not signed in with a Claude.ai account.';
      }
      // Sign-out text inside a diagnostic log record, such as an MCP server's, is not Claude's.
      if (
        authStatus &&
        (signOutDetail ||
          /\bnot logged in\b/i.test(withoutDiagnosticLogRecords(result.stdout)) ||
          result.notLoggedIn)
      ) {
        checkOutcome({ ...result, exitCode: 0 }, signal, cwd, true, this.platform);
        facts.authenticated = false;
        throw new ClaudeHarnessError(
          'HARNESS_NOT_AUTHENTICATED',
          signOutDetail ?? 'Claude is not signed in.',
        );
      }
      // This path runs version/help/auth only; stdout cannot be a model response.
      // Recognised stderr is the CLI's primary error evidence, including conflicts with stdout.
      // An unrelated warning must not hide a recognised stdout failure. Turn stdout is untouched.
      checkOutcome(
        {
          ...result,
          failureState:
            !result.failureState || result.failureState === 'unknown'
              ? cliFailureState(result.stdout)
              : result.failureState,
        },
        signal,
        cwd,
        true,
        this.platform,
      );
      return result.stdout;
    };
    try {
      const versionText = await run([...SUPPRESSION_ARGS, '--version']);
      const version = installedClaudeVersion(versionText);
      if (version !== undefined) facts.version = version;
      // --max-turns is a hidden CLI option. Parse it alongside --help without starting a turn.
      let help: string;
      try {
        help = await run([...SUPPRESSION_ARGS, '--max-turns', '1', '--help']);
      } catch (error) {
        // A rejected or failing option check names the version; timeouts and causes keep their
        // detail, as do a refused start and lost output, which say nothing about the options.
        if (
          error instanceof ClaudeHarnessError &&
          !(error instanceof CheckProcessFailure) &&
          (error.code === 'HARNESS_CLI_INCOMPATIBLE' || error.code === 'HARNESS_TURN_FAILED')
        )
          throw new ClaudeHarnessError(
            error.code,
            `Claude CLI ${version ?? '(unknown version)'} failed the --max-turns/--help check.`,
            error.retriable,
          );
        throw error;
      }
      verifyInstalledCapabilities(versionText, help);
    } catch (error) {
      failures.push(error);
    }
    // Login is a separate fact, even when the CLI version or policy flags are unsupported.
    try {
      const auth = await run([...SUPPRESSION_ARGS, 'auth', 'status', '--json'], true);
      facts.authMethod = authCategory(auth);
      if (facts.authMethod === null)
        throw new ClaudeHarnessError('HARNESS_TURN_FAILED', readinessDetail('claude', 'unknown'));
      facts.authenticated = true;
    } catch (error) {
      if (failureState(error) === 'auth') facts.authenticated = false;
      failures.push(error);
    }
    if (launchPolicy && !failures.length) {
      // The qualified native shouldQuery:false path emits init and a zero-turn result without
      // inference. Use the turn's own accumulator, not a second interpretation of launch policy.
      for (const policy of facts.supportedPolicies) {
        try {
          const accumulator = new ClaudeAccumulator({
            policy,
            model: CLAUDE_MODEL,
            effort: 'low',
            mode: 'fresh',
            probe: true,
          });
          const parser = new JsonLines();
          const result = await this.runner({
            binary,
            args: [
              ...policyArgs(policy),
              '--model',
              CLAUDE_MODEL,
              '--effort',
              'low',
              '--output-format',
              'stream-json',
              '--verbose',
              '--input-format',
              'stream-json',
              '--no-session-persistence',
              '--print',
            ],
            cwd,
            env: this.environment,
            stdin: claudeInput('', true),
            signal,
            timeoutMs: this.options.preflightTimeoutMs ?? 15000,
            maxOutputBytes: 1024 * 1024,
            classifyDiagnostics: true,
          });
          checkOutcome(result, signal, cwd, true, this.platform);
          for (const record of parser.push(Buffer.from(result.stdout))) accumulator.push(record);
          for (const record of parser.finish()) accumulator.push(record);
          accumulator.finish();
        } catch (error) {
          failures.push(error);
          break;
        }
      }
    }
    try {
      await rm(cwd, { recursive: true, force: true });
    } catch {
      // Cleanup must not hide a still-running native process or another prerequisite failure.
      if (!failures.length)
        failures.push(
          new ClaudeHarnessError(
            'HARNESS_TURN_FAILED',
            'Claude readiness check could not remove its temporary folder.',
          ),
        );
    }
    facts.ok = failures.length === 0;
    facts.state = facts.ok ? 'ready' : failureState(failures[0]);
    // One problem per failure: its own detail sentence and the action for its state.
    // Anything other than a typed harness error keeps the generic detail, never its message.
    facts.problems = [
      ...new Set(
        failures.map((error) =>
          readinessMessage(
            'claude',
            failureState(error),
            error instanceof ClaudeHarnessError ? error.message : undefined,
          ),
        ),
      ),
    ];
    return { facts, failures, binary };
  }
  /** Private MCP folders a stopped gateway left behind, swept once per harness and per preflight. */
  private swept: Promise<unknown> | undefined;
  private sweep(): Promise<unknown> {
    return sweepStaleMcpConfigs(this.options.temporaryDirectory).catch(() => 0);
  }
  async preflight(): Promise<ClaudeHarnessPreflight> {
    this.swept = this.sweep();
    await this.swept;
    try {
      return (await this.inspect(new AbortController().signal, true)).facts;
    } catch (error) {
      return {
        ...readinessFailure('claude', failureState(error)),
        authMethod: null,
        models: claudeModelCapabilities(),
        supportedPolicies: isQualifiedClaudePlatform(this.platform) ? this.supportedPolicies() : [],
      };
    }
  }
  start(request: HarnessStartRequest, signal: AbortSignal): HarnessSession {
    return this.turn(request, signal);
  }
  resume(sessionId: string, request: HarnessStartRequest, signal: AbortSignal): HarnessSession {
    return this.turn(request, signal, sessionId);
  }
  private turn(
    request: HarnessStartRequest,
    signal: AbortSignal,
    resumeId?: string,
  ): HarnessSession {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    const queue = new EventQueue<HarnessEvent>();
    let closed = false;
    let resolveId!: (id: string) => void, rejectId!: (error: unknown) => void;
    const sessionId = new Promise<string>((resolve, reject) => {
      resolveId = resolve;
      rejectId = reject;
    });
    sessionId.catch(() => undefined);
    const pump = async (): Promise<HarnessResult> => {
      let detectedVersion: string | undefined;
      let delivery: PromptSubmission = 'definitely-not-submitted';
      let accepted = false;
      let initialized = false;
      let mcpConfig: McpConfigFile | undefined;
      let gateTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (controller.signal.aborted) throw abortError();
        if (resumeId !== undefined && !validClaudeSessionId(resumeId))
          throw new ClaudeHarnessError(
            'HARNESS_INVALID_CONFIGURATION',
            'Claude resume requires a valid native session id',
          );
        // #715: the turn's tool access, web tools and instructions; anything this launch cannot
        // apply is refused here, before any CLI work.
        const launch = claudeLaunch(request.options, request.tools, this.platform);
        const policy = launch.policy;
        if (request.instructions?.includes('\0'))
          throw new ClaudeHarnessError(
            'HARNESS_INVALID_CONFIGURATION',
            'Claude step instructions must not contain a NUL character',
          );
        const settings = resolvedClaudeSettings(request);
        // GraphGoblin's own plugin stays off inside inherited loop turns (ADR-0096 §2), and a
        // declared server may not silently replace a configured one of the same name. Both read
        // only the user scope and managed policy, the configuration an inherited launch loads.
        let excluded: string[] = [];
        if (launch.configured === 'inherit') {
          const sources = {
            home: this.platform === 'win32' ? this.environment.USERPROFILE : this.environment.HOME,
            managed: this.options.managedSettings ?? (await managedSettingsFiles(this.platform)),
          };
          excluded = await ownPluginExclusions(sources);
          const collisions = await declaredCollisions(sources, launch.declared);
          if (collisions.length)
            throw new ClaudeHarnessError(
              'HARNESS_INVALID_CONFIGURATION',
              `Claude declared MCP server ${collisions[0]} collides with a configured MCP server of the same name; rename the gateway server`,
            );
        }
        if (controller.signal.aborted) throw abortError();
        const inspection = await this.inspect(controller.signal);
        if (!inspection.facts.ok) throw inspection.failures[0];
        detectedVersion = inspection.facts.version;
        const servers = request.tools.mcpServers;
        // Declared servers gate the prompt: it is written only after they all report connected.
        const gated = servers.length > 0;
        const accumulator = new ClaudeAccumulator({
          policy,
          access: launch,
          ...(gated ? { gate: true as const } : {}),
          model: settings.model,
          effort: settings.effort,
          mode: resumeId ? 'resumed' : 'fresh',
          ...(resumeId ? { resumeId } : {}),
          ...(request.turn.outputSchema ? { schema: request.turn.outputSchema } : {}),
        });
        let releasePrompt: ((text: string | undefined) => void) | undefined;
        let refusePrompt: ((error: ClaudeHarnessError) => void) | undefined;
        const heldPrompt = gated
          ? new Promise<string | undefined>((resolve, reject) => {
              releasePrompt = resolve;
              refusePrompt = reject;
            })
          : undefined;
        heldPrompt?.catch(() => undefined);
        let released = !gated;
        const parser = new JsonLines();
        let completionEvents: HarnessEvent[] = [];
        const accept = (record: Record<string, unknown>): void => {
          // Native missing-session refusals can precede init (CLI 2.1.304). They are not
          // turn output. Await the fixed stderr refusal; never retain the provider error body.
          if (
            !initialized &&
            !accepted &&
            record.type === 'result' &&
            record.is_error === true &&
            record.num_turns === 0
          )
            return;
          const events = accumulator.push(record);
          if (!released && accumulator.gateOpen) {
            released = true;
            clearTimeout(gateTimer);
            delivery = 'delivery-uncertain';
            releasePrompt!(claudePromptRecord(request.turn.prompt));
          }
          if (events.some((event) => event.type === 'session')) initialized = true;
          if (events.some((event) => event.type === 'submitted')) accepted = true;
          if (record.type === 'result') {
            // A validated result proves consumption even while the CLI is still alive.
            // Persist that evidence now; usage/completion remain gated by process outcome.
            completionEvents = [];
            for (const event of events) {
              if (event.type === 'submitted') queue.push(event);
              else completionEvents.push(event);
            }
            return;
          }
          for (const event of events) {
            if (event.type === 'session') resolveId(event.sessionId);
            queue.push(event);
          }
        };
        if (gated) {
          this.swept ??= this.sweep();
          await this.swept;
          mcpConfig = await writeMcpConfig(servers, this.options.temporaryDirectory);
        }
        if (controller.signal.aborted) throw abortError();
        const args = [
          ...launchArgs(launch, {
            ...(mcpConfig ? { mcpConfig: mcpConfig.path } : {}),
            ...(excluded.length ? { settings: exclusionSettings(excluded) } : {}),
            ...(request.instructions === undefined ? {} : { instructions: request.instructions }),
          }),
          '--model',
          settings.model,
          '--effort',
          settings.effort,
          '--output-format',
          'stream-json',
          '--verbose',
          ...(resumeId ? ['--resume', resumeId] : []),
          ...(request.turn.outputSchema
            ? ['--json-schema', JSON.stringify(request.turn.outputSchema)]
            : []),
          '--input-format',
          'stream-json',
          '--print',
        ];
        const env = { ...this.environment, ...launchEnvironment(launch, servers) };
        // A launch the operating system would refuse is a clear refusal, before any process.
        const oversized = oversizedLaunch(inspection.binary, args, env, this.platform);
        if (oversized) throw oversized;
        if (gated)
          gateTimer = setTimeout(
            () =>
              refusePrompt!(
                new ClaudeHarnessError(
                  'HARNESS_TIMEOUT',
                  'Claude declared MCP servers did not report their status before the startup deadline',
                  true,
                ),
              ),
            mcpStartupMs(servers) + (this.options.mcpGateSlackMs ?? MCP_GATE_SLACK_MS),
          );
        else delivery = 'delivery-uncertain';
        const result = await this.runner(
          {
            binary: inspection.binary,
            args,
            cwd: request.workingDirectory,
            env,
            ...(gated
              ? { stdin: claudeGateInput(), heldStdin: heldPrompt! }
              : { stdin: claudeInput(request.turn.prompt) }),
            signal: controller.signal,
            timeoutMs: null,
            maxOutputBytes: this.options.maxOutputBytes ?? 4 * 1024 * 1024,
          },
          (chunk) => {
            for (const record of parser.push(chunk)) accept(record);
          },
        );
        clearTimeout(gateTimer);
        if (result.spawnCode || !released) delivery = 'definitely-not-submitted';
        // Refusal diagnostics must never conceal an unconfirmed process or a transport cutoff.
        if (
          result.terminationUnconfirmed ||
          result.aborted ||
          result.timedOut ||
          result.overflow ||
          result.outputFailed ||
          result.callbackError
        )
          checkOutcome(result, controller.signal, request.workingDirectory, false, this.platform);
        if (!accepted && result.turnRejection) {
          delivery =
            result.turnRejection === 'session-missing'
              ? 'session-missing'
              : 'definitely-not-submitted';
          if (result.turnRejection === 'session-missing')
            throw new ClaudeHarnessError(
              'HARNESS_SESSION_MISSING',
              'The recorded Claude conversation was not found',
            );
          if (result.turnRejection === 'auth')
            throw new ClaudeHarnessError(
              'HARNESS_NOT_AUTHENTICATED',
              'Claude requires authentication before submitting this turn',
            );
        }
        checkOutcome(result, controller.signal, request.workingDirectory, false, this.platform);
        if (!released)
          throw new ClaudeHarnessError(
            'HARNESS_TURN_FAILED',
            'Claude stopped before reporting the status of its declared MCP servers',
          );
        for (const record of parser.finish()) accept(record);
        const completed = accumulator.finish();
        for (const event of completionEvents) queue.push(event);
        return completed;
      } catch (error) {
        const failure =
          error instanceof ClaudeHarnessError && error.code === 'HARNESS_TERMINATION_UNCONFIRMED'
            ? error
            : controller.signal.aborted
              ? abortError()
              : error instanceof ClaudeHarnessError
                ? error.code === 'HARNESS_PROTOCOL_ERROR' && detectedVersion !== undefined
                  ? new ClaudeHarnessError(
                      error.code,
                      `Claude CLI ${detectedVersion}: required capability stream-json protocol verification failed: ${error.message}`,
                      error.retriable,
                    )
                  : error.code === 'HARNESS_UNSUPPORTED_POLICY' && detectedVersion !== undefined
                    ? new ClaudeHarnessError(
                        error.code,
                        `Claude CLI ${detectedVersion}: required capability effective launch policy verification failed: ${error.message}`,
                        error.retriable,
                      )
                    : error
                : new ClaudeHarnessError('HARNESS_TURN_FAILED', 'Claude turn failed');
        rejectId(failure);
        if (failure instanceof ClaudeHarnessError)
          queue.push({
            type: 'error',
            code: failure.code,
            message: failure.message,
            retriable: failure.retriable,
            submission: delivery,
          });
        throw failure;
      } finally {
        clearTimeout(gateTimer);
        // The private server configuration never outlives the turn, whatever its outcome.
        await mcpConfig?.dispose();
        closed = true;
        signal.removeEventListener('abort', abort);
        queue.close();
      }
    };
    const result = pump();
    result.catch(() => undefined);
    let cancellation: Promise<void> | undefined;
    return {
      sessionId,
      events: queue,
      result,
      cancel: () => {
        if (closed)
          return result.then(
            () => undefined,
            (error: unknown) => {
              if (
                error instanceof ClaudeHarnessError &&
                error.code === 'HARNESS_TERMINATION_UNCONFIRMED'
              )
                throw error;
            },
          );
        cancellation ??= (async () => {
          controller.abort();
          await result.catch((error: unknown) => {
            if (
              error instanceof ClaudeHarnessError &&
              error.code === 'HARNESS_TERMINATION_UNCONFIRMED'
            )
              throw error;
          });
        })();
        return cancellation;
      },
    };
  }
}
