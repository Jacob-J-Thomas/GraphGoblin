import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
import { kitchenSinkLoop, minimalLoop } from '@graphgoblin/contracts/testing';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi, problem, starterTemplateEntry, TS } from '../__fixtures__/fake-api.js';
import { renderApp, renderWith } from '../__fixtures__/render.js';
import { keys } from '../api/queries.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { LoopsPage } from './LoopsPage.js';

/** Exercise the page with the app's real announcer; no consumer-local live region. */
function renderLoops(api: FakeApi) {
  return renderWith(
    <>
      <LoopsPage />
      <NoticeAnnouncer />
    </>,
    '/loops',
    api,
  );
}

function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

describe('LoopsPage', () => {
  it('lists loops with publish state and last run status', async () => {
    const api = new FakeApi();
    const draft = api.addLoop({
      ...minimalLoop(),
      name: 'draft loop',
      description: 'just a draft',
    });
    const published = api.addLoop({ ...minimalLoop(), name: 'live loop' }, { published: true });
    api.addLoop({ ...minimalLoop(), name: 'changed loop' }, { published: true, draft: true });
    api.addRun({ loopId: published.id, status: 'failed', createdAt: '2026-10-01T00:00:00.000Z' });
    api.addRun({ loopId: published.id, status: 'succeeded', createdAt: TS });
    api.addRun({ loopId: published.id, status: 'running', createdAt: '2026-09-01T00:00:00.000Z' });
    renderApp('/loops', api);

    const liveRow = (await screen.findByRole('link', { name: 'live loop' })).closest('tr')!;
    expect(within(liveRow).getByText('published')).toBeInTheDocument();
    expect(within(liveRow).getByText('succeeded')).toBeInTheDocument();
    const draftRow = screen.getByRole('link', { name: 'draft loop' }).closest('tr')!;
    expect(within(draftRow).getByText('draft only')).toBeInTheDocument();
    expect(within(draftRow).getByText('never run')).toBeInTheDocument();
    expect(within(draftRow).getByText('just a draft')).toBeInTheDocument();
    expect(screen.getByText('published, unpublished changes')).toBeInTheDocument();
    void draft;
  });

  it('uses loop summaries for old history and deterministic ties without a global run query', async () => {
    const api = new FakeApi();
    const old = api.addLoop({ ...minimalLoop(), name: 'old history' });
    const empty = api.addLoop({ ...minimalLoop(), name: 'empty history' });
    api.addRun({
      id: 'A'.repeat(26),
      loopId: old.id,
      status: 'failed',
      createdAt: '2026-09-01T00:00:00.000Z',
    });
    const latest = api.addRun({
      id: 'Z'.repeat(26),
      loopId: old.id,
      status: 'cancelled',
      createdAt: '2026-09-01T00:00:00.000Z',
    });
    for (let i = 0; i < 501; i++) api.addRun({ loopId: 'unrelated', status: 'succeeded' });
    renderApp('/loops', api);
    const row = (await screen.findByRole('link', { name: old.name })).closest('tr')!;
    expect(within(row).getByRole('link', { name: 'cancelled' })).toHaveAttribute(
      'href',
      `/runs/${latest.id}`,
    );
    expect(
      within(screen.getByRole('link', { name: empty.name }).closest('tr')!).getByText('never run'),
    ).toBeVisible();
    expect(api.callsTo('GET', '/runs')).toHaveLength(0);
  });

  it.each(['pinned', 'initial_thread', 'thread_snapshot', 'events'])(
    'distinguishes unavailable %s history from a loop with no history',
    async (column) => {
      const api = new FakeApi();
      const damaged = api.addLoop({ ...minimalLoop(), name: `damaged ${column} history` });
      const empty = api.addLoop({ ...minimalLoop(), name: 'no history' });
      api.override(
        'GET /loops',
        () =>
          new Response(
            JSON.stringify({
              items: [
                { ...damaged, runCount: 2, latestRun: null },
                { ...empty, runCount: 0, latestRun: null },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
      );
      renderApp('/loops', api);
      const damagedRow = (await screen.findByRole('link', { name: damaged.name })).closest('tr')!;
      expect(within(damagedRow).getByText('latest run unavailable')).toBeVisible();
      expect(within(damagedRow).getByText('Check run history diagnostics.')).toBeVisible();
      expect(within(damagedRow).queryByRole('link', { name: 'running' })).not.toBeInTheDocument();
      expect(within(damagedRow).queryByText('never run')).not.toBeInTheDocument();
      expect(
        within(screen.getByRole('link', { name: empty.name }).closest('tr')!).getByText(
          'never run',
        ),
      ).toBeVisible();
    },
  );

  it('creates a loop and opens it in the editor', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    renderApp('/loops', api);
    expect(await screen.findByText('You have no loops yet.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('New loop name'), '  triage  ');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/loops\/.+\/edit$/),
    );
    expect(api.callsTo('POST', '/loops')[0]!.body).toMatchObject({
      definition: { name: 'triage' },
    });
    expect(api.callsTo('POST', '/loops')[0]!.headers.get('x-graphgoblin-client')).toBe('ui');
  });

  it('creates an editable template draft without setup, defaults, or readiness', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const entry = starterTemplateEntry();
    api.templates = [entry];
    renderApp('/loops', api);

    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    expect(await screen.findByRole('heading', { name: 'Choose a template' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Quick start' })).toBeInTheDocument();
    expect(screen.getByText(/Use a template to create an independent loop/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));

    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/loops\/.+\/edit$/),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const [createCall] = api.callsTo('POST', '/templates/quick-start/draft');
    expect(createCall?.body).toEqual({});
    const [created] = [...api.loops.values()];
    expect(created?.loop.draftVersionId).toBeTruthy();
    expect(created?.loop.currentVersionId).toBeUndefined();
    expect(api.callsTo('POST', '/templates/quick-start/prerequisites')).toHaveLength(0);
    expect(api.callsTo('POST', '/templates/quick-start/instantiate')).toHaveLength(0);
  });

  it('keeps all gallery actions guarded while creating and opening a draft', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    let finish!: (response: Response) => void;
    api.override(
      'POST /templates/:id/draft',
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    renderApp('/loops', api);

    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    const create = await screen.findByRole('button', { name: 'Use Quick start' });
    await user.click(create);
    const createCall = await waitFor(() => {
      const calls = api.callsTo('POST', '/templates/quick-start/draft');
      expect(calls).toHaveLength(1);
      return calls[0]!;
    });

    expect(create).toHaveAttribute('aria-disabled', 'true');
    expect(create).not.toBeDisabled();
    fireEvent.click(create);
    expect(api.callsTo('POST', '/templates/quick-start/draft')).toHaveLength(1);

    await act(async () => finish(await api.builtIn(createCall)));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/loops\/.+\/edit$/),
    );
    expect(api.callsTo('POST', '/templates/quick-start/draft')).toHaveLength(1);
  });

  it('omits setup readiness and setup-only queries while allowing a copy', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const entry = starterTemplateEntry();
    api.templates = [entry];
    renderApp('/loops', api);

    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    expect(screen.queryByText('No enabled assistant model is available.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Enable an available model in Settings\./)).not.toBeInTheDocument();
    expect(api.callsTo('GET', /model-catalog|system\/preflight|template-instances/)).toHaveLength(
      0,
    );
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/loops\/.+\/edit$/),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.callsTo('POST', '/templates/quick-start/draft')).toHaveLength(1);
    expect(api.callsTo('POST', '/templates/quick-start/prerequisites')).toHaveLength(0);
    expect(api.callsTo('POST', '/templates/quick-start/instantiate')).toHaveLength(0);
  });

  it('reports a failed draft request and never retries it automatically', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    api.override('POST /templates/:id/draft', () =>
      problem(503, 'DRAFT_UNAVAILABLE', 'The template draft could not be created.'),
    );
    renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    await user.click(await screen.findByRole('button', { name: 'Use Quick start' }));
    expect(
      await screen.findByRole('group', { name: 'Could not create the Quick start draft' }),
    ).toHaveTextContent('The template draft could not be created.');
    expect(screen.getByText(/check the loop list/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/templates/quick-start/draft')).toHaveLength(1);
    expect(api.callsTo('POST', '/templates/quick-start/prerequisites')).toHaveLength(0);
    expect(api.callsTo('POST', '/templates/quick-start/instantiate')).toHaveLength(0);
  });

  it('shows an empty gallery and still creates a template draft without typed settings defaults', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const emptyGallery = renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    expect(await screen.findByText('No templates are available right now.')).toBeInTheDocument();
    emptyGallery.unmount();

    const withNoDefaults = new FakeApi();
    const entry = starterTemplateEntry();
    withNoDefaults.templates = [entry];
    renderApp('/loops', withNoDefaults);
    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    await user.click(await screen.findByRole('button', { name: 'Use Quick start' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/loops\/.+\/edit$/),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(withNoDefaults.callsTo('POST', '/templates/quick-start/draft')).toHaveLength(1);
  });

  it('reports a failed create', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.override('POST /loops', () => problem(400, 'VALIDATION_FAILED', 'bad name'));
    renderApp('/loops', api);
    await user.type(await screen.findByLabelText('New loop name'), 'x');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('group', { name: 'Could not create loop' })).toHaveTextContent(
      'bad name',
    );
  });

  it('imports an export file and reports bad files and server errors', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    renderApp('/loops', api);
    const input = await screen.findByLabelText('Import an exported loop (JSON)');
    const exported = {
      format: 'graphgoblin-loop',
      formatVersion: CURRENT_DEFINITION_FORMAT,
      exportedAt: TS,
      loop: kitchenSinkLoop(),
    };
    await user.upload(
      input,
      new File([JSON.stringify(exported)], 'sink.json', { type: 'application/json' }),
    );
    expect(
      await screen.findByRole('group', { name: 'Imported "kitchen-sink".' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'kitchen-sink' })).toBeInTheDocument();

    await user.upload(input, new File(['not json'], 'bad.json', { type: 'application/json' }));
    expect(await screen.findByRole('group', { name: 'Could not import loop' })).toHaveTextContent(
      'bad.json is not a JSON document.',
    );
    // The refusal describes the picker, after the chosen file's name, and marks it invalid.
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('bad.json bad.json is not a JSON document.');

    await user.upload(input, new File(['{"nope":1}'], 'other.json', { type: 'application/json' }));
    expect(await screen.findByRole('group', { name: 'Could not import loop' })).toHaveTextContent(
      'neither a loop export',
    );

    api.override(
      'POST /loops/import',
      () =>
        new Response(
          JSON.stringify({
            loop: { id: 'x', name: 'warned', ownerId: 'local', createdAt: TS, updatedAt: TS },
            issues: [{ code: 'NO_EXIT', severity: 'error', message: 'needs exit' }],
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
    );
    await user.upload(input, new File(['{}'], 'warned.json', { type: 'application/json' }));
    expect(await screen.findByText('NO_EXIT: needs exit')).toBeInTheDocument();
    fireEvent.change(input, { target: { files: [] } });
  });

  it('refuses an older-format export and says it is not converted', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    renderApp('/loops', api);
    const input = await screen.findByLabelText('Import an exported loop (JSON)');
    const document = { format: 'graphgoblin-loop', formatVersion: 3, exportedAt: TS, loop: {} };
    await user.upload(
      input,
      new File([JSON.stringify(document)], 'old-loop.json', { type: 'application/json' }),
    );
    const alert = await screen.findByRole('group', { name: 'Could not import loop' });
    expect(alert).toHaveTextContent(
      'This loop export is format 3; this build reads only format 4 and does not convert other formats. Re-create the loop in this build, or export it again from a build that writes format 4.',
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(api.loops.size).toBe(0);
  });

  it('exports the published version or the draft as a download', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'Live Loop!' }, { published: true });
    api.addLoop({ ...minimalLoop(), name: 'drafty' });
    const create = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'Export Live Loop!' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(revoke).toHaveBeenCalledWith('blob:x');
    expect(api.callsTo('GET', /\/export$/)[0]!.search.get('draft')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Export drafty' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2));
    expect(api.callsTo('GET', /\/export$/)[1]!.search.get('draft')).toBe('true');

    api.override('GET /loops/:id/export', () => problem(404, 'VERSION_NOT_FOUND', 'no version'));
    await user.click(screen.getByRole('button', { name: 'Export drafty' }));
    expect(
      await screen.findByRole('group', { name: 'Could not export “drafty”.' }),
    ).toHaveTextContent('no version');
  });

  it('names the download from the loop name with accented letters folded (#853)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'Café orders' });
    api.addLoop({ ...minimalLoop(), name: 'My Loop!' });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
    // The name the page hands to the browser, read from the anchor that downloadJson clicks.
    const downloads: string[] = [];
    function capture(this: HTMLAnchorElement) {
      downloads.push(this.download);
    }
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(capture);
    try {
      renderLoops(api);
      await user.click(await screen.findByRole('button', { name: 'Export Café orders' }));
      await waitFor(() => expect(downloads).toHaveLength(1));
      expect(downloads).toEqual(['cafe-orders.graphgoblin.json']);
      await user.click(screen.getByRole('button', { name: 'Export My Loop!' }));
      await waitFor(() => expect(downloads).toHaveLength(2));
      expect(downloads).toEqual(['cafe-orders.graphgoblin.json', 'my-loop.graphgoblin.json']);
      expect(api.callsTo('GET', /\/export$/)).toHaveLength(2);
    } finally {
      click.mockRestore();
    }
  });

  it('deletes a loop after confirmation and shows refusals', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const doomed = api.addLoop({ ...minimalLoop(), name: 'doomed' });
    api.addRun({ loopId: doomed.id, status: 'succeeded' });
    api.addRun({ loopId: doomed.id, status: 'failed' });
    api.addLoop({ ...minimalLoop(), name: 'busy' });
    renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'Delete doomed' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'all its versions, its triggers and all its runs (2) will be deleted',
    );
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'including run history and artifact references',
    );
    expect(screen.getByRole('alertdialog')).toHaveTextContent('subloop');
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(api.callsTo('DELETE', '/loops')).toHaveLength(0);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete doomed' })).toHaveFocus(),
    );
    await user.click(screen.getByRole('button', { name: 'Delete doomed' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete doomed' }));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'doomed' })).not.toBeInTheDocument(),
    );

    api.override('DELETE /loops/:id', () =>
      problem(409, 'LOOP_IN_USE', 'the loop has active runs; cancel them first'),
    );
    await user.click(screen.getByRole('button', { name: 'Delete busy' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete busy' }));
    const refusal = await screen.findByRole('group', { name: 'Could not delete “busy”.' });
    expect(refusal).toHaveTextContent('the loop has active runs');
    expect(refusal).toHaveTextContent('LOOP_IN_USE');
    expect(refusal).toHaveTextContent('cancel them first');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm delete busy' }));
    expect(
      await screen.findByRole('group', { name: 'Could not delete “busy”.' }),
    ).toHaveTextContent('the loop has active runs');
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(
      screen.queryByRole('group', { name: 'Could not delete “busy”.' }),
    ).not.toBeInTheDocument();
  });

  it('returns focus to Loops when deleting the last ordinary loop removes its whole group', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'last ordinary loop' });
    const gateway = api.addLoop({ ...minimalLoop(), name: 'Gateway chat' });
    const stored = api.loops.get(gateway.id)!;
    api.loops.set(gateway.id, {
      ...stored,
      loop: {
        ...stored.loop,
        system: { kind: 'chat', protocol: 'graphgoblin.chat.v1', audience: { kind: 'gateway' } },
      },
    });
    renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'Delete last ordinary loop' }));
    expect(screen.getByRole('link', { name: 'Chat on this gateway' })).toHaveClass('touch-target');
    await user.click(screen.getByRole('button', { name: 'Confirm delete last ordinary loop' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Your loops' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Loops' })).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'System loops' })).toBeVisible();
    // Only system loops remain: the first-run card says so without calling the list empty (#260).
    expect(screen.getByRole('region', { name: 'Start your first loop' })).toHaveTextContent(
      'You have no loops of your own yet. System loops are listed below.',
    );
    await user.tab();
    expect(screen.getByRole('heading', { name: 'Loops' })).not.toHaveAttribute('tabindex');
  });

  it('shows the exact server count beyond the global page limit', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const created = api.addLoop({ ...minimalLoop(), name: 'many-runs' });
    for (let i = 0; i < 501; i++) api.addRun({ loopId: created.id, status: 'succeeded' });
    renderApp('/loops', api);
    await user.click(await screen.findByRole('button', { name: 'Delete many-runs' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('all its runs (501) will be deleted');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('(501)');
  });

  it('shows export progress and ignores repeated clicks until the request finishes', async () => {
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'slow' });
    let finish!: (response: Response) => void;
    api.override(
      'GET /loops/:id/export',
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    renderApp('/loops', api);
    const button = await screen.findByRole('button', { name: 'Export slow' });
    const edit = screen.getByRole('link', { name: 'Edit slow' });
    expect(edit).toHaveClass('h-8', 'border-strong', 'cursor-pointer');
    const user = userEvent.setup();
    await user.click(button);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveFocus();
    expect(button).toHaveTextContent('Exporting…');
    expect(screen.getByText('Exporting slow…')).toHaveAttribute('role', 'status');
    fireEvent.click(button);
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(1);
    await act(() => Promise.resolve(finish(problem(404, 'VERSION_NOT_FOUND', 'no version'))));
    expect(
      await screen.findByRole('group', { name: 'Could not export “slow”.' }),
    ).toHaveTextContent('no version');
    expect(button).toHaveAttribute('aria-disabled', 'false');
    expect(button).toHaveFocus();
  });

  it('shows a clear offline state', async () => {
    const api = new FakeApi();
    api.offline = true;
    renderApp('/loops', api);
    const offline = await screen.findByRole('group', { name: 'Offline' });
    expect(offline).toHaveTextContent('Loops needs the GraphGoblin API');
  });
});

