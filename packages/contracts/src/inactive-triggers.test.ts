import { describe, expect, it } from 'vitest';
import { TriggerConfigSchema, ScheduledTaskInvocationSchema } from './index.js';
import { fakeUlid } from './testing/index.js';

describe('inactive trigger contract', () => {
  it.each(['cron', 'webhook', 'event', 'poll'] as const)(
    'keeps an unconfigured %s entry valid without runnable placeholders',
    (type) => {
      const config = TriggerConfigSchema.parse({ type, enabled: false });
      expect(config).toMatchObject({ type, enabled: false });
      expect(config).not.toHaveProperty('expression');
      expect(config).not.toHaveProperty('authentication');
      expect(config).not.toHaveProperty('eventType');
      expect(config).not.toHaveProperty('probe');
      expect(TriggerConfigSchema.safeParse({ ...config, unknown: true }).success).toBe(false);
    },
  );

  it.each([
    { type: 'cron' },
    { type: 'event' },
    { type: 'poll' },
    { type: 'webhook', authentication: { type: 'hmac-sha256', message: 'body' } },
  ])('rejects an incomplete activation: %j', (config) => {
    expect(TriggerConfigSchema.safeParse({ ...config, enabled: true }).success).toBe(false);
  });

  it('retains paused authored fields and requires valid values when present', () => {
    expect(
      TriggerConfigSchema.parse({ type: 'cron', enabled: false, expression: 'unfinished' }),
    ).toMatchObject({ enabled: false, expression: 'unfinished' });
    for (const config of [
      { type: 'cron', expression: 3 },
      { type: 'event', eventType: 'bad name' },
      { type: 'poll', intervalSeconds: 0 },
      { type: 'poll', items: { select: 'items', dedupeKey: 'id' }, dedupeKey: 'id' },
      { type: 'manual' },
    ])
      expect(TriggerConfigSchema.safeParse({ ...config, enabled: false }).success).toBe(false);
  });
});

describe('saved scheduled task meaning', () => {
  const invocation = {
    task: {
      id: fakeUlid('task'),
      instructions: 'Read current invoices selected by customer and report outstanding totals.',
      inputs: { customer: 'example' },
      contextReferences: [{ kind: 'source', reference: 'invoices:example' }],
    },
    resultDestination: { kind: 'conversation', conversationId: fakeUlid('origin') },
    provenance: { conversationId: fakeUlid('origin') },
  };
  it('keeps task identity and explicit context separate from delivery/provenance', () => {
    expect(ScheduledTaskInvocationSchema.parse(invocation)).toEqual(invocation);
    expect(
      TriggerConfigSchema.parse({
        type: 'cron',
        expression: '0 9 * * *',
        scheduledTask: invocation,
      }),
    ).toHaveProperty('scheduledTask', invocation);
  });
  it('refuses missing meaning and implicit history/session attachments', () => {
    for (const task of [
      { ...invocation.task, id: 'bad' },
      { ...invocation.task, instructions: '  ' },
      { ...invocation.task, inputs: undefined },
      { ...invocation.task, contextReferences: undefined },
      { ...invocation.task, providerSessionId: 'live-session' },
      { ...invocation.task, history: [{ role: 'user', text: 'unrelated later message' }] },
    ])
      expect(ScheduledTaskInvocationSchema.safeParse({ ...invocation, task }).success).toBe(false);
    expect(
      ScheduledTaskInvocationSchema.safeParse({
        ...invocation,
        provenance: { ...invocation.provenance, providerSessionId: 'live-session' },
      }).success,
    ).toBe(false);
  });
});
