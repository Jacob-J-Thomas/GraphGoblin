import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
import { CODEX_DEFAULT_MODEL } from '@graphgoblin/adapter-codex';
import { CLAUDE_MODEL } from '@graphgoblin/infrastructure/claude';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  Effort,
  LoopDefinitionInput,
  LoopIssue,
  ModelCatalogEntry,
} from '@graphgoblin/contracts';
import { fakeUlid, minimalLoop } from '@graphgoblin/contracts/testing';
import { createTestApp, type TestApp } from './testing/test-app.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});
const body = { displayName: 'Changed', efforts: ['low'], defaultEffort: 'low' };
const url = '/model-catalog/codex/gpt-6-luna';
const legacyGpt55: ModelCatalogEntry = {
  harness: 'codex',
  model: 'gpt-5.5',
  source: 'harness',
  displayName: 'GPT-5.5',
  efforts: ['low', 'medium', 'high', 'xhigh'],
  defaultEffort: 'medium',
  enabled: true,
};

describe('catalog ownership and toggle routes', () => {
  it('identifies the adapters ecosystem defaults without changing catalog enablement', async () => {
    await t.app.inject({ method: 'PATCH', url, payload: { enabled: false } });
    const { items } = (await t.app.inject('/model-catalog')).json<{
      items: (ModelCatalogEntry & { ecosystemDefault: boolean })[];
    }>();
    expect(
      items.filter((entry) => entry.ecosystemDefault).map(({ harness, model }) => [harness, model]),
    ).toEqual([
      ['claude', CLAUDE_MODEL],
      ['codex', CODEX_DEFAULT_MODEL],
    ]);
    expect(items.find((entry) => entry.model === CODEX_DEFAULT_MODEL)?.enabled).toBe(false);
  });
  it('returns source and enabled, refuses harness edit/delete/create and source spoofing', async () => {
    const before = (await t.app.inject('/model-catalog')).json<{ items: ModelCatalogEntry[] }>()
      .items;
    expect(before.every((entry) => entry.source === 'harness')).toBe(true);
    expect(
      before.filter((entry) => !entry.enabled).map((entry) => [entry.harness, entry.model]),
    ).toEqual([]);
    for (const request of [
      { method: 'PUT' as const, url, payload: body },
      { method: 'PUT' as const, url, payload: { ...body, source: 'litellm' } },
      { method: 'DELETE' as const, url },
      { method: 'PUT' as const, url: '/model-catalog/other/new', payload: body },
    ]) {
      const response = await t.app.inject(request);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'MODEL_MANAGED_BY_HARNESS',
        detail:
          request.url === url
            ? 'Harness models can only be enabled or disabled'
            : 'Models for this harness come from the harness and cannot be added',
      });
    }
    expect((await t.app.inject('/model-catalog')).json().items).toEqual(before);
    const missing = await t.app.inject({
      method: 'PUT',
      url: '/model-catalog/any/new',
      payload: { ...body, source: 'litellm' },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json()).toMatchObject({
      code: 'LITELLM_NOT_CONFIGURED',
      detail: 'LiteLLM is not configured; adding local models is not available yet',
    });
  });

  it('freezes hand-added legacy rows too, without removing their ability to toggle', async () => {
    await t.container.repos.catalog.upsert({
      harness: 'old',
      model: 'hand-added',
      source: 'harness',
      displayName: 'Custom',
      efforts: ['low'],
      defaultEffort: 'low',
      enabled: true,
    });
    const path = '/model-catalog/old/hand-added';
    expect((await t.app.inject({ method: 'DELETE', url: path })).json().code).toBe(
      'MODEL_MANAGED_BY_HARNESS',
    );
    expect((await t.app.inject({ method: 'PUT', url: path, payload: body })).json().code).toBe(
      'MODEL_MANAGED_BY_HARNESS',
    );
    expect(
      (await t.app.inject({ method: 'PATCH', url: path, payload: { enabled: false } })).json(),
    ).toMatchObject({ source: 'harness', displayName: 'Custom', enabled: false });
  });

  it.each(['harness', 'litellm'] as const)(
    'PATCH only changes enabled for %s rows',
    async (source) => {
      const row = {
        harness: 'test',
        model: 'shared',
        source,
        displayName: 'Test',
        efforts: ['high' as const],
        defaultEffort: 'high' as const,
        enabled: true,
      };
      await t.container.repos.catalog.upsert(row);
      for (const enabled of [false, true, true]) {
        const response = await t.app.inject({
          method: 'PATCH',
          url: '/model-catalog/test/shared',
          payload: { enabled },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ ...row, enabled });
      }
    },
  );

  it('edits/deletes LiteLLM rows, preserves enabled when omitted, and cannot change source', async () => {
    await t.container.repos.catalog.upsert({
      harness: 'local-key',
      model: 'local-model',
      source: 'litellm',
      displayName: 'Local',
      efforts: ['high'],
      defaultEffort: 'high',
      enabled: false,
    });
    const path = '/model-catalog/local-key/local-model';
    const changed = await t.app.inject({ method: 'PUT', url: path, payload: body });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ ...body, source: 'litellm', enabled: false });
    for (const enabled of [true, false]) {
      expect(
        (await t.app.inject({ method: 'PUT', url: path, payload: { ...body, enabled } })).json(),
      ).toMatchObject({ ...body, source: 'litellm', enabled });
      expect(
        (await t.app.inject({ method: 'PUT', url: path, payload: body })).json(),
      ).toMatchObject({
        ...body,
        enabled,
      });
    }
    expect(
      (
        await t.app.inject({ method: 'PUT', url: path, payload: { ...body, source: 'harness' } })
      ).json().code,
    ).toBe('INVALID_INPUT');
    expect(
      (
        await t.app.inject({ method: 'PUT', url: path, payload: { ...body, defaultEffort: 'max' } })
      ).json().code,
    ).toBe('INVALID_INPUT');
    expect((await t.app.inject({ method: 'DELETE', url: path })).statusCode).toBe(204);
    expect((await t.app.inject({ method: 'DELETE', url: path })).json().code).toBe(
      'MODEL_NOT_FOUND',
    );
    expect(
      (await t.app.inject({ method: 'PATCH', url: path, payload: { enabled: true } })).json().code,
    ).toBe('MODEL_NOT_FOUND');
  });

  it.each([{}, { enabled: 'false' }, { enabled: false, displayName: 'Oops' }, { enabled: null }])(
    'rejects invalid PATCH %j without a write',
    async (payload) => {
      const response = await t.app.inject({ method: 'PATCH', url, payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_FAILED');
      expect((await t.container.repos.catalog.findOne('codex', 'gpt-6-luna'))?.enabled).toBe(true);
    },
  );

  it('rejects unauthorized and wrong-scope writes before validating bodies; read/write scopes work', async () => {
    await t.close();
    t = await createTestApp({ requireApiKey: true });
    const reader = await t.container.repos.apiKeys.create('local', 'reader', ['settings:read']);
    const writer = await t.container.repos.apiKeys.create('local', 'writer', ['settings:write']);
    for (const method of ['PATCH', 'PUT', 'DELETE'] as const) {
      expect((await t.app.inject({ method, url })).statusCode).toBe(401);
      expect(
        (
          await t.app.inject({
            method,
            url,
            headers: { authorization: `Bearer ${reader.token}` },
            payload: { invalid: true },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(
      (
        await t.app.inject({
          method: 'PATCH',
          url,
          headers: { authorization: `Bearer ${writer.token}` },
          payload: { enabled: false },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await t.app.inject({
          url: '/model-catalog',
          headers: { authorization: `Bearer ${reader.token}` },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await t.app.inject({
          url: '/model-catalog',
          headers: { authorization: `Bearer ${writer.token}` },
        })
      ).statusCode,
    ).toBe(200);
  });
});

function modelLoop(
  place: 'inference' | 'decision' | 'default',
  model?: string,
  name?: string,
): LoopDefinitionInput {
  const definition = minimalLoop();
  if (name !== undefined) definition.name = name;
  if (place === 'default')
    return {
      ...definition,
      settings: { defaults: { byHarness: { codex: { ...(model ? { model } : {}) } } } },
    };
  const node =
    place === 'inference'
      ? {
          id: 'model-node',
          kind: 'inference' as const,
          label: 'Infer',
          config: { prompt: { template: 'Hi' }, ...(model ? { model } : {}) },
        }
      : {
          id: 'model-node',
          kind: 'decision' as const,
          label: 'Decide',
          config: {
            kind: 'llm' as const,
            harness: 'codex' as const,
            instructions: 'Which?',
            model: model
              ? { mode: 'explicit' as const, value: model }
              : { mode: 'inherit' as const },
            effort: { mode: 'inherit' as const },
            routes: [
              { id: 'a', label: 'A', criteria: 'A' },
              { id: 'b', label: 'B', criteria: 'B' },
            ].map(({ id, label }) => ({ id, label })),
          },
        };
  return {
    ...definition,
    nodes: [definition.nodes[0]!, node, definition.nodes[1]!],
    edges: [
      { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'model-node' } },
      {
        id: 'e2',
        from: { node: 'model-node', port: place === 'decision' ? 'a' : 'out' },
        to: { node: 'done' },
      },
      ...(place === 'decision'
        ? [{ id: 'e3', from: { node: 'model-node', port: 'b' }, to: { node: 'done' } }]
        : []),
    ],
  };
}

describe('advisory model validation', () => {
  it('ignores stale Codex models when the decision uses only an expression', async () => {
    const original = modelLoop('decision', 'stale-model');
    const definition: LoopDefinitionInput = {
      ...original,
      nodes: original.nodes.map((node) =>
        node.kind === 'decision'
          ? {
              ...node,
              config: {
                kind: 'expression',
                jsonata: '"a"',
                routes: [
                  { id: 'a', label: 'A' },
                  { id: 'b', label: 'B' },
                ],
              },
            }
          : node,
      ),
    };
    const created = await t.app.inject({ method: 'POST', url: '/loops', payload: { definition } });
    expect(created.statusCode).toBe(201);
    const id = created.json<{ loop: { id: string } }>().loop.id;
    const validated = await t.app.inject({
      method: 'POST',
      url: `/loops/${id}/validate`,
      payload: { definition },
    });
    expect(validated.statusCode).toBe(200);
    expect(validated.json<{ issues: LoopIssue[] }>().issues).toEqual([]);
    const published = await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` });
    expect(published.statusCode).toBe(200);
    expect(published.json<{ issues: LoopIssue[] }>().issues).toEqual([]);
  });

  it.each(['inference', 'decision', 'default'] as const)(
    'rejects explicit unknown/wrong-family %s models and blocks unavailable selected models',
    async (place) => {
      const unknown = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: modelLoop(place, 'missing-model', `Unknown ${place} model`) },
      });
      expect(unknown.statusCode).toBe(400);
      expect(unknown.json().code).toBe('EVALUATION_INVALID_CONFIGURATION');
      await t.container.repos.catalog.setEnabled('codex', 'gpt-6-luna', false);
      const definition = modelLoop(place, 'gpt-6-luna', `Unavailable ${place} model`);
      const created = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition },
      });
      expect(created.statusCode).toBe(201);
      const id = created.json<{ loop: { id: string } }>().loop.id;
      const result = (
        await t.app.inject({
          method: 'POST',
          url: '/loops/' + id + '/validate',
          payload: { definition },
        })
      ).json<{ publishable: boolean; issues: LoopIssue[] }>();
      // A defaults-only graph has no evaluator to invoke; selection becomes unavailable only at use.
      expect(result.publishable).toBe(place === 'default');
      expect(result.issues.filter((issue) => issue.code === 'MODEL_DISABLED')).toHaveLength(
        place === 'default' ? 0 : 1,
      );
      expect(
        (await t.app.inject({ method: 'POST', url: '/loops/' + id + '/publish' })).statusCode,
      ).toBe(place === 'default' ? 200 : 422);
      await t.container.repos.catalog.setEnabled('codex', 'gpt-6-luna', true);
      const ready = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: modelLoop(place, undefined, `Ready ${place} model`) },
      });
      expect(ready.statusCode).toBe(201);
      expect(ready.json().issues).toEqual([]);
    },
  );

  it('still requires ownership for validation', async () => {
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: `/loops/${fakeUlid('absent')}/validate`,
          payload: { definition: modelLoop('default', 'missing') },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('Codex efforts are offered per model, with none as the lowest level (#205)', () => {
  function withEffort(
    place: 'inference' | 'decision',
    model: string,
    effort: Effort,
    name?: string,
  ): LoopDefinitionInput {
    const definition = modelLoop(place, model, name);
    const node =
      place === 'inference'
        ? {
            id: 'model-node',
            kind: 'inference' as const,
            label: 'Infer',
            config: { prompt: { template: 'Hi' }, model, effort },
          }
        : {
            id: 'model-node',
            kind: 'decision' as const,
            label: 'Decide',
            config: {
              kind: 'llm' as const,
              harness: 'codex' as const,
              instructions: 'Which?',
              model: { mode: 'explicit' as const, value: model },
              effort: { mode: 'explicit' as const, value: effort },
              routes: [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' },
              ],
            },
          };
    return { ...definition, nodes: [definition.nodes[0]!, node, definition.nodes[2]!] };
  }

  async function seedLegacyGpt55(overrides: Partial<ModelCatalogEntry> = {}): Promise<void> {
    await t.container.repos.catalog.upsert({ ...legacyGpt55, ...overrides });
  }

  it('offers model-specific efforts for every shipped Codex model', async () => {
    const { items } = (await t.app.inject('/model-catalog')).json<{ items: ModelCatalogEntry[] }>();
    const codex = items.filter((entry) => entry.harness === 'codex');
    const noneToMax: Effort[] = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
    const lowToMax: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
    expect(Object.fromEntries(codex.map((entry) => [entry.model, entry.efforts]))).toEqual({
      'gpt-5.6-luna': noneToMax,
      'gpt-5.6-sol': noneToMax,
      'gpt-5.6-terra': noneToMax,
      'gpt-6-astra': noneToMax,
      'gpt-6-luna': noneToMax,
      'gpt-6-sol': noneToMax,
      'gpt-6.3-astra': lowToMax,
      'gpt-6.2-astra': lowToMax,
      'gpt-6.2-sol': lowToMax,
      'gpt-6.1-sol': noneToMax,
      'gpt-6.1-terra': noneToMax,
    });
  });

  it.each(['inference', 'decision'] as const)(
    'rejects none and forwards the exact GPT-6.3 Astra selection for %s',
    async (place) => {
      const model = 'gpt-6.3-astra';
      const refused = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: withEffort(place, model, 'none') },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain('EFFORT_UNSUPPORTED');

      const loopId = await t.publishLoop(withEffort(place, model, 'medium'));
      const started = await t.app.inject({
        method: 'POST',
        url: `/loops/${loopId}/runs`,
        payload: { input: null },
      });
      expect(started.statusCode, started.body).toBe(202);
      await t.idle();
      const requested = place === 'inference' ? t.harness.started : t.codex.routes;
      expect(requested).toMatchObject([{ model, effort: 'medium' }]);
    },
  );

  it.each(['inference', 'decision'] as const)(
    'accepts none for every shipped Codex model that offers it (%s) and requests it under its canonical name',
    async (place) => {
      const { items } = (await t.app.inject('/model-catalog')).json<{
        items: ModelCatalogEntry[];
      }>();
      const models = items
        .filter((entry) => entry.harness === 'codex' && entry.efforts.includes('none'))
        .map((e) => e.model);
      expect(models).toHaveLength(8);
      for (const model of models) {
        const created = await t.app.inject({
          method: 'POST',
          url: '/loops',
          payload: { definition: withEffort(place, model, 'none', `None ${place} ${model}`) },
        });
        expect(created.statusCode, created.body).toBe(201);
        expect(created.json().issues, model).toEqual([]);
        const defaults = await t.app.inject({
          method: 'PUT',
          url: '/settings',
          payload: { defaults: { byHarness: { codex: { model, effort: 'none' } } } },
        });
        expect(defaults.statusCode, model).toBe(200);
      }
      const loopId = await t.publishLoop(
        withEffort(place, 'gpt-6-luna', 'none', `Run ${place} gpt-6-luna none`),
      );
      const started = await t.app.inject({
        method: 'POST',
        url: `/loops/${loopId}/runs`,
        payload: { input: null },
      });
      expect(started.statusCode, started.body).toBe(202);
      await t.idle();
      // The request and the run record carry the effort the user chose; only the Codex adapter
      // turns it into the provider's name for the model's family.
      const requested = place === 'inference' ? t.harness.started : t.codex.routes;
      expect(requested.map(({ model, effort }) => ({ model, effort }))).toEqual([
        { model: 'gpt-6-luna', effort: 'none' },
      ]);
    },
  );

  it.each(['inference', 'decision'] as const)(
    'refuses none for GPT-5.5 (%s, and as a default) before any request',
    async (place) => {
      await seedLegacyGpt55();
      const refused = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: withEffort(place, 'gpt-5.5', 'none') },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain('EFFORT_UNSUPPORTED');
      const loopId = await t.publishLoop(withEffort(place, 'gpt-5.5', 'low'));
      for (const [method, url] of [
        ['PUT', `/loops/${loopId}/draft`],
        ['POST', `/loops/${loopId}/validate`],
      ] as const) {
        const response = await t.app.inject({
          method,
          url,
          payload: { definition: withEffort(place, 'gpt-5.5', 'none') },
        });
        expect(response.statusCode).toBe(method === 'PUT' ? 400 : 200);
        expect(response.body).toContain('EFFORT_UNSUPPORTED');
      }
      const defaults = { byHarness: { codex: { model: 'gpt-5.5', effort: 'none' as const } } };
      const owner = await t.app.inject({ method: 'PUT', url: '/settings', payload: { defaults } });
      expect(owner.statusCode).toBe(400);
      expect(owner.body).toContain('EFFORT_UNSUPPORTED');
      const loop = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: { ...modelLoop(place), settings: { defaults } } },
      });
      expect(loop.statusCode).toBe(400);
      expect(loop.body).toContain('EFFORT_UNSUPPORTED');
      expect(t.harness.started).toEqual([]);
      expect(t.codex.routes).toEqual([]);
    },
  );

  it('refuses minimal as an unknown effort, not as a catalog refusal', async () => {
    const refused = await t.app.inject({
      method: 'POST',
      url: '/loops',
      payload: {
        definition: withEffort('inference', 'gpt-6-luna', 'minimal' as unknown as Effort),
      },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(refused.body).not.toContain('EFFORT_UNSUPPORTED');
    const defaults = await t.app.inject({
      method: 'PUT',
      url: '/settings',
      payload: { defaults: { byHarness: { codex: { model: 'gpt-6-luna', effort: 'minimal' } } } },
    });
    expect(defaults.statusCode).toBe(400);
    expect(defaults.body).not.toContain('EFFORT_UNSUPPORTED');
  });

  it.each(['inference', 'decision'] as const)(
    'fails a stored GPT-5.5 none (%s) from a catalog that listed it without any provider request',
    async (place) => {
      // Model a stored GPT-5.5 row that once listed none, then an owner-corrected effort list.
      await seedLegacyGpt55({ efforts: ['none', ...legacyGpt55.efforts] });
      const loopId = await t.publishLoop(withEffort(place, 'gpt-5.5', 'none'));
      await seedLegacyGpt55();
      const started = await t.app.inject({
        method: 'POST',
        url: `/loops/${loopId}/runs`,
        payload: { input: null },
      });
      expect(started.statusCode, started.body).toBe(202);
      await t.idle();
      const run = (
        await t.app.inject(`/runs/${started.json<{ run: { id: string } }>().run.id}`)
      ).json();
      expect(run).toMatchObject({
        status: 'failed',
        failure: {
          code: 'EVALUATION_INVALID_CONFIGURATION',
          resumable: false,
          details: { code: 'EFFORT_UNSUPPORTED', path: 'effort' },
        },
      });
      expect(t.harness.started).toEqual([]);
      expect(t.codex.routes).toEqual([]);
    },
  );

  it.each(['loop', 'owner'] as const)(
    'fails a run inheriting a stored %s-default GPT-5.5 none with the same details shape, without any request',
    async (level) => {
      await seedLegacyGpt55({ efforts: ['none', ...legacyGpt55.efforts] });
      const none = { byHarness: { codex: { model: 'gpt-5.5', effort: 'none' as const } } };
      const inference = modelLoop('inference');
      const loopId = await t.publishLoop(
        level === 'loop' ? { ...inference, settings: { defaults: none } } : inference,
      );
      if (level === 'owner')
        expect(
          (await t.app.inject({ method: 'PUT', url: '/settings', payload: { defaults: none } }))
            .statusCode,
        ).toBe(200);
      await seedLegacyGpt55();
      const started = await t.app.inject({
        method: 'POST',
        url: `/loops/${loopId}/runs`,
        payload: { input: null },
      });
      expect(started.statusCode, started.body).toBe(202);
      await t.idle();
      const run = (
        await t.app.inject(`/runs/${started.json<{ run: { id: string } }>().run.id}`)
      ).json<{ status: string; failure: { details: unknown } }>();
      expect(run).toMatchObject({
        status: 'failed',
        failure: { code: 'EVALUATION_INVALID_CONFIGURATION', resumable: false },
      });
      expect(run.failure.details).toEqual({
        code: 'EFFORT_UNSUPPORTED',
        path: 'effort',
        level,
        harness: 'codex',
      });
      expect(t.harness.started).toEqual([]);
    },
  );

  it.each(['inference', 'decision'] as const)(
    'refuses max for a GPT-5.5 %s before any request and runs max on GPT-6 Luna unchanged',
    async (place) => {
      await seedLegacyGpt55();
      const refused = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition: withEffort(place, 'gpt-5.5', 'max') },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain('EFFORT_UNSUPPORTED');
      const defaults = await t.app.inject({
        method: 'PUT',
        url: '/settings',
        payload: { defaults: { byHarness: { codex: { model: 'gpt-5.5', effort: 'max' } } } },
      });
      expect(defaults.statusCode).toBe(400);
      expect(defaults.body).toContain('EFFORT_UNSUPPORTED');
      const loopId = await t.publishLoop(withEffort(place, 'gpt-6-luna', 'max'));
      const started = await t.app.inject({
        method: 'POST',
        url: `/loops/${loopId}/runs`,
        payload: { input: null },
      });
      expect(started.statusCode, started.body).toBe(202);
      await t.idle();
      const requested = place === 'inference' ? t.harness.started : t.codex.routes;
      expect(requested.map(({ model, effort }) => ({ model, effort }))).toEqual([
        { model: 'gpt-6-luna', effort: 'max' },
      ]);
    },
  );
});

describe('uniform strict evaluator admission', () => {
  it.each(['disabled model', 'unavailable harness'] as const)(
    'keeps decisions subject to publication admission for an %s',
    async (unavailable) => {
      const definition = modelLoop('decision');
      if (unavailable === 'disabled model')
        await t.container.repos.catalog.setEnabled('codex', 'gpt-6-luna', false);
      else delete t.container.ports.harnesses.codex;
      const code =
        unavailable === 'disabled model' ? 'MODEL_DISABLED' : 'HARNESS_READINESS_CLI_MISSING';
      const created = await t.app.inject({
        method: 'POST',
        url: '/loops',
        payload: { definition },
      });
      expect(created.statusCode).toBe(201);
      if (unavailable === 'disabled model')
        expect(created.json().issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code, severity: 'warning', nodeId: 'model-node' }),
          ]),
        );
      else expect(created.json().issues).toEqual([]);
      const id = created.json<{ loop: { id: string } }>().loop.id;
      const validated = await t.app.inject({
        method: 'POST',
        url: `/loops/${id}/validate`,
        payload: { definition },
      });
      expect(validated.statusCode).toBe(200);
      expect(validated.json().publishable).toBe(false);
      expect(validated.body).toContain(code);
      expect((await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` })).statusCode).toBe(
        422,
      );
      if (unavailable === 'disabled model')
        await t.container.repos.catalog.setEnabled('codex', 'gpt-6-luna', true);
      else t.container.ports.harnesses.codex = t.harness;
      expect((await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` })).statusCode).toBe(
        200,
      );
    },
  );
  it('reports explicit unknown model configuration even while its harness is unavailable', async () => {
    delete t.container.ports.harnesses.codex;
    const definition = modelLoop('decision', 'unknown-model');
    const created = await t.app.inject({ method: 'POST', url: '/loops', payload: { definition } });
    expect(created.statusCode).toBe(400);
    expect(created.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'MODEL_NOT_IN_CATALOG', severity: 'error' }),
      ]),
    );
    const baseId = await t.publishLoop(minimalLoop());
    const validated = await t.app.inject({
      method: 'POST',
      url: '/loops/' + baseId + '/validate',
      payload: { definition },
    });
    expect(validated.json().publishable).toBe(false);
    for (const request of [
      { method: 'PUT' as const, url: '/loops/' + baseId + '/draft', payload: { definition } },
      {
        method: 'POST' as const,
        url: '/loops/import',
        payload: {
          format: 'graphgoblin-loop',
          formatVersion: CURRENT_DEFINITION_FORMAT,
          exportedAt: '2026-10-02T12:00:00.000Z',
          loop: definition,
        },
      },
    ])
      expect((await t.app.inject(request)).statusCode).toBe(400);
  });
});

describe('importing another format', () => {
  const oldLoop = (schemaVersion: number) => ({
    schemaVersion,
    name: 'old export',
    nodes: [
      { id: 'start', kind: 'trigger', label: 'Start', config: { subtype: 'manual' } },
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
    edges: [{ id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'done' } }],
  });

  it.each([
    [
      'format-1 export',
      { format: 'graphgoblin-loop', formatVersion: 1, exportedAt: 'old', loop: {} },
      1,
      'export',
    ],
    [
      'format-3 export',
      {
        format: 'graphgoblin-loop',
        formatVersion: 3,
        exportedAt: '2026-10-02T12:00:00.000Z',
        loop: oldLoop(3),
      },
      3,
      'export',
    ],
    ['format-2 bare definition', oldLoop(2), 2, 'definition'],
    ['format-3 bare definition', oldLoop(3), 3, 'definition'],
    [
      'newer format-5 export',
      { format: 'graphgoblin-loop', formatVersion: 5, exportedAt: 'new', loop: {} },
      5,
      'export',
    ],
  ])(
    'refuses a %s with a typed error, converts nothing and saves nothing',
    async (_name, payload, found, document) => {
      const response = await t.app.inject({ method: 'POST', url: '/loops/import', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        type: 'https://graphgoblin.dev/problems/loop-format-unsupported',
        title: 'loop format unsupported',
        status: 400,
        code: 'LOOP_FORMAT_UNSUPPORTED',
        detail: `This loop ${document} is format ${String(found)}; this build reads only format ${String(CURRENT_DEFINITION_FORMAT)} and does not convert other formats. Re-create the loop in this build, or export it again from a build that writes format ${String(CURRENT_DEFINITION_FORMAT)}.`,
        errors: { foundFormat: found, requiredFormat: CURRENT_DEFINITION_FORMAT },
      });
      expect(
        (await t.app.inject('/loops'))
          .json<{ items: { system?: unknown }[] }>()
          .items.filter((loop) => !loop.system),
      ).toEqual([]);
    },
  );

  it('imports a current-format export without conversion notices', async () => {
    const response = await t.app.inject({
      method: 'POST',
      url: '/loops/import',
      payload: {
        format: 'graphgoblin-loop',
        formatVersion: CURRENT_DEFINITION_FORMAT,
        exportedAt: '2026-10-02T12:00:00.000Z',
        loop: minimalLoop(),
      },
    });
    expect(response.statusCode).toBe(201);
    expect(Object.keys(response.json()).sort()).toEqual(['draft', 'issues', 'loop']);
  });
});
