import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Inputs are supplied at execution. No installed application or provider is started.
const [checkout, evidence] = process.argv.slice(2).map((value) => resolve(value));
const validation = join(dirname(checkout), 'validation');
const sha = (data) => createHash('sha256').update(data).digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const output = (name, data) => writeFileSync(join(evidence, name), `${JSON.stringify(data, null, 2)}\n`);
const checks = [];
const record = (name, details = {}) => checks.push({ name, pass: true, ...details });
const requireAt = (path) => createRequire(join(checkout, path));
const load = async (req, name) => import(pathToFileURL(req.resolve(name)).href);
mkdirSync(join(evidence, 'temp'), { recursive: true });
let timer = setTimeout(() => { output('controls-result.json', { result: 'TIMEOUT', checks }); process.exit(2); }, 25000);
try {
  assert.match(process.version, /^v22\./);
  const lockBytes = readFileSync(join(checkout, 'pnpm-lock.yaml'));
  const expectedLock = 'e8d348b2e5796cca23a69d8a851d27ae2a085d16c79d9a811cdc7ae900d9008f';
  assert.equal(sha(lockBytes), expectedLock);
  const yaml = await load(requireAt('node_modules/.pnpm/yaml@2.9.1/node_modules/yaml/package.json'), './dist/index.js');
  const documents = (text) => yaml.parseAllDocuments(text).map((document) => {
    assert.equal(document.errors.length, 0); return document.toJSON();
  });
  const beforeDocs = documents(readFileSync(join(validation, 'pnpm-lock.before.yaml'), 'utf8'));
  const afterDocs = documents(lockBytes.toString('utf8'));
  assert.equal(beforeDocs.length, afterDocs.length);
  beforeDocs.forEach((document, index) => { if (!document.packages) assert.deepEqual(document, afterDocs[index]); });
  // pnpm 12 separates package-manager and workspace graphs; select the actual web importer.
  const workspace = (document) => document.importers?.['apps/web'] !== undefined;
  const before = beforeDocs.find(workspace);
  const after = afterDocs.find(workspace);
  const installed = documents(readFileSync(join(checkout, 'node_modules/.pnpm/lock.yaml'), 'utf8')).find(workspace);
  assert(before && after && installed);
  assert.deepEqual(installed.packages, after.packages);
  assert.deepEqual(installed.snapshots, after.snapshots);
  const removed = Object.keys(before.packages).filter((key) => !(key in after.packages));
  const added = Object.keys(after.packages).filter((key) => !(key in before.packages));
  assert.deepEqual(removed.sort(), ['cross-spawn@7.0.6', 'react-router@8.4.0', 'ws@8.22.0']);
  assert.deepEqual(added.sort(), ['cross-spawn@7.1.2', 'react-router@8.5.1', 'ws@8.23.1']);
  const changedImporters = Object.keys(after.importers).filter((key) => JSON.stringify(before.importers[key]) !== JSON.stringify(after.importers[key]));
  assert.deepEqual(changedImporters, ['apps/web']);
  const previousWeb = structuredClone(before.importers['apps/web']);
  previousWeb.dependencies['react-router'].version = after.importers['apps/web'].dependencies['react-router'].version;
  assert.deepEqual(previousWeb, after.importers['apps/web']);
  for (const key of Object.keys(before.packages)) if (!removed.includes(key)) assert.deepEqual(before.packages[key], after.packages[key]);
  record('lock graph changes only three targeted versions and existing optional type-peer links');
  record('installed lock packages and snapshots exactly match immutable candidate lock');

  const webRequire = requireAt('apps/web/package.json');
  const mcpRequire = requireAt('apps/mcp/package.json');
  const infraRequire = requireAt('packages/infrastructure/package.json');
  const sdkEntry = mcpRequire.resolve('@modelcontextprotocol/sdk/client/stdio.js');
  const sdkRequire = createRequire(sdkEntry);
  const libsqlRequire = createRequire(infraRequire.resolve('@libsql/client'));
  const isoRequire = createRequire(libsqlRequire.resolve('@libsql/isomorphic-ws'));
  const semver = requireAt('node_modules/.pnpm/semver@7.8.5/node_modules/semver/package.json')('./index.js');
  const packages = [];
  for (const [name, version, req, range] of [
    ['cross-spawn', '7.1.2', sdkRequire, readJson(join(dirname(sdkEntry), '../../../package.json')).dependencies['cross-spawn']],
    ['react-router', '8.5.1', webRequire, readJson(join(checkout, 'apps/web/package.json')).dependencies['react-router']],
    ['ws', '8.23.1', isoRequire, readJson(join(checkout, 'node_modules/.pnpm/@libsql+isomorphic-ws@0.1.5/node_modules/@libsql/isomorphic-ws/package.json')).dependencies.ws],
  ]) {
    const manifest = readJson(req.resolve(`${name}/package.json`));
    const registry = readJson(join(validation, `registry-${name}-${version}.json`));
    assert.equal(manifest.version, version);
    assert.equal(manifest.license, 'MIT');
    assert(semver.satisfies(version, range));
    assert.equal(after.packages[`${name}@${version}`].resolution.integrity, registry.Dist.integrity);
    packages.push({ name, version, parentRange: range, license: manifest.license, integrity: registry.Dist.integrity,
      packageJsonSha256: sha(readFileSync(req.resolve(`${name}/package.json`))) });
  }
  output('graph-and-versions.json', { lockSha256: expectedLock, removed, added, changedImporters, packages });
  record('actual consumed versions within existing parent ranges, MIT licenses, registry/lock integrity match');

  const router = await load(webRequire, 'react-router');
  const appSource = readFileSync(join(checkout, 'apps/web/src/app/App.tsx'), 'utf8');
  const routes = [...appSource.matchAll(/<Route path="([^"]+)"/g)].map((match) => ({ path: match[1], id: match[1] }));
  const routeAt = (path) => router.matchRoutes(routes, path)?.at(-1);
  assert.equal(routeAt('/runs/new').route.path, 'runs/new');
  assert.equal(routeAt('/runs/ordinary-id').params.runId, 'ordinary-id');
  assert.equal(routeAt('/chat/devices').route.path, 'chat/devices');
  assert.equal(routeAt('/loops/two%20words/edit').params.loopId, 'two words');
  assert.equal(routeAt('/ordinary-missing-page').route.path, '*');
  assert.equal(router.matchRoutes(routes.filter((route) => route.path !== '*'), '/ordinary-missing-page'), null);
  const memory = router.createMemoryRouter(routes, { initialEntries: ['/loops'] });
  try {
    await memory.navigate('/runs/ordinary-id');
    assert.equal(memory.state.location.pathname, '/runs/ordinary-id');
    assert.equal(memory.state.matches.at(-1).params.runId, 'ordinary-id');
    await memory.navigate(-1);
    assert.equal(memory.state.location.pathname, '/loops');
  } finally { memory.dispose(); }
  record('routing: actual declared paths, static ranking, decoded parameter, fallback/no-match, navigation/back', { observations: 9 });

  const { createClient } = await load(infraRequire, '@libsql/client');
  const db = createClient({ url: pathToFileURL(join(evidence, 'temp', 'ordinary.sqlite')).href });
  try {
    await db.execute('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
    await db.execute({ sql: 'INSERT INTO notes VALUES (?, ?)', args: [1, 'ordinary text'] });
    assert.equal((await db.execute('SELECT body FROM notes WHERE id=1')).rows[0].body, 'ordinary text');
    const tx = await db.transaction('write');
    try { await tx.execute({ sql: 'INSERT INTO notes VALUES (?, ?)', args: [2, 'rolled back'] }); await tx.rollback(); }
    finally { tx.close(); }
    assert.equal((await db.execute('SELECT count(*) AS n FROM notes')).rows[0].n, 1);
    await assert.rejects(db.execute({ sql: 'INSERT INTO notes VALUES (?, ?)', args: [1, 'duplicate'] }), (error) => String(error.code).includes('CONSTRAINT'));
    await assert.rejects(db.execute('SELECT * FROM ordinary_missing_table'), (error) => String(error.message).includes('no such table'));
  } finally { db.close(); }
  record('SQLite: real local insert/read, transaction rollback, duplicate key and missing table', { observations: 4 });

  const crossSpawn = sdkRequire('cross-spawn');
  const childEnv = { SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath), TEMP: join(evidence, 'temp'), TMP: join(evidence, 'temp') };
  const child = crossSpawn.sync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'ordinary', 'two words'],
    { cwd: join(evidence, 'temp'), env: childEnv, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  assert.equal(child.status, 0); assert.equal(child.stderr, ''); assert.deepEqual(JSON.parse(child.stdout), ['ordinary', 'two words']);
  const missing = crossSpawn.sync('qa788-ordinary-program-does-not-exist', [], { cwd: join(evidence, 'temp'), env: childEnv, encoding: 'utf8', windowsHide: true, timeout: 5000 });
  assert.equal(missing.error?.code, 'ENOENT');
  record('subprocess: actual SDK cross-spawn resolution, ordinary argv/spaces and missing program', { observations: 4 });

  const { Client } = await load(mcpRequire, '@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await load(mcpRequire, '@modelcontextprotocol/sdk/inMemory.js');
  const { createMcpServer } = await import(pathToFileURL(join(checkout, 'apps/mcp/dist/server.js')).href);
  const requested = [];
  const server = createMcpServer({ apiUrl: 'http://ordinary.invalid', fetch: async (request) => {
    const path = new URL(request.url).pathname; requested.push(path); assert.equal(path, '/loops');
    return Response.json({ items: [{ id: '01JQA788AAAAAAAAAAAAAAAAAA', name: 'Ordinary loop', description: 'Local stub', updatedAt: '2026-12-03T00:00:00.000Z' }] });
  } });
  const client = new Client({ name: 'ordinary-qa', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport); await client.connect(clientTransport, { timeout: 5000 });
    assert((await client.listTools()).tools.some((tool) => tool.name === 'list_loops'));
    const positive = await client.callTool({ name: 'list_loops', arguments: { query: 'ordinary' } });
    assert.equal(positive.isError, undefined); assert.equal(positive.structuredContent.items[0].name, 'Ordinary loop');
    const noMatch = await client.callTool({ name: 'list_loops', arguments: { query: 'no matching loop' } });
    assert.deepEqual(noMatch.structuredContent.items, []);
    const absent = await client.callTool({ name: 'describe_loop', arguments: { loopId: 'no matching loop' } });
    assert.equal(absent.isError, true); assert.match(absent.content[0].text, /^LOOP_NOT_FOUND:/);
    assert.deepEqual(requested, ['/loops', '/loops', '/loops']);
  } finally { await client.close(); await server.close(); }
  record('MCP: actual built server/SDK handshake/list/filter/no-match/tool error with injected local fetch', { observations: 5, gateway: 'controlled fetch only; no network/provider' });

  const { WebSocket, WebSocketServer } = isoRequire('ws');
  const wsServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wsServer, 'listening');
  wsServer.on('connection', (peer) => peer.on('message', (data) => peer.send(data)));
  const ws = new WebSocket(`ws://127.0.0.1:${wsServer.address().port}`);
  try {
    await once(ws, 'open'); const echoed = once(ws, 'message'); ws.send('ordinary transport');
    assert.equal((await echoed)[0].toString(), 'ordinary transport');
    const pong = once(ws, 'pong'); ws.ping('ordinary ping'); assert.equal((await pong)[0].toString(), 'ordinary ping');
  } finally { const closed = once(ws, 'close'); ws.close(); await closed; await new Promise((resolve, reject) => wsServer.close((error) => error ? reject(error) : resolve())); }
  record('ws: actual libsql dependency resolution, loopback echo, automatic pong and clean closure', { observations: 2 });
  assert.equal(sha(readFileSync(join(checkout, 'pnpm-lock.yaml'))), expectedLock);
  output('controls-result.json', { result: 'PASS', node: process.version, platform: process.platform, checks, checkoutWrites: 0, providerCalls: 0, scope: 'Installed library and controlled public-component behavior; not browser/native Mac qualification' });
  console.log(JSON.stringify({ result: 'PASS', checks: checks.length }));
} catch (error) {
  const message = String(error.message).replaceAll(checkout, '<checkout>').replaceAll(evidence, '<evidence>');
  output('controls-result.json', { result: 'FAIL', checks, error: { name: error.name, code: error.code, message } });
  console.log(JSON.stringify({ result: 'FAIL', completedChecks: checks.length, name: error.name, code: error.code, message }));
  process.exitCode = 1;
} finally { clearTimeout(timer); }
