// Public projection only. The caller retains original bytes/digests in private owned scratch.
import { createHash } from 'node:crypto';
export function portableCapture(original, privateValues = []) {
  const capture = structuredClone(original);
  const replacements = [...privateValues];
  for (const [family, executable] of Object.entries(capture.executables)) {
    replacements.push([executable.path, `<${family}-executable>`]);
    executable.path = `<${family}-executable>`;
  }
  const redact = (text) =>
    replacements.reduce((value, [path, token]) => {
      if (!path) return value;
      return value
        .replaceAll(path, token)
        .replaceAll(path.replaceAll('\\', '/'), token)
        .replaceAll(path.replaceAll('/', '\\'), token);
    }, text);
  for (const record of capture.records) {
    record.args = record.args.map(redact);
    for (const stream of ['stdout', 'stderr']) {
      record[stream] = redact(record[stream]);
      record[`${stream}Sha256`] = createHash('sha256').update(record[stream]).digest('hex');
    }
  }
  capture.projection = {
    kind: 'portable-static-capture',
    originalBytesAndDigests: 'retained privately',
    limit:
      'Paths projected; streams are retained unless an explicit private path occurs. Stream hashes bind the projection.',
  };
  return capture;
}
