import { Link, useSearchParams } from 'react-router';
import { useLoops } from '../../api/queries.js';
import { Page, PageHeader } from '../../components/layout/index.js';
import { QueryState } from '../../components/status.js';
import {
  buttonStyles,
  Card,
  FieldGroup,
  HelpText,
  Label,
  Notice,
  Select,
} from '../../components/ui/index.js';
import { cn } from '../../lib/utils.js';
import { RunLauncher } from './RunLauncher.js';

type LoopItem = NonNullable<ReturnType<typeof useLoops>['data']>[number];

/**
 * Why the loop in the address cannot be started, if it cannot: it is a system chat loop, no loop
 * has its id, or it has no published version.
 */
type Blocked =
  | { reason: 'system'; loop: LoopItem }
  | { reason: 'missing' }
  | { reason: 'unpublished'; loop: LoopItem };

function blockedBy(loop: LoopItem | undefined): Blocked {
  if (!loop) return { reason: 'missing' };
  if (loop.system) return { reason: 'system', loop };
  return { reason: 'unpublished', loop };
}

/** The ids of the Loop field's help, and of what to do instead while the loop cannot start. */
const LOOP_HELP_ID = 'new-run-loop-help';
const BLOCKED_HELP_ID = 'new-run-loop-blocked';

/**
 * Says why the loop in the address cannot be started. It is a warning (#626): it stays until its ×
 * closes it, and closing removes only the warning. The address, the Loop field and the help under
 * it stay as they were, and the loop still cannot be started. The caller keys it by the condition
 * (the reason and the loop id), so the loops read again, in new objects, keep a closed warning
 * closed while the condition lasts, and another loop or another reason is a new warning.
 */
function LoopNotice({ loopId, blocked }: { loopId: string; blocked: Blocked }) {
  if (blocked.reason === 'system')
    return (
      <Notice kind="warning" title={`“${blocked.loop.name}” is a system chat loop`}>
        It cannot be started from here.
      </Notice>
    );
  if (blocked.reason === 'missing')
    return (
      <Notice kind="warning" title="Loop not found">
        No loop has the id <code>{loopId}</code>. Choose a published loop above.
      </Notice>
    );
  return (
    <Notice kind="warning" title={`“${blocked.loop.name}” has no published version`}>
      Runs start from a published version.
    </Notice>
  );
}

/**
 * The way on while the loop in the address cannot be started, under the Loop field: Chat for a
 * system loop, the editor for an unpublished one. It is help, not a notice: it has no ×, is not
 * announced and does not repeat the warning, so once the warning is closed the Loop field is
 * still explained and the way on is still reachable, with nothing said again.
 */
function LoopHelp({ blocked }: { blocked: Blocked }) {
  if (blocked.reason === 'system')
    return (
      <HelpText id={BLOCKED_HELP_ID} className="[&_a]:text-link">
        System chat loops start from Chat: <Link to="/chat">Send a message in Chat</Link>.
      </HelpText>
    );
  if (blocked.reason === 'missing')
    return <HelpText id={BLOCKED_HELP_ID}>The address names a loop that does not exist.</HelpText>;
  return (
    <HelpText id={BLOCKED_HELP_ID} className="[&_a]:text-link">
      To start “{blocked.loop.name}” here, publish it first:{' '}
      <Link to={`/loops/${blocked.loop.id}/edit`}>Open it in the editor</Link>.
    </HelpText>
  );
}

/**
 * Start a run: choose a published loop, then its version, trigger, and input. This is the only
 * place the app starts runs (#46); the editor links here. The chosen loop lives in the address
 * (`/runs/new?loop=<loopId>`), so a link can preselect it and a reload keeps it.
 */
export function NewRunPage() {
  const [params, setParams] = useSearchParams();
  const loopId = params.get('loop') ?? '';
  const loopsQuery = useLoops();
  const choose = (id: string) => setParams(id ? { loop: id } : {}, { replace: true });
  return (
    <Page>
      <PageHeader
        title="New run"
        actions={
          <Link
            to={loopId ? `/runs?loop=${encodeURIComponent(loopId)}` : '/runs'}
            className={buttonStyles({ variant: 'ghost' })}
          >
            {loopId ? 'Runs of this loop' : 'All runs'}
          </Link>
        }
      />
      <Card>
        <QueryState query={loopsQuery} what="Loops">
          {(items) => {
            const published = items.filter((l) => l.currentVersionId && !l.system);
            const loop = items.find((l) => l.id === loopId);
            // The loop's current published version, when it has one: then it can be started.
            const current = loop?.system ? undefined : loop?.currentVersionId;
            const blocked = loopId && !current ? blockedBy(loop) : undefined;
            const help =
              published.length === 0
                ? 'No loop is published yet. Publish one in the editor, then start it here.'
                : !loopId
                  ? 'Choose a published loop, then its version, trigger, and input.'
                  : undefined;
            return (
              <div className="grid gap-section">
                <FieldGroup className="max-w-[440px]">
                  <Label htmlFor="new-run-loop">Loop</Label>
                  <Select
                    id="new-run-loop"
                    value={current ? loopId : ''}
                    aria-describedby={
                      cn(help && LOOP_HELP_ID, blocked && BLOCKED_HELP_ID) || undefined
                    }
                    onChange={(e) => choose(e.target.value)}
                  >
                    <option value="">(choose)</option>
                    {published.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </Select>
                  {help ? <HelpText id={LOOP_HELP_ID}>{help}</HelpText> : null}
                  {blocked ? <LoopHelp blocked={blocked} /> : null}
                </FieldGroup>
                {blocked ? (
                  <LoopNotice
                    key={JSON.stringify([blocked.reason, loopId])}
                    loopId={loopId}
                    blocked={blocked}
                  />
                ) : null}
                {current ? (
                  <RunLauncher key={loopId} loopId={loopId} currentVersionId={current} />
                ) : null}
              </div>
            );
          }}
        </QueryState>
      </Card>
    </Page>
  );
}
