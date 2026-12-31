import { describe, expect, it } from 'vitest';
import { planTools } from './tools.js';

const inherit = { configured: 'inherit' as const, mcpServers: [] };

describe('authored Codex override admission (#429)', () => {
  it('keeps ordinary tables and dotted overrides in the effective configuration', () => {
    const { config } = planTools({
      tools: { configured: 'isolated', mcpServers: [] },
      options: {
        sandbox: 'read-only',
        approval: 'never',
        configOverrides: {
          service_tier: 'fast',
          features: { plugins: true },
          'sandbox_workspace_write.network_access': false,
          list: [1, { 'team-docs': { enabled: true } }],
          toString: 'ordinary key',
        },
      },
    });
    expect(config).toMatchObject({
      service_tier: 'fast',
      features: { plugins: true, apps: false, memories: false, hooks: false },
      sandbox_workspace_write: { network_access: false },
      list: [1, { 'team-docs': { enabled: true } }],
      toString: 'ordinary key',
      notify: [],
    });
  });

  it.each([
    JSON.parse('{"__proto__":{"enabled":true}}') as Record<string, unknown>,
    { 'features.constructor.enabled': true },
    { features: { prototype: false } },
    { 'features..plugins': false },
    { list: [false, { 'not plain': true }] },
  ])('refuses an invalid authored key before client construction: %j', (configOverrides) => {
    expect(() =>
      planTools({
        tools: inherit,
        options: { sandbox: 'read-only', approval: 'never', configOverrides },
      }),
    ).toThrow(expect.objectContaining({ code: 'HARNESS_INVALID_CONFIGURATION', retriable: false }));
  });
});
