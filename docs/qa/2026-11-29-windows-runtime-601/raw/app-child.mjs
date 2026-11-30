import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const { main } = await import(pathToFileURL(join(process.argv[2], 'apps/api/dist/main.js')));
const result = await main();
process.send({ event: 'listening', port: result.app.server.address().port });
process.on('message', async (message) => {
  if (message !== 'stop') return;
  await result.app.close();
  await result.container.stop();
  process.send({ event: 'stopped' }, () => process.disconnect());
});
