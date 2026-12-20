import { copyFile } from 'node:fs/promises';
import { URL } from 'node:url';

// csc reads this empty native resource instead of generating another temporary one.
// Keep the read-only runtime asset beside the emitted Windows readiness helpers.
await copyFile(
  new URL('../src/probe-empty.res', import.meta.url),
  new URL('../dist/probe-empty.res', import.meta.url),
);