describe('LoopsPage notice lifetimes (#626)', () => {
  it('closes a create failure silently without changing its name, invalidity or stored loops', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const existing = api.addLoop({ ...minimalLoop(), name: 'Existing' });
    api.override('POST /loops', () => problem(400, 'LOOP_NAME_INVALID', 'bad name'));
    const { queryClient } = renderLoops(api);
    const input = screen.getByRole('textbox', { name: 'New loop name' });
    await user.type(input, 'Keep my name');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const title = 'Could not create loop';
    const failed = await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent('bad name'));
    const said = spoken('assertive').firstElementChild;
    const stored = structuredClone([...api.loops]);
    const calls = api.calls.length;
    expect(failed).not.toHaveAttribute('aria-live');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(input).toHaveValue('Keep my name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('bad name (LOOP_NAME_INVALID)');
    expect(document.getElementById('new-loop-error')).toBeVisible();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(api.calls).toHaveLength(calls);
    expect([...api.loops]).toEqual(stored);
    expect(api.loops.get(existing.id)?.loop.name).toBe('Existing');

    // A normal list refresh does not turn the old failure into another occurrence.
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();

    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent('bad name');
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent('bad name'));
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    expect(api.callsTo('POST', '/loops')).toHaveLength(2);
    expect([...api.loops]).toEqual(stored);
  });

  it('keeps a refused file invalid and described after close, and reports a new choice in the same words', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const { queryClient } = renderLoops(api);
    const input = screen.getByLabelText('Import an exported loop (JSON)');
    const file = new File(['not JSON'], 'private-name.json', { type: 'application/json' });
    await user.upload(input, file);
    const title = 'Could not import loop';
    const reason = 'private-name.json is not a JSON document.';
    const failed = await screen.findByRole('group', { name: title });
    expect(failed).toHaveTextContent(reason);
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(`${title}. ${reason}`));
    const said = spoken('assertive').firstElementChild;
    const calls = api.calls.length;

    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(`private-name.json ${reason}`);
    expect(document.getElementById('import-loop-result')).toBeVisible();
    expect(screen.getByText('private-name.json')).toBeVisible();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(api.calls).toHaveLength(calls);
    expect(api.callsTo('POST', '/loops/import')).toHaveLength(0);
    expect(api.loops.size).toBe(0);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();

    // The picker resets its native value, so choosing the same file is a real new attempt.
    await user.upload(input, file);
    expect(await screen.findByRole('group', { name: title })).toBeVisible();
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(`${title}. ${reason}`));
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    expect(api.callsTo('POST', '/loops/import')).toHaveLength(0);
    // Occurrences are opaque: file contents and names are never put in identity attributes.
    for (const element of document.querySelectorAll('[data-notice], [data-notice-anchor]')) {
      for (const attribute of element.attributes) {
        if (attribute.name.startsWith('data-'))
          expect(attribute.value).not.toContain('private-name');
      }
    }
  });

  it('expires a clean import report after six active seconds, pausing hover and focus without undoing the import', async () => {
    vi.useFakeTimers();
    const api = new FakeApi();
    const view = renderLoops(api);
    const advance = async (milliseconds: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(milliseconds);
      });
    };
    try {
      const input = screen.getByLabelText('Import an exported loop (JSON)');
      const exported = {
        format: 'graphgoblin-loop',
        formatVersion: CURRENT_DEFINITION_FORMAT,
        exportedAt: TS,
        loop: { ...minimalLoop(), name: 'Timed import' },
      };
      const file = new File([JSON.stringify(exported)], 'timed.json', { type: 'application/json' });
      Object.defineProperty(file, 'text', {
        value: () => Promise.resolve(JSON.stringify(exported)),
      });
      await act(async () => {
        fireEvent.change(input, { target: { files: [file] } });
        await vi.advanceTimersByTimeAsync(1);
      });
      const title = 'Imported "Timed import".';
      const report = screen.getByRole('group', { name: title });
      expect(report).toHaveAttribute('data-notice', 'report');
      expect(spoken('polite')).toHaveTextContent(title);
      const said = spoken('polite').firstElementChild;
      const stored = structuredClone([...api.loops]);
      expect(api.callsTo('POST', '/loops/import')).toHaveLength(1);

      await advance(2_000);
      fireEvent.mouseEnter(report);
      await advance(12_000);
      expect(report).toBeVisible();
      const close = within(report).getByRole('button', { name: 'Dismiss notice' });
      act(() => close.focus());
      fireEvent.mouseLeave(report);
      await advance(12_000);
      expect(report).toBeVisible();
      expect(close).toHaveFocus();

      act(() => input.focus());
      await advance(3_900);
      expect(report).toBeVisible();
      await advance(200);
      expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
      expect(input).toHaveFocus();
      expect(spoken('polite')).toBeEmptyDOMElement();
      expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Open imported loop “Timed import”' }),
      ).toHaveAttribute('href', `/loops/${[...api.loops.keys()][0]}/edit`);
      expect(input).not.toHaveAttribute('aria-invalid');
      expect([...api.loops]).toEqual(stored);
      expect(api.callsTo('POST', '/loops/import')).toHaveLength(1);
      await advance(10_000);
      expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
      expect([...api.loops]).toEqual(stored);

      // Another client removes that loop. Choosing the same export now creates a genuinely new
      // result with the same words; dismissal/expiry of the old result must not suppress it.
      api.loops.delete(stored[0]![0]);
      await act(async () => {
        fireEvent.change(input, { target: { files: [file] } });
        await vi.advanceTimersByTimeAsync(1);
      });
      const again = screen.getByRole('group', { name: title });
      expect(again).toBeVisible();
      expect(spoken('polite')).toHaveTextContent(title);
      expect(spoken('polite').firstElementChild).not.toBe(said);
      expect(api.callsTo('POST', '/loops/import')).toHaveLength(2);
      for (const call of api.callsTo('POST', '/loops/import')) expect(call.body).toEqual(exported);
      const createdAgain = structuredClone([...api.loops]);
      fireEvent.click(within(again).getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
      expect(spoken('polite')).toBeEmptyDOMElement();
      expect([...api.loops]).toEqual(createdAgain);
      expect(api.callsTo('POST', '/loops/import')).toHaveLength(2);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it.each(['warning', 'error'] as const)(
    'keeps imported %s issues until close while preserving the created outcome',
    async (severity) => {
      vi.useFakeTimers();
      const api = new FakeApi();
      api.override('POST /loops/import', async (call) => {
        const response = await api.builtIn(call);
        const result = (await response.json()) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            ...result,
            issues: [{ code: 'REVIEW_GRAPH', severity, message: 'Review this graph.' }],
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      });
      const view = renderLoops(api);
      try {
        const document = {
          format: 'graphgoblin-loop',
          formatVersion: CURRENT_DEFINITION_FORMAT,
          exportedAt: TS,
          loop: { ...minimalLoop(), name: 'Imported with issues' },
        };
        const file = new File(['{}'], 'issues.json', { type: 'application/json' });
        Object.defineProperty(file, 'text', {
          value: () => Promise.resolve(JSON.stringify(document)),
        });
        const input = screen.getByLabelText('Import an exported loop (JSON)');
        await act(async () => {
          fireEvent.change(input, { target: { files: [file] } });
          await vi.advanceTimersByTimeAsync(1);
        });
        const title = 'Imported "Imported with issues".';
        const notice = screen.getByRole('group', { name: title });
        expect(notice).toHaveAttribute('data-notice', severity);
        expect(notice).toHaveTextContent('REVIEW_GRAPH: Review this graph.');
        expect(input).not.toHaveAttribute('aria-invalid');
        const stored = structuredClone([...api.loops]);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(60_000);
        });
        expect(notice).toBeVisible();
        fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
        expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
        expect(
          screen.getByRole('link', { name: 'Open imported loop “Imported with issues”' }),
        ).toBeVisible();
        expect([...api.loops]).toEqual(stored);
        expect(api.callsTo('POST', '/loops/import')).toHaveLength(1);
        expect(spoken('assertive')).toBeEmptyDOMElement();
        expect(spoken('polite')).toBeEmptyDOMElement();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    },
  );

  it('retains export dismissal and speech identity across list failures and shows a repeated explicit failure', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'Export fixture' }, { published: true });
    api.override('GET /loops/:id/export', () => problem(404, 'VERSION_NOT_FOUND', 'no version'));
    const { queryClient } = renderLoops(api);
    const title = 'Could not export “Export fixture”.';
    await user.click(await screen.findByRole('button', { name: 'Export Export fixture' }));
    await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent('no version'));
    const said = spoken('assertive').firstElementChild;
    const stored = structuredClone([...api.loops]);

    // QueryState removes the table while its list is unavailable; the event belongs to the page.
    api.override('GET /loops', () => problem(503, 'UNAVAILABLE', 'list unavailable'));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    await screen.findByRole('group', { name: 'Could not load loops' });
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    api.override('GET /loops', (call) => api.builtIn(call));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    const restored = await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive').firstElementChild).toBe(said));
    const calls = api.calls.length;

    await user.click(within(restored).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(api.calls).toHaveLength(calls);
    expect([...api.loops]).toEqual(stored);
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(1);
    await user.type(screen.getByRole('textbox', { name: 'New loop name' }), 'unrelated text');
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();

    await user.click(screen.getByRole('button', { name: 'Export Export fixture' }));
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent('no version');
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent('no version'));
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(2);
    expect(api.callsTo('GET', /\/export$/).every((call) => !call.search.has('draft'))).toBe(true);
    expect([...api.loops]).toEqual(stored);
  });

  it('keeps the export guard across a temporary table absence and allows a different row to export', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.addLoop({ ...minimalLoop(), name: 'Pending export' });
    api.addLoop({ ...minimalLoop(), name: 'Other export' });
    let finish!: (response: Response) => void;
    let first = true;
    api.override('GET /loops/:id/export', () => {
      if (!first) return problem(404, 'VERSION_NOT_FOUND', 'other failure');
      first = false;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const { queryClient } = renderLoops(api);
    await user.click(await screen.findByRole('button', { name: 'Export Pending export' }));
    await waitFor(() => expect(api.callsTo('GET', /\/export$/)).toHaveLength(1));
    api.override('GET /loops', () => problem(503, 'UNAVAILABLE', 'list unavailable'));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    await screen.findByRole('group', { name: 'Could not load loops' });
    api.override('GET /loops', (call) => api.builtIn(call));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['loops'], exact: true });
    });
    const pending = await screen.findByRole('button', { name: 'Export Pending export' });
    expect(pending).not.toBeDisabled();
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(pending);
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Export Other export' }));
    expect(
      await screen.findByRole('group', { name: 'Could not export “Other export”.' }),
    ).toHaveTextContent('other failure');
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(2);

    await act(() => Promise.resolve(finish(problem(404, 'VERSION_NOT_FOUND', 'first failure'))));
    expect(
      await screen.findByRole('group', { name: 'Could not export “Pending export”.' }),
    ).toHaveTextContent('first failure');
    expect(pending).toHaveAttribute('aria-disabled', 'false');
    expect(api.callsTo('GET', /\/export$/)).toHaveLength(2);
  });
});

