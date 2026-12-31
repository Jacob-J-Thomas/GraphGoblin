import {
  Codex,
  type CodexOptions,
  type ThreadEvent,
  type ThreadOptions,
  type TurnOptions,
} from '@openai/codex-sdk';
import {
  machineNeeds,
  turnConfig,
  type MachineNeeds,
  type MachineTools,
  type ToolPlan,
} from './tools.js';
import { launchArgs, oversizedLaunch } from './launch.js';

/** The slice of the SDK's `Thread` the harness uses. Tests substitute a fixture replayer. */
export interface CodexThreadLike {
  runStreamed(
    input: string,
    options?: TurnOptions,
  ): Promise<{ events: AsyncIterable<ThreadEvent | { type: string }> }>;
}

/** The slice of the SDK's `Codex` client the harness uses. */
export interface CodexClientLike {
  startThread(options?: ThreadOptions): CodexThreadLike;
  resumeThread(id: string, options?: ThreadOptions): CodexThreadLike;
}

/**
 * Builds the client for one turn. `options.config` is the turn's machine-independent
 * configuration; `tools` is the plan it came from, for a client that completes it per turn.
 */
export type CodexClientFactory = (options: CodexOptions, tools: ToolPlan) => CodexClientLike;

/** The read-only listings a turn in this working directory needs (`inspectMachine`). */
export type MachineInspector = (
  workingDirectory: string | undefined,
  signal: AbortSignal | undefined,
  needs: MachineNeeds,
) => Promise<MachineTools>;

/**
 * The SDK client for real turns (ADR-0096). Before each turn it reads what the tool plan needs
 * from the machine's Codex configuration and completes the configuration with it (`turnConfig`):
 * standalone servers switched off for an isolated turn, declared server names checked, and
 * GraphGoblin's own plugin switched off. A launch the operating system would refuse is refused
 * before the SDK spawns it (`oversizedLaunch`). Constructing it, or a thread, spawns nothing; a
 * turn's start follows the listings.
 */
export function toolClient(
  options: CodexOptions,
  plan: ToolPlan,
  inspect: MachineInspector,
): CodexClientLike {
  const thread = (
    threadOptions: ThreadOptions | undefined,
    resumeId: string | undefined,
    open: (client: Codex) => CodexThreadLike,
  ): CodexThreadLike => ({
    async runStreamed(input, turnOptions) {
      const signal = turnOptions?.signal;
      const machine = await inspect(threadOptions?.workingDirectory, signal, machineNeeds(plan));
      signal?.throwIfAborted();
      const config = turnConfig(plan, machine);
      const args = launchArgs(
        config,
        threadOptions ?? {},
        resumeId,
        turnOptions?.outputSchema !== undefined,
      );
      const refusal = oversizedLaunch(
        options.codexPathOverride,
        args,
        options.env ?? process.env,
        process.platform,
      );
      if (refusal) throw refusal;
      return open(new Codex({ ...options, config })).runStreamed(input, turnOptions);
    },
  });
  return {
    startThread: (threadOptions) =>
      thread(threadOptions, undefined, (c) => c.startThread(threadOptions)),
    resumeThread: (id, threadOptions) =>
      thread(threadOptions, id, (c) => c.resumeThread(id, threadOptions)),
  };
}
