import { mkdtemp, mkdir, rm, symlink, writeFile, chmod, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  discoverMacosClaude,
  macosClaudeCandidates,
  macosDefaultClaude,
  type ClaudeDiscoverySeams,
} from './discovery.js';

const home = '/Users/owner';
function seams(executables: Record<string, string>, failRealpath: string[] = []) {
  const observed: string[] = [];
  const injected: ClaudeDiscoverySeams = {
    isExecutableFile: (path) => {
      observed.push(path);
      return path in executables;
    },
    realpath: (path) => {
      if (failRealpath.includes(path)) throw new Error('EACCES');
      return executables[path]!;
    },
  };
  return { injected, observed };
}

describe('macOS Claude CLI discovery (#813)', () => {
  it('searches absolute PATH entries in order, then the documented locations, without duplicates', () => {
    expect(
      macosClaudeCandidates('/usr/bin:relative/bin::/opt/homebrew/bin:/usr/bin', home),
    ).toEqual([
      { path: '/usr/bin/claude', source: 'path' },
      { path: '/opt/homebrew/bin/claude', source: 'path' },
      { path: '/Users/owner/.local/bin/claude', source: 'documented' },
      { path: '/usr/local/bin/claude', source: 'documented' },
    ]);
    expect(macosClaudeCandidates(undefined, home).map((entry) => entry.path)).toEqual([
      '/Users/owner/.local/bin/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ]);
  });

  it('prefers a PATH match and resolves it to its real path', () => {
    const { injected } = seams({
      '/custom/bin/claude': '/custom/versions/2.1.400/claude',
      '/Users/owner/.local/bin/claude': '/Users/owner/.local/share/claude/versions/2.1.358',
    });
    expect(discoverMacosClaude('/custom/bin', home, injected)).toEqual({
      binary: '/custom/versions/2.1.400/claude',
      source: 'path',
    });
  });

  it('finds the native installer location that a LaunchAgent PATH omits', () => {
    const { injected, observed } = seams({
      '/Users/owner/.local/bin/claude': '/Users/owner/.local/share/claude/versions/2.1.358',
    });
    expect(discoverMacosClaude('/opt/homebrew/bin:/usr/bin:/bin', home, injected)).toEqual({
      binary: '/Users/owner/.local/share/claude/versions/2.1.358',
      source: 'documented',
    });
    expect(observed).toEqual([
      '/opt/homebrew/bin/claude',
      '/usr/bin/claude',
      '/bin/claude',
      '/Users/owner/.local/bin/claude',
    ]);
  });

  it('falls through Homebrew locations in order', () => {
    expect(
      discoverMacosClaude(
        '',
        home,
        seams({ '/usr/local/bin/claude': '/usr/local/Cellar/c' }).injected,
      ),
    ).toEqual({ binary: '/usr/local/Cellar/c', source: 'documented' });
  });

  it('skips a candidate whose real path cannot be read or is not absolute', () => {
    const { injected } = seams(
      {
        '/a/claude': '/unused',
        '/b/claude': 'relative/claude',
        '/c/claude': '/real/claude',
      },
      ['/a/claude'],
    );
    expect(discoverMacosClaude('/a:/b:/c', home, injected)).toEqual({
      binary: '/real/claude',
      source: 'path',
    });
  });

  it('reports the native installer location when nothing is installed, so start refusal says missing', () => {
    expect(discoverMacosClaude('/usr/bin', home, seams({}).injected)).toEqual({
      binary: macosDefaultClaude(home),
      source: 'default',
    });
  });

  it.skipIf(process.platform === 'win32')(
    'uses real file-system observations: non-executables, directories and links',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'gg-claude-discovery-'));
      try {
        const notExecutable = join(root, 'plain');
        const directory = join(root, 'dir');
        const linked = join(root, 'link');
        const versions = join(root, 'versions');
        await mkdir(join(notExecutable), { recursive: true });
        await writeFile(join(notExecutable, 'claude'), '#!/bin/sh\n');
        await mkdir(join(directory, 'claude'), { recursive: true });
        await mkdir(versions, { recursive: true });
        await writeFile(join(versions, 'claude-2.1.358'), '#!/bin/sh\n');
        await chmod(join(versions, 'claude-2.1.358'), 0o755);
        await mkdir(linked);
        await symlink(join(versions, 'claude-2.1.358'), join(linked, 'claude'));
        const found = discoverMacosClaude(
          [notExecutable, directory, linked].join(':'),
          join(root, 'no-home'),
        );
        expect(found).toEqual({
          binary: await realpath(join(versions, 'claude-2.1.358')),
          source: 'path',
        });
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('keeps every candidate absolute when HOME is empty or relative', () => {
    for (const home of ['', 'relative-home'])
      expect(
        macosClaudeCandidates('/usr/bin', home).every((entry) => entry.path.startsWith('/')),
      ).toBe(true);
    expect(macosDefaultClaude('')).toBe('/opt/homebrew/bin/claude');
    expect(discoverMacosClaude('', '', seams({}).injected).binary).toBe('/opt/homebrew/bin/claude');
  });
});
