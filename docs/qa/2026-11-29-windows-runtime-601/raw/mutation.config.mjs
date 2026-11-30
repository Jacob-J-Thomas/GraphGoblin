// Author mutation probe only. Does not edit source or weaken repository gates.
export default {
  test: {
    include: ['G:/ggq/gg-601/GraphGoblin/apps/api/src/data-dir-lock-wmi-exit.test.ts'],
    pool: 'forks',
    maxWorkers: 1,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    restoreMocks: true,
    clearMocks: true,
  },
  plugins: [{
    name: '601-remove-post-wmi-liveness',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/apps/api/src/data-dir-lock.ts')) return;
      const statement = "    if (pidState(owner.pid).state === 'dead') return { state: 'stale' };";
      if (!code.includes(statement)) throw new Error('Mutation target missing');
      return code.replace(statement, '');
    },
  }],
};
