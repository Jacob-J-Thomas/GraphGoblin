import { randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Effort, JsonSchema, Usage } from '@graphgoblin/contracts';
import type { HarnessPort, ResolvedToolAccess, StructuredPort } from '@graphgoblin/engine';

export interface CodexStructuredOptions {
  /** Directory for calls that name none; default a fresh empty temporary directory per call. */
  workingDirectory?: string;
  /** Injected for tests. */
  tempDir?: () => Promise<{ path: string; cleanup: () => Promise<void> }>;
}

async function freshTempDir(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  // Like readiness probes, avoid mkdtemp's lower Windows path limit. Only a successful
  // exclusive mkdir grants cleanup ownership; a colliding directory is never reused.
  for (let attempt = 1; ; attempt += 1) {
    const path = join(tmpdir(), `gg-structured-${randomBytes(4).toString('hex')}`);
    try {
      await mkdir(path, { mode: 0o700 });
      return { path, cleanup: () => rm(path, { recursive: true, force: true }) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt === 4) throw error;
    }
  }
}

function parseLoose(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Tool access for a structured call whose caller passes none: today's `inherit`, no servers. */
const DEFAULT_TOOLS: ResolvedToolAccess = { configured: 'inherit', mcpServers: [] };

/**
 * `StructuredPort` over Codex: one fresh thread per call with an output schema, a read-only
 * sandbox, approval `never`, no network, and no web search for local commands. The call runs
 * through the harness with the tool access and instructions its caller resolved, applied exactly
 * as on inference turns (`tools.ts`, ADR-0096); a caller that passes none gets `inherit` with no
 * declared servers. Without a working directory it runs in an empty temporary directory, so the
 * model sees no project files. Schema validation stays with the engine.
 */
export class CodexStructured implements StructuredPort {
  constructor(
    private readonly harness: HarnessPort,
    private readonly options: CodexStructuredOptions = {},
  ) {}

  async complete(
    request: {
      prompt: string;
      schema: JsonSchema;
      model?: string;
      effort?: Effort;
      workingDirectory?: string;
      /** The caller's resolved tool access; `inherit` with no servers when absent. */
      tools?: ResolvedToolAccess;
      /** The caller's rendered instructions, sent as `developer_instructions`. */
      instructions?: string;
    },
    signal: AbortSignal,
  ): Promise<{ value: unknown; usage?: Usage }> {
    signal.throwIfAborted();
    const fixed = request.workingDirectory ?? this.options.workingDirectory;
    const temp = fixed ? undefined : await (this.options.tempDir ?? freshTempDir)();
    try {
      signal.throwIfAborted();
      const session = this.harness.start(
        {
          workingDirectory: fixed ?? (temp as { path: string }).path,
          ...(request.model ? { model: request.model } : {}),
          ...(request.effort ? { effort: request.effort } : {}),
          options: {
            sandbox: 'read-only',
            approval: 'never',
            networkAccess: false,
            webSearch: false,
          },
          tools: request.tools ?? DEFAULT_TOOLS,
          ...(request.instructions !== undefined ? { instructions: request.instructions } : {}),
          turn: { prompt: request.prompt, outputSchema: request.schema },
        },
        signal,
      );
      let cancellation: Promise<void> | undefined;
      let rejectAbort!: (reason: unknown) => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
      });
      const onAbort = () => {
        // cancel() owns the harness's bounded process shutdown. Wait for it before removing
        // the scratch directory; the engine independently settles its deadline immediately.
        cancellation ??= session.cancel();
        void cancellation.then(
          () => rejectAbort(signal.reason),
          (error: unknown) => rejectAbort(error),
        );
      };
      const work = async () => {
        // Drain events so the queue cannot grow unread. Observe result rejection immediately,
        // even if an external harness fails its result before closing the event iterator.
        void session.result.catch(() => undefined);
        for await (const event of session.events) void event;
        const result = await session.result;
        signal.throwIfAborted();
        return {
          value: result.structured !== undefined ? result.structured : parseLoose(result.finalText),
          usage: result.usage,
        };
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
      try {
        return await Promise.race([work(), aborted]);
      } finally {
        signal.removeEventListener('abort', onAbort);
        await cancellation;
      }
    } finally {
      await temp?.cleanup().catch(() => undefined);
    }
  }
}

export function createCodexStructured(
  harness: HarnessPort,
  options: CodexStructuredOptions = {},
): CodexStructured {
  return new CodexStructured(harness, options);
}
