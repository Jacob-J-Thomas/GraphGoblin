import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { StorageStatusSchema } from '@graphgoblin/contracts';
import { unwrap } from '@graphgoblin/api-client';
import { useApi } from '../api/context.js';
import { Notice } from '../components/ui/index.js';

/**
 * Storage that is low, or whose measurement or cleanup could not finish, as a warning in the
 * standard notice (#626). It stays until the user closes it with its ×.
 *
 * A cached observation: neither polling, following the link nor closing the notice grants
 * deletion consent, starts cleanup or changes what was observed. The × only removes the notice.
 *
 * Its group keeps its earlier name, "Storage pressure", for assistive technology only: the name
 * is neither shown nor announced, so what the notice says is unchanged.
 *
 * One occurrence of the warning is a run of observations in the same state, which keys the
 * notice. A poll that finds that state again continues it, whatever its `checkedAt`, volumes or
 * counts: a closed warning stays closed, and an open one is not announced again unless its words
 * change, which only the kept-resources sentence can. A different state is a different warning,
 * and an adequate observation ends the occurrence; either way the next warning appears and is
 * announced anew. Closing lasts while this component stays mounted, as the app shell keeps it
 * across pages; it is not stored.
 */
export function StorageNotice() {
  const client = useApi();
  const query = useQuery({
    queryKey: ['system', 'storage'],
    queryFn: async ({ signal }) =>
      StorageStatusSchema.parse(
        unwrap(await client.GET('/system/storage', { signal, cache: 'no-store' })),
      ),
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: false,
  });
  const status = query.data;
  if (!status || status.state === 'adequate') return null;
  const message =
    status.state === 'unavailable'
      ? 'Storage measurement or cleanup could not finish. Check available disk space; protected resources stay kept.'
      : status.state === 'no-eligible'
        ? 'Storage is low. No approved eligible history could be cleaned. Review history you can remove or free disk space.'
        : 'Storage is low. Cleanup removes only history you marked delete-ready and its owned, unshared resources.';
  return (
    <Notice key={status.state} kind="warning" aria-label="Storage pressure" className="mx-4 my-2">
      <p>
        {message}{' '}
        {status.preservedResources > 0
          ? 'Shared, linked, unproven or deferred resources are kept.'
          : null}
      </p>
      <Link to="/runs" className="text-link underline">
        Review run history
      </Link>
    </Notice>
  );
}
