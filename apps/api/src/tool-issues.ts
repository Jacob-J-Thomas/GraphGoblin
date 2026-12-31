import type { LoopDefinition, LoopIssue } from '@graphgoblin/contracts';
import { toolAccessIssues } from '@graphgoblin/domain';
import type { Container } from './container.js';
import { readOwnerTools } from './container.js';
import { OwnerSettingsInvalidError } from './owner-settings.js';

/**
 * Tool access problems against the owner's current Settings: selected MCP server ids the gateway
 * registry does not declare, and fallback harnesses that cannot run the step's resolved selection.
 * Errors: a draft save reports them, validation and publication block on them, and a manual start
 * refuses them against the settings the run would pin.
 */
export async function toolIssues(
  container: Container,
  ownerId: string,
  definition: LoopDefinition,
): Promise<LoopIssue[]> {
  try {
    return toolAccessIssues(definition, await readOwnerTools(container.repos.settings, ownerId));
  } catch (error) {
    if (!(error instanceof OwnerSettingsInvalidError)) throw error;
    // Reported, not thrown: a draft still saves, and publication waits for the repair.
    return [{ code: error.code, severity: 'error', path: 'owner.tools', message: error.message }];
  }
}
