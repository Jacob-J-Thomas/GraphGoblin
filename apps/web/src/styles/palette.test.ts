import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { appChromeColors, tokenColor } from './palette.js';

// Read from disk: Vitest replaces CSS imports (even ?raw) with empty modules (css: false).
const tokens = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tokens.css'), 'utf8');
const themes: Array<'dark' | 'light'> = ['dark', 'light'];

describe('palette', () => {
  it('resolves semantic tokens through the primitive tier for each theme', () => {
    expect(tokenColor(tokens, 'dark', '--surface-inverse')).toBe(
      tokenColor(tokens, 'dark', '--grey-990'),
    );
    expect(tokenColor(tokens, 'light', '--surface-app')).toBe(
      tokenColor(tokens, 'light', '--grey-0'),
    );
    expect(tokenColor(tokens, 'dark', '--surface-app')).not.toBe(
      tokenColor(tokens, 'light', '--surface-app'),
    );
    expect(tokenColor(tokens, 'dark', '--accent')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each(themes)('separates magenta selection from green actions in %s', (theme) => {
    const colour = (token: string) => tokenColor(tokens, theme, token);
    expect(colour('--selection-border')).toBe(
      colour(theme === 'dark' ? '--magenta-400' : '--magenta-500'),
    );
    expect(colour('--selection-bg')).toBe(
      colour(theme === 'dark' ? '--magenta-950' : '--magenta-50'),
    );
    expect(colour('--selection-fg')).toBe(
      colour(theme === 'dark' ? '--magenta-200' : '--magenta-800'),
    );
    for (const token of [
      '--canvas-node-selected',
      '--canvas-edge-selected',
      '--code-match-selected-border',
    ]) {
      expect(colour(token)).toBe(colour('--selection-border'));
      expect(colour(token)).not.toBe(colour('--accent'));
    }
    expect(colour('--focus-ring')).toBe(
      colour(theme === 'dark' ? '--magenta-400' : '--magenta-450'),
    );
    expect(colour('--focus-ring')).not.toBe(colour('--accent'));
    expect(colour('--code-match-selected')).toBe(colour('--selection-bg'));
    expect(colour('--code-active-line')).toBe(colour('--selection-bg'));
    expect(colour('--accent')).toBe(colour('--green-400'));
    expect(colour('--text-link')).toBe(colour(theme === 'dark' ? '--green-300' : '--green-700'));
    expect(colour('--code-string')).toBe(colour(theme === 'dark' ? '--green-300' : '--green-700'));
    expect(colour('--selection-border')).not.toBe(colour('--status-bad-border'));
  });

  it('gives the app chrome the dark theme by default', () => {
    const dark = appChromeColors(tokens);
    expect(dark.themeColor).toBe(tokenColor(tokens, 'dark', '--grey-990'));
    expect(dark.backgroundColor).toBe(tokenColor(tokens, 'dark', '--grey-975'));
    expect(appChromeColors(tokens, 'light').backgroundColor).toBe(
      tokenColor(tokens, 'light', '--grey-0'),
    );
  });

  it('ignores comments and reports unknown or circular tokens', () => {
    const css = `
      /* :root { --a: var(--missing); } */
      :root { --a: var(--b); --b: var(--a); --c: var(--d); --e: red; }
      [data-theme='dark'] { --e: var(--f); }
      .other { --f: blue; }
    `;
    expect(() => tokenColor(css, 'light', '--a')).toThrow('refers to itself');
    expect(() => tokenColor(css, 'light', '--c')).toThrow('not declared');
    expect(() => tokenColor(css, 'light', '--nope')).toThrow('not declared');
    expect(tokenColor(css, 'light', '--e')).toBe('red');
    expect(() => tokenColor(css, 'dark', '--e')).toThrow('not declared');
  });
});
