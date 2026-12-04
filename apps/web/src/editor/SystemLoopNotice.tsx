import type { LoopDefinitionInput, SystemChatBinding } from '@graphgoblin/contracts';
import { LoopDefinitionSchema } from '@graphgoblin/contracts';
import { systemChatIssues } from '@graphgoblin/domain';
import { SystemChatAudio } from './SystemChatAudio.js';
import { Link } from 'react-router';
import { Icon } from '../components/icons/index.js';
import { Notice } from '../components/ui/index.js';

/**
 * The system chat loop's own context above the canvas (#626). Most of it is not a notice and does
 * not go: which chat the loop answers, what may change in it, what answers until the next Publish,
 * the link to Chat or the device, and the voice controls (SystemChatAudio). It has no × and no
 * time, so it is always there to read and reach.
 *
 * Only the warning that the chat contract must be fixed before publishing is a notice, the
 * standard warning: it stays until its × closes it and is never timed away. Closing it removes
 * that notice only. The draft, its issues and Publish are unchanged, and the context above still
 * says what answers meanwhile. Issues that come back after a fix bring a new warning.
 */
export function SystemLoopNotice({
  binding,
  version,
  definition,
  published,
  loopId,
}: {
  binding: SystemChatBinding;
  definition: LoopDefinitionInput;
  published: LoopDefinitionInput | undefined;
  loopId: string;
  version: number | undefined;
}) {
  const parsed = LoopDefinitionSchema.safeParse(definition);
  const hasIssues = parsed.success && systemChatIssues(parsed.data).length > 0;
  const gateway = binding.audience.kind === 'gateway';
  const kept = version ? `published v${version}.` : 'the published configuration when available.';
  return (
    <div className="grid gap-2 border-b border-default bg-surface-sunken px-4 py-2 text-sm text-muted">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Icon name="info" className="text-status-info-fg" />
        <p>
          System chat loop for{' '}
          {gateway
            ? 'Chat on this gateway'
            : `device ${binding.audience.kind === 'device' ? binding.audience.deviceId : ''}`}
          . Change the steps between the chat trigger and its exits; the trigger’s input and the
          chat response return stay fixed.{' '}
          {version
            ? `Published v${version} answers until you publish again.`
            : 'Nothing answers until you publish.'}
        </p>
        <Link
          to={
            gateway
              ? '/chat'
              : `/chat/devices#device-${binding.audience.kind === 'device' ? binding.audience.deviceId : ''}`
          }
        >
          {gateway ? 'Open Chat' : 'Manage device'}
        </Link>
      </div>
      {hasIssues ? (
        <Notice kind="warning" title="Fix these to publish">
          {gateway ? 'Chat' : 'This device'} keeps using {kept}
        </Notice>
      ) : null}
      <SystemChatAudio
        definition={definition}
        published={published}
        version={version}
        loopId={loopId}
      />
    </div>
  );
}
