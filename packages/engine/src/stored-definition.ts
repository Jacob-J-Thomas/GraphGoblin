import type { LoopVersionRecord } from '@graphgoblin/contracts';
import { retiredCapabilities, retiredEventDestinations } from '@graphgoblin/domain';
import { LoopUpgradeRequiredError } from './errors.js';

type StoredVersion = Pick<LoopVersionRecord, 'id' | 'loopId' | 'version' | 'status' | 'definition'>;

/**
 * Why a stored definition must be refused before it is served or executed, or undefined when it
 * is current. An exit that publishes an Event (retired by ADR-0044) would otherwise run to its exit
 * and then fail to record that delivery; an inference `capabilities` field (retired by #713) would
 * otherwise be dropped silently. The error names the loop, the version and every such field, and
 * how to repair or remove them.
 */
export function definitionUpgradeRequired(
  version: StoredVersion,
): LoopUpgradeRequiredError | undefined {
  const destinations = retiredEventDestinations(version.definition);
  const capabilities = retiredCapabilities(version.definition);
  if (destinations.length === 0 && capabilities.length === 0) return undefined;
  const which =
    version.status === 'snapshot'
      ? `the draft-run snapshot ${version.id} of version ${version.version}`
      : `${version.status} version ${version.version} (${version.id})`;
  const found = [
    ...(destinations.length
      ? [
          `has an exit that publishes an Event at ${destinations.join(', ')}. ` +
            'Event destinations were retired (ADR-0044): replace each with a Subloop call to the receiving loop.',
        ]
      : []),
    ...(capabilities.length
      ? [
          `has an inference capabilities field at ${capabilities.join(', ')}. ` +
            'Capability slugs were never resolved and were replaced by tool access (#713): remove the field and choose tools instead.',
        ]
      : []),
  ];
  return new LoopUpgradeRequiredError(
    version.loopId,
    version.id,
    version.version,
    [...destinations, ...capabilities],
    `Loop ${version.loopId}: ${which} ${found.join(' It also ')} ` +
      'This definition cannot be served or run until it is corrected and a new version is published. ' +
      'A published version or draft that still holds one can be repaired by removing it ' +
      'from its stored JSON by hand with GraphGoblin stopped. A draft-run snapshot cannot be edited, ' +
      `even then: delete the loop (DELETE /loops/${version.loopId}, once its runs are terminal, removes ` +
      'its runs and snapshots) or reset the store.',
  );
}

/** Throw `LoopUpgradeRequiredError` for a stored definition the current contract refuses. */
export function assertCurrentDefinition(version: StoredVersion): void {
  const refused = definitionUpgradeRequired(version);
  if (refused) throw refused;
}
