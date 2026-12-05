// Disposable built API + real SQLite; inference is scripted, with no external provider call.
import process from 'node:process';
import { createContainer } from '../dist/container.js';
import { buildApp } from '../dist/app.js';
import { loadConfig } from '../dist/config.js';
import { FakeHarness } from '@graphgoblin/engine/testing';

const harness = new FakeHarness([
  { finalText: 'Queue fixture reply', delayMs: process.env.QUEUE_BOOTSTRAP === '1' ? 10_000 : 250 },
  { finalText: 'Last FIFO reply' },
]);
const container = await createContainer(loadConfig(process.env), {
  harnesses: { codex: harness },
  startTimers: false,
});
await container.start();
const ownerToken =
  process.env.QUEUE_BOOTSTRAP === '1'
    ? (await container.repos.apiKeys.create('local', 'Disposable queue restart owner', ['*'])).token
    : undefined;
const app = await buildApp(container);
app.addHook('onSend', async (request, _reply, payload) => {
  if (
    request.headers['x-queue-drop-ack'] === '1' &&
    request.method === 'POST' &&
    request.routeOptions.url === '/chat/conversations/:id/turns'
  ) {
    process.send?.({ type: 'persisted-without-ack', receipt: JSON.parse(payload) });
    await new Promise(() => undefined);
  }
  return payload;
});
const origin = await app.listen({ host: '127.0.0.1', port: 0 });
process.send?.({ type: 'ready', origin, ownerToken });
process.on('message', async (message) => {
  if (message.type === 'stop') {
    await app.close();
    await container.stop();
    process.exit(0);
  }
});
