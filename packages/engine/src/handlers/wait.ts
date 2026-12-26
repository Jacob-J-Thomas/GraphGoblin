import type { JsonValue, WaitSpec } from '@graphgoblin/contracts';
import { threadView } from '@graphgoblin/domain';
import { authoredFailure, renderAuthored } from '../authored-failure.js';
import { RunFailureError } from '../errors.js';
import type { NodeContext, NodeHandler } from '../handler.js';
import { makeMessage, messagePatch, outputPatch, toJson } from './common.js';

/**
 * The note a signal wake adds to the run's messages. It names the signal, quoted as JSON so a
 * name always reads unambiguously, then shows the payload:
 * - no payload (absent or `null`), or an empty string, which would otherwise end on a bare colon:
 *   `Signal "deploy" received.`
 * - any other string, as it is: `Signal "deploy" received: ship it`
 * - anything else, as JSON: `Signal "deploy" received: {"env":"prod"}`
 */
function signalNote(name: string, payload: JsonValue): string {
  const received = `Signal ${JSON.stringify(name)} received`;
  if (payload === null || payload === '') return `${received}.`;
  return `${received}: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}`;
}

function isoFromTemplate(ctx: NodeContext<'wait'>, rendered: string): string {
  const ms = Date.parse(rendered.trim());
  if (Number.isNaN(ms)) {
    throw authoredFailure(
      { nodeId: ctx.node.id, boundary: 'wait.timestamp' },
      { kind: 'timestamp' },
    );
  }
  return new Date(ms).toISOString();
}

export const waitHandler: NodeHandler<'wait'> = {
  kind: 'wait',
  async execute(ctx) {
    const { config } = ctx;
    const now = Date.parse(ctx.services.now());

    if (!ctx.wake) {
      let wait: Omit<WaitSpec, 'waitId' | 'startedSeq'>;
      switch (config.mode) {
        case 'input': {
          const view = threadView(ctx.thread) as unknown as Record<string, unknown>;
          wait = {
            nodeId: ctx.node.id,
            kind: 'input',
            prompt: await renderAuthored(
              { nodeId: ctx.node.id, boundary: 'wait.prompt' },
              config.prompt,
              view,
            ),
            ...(config.inputSchema ? { inputSchema: config.inputSchema } : {}),
          };
          break;
        }
        case 'duration': {
          const until = new Date(now + config.seconds * 1000).toISOString();
          wait = { nodeId: ctx.node.id, kind: 'timer', until };
          break;
        }
        case 'until': {
          const view = threadView(ctx.thread) as unknown as Record<string, unknown>;
          const until = isoFromTemplate(
            ctx,
            await renderAuthored(
              { nodeId: ctx.node.id, boundary: 'wait.timestamp' },
              config.timestamp,
              view,
            ),
          );
          wait = { nodeId: ctx.node.id, kind: 'timer', until };
          break;
        }
        case 'signal':
          wait = { nodeId: ctx.node.id, kind: 'signal', signalName: config.name };
          break;
      }
      if (config.timeoutSeconds !== undefined) {
        const deadline = new Date(now + config.timeoutSeconds * 1000);
        // Both deadlines are kept in the spec, so recovery can re-arm both (docs/05).
        wait = {
          ...wait,
          timeoutAt: deadline.toISOString(),
          ...(wait.until ? {} : { until: deadline.toISOString() }),
        };
      }
      return { kind: 'park', patch: [], wait };
    }

    await ctx.ports.timers.cancel(ctx.run.id);
    const at = ctx.services.now();
    switch (ctx.wake.reason) {
      case 'timeout':
        if (config.onTimeout === 'fail-run') {
          throw new RunFailureError(
            'WAIT_TIMEOUT',
            `wait node timed out after ${config.timeoutSeconds ?? 0}s`,
            { nodeId: ctx.node.id },
          );
        }
        return {
          kind: 'done',
          patch: outputPatch(ctx.thread, ctx.node.id, { timedOut: true }, at),
          route: 'out',
        };
      case 'input': {
        const payload = ctx.wake.payload ?? null;
        const content = typeof payload === 'string' ? payload : JSON.stringify(payload);
        return {
          kind: 'done',
          patch: [
            messagePatch(makeMessage(ctx, 'user', content, ['input'])),
            ...outputPatch(ctx.thread, ctx.node.id, payload, at),
          ],
          route: 'out',
        };
      }
      case 'signal': {
        const payload = ctx.wake.payload ?? null;
        // The name this node waits for, from the loop version pinned with the run. Only a signal
        // wait parks for a signal, recording this same name, and a signal wakes the run only when
        // its name matches, so this is the name the run waited on, also when a resumed run no
        // longer holds that park. The empty default only narrows the type.
        const name = config.mode === 'signal' ? config.name : '';
        return {
          kind: 'done',
          patch: [
            messagePatch(makeMessage(ctx, 'note', signalNote(name, payload), ['signal'])),
            ...outputPatch(ctx.thread, ctx.node.id, payload, at),
          ],
          route: 'out',
        };
      }
      default:
        return {
          kind: 'done',
          patch: outputPatch(
            ctx.thread,
            ctx.node.id,
            toJson({ wokeAt: at, reason: ctx.wake.reason }),
            at,
          ),
          route: 'out',
        };
    }
  },
};