describe('LoopsPage first run and template catalogue (#260)', () => {
  const guideUrl =
    'https://github.com/Jacob-J-Thomas/GraphGoblin/blob/main/docs/guide/05-mcp-and-codex-plugin.md';
  const unavailable = () =>
    problem(503, 'CATALOGUE_UNAVAILABLE', 'The template catalogue is unavailable.');

  it('leads an empty page, once loaded, with asking an agent over MCP and keeps every other start', async () => {
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    renderLoops(api);
    // Loading is not empty: the card waits for the list.
    expect(screen.getByText('Loading loops…')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Start your first loop' })).not.toBeInTheDocument();

    const guide = await screen.findByRole('region', { name: 'Start your first loop' });
    expect(guide).toHaveTextContent('You have no loops yet.');
    expect(guide).toHaveTextContent('Ask your agent to build one.');
    expect(screen.queryByText('Loading loops…')).not.toBeInTheDocument();
    const link = within(guide).getByRole('link', { name: 'Read the MCP guide' });
    expect(link).toHaveAttribute('href', guideUrl);
    // The agent route comes first; templates, Create and Import follow it and stay available.
    const opener = await screen.findByRole('button', { name: 'New from template' });
    expect(link.compareDocumentPosition(opener) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(screen.getByRole('textbox', { name: 'New loop name' })).toBeEnabled();
    expect(screen.getByLabelText('Import an exported loop (JSON)')).toBeEnabled();
    expect(guide).toHaveTextContent(
      'Or start below: choose New from template, create a loop by name, or import an export.',
    );
  });

  it('retries a failed catalogue on its own request, shows a repeated failure once more and recovers in place', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    api.override('GET /templates', unavailable);
    renderLoops(api);
    const title = 'Could not load templates';
    const failed = await screen.findByRole('group', { name: title });
    expect(failed).toHaveTextContent('The template catalogue is unavailable.');
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(title));
    const said = spoken('assertive').firstElementChild;
    const retry = screen.getByRole('button', { name: 'Retry loading templates' });
    expect(retry).toHaveAccessibleDescription('Templates did not load.');
    expect(screen.queryByRole('button', { name: 'New from template' })).not.toBeInTheDocument();
    const name = screen.getByRole('textbox', { name: 'New loop name' });
    await user.type(name, 'half-typed');

    // Closing the notice leaves the failure's line and its Retry.
    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(retry).toBeVisible();

    // One request per retry, even when activated twice. The closed notice stays closed while it
    // runs; failing in the same words, it is a new failure, shown and said once more.
    let answer!: (response: Response) => void;
    api.override(
      'GET /templates',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    await user.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Loading templates…')).toHaveAttribute('role', 'status');
    fireEvent.click(retry);
    expect(api.callsTo('GET', '/templates')).toHaveLength(2);
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    await act(() => Promise.resolve(answer(unavailable())));
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent(
      'The template catalogue is unavailable.',
    );
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(title));
    expect(spoken('assertive').children).toHaveLength(1);
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute('aria-disabled', 'false');

    // The catalogue answers again: Retry shows the gallery in place and hands focus to its opener.
    api.override('GET /templates', (call) => api.builtIn(call));
    await user.click(retry);
    const opener = await screen.findByRole('button', { name: 'New from template' });
    await waitFor(() => expect(opener).toHaveFocus());
    expect(retry).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(screen.queryByText('Templates did not load.')).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(name).toHaveValue('half-typed');
    expect(api.callsTo('GET', '/templates')).toHaveLength(3);
  });

  it('holds a failure and its focused Retry through an automatic re-read and says a same failure once', async () => {
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    api.override('GET /templates', unavailable);
    const { queryClient } = renderLoops(api);
    const title = 'Could not load templates';
    const failed = await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(title));
    const said = spoken('assertive').firstElementChild;
    const retry = screen.getByRole('button', { name: 'Retry loading templates' });
    act(() => retry.focus());

    // A reconnect or refocus re-reads the catalogue, passing through pending: the failure, its
    // notice and Retry stay in place, with focus, while it runs.
    let answer!: (response: Response) => void;
    api.override(
      'GET /templates',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    let reread!: Promise<void>;
    act(() => {
      reread = queryClient.refetchQueries({ queryKey: keys.templates });
    });
    await waitFor(() => expect(retry).toHaveAttribute('aria-busy', 'true'));
    expect(retry).toHaveFocus();
    expect(screen.getByRole('group', { name: title })).toBe(failed);
    expect(screen.getByText('Loading templates…')).toHaveAttribute('role', 'status');
    fireEvent.click(retry);
    expect(api.callsTo('GET', '/templates')).toHaveLength(2);

    // The same outcome is the same failure: not shown or said again.
    await act(async () => {
      answer(unavailable());
      await reread;
    });
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.getByRole('group', { name: title })).toBe(failed);
    expect(retry).toHaveFocus();
    expect(spoken('assertive').children).toHaveLength(1);
    await waitFor(() => expect(spoken('assertive').firstElementChild).toBe(said));

    // A re-read that loads ends the hold: the gallery shows and the failure goes.
    api.override('GET /templates', (call) => api.builtIn(call));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: keys.templates });
    });
    expect(await screen.findByRole('button', { name: 'New from template' })).toBeVisible();
    expect(retry).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(screen.queryByText('Templates did not load.')).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(api.callsTo('GET', '/templates')).toHaveLength(3);
  });

  it('keeps a loaded gallery open and in use through a failed catalogue refresh', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.templates = [starterTemplateEntry()];
    const { queryClient } = renderLoops(api);
    await user.click(await screen.findByRole('button', { name: 'New from template' }));
    const use = await screen.findByRole('button', { name: 'Use Quick start' });
    api.override('GET /templates', unavailable);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: keys.templates });
    });
    expect(api.callsTo('GET', '/templates')).toHaveLength(2);
    expect(use).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide templates' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(
      screen.queryByRole('group', { name: 'Could not load templates' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Retry loading templates' }),
    ).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
  });
});
