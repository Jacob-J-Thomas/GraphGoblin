import { describe, expect, it } from 'vitest';
import { ClaudeModelCapabilitySchema } from '@graphgoblin/contracts';
import {
  claudeCatalogModels,
  claudeModelCapabilities,
  CLAUDE_FABLE_5_2_MODEL,
  CLAUDE_FABLE_MODEL,
  CLAUDE_HAIKU_MODEL,
  CLAUDE_MODEL,
  CLAUDE_OPUS_5_6_MODEL,
  CLAUDE_SONNET_5_6_MODEL,
  CLAUDE_SONNET_MODEL,
} from './models.js';
import { resolvedClaudeSettings } from './policy.js';

// Supported, not all turn-tested: docs/06-harness-integration.md records which levels a real
// turn exercised for each model and which rest on Claude Code's documentation.
const SUPPORTED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

describe('exact Claude model capabilities', () => {
  it('admits every exact identity through the same model and effort checks', () => {
    const entries = claudeModelCapabilities();
    expect(entries.map((entry) => entry.model)).toEqual([
      CLAUDE_MODEL,
      CLAUDE_OPUS_5_6_MODEL,
      CLAUDE_FABLE_MODEL,
      CLAUDE_FABLE_5_2_MODEL,
      CLAUDE_SONNET_MODEL,
      CLAUDE_SONNET_5_6_MODEL,
      CLAUDE_HAIKU_MODEL,
    ]);
    for (const entry of entries) {
      expect(ClaudeModelCapabilitySchema.parse(entry)).toEqual(entry);
      for (const effort of entry.efforts)
        expect(resolvedClaudeSettings({ model: entry.model, effort })).toEqual({
          model: entry.model,
          effort,
        });
      expect(() => resolvedClaudeSettings({ model: entry.model, effort: 'none' })).toThrow(
        /effort/,
      );
      expect(() => resolvedClaudeSettings({ model: entry.model })).toThrow(/effort/);
    }
    expect(() => resolvedClaudeSettings({ model: 'claude-unknown', effort: 'high' })).toThrow(
      /model/,
    );
    entries[0]!.efforts.length = 0;
    expect(claudeModelCapabilities()[0]!.efforts).toHaveLength(5);
  });

  it('declares distinct Fable versions and the current Sonnet and Haiku ids with their supported efforts', () => {
    expect(CLAUDE_FABLE_MODEL).toBe('claude-fable-5-1');
    expect(CLAUDE_FABLE_5_2_MODEL).toBe('claude-fable-5-2');
    expect(CLAUDE_SONNET_MODEL).toBe('claude-sonnet-5-5');
    expect(CLAUDE_HAIKU_MODEL).toBe('claude-haiku-5-5');
    const byModel = new Map(claudeCatalogModels().map((entry) => [entry.model, entry]));
    expect(byModel.get(CLAUDE_FABLE_5_2_MODEL)).toEqual({
      model: CLAUDE_FABLE_5_2_MODEL,
      displayName: 'Claude Fable 5.2',
      efforts: SUPPORTED_EFFORTS,
    });
    expect(byModel.get(CLAUDE_SONNET_MODEL)).toEqual({
      model: CLAUDE_SONNET_MODEL,
      displayName: 'Claude Sonnet 5.5',
      efforts: SUPPORTED_EFFORTS,
    });
    expect(byModel.get(CLAUDE_HAIKU_MODEL)).toEqual({
      model: CLAUDE_HAIKU_MODEL,
      displayName: 'Claude Haiku 5.5',
      efforts: SUPPORTED_EFFORTS,
    });
    // The older Haiku has no effort control in the installed CLI, and aliases are not exact ids.
    for (const model of ['claude-haiku-4-5-20251001', 'claude-haiku-4-5', 'sonnet', 'haiku'])
      expect(() => resolvedClaudeSettings({ model, effort: 'high' })).toThrow(/model/);
  });

  it('declares Opus 5.6 and Sonnet 5.6 beside, not instead of, the 5.5 versions (#913)', () => {
    expect(CLAUDE_OPUS_5_6_MODEL).toBe('claude-opus-5-6');
    expect(CLAUDE_SONNET_5_6_MODEL).toBe('claude-sonnet-5-6');
    // The harness default stays Opus 5.5; adding a version never changes the default.
    expect(CLAUDE_MODEL).toBe('claude-opus-5-5');
    const byModel = new Map(claudeCatalogModels().map((entry) => [entry.model, entry]));
    expect(byModel.get(CLAUDE_OPUS_5_6_MODEL)).toEqual({
      model: CLAUDE_OPUS_5_6_MODEL,
      displayName: 'Claude Opus 5.6',
      efforts: SUPPORTED_EFFORTS,
    });
    expect(byModel.get(CLAUDE_SONNET_5_6_MODEL)).toEqual({
      model: CLAUDE_SONNET_5_6_MODEL,
      displayName: 'Claude Sonnet 5.6',
      efforts: SUPPORTED_EFFORTS,
    });
    for (const model of [CLAUDE_MODEL, CLAUDE_SONNET_MODEL]) expect(byModel.has(model)).toBe(true);
    // Neighbouring identities that the installed CLI does not recognise stay refused.
    for (const model of ['claude-haiku-5-6', 'claude-opus-5-6-20261231', 'opus', 'claude-sonnet-5'])
      expect(() => resolvedClaudeSettings({ model, effort: 'high' })).toThrow(/model/);
  });

  it('keeps catalog rows and preflight capabilities on one list with distinct display names', () => {
    const rows = claudeCatalogModels();
    expect(rows.map(({ model, efforts }) => ({ model, efforts }))).toEqual(
      claudeModelCapabilities(),
    );
    expect(new Set(rows.map((row) => row.displayName)).size).toBe(rows.length);
    rows[0]!.efforts.length = 0;
    rows[0]!.displayName = 'changed';
    expect(claudeCatalogModels()[0]).toMatchObject({
      displayName: 'Claude Opus 5.5',
      efforts: SUPPORTED_EFFORTS,
    });
  });
});
