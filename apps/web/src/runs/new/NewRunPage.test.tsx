import type { LoopDefinitionInput } from '@graphgoblin/contracts';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FakeApi, problem } from '../../__fixtures__/fake-api.js';
import { renderApp } from '../../__fixtures__/render.js';
import { NoticeAnnouncer } from '../../components/ui/index.js';
import { newRunPath } from './paths.js';

/** A loop whose manual trigger takes a repo name (required) and a limit. */
function withInput(name: string, label = 'Start'): LoopDefinitionInput {
  return {
    ...minimalLoop(),
    name,
    nodes: [
      {
        id: 'start',
        kind: 'trigger',
        label,
        config: {
          type: 'manual',
          inputSchema: {
            type: 'object',
            properties: { repo: { type: 'string' }, limit: { type: 'integer' } },
            required: ['repo'],
          },
        },
      },
      {
        id: 'cron',
        kind: 'trigger',
        label: 'Nightly',
        config: { type: 'cron', expression: '0 2 * * *', timezone: 'UTC' },
      },
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
    edges: [
      { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'done', port: 'in' } },
      { id: 'e2', from: { node: 'cron', port: 'out' }, to: { node: 'done', port: 'in' } },
    ],
  };
}

const runStarts = (api: FakeApi) => api.callsTo('POST', /^\/loops\/[^/]+\/runs$/);

/** Every request that could change something; closing a notice sends none. */
const writes = (api: FakeApi) => api.calls.filter((call) => call.method !== 'GET');

/** A loop whose only trigger is a schedule, so nothing here can start it. */
function cronOnlyLoop(): LoopDefinitionInput {
  return {
    ...minimalLoop(),
    name: 'cron only',
    nodes: [
      {
        id: 'start',
        kind: 'trigger',
        label: 'Nightly',
        config: { type: 'cron', expression: '0 2 * * *', timezone: 'UTC' },
      },
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
  };
}

/**
 * What the one shared announcer holds that matches `text`, at one politeness or either. The tests
 * that read it mount it beside the app, as each entry does (app/bootstrap.tsx).
 */
function spoken(text: RegExp, politeness?: 'polite' | 'assertive'): HTMLElement[] {
  const region = politeness ? ` [aria-live="${politeness}"]` : '';
  return screen.queryAllByText(text, { selector: `[data-notice-announcer]${region} p` });
}

describe('New run', () => {
  it('builds its address, with or without a loop', () => {
    expect(newRunPath()).toBe('/runs/new');
    expect(newRunPath('L 1')).toBe('/runs/new?loop=L%201');
  });

  it('lists only published loops and keeps the choice in the address', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(withInput('alpha'), { published: true });
    api.addLoop({ ...minimalLoop(), name: 'draft only' });
    renderApp('/runs', api);

    // Runs' New run action opens the flow; filtered to a loop, it opens with that loop chosen.
    await user.click(await screen.findByRole('link', { name: 'New run' }));
    expect(await screen.findByRole('heading', { name: 'New run' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/runs\/new$/);
    expect(screen.getByText(/Choose a published loop/)).toBeInTheDocument();
    const select = screen.getByLabelText('Loop');
    expect(within(select).queryByText('draft only')).toBeNull();
    expect(screen.getByRole('link', { name: 'All runs' })).toHaveAttribute('href', '/runs');

    await user.selectOptions(select, loop.id);
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(`/runs/new?loop=${loop.id}`),
    );
    expect(await screen.findByRole('region', { name: 'Start a run' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Runs of this loop' })).toHaveAttribute(
      'href',
      `/runs?loop=${loop.id}`,
    );
    await user.selectOptions(select, '');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/runs\/new$/));
    expect(screen.queryByRole('region', { name: 'Start a run' })).toBeNull();
  });

  it('opens with the loop of a deep link chosen and starts a run of the current version', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(withInput('alpha', 'Old start'), { published: true });
    const current = api.publishVersion(loop.id, withInput('alpha'));
    renderApp(newRunPath(loop.id), api);

    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    expect(screen.getByLabelText('Loop')).toHaveValue(loop.id);
    const version = within(launcher).getByLabelText('Version');
    expect(version).toHaveValue(current.id);
    expect(
      within(version)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      expect.stringMatching(/^v2 \(current\), published /),
      expect.stringMatching(/^v1, published /),
    ]);
    expect(version).toHaveAccessibleDescription(/can run at the same time/);
    // Manual triggers only.
    const trigger = within(launcher).getByLabelText('Trigger');
    expect(
      within(trigger)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Start (start)']);

    // The input is checked against the trigger's schema before anything is sent.
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    expect(await within(launcher).findByRole('alert')).toHaveTextContent(/repo/);
    expect(runStarts(api)).toHaveLength(0);

    await user.type(within(launcher).getByLabelText('repo'), 'graphgoblin');
    await user.type(within(launcher).getByLabelText('limit'), '3');
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/runs\/[0-9A-Z]{26}$/),
    );
    expect(runStarts(api).at(-1)!.body).toEqual({
      triggerNodeId: 'start',
      versionId: current.id,
      input: { repo: 'graphgoblin', limit: 3 },
    });
  });

  it('starts an older published version when chosen, and runs may overlap', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(minimalLoop(), { published: true });
    const first = api.loops.get(loop.id)!.current!;
    api.publishVersion(loop.id, minimalLoop());
    const view = renderApp(newRunPath(loop.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    await user.selectOptions(within(launcher).getByLabelText('Version'), first.id);
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(1));
    expect(runStarts(api)[0]!.body).toMatchObject({ versionId: first.id });
    view.unmount();

    // A second run while the first is still queued: nothing stops it.
    renderApp(newRunPath(loop.id), api);
    const again = await screen.findByRole('region', { name: 'Start a run' });
    await user.click(within(again).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(2));
    expect([...api.runs.values()].filter((r) => r.status === 'queued')).toHaveLength(2);
  });

  it('starts from the manual trigger chosen, with that trigger’s input form', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const twoStarts = withInput('two starts');
    twoStarts.nodes.push({
      id: 'quick',
      kind: 'trigger',
      label: 'Quick',
      config: { type: 'manual' },
    });
    twoStarts.edges.push({
      id: 'e3',
      from: { node: 'quick', port: 'out' },
      to: { node: 'done', port: 'in' },
    });
    const loop = api.addLoop(twoStarts, { published: true });
    renderApp(newRunPath(loop.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    expect(within(launcher).getByLabelText('repo')).toBeInTheDocument();
    await user.selectOptions(within(launcher).getByLabelText('Trigger'), 'quick');
    // No input schema: a free JSON input instead of the repo field.
    expect(within(launcher).queryByLabelText('repo')).toBeNull();
    await user.type(within(launcher).getByLabelText('Input (JSON)'), '{{"n": 1}');
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(1));
    expect(runStarts(api)[0]!.body).toMatchObject({ triggerNodeId: 'quick', input: { n: 1 } });
  });

  it('sends empty text, null, zero and false as entered, and leaves out what was not (#235)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const typed = minimalLoop();
    typed.nodes[0] = {
      id: 'start',
      kind: 'trigger',
      label: 'Start',
      config: {
        type: 'manual',
        inputSchema: {
          type: 'object',
          properties: {
            untouched: { type: 'string' },
            note: { type: 'string' },
            details: { type: 'null' },
            count: { type: 'integer' },
            approved: { type: 'boolean' },
          },
        },
      },
    };
    const loop = api.addLoop(typed, { published: true });
    const view = renderApp(newRunPath(loop.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    await user.type(within(launcher).getByLabelText('note'), 'x');
    await user.clear(within(launcher).getByLabelText('note'));
    await user.type(within(launcher).getByLabelText('details'), 'null');
    await user.type(within(launcher).getByLabelText('count'), '0');
    await user.click(
      within(within(launcher).getByRole('radiogroup', { name: 'approved' })).getByRole('radio', {
        name: 'No',
      }),
    );
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(1));
    expect((runStarts(api)[0]!.body as { input: unknown }).input).toStrictEqual({
      note: '',
      details: null,
      count: 0,
      approved: false,
    });
    view.unmount();

    // A free JSON input: none sends no input at all, while null is an input.
    const free = api.addLoop({ ...minimalLoop(), name: 'free' }, { published: true });
    const again = renderApp(newRunPath(free.id), api);
    const launcherAgain = await screen.findByRole('region', { name: 'Start a run' });
    await user.click(within(launcherAgain).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(2));
    expect(runStarts(api)[1]!.body).not.toHaveProperty('input');
    again.unmount();
    renderApp(newRunPath(free.id), api);
    const third = await screen.findByRole('region', { name: 'Start a run' });
    await user.type(within(third).getByLabelText('Input (JSON)'), 'null');
    await user.click(within(third).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(3));
    expect(runStarts(api)[2]!.body).toHaveProperty('input', null);
  });

  it('shows why a run could not start', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(minimalLoop(), { published: true });
    api.override('POST /loops/:id/runs', () =>
      problem(400, 'INVALID_INPUT', 'input does not match the trigger schema'),
    );
    renderApp(newRunPath(loop.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    expect(await screen.findByText('Could not start the run')).toBeInTheDocument();
    expect(screen.getByText(/input does not match the trigger schema/)).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`/runs/new?loop=${loop.id}`);
  });

  it('explains a deep link to a loop that cannot be started', async () => {
    const api = new FakeApi();
    const draft = api.addLoop({ ...minimalLoop(), name: 'draft only' });
    const view = renderApp(newRunPath(draft.id), api);
    expect(await screen.findByText('“draft only” has no published version')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open it in the editor' })).toHaveAttribute(
      'href',
      `/loops/${draft.id}/edit`,
    );
    expect(screen.getByLabelText('Loop')).toHaveValue('');
    expect(screen.getByText(/No loop is published yet/)).toBeInTheDocument();
    view.unmount();

    renderApp(newRunPath('01UNKNOWN0000000000000000'), api);
    expect(await screen.findByText('Loop not found')).toBeInTheDocument();
    expect(screen.getByText('01UNKNOWN0000000000000000')).toBeInTheDocument();
  });

  it('says when the chosen version has no manual trigger, and when versions fail to load', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const cronOnly = api.addLoop(cronOnlyLoop(), { published: true });
    const view = renderApp(newRunPath(cronOnly.id), api);
    expect(await screen.findByText(/has no manual trigger/)).toBeInTheDocument();
    view.unmount();

    // The loop list says it is published, but its versions are gone (deleted meanwhile).
    api.override('GET /loops/:id/versions', () => json({ items: [] }));
    const emptied = renderApp(newRunPath(cronOnly.id), api);
    expect(await screen.findByText('This loop has no published version yet.')).toBeInTheDocument();
    // Closing the warning keeps the way to the editor, and still offers nothing to start.
    await user.click(
      within(screen.getByRole('group', { name: 'No published version' })).getByRole('button', {
        name: 'Dismiss notice',
      }),
    );
    expect(screen.queryByText('This loop has no published version yet.')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open it in the editor' })).toHaveAttribute(
      'href',
      `/loops/${cronOnly.id}/edit`,
    );
    expect(screen.queryByRole('button', { name: 'Start run' })).toBeNull();
    expect(writes(api)).toHaveLength(0);
    emptied.unmount();

    api.override('GET /loops/:id/versions', () => problem(500, 'INTERNAL_ERROR', 'down'));
    renderApp(newRunPath(cronOnly.id), api);
    expect(await screen.findByText(/Could not load versions/)).toBeInTheDocument();
  });

  it('closes a failed start silently, and a fresh failed attempt shows again (#626)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const loop = api.addLoop(withInput('alpha'), { published: true });
    const version = api.loops.get(loop.id)!.current!;
    api.override('POST /loops/:id/runs', () =>
      problem(400, 'INVALID_INPUT', 'input does not match the trigger schema'),
    );
    render(<NoticeAnnouncer />);
    renderApp(newRunPath(loop.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    const failure = { name: 'Could not start the run' };
    await user.type(within(launcher).getByLabelText('repo'), 'graphgoblin');
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));

    // An error notice, said once and assertively by the shared announcer; it is not live itself.
    const failed = await within(launcher).findByRole('group', failure);
    expect(failed).toHaveAttribute('data-notice', 'error');
    expect(failed).toHaveTextContent(/input does not match the trigger schema \(INVALID_INPUT\)/);
    expect(failed).not.toHaveAttribute('aria-live');
    expect(within(failed).queryByRole('alert')).toBeNull();
    expect(within(failed).queryByRole('status')).toBeNull();
    await waitFor(() =>
      expect(spoken(/^Could not start the run\. input does not/, 'assertive')).toHaveLength(1),
    );
    expect(spoken(/Could not start the run/, 'polite')).toHaveLength(0);
    expect(runStarts(api)).toHaveLength(1);
    const sent = writes(api).length;

    // Its × removes it and nothing else: nothing said in its place, no retry, reset or navigation.
    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(within(launcher).queryByRole('group', failure)).toBeNull();
    await waitFor(() => expect(spoken(/Could not start the run/)).toHaveLength(0));
    expect(spoken(/dismiss/i)).toHaveLength(0);
    expect(screen.queryByText(/dismissed/i)).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent(`/runs/new?loop=${loop.id}`);
    expect(screen.getByLabelText('Loop')).toHaveValue(loop.id);
    expect(within(launcher).getByLabelText('Version')).toHaveValue(version.id);
    expect(within(launcher).getByLabelText('Trigger')).toHaveValue('start');
    expect(within(launcher).getByLabelText('repo')).toHaveValue('graphgoblin');
    expect(within(launcher).getByRole('button', { name: 'Start run' })).toBeEnabled();
    expect(runStarts(api)).toHaveLength(1);
    expect(writes(api)).toHaveLength(sent);

    // Start run again: the same failure, in the same words, is a new attempt's, shown and said.
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(2));
    const again = await within(launcher).findByRole('group', failure);
    expect(again).toHaveTextContent(/input does not match the trigger schema/);
    await waitFor(() => expect(spoken(/Could not start the run/, 'assertive')).toHaveLength(1));
    expect(runStarts(api)[0]!.body).toEqual({
      triggerNodeId: 'start',
      versionId: version.id,
      input: { repo: 'graphgoblin' },
    });
    expect(runStarts(api)[1]!.body).toEqual(runStarts(api)[0]!.body);

    // Once more without closing it: a new notice in its place, said anew, never two at once.
    const said = spoken(/Could not start the run/, 'assertive')[0];
    await user.click(within(launcher).getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(runStarts(api)).toHaveLength(3));
    await waitFor(() => expect(within(launcher).getByRole('group', failure)).not.toBe(again));
    expect(within(launcher).getAllByRole('group', failure)).toHaveLength(1);
    await waitFor(() => {
      const words = spoken(/Could not start the run/, 'assertive');
      expect(words).toHaveLength(1);
      expect(words[0]).not.toBe(said);
    });
  });

  it('closes why a deep-linked loop cannot start, keeping the way on (#626)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const draft = api.addLoop({ ...minimalLoop(), name: 'draft only' });
    render(<NoticeAnnouncer />);
    const view = renderApp(newRunPath(draft.id), api);
    const unpublished = { name: '“draft only” has no published version' };
    const warning = await screen.findByRole('group', unpublished);
    expect(warning).toHaveAttribute('data-notice', 'warning');
    expect(warning).not.toHaveAttribute('aria-live');
    await waitFor(() => expect(spoken(/has no published version/, 'polite')).toHaveLength(1));
    expect(spoken(/has no published version/, 'assertive')).toHaveLength(0);
    // The way on is help under the Loop field, outside the warning, and is never announced.
    expect(within(warning).queryByRole('link')).toBeNull();
    expect(spoken(/publish it first/)).toHaveLength(0);

    await user.click(within(warning).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', unpublished)).toBeNull();
    await waitFor(() => expect(spoken(/has no published version/)).toHaveLength(0));
    expect(spoken(/dismiss/i)).toHaveLength(0);
    // The loop still cannot start: the field offers no such loop, and says what to do instead.
    const field = screen.getByLabelText('Loop');
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription(/To start “draft only” here, publish it first/);
    expect(screen.getByRole('link', { name: 'Open it in the editor' })).toHaveAttribute(
      'href',
      `/loops/${draft.id}/edit`,
    );
    expect(screen.queryByRole('region', { name: 'Start a run' })).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent(`/runs/new?loop=${draft.id}`);
    expect(writes(api)).toHaveLength(0);

    // Read again in new objects (its row changed, another loop was published), the same
    // condition keeps the warning closed, and nothing is said.
    const entry = api.loops.get(draft.id)!;
    entry.loop = { ...entry.loop, updatedAt: '2026-10-03T12:00:00.000Z' };
    api.addLoop(withInput('beta'), { published: true });
    const reads = api.callsTo('GET', '/loops').length;
    void view.queryClient.invalidateQueries({ queryKey: ['loops'] });
    await waitFor(() =>
      expect(within(screen.getByLabelText('Loop')).getByText('beta')).toBeInTheDocument(),
    );
    expect(api.callsTo('GET', '/loops').length).toBeGreaterThan(reads);
    expect(screen.queryByRole('group', unpublished)).toBeNull();
    expect(spoken(/has no published version/)).toHaveLength(0);
    expect(screen.getByLabelText('Loop')).toHaveValue('');
    expect(screen.getByRole('link', { name: 'Open it in the editor' })).toBeInTheDocument();

    // Another condition is a new warning: the loop is deleted, so the address names none.
    api.loops.delete(draft.id);
    void view.queryClient.invalidateQueries({ queryKey: ['loops'] });
    const missing = await screen.findByRole('group', { name: 'Loop not found' });
    expect(missing).toHaveAttribute('data-notice', 'warning');
    await waitFor(() => expect(spoken(/^Loop not found\./, 'polite')).toHaveLength(1));
    expect(spoken(/has no published version/)).toHaveLength(0);
    expect(screen.getByLabelText('Loop')).toHaveAccessibleDescription(/does not exist/);
    expect(screen.queryByRole('link', { name: 'Open it in the editor' })).toBeNull();
  });

  it('keeps the way to Chat after the system loop warning is closed (#626)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const chat = api.addLoop({ ...minimalLoop(), name: 'chat' }, { published: true });
    // The list marks it as a system loop.
    api.override('GET /loops', async (call) => {
      const listed = (await (await api.builtIn(call)).json()) as { items: { id: string }[] };
      const marked = listed.items.map((item) => ({ ...item, system: item.id === chat.id }));
      return json({ items: marked });
    });
    renderApp(newRunPath(chat.id), api);
    const system = { name: '“chat” is a system chat loop' };
    const warning = await screen.findByRole('group', system);
    expect(warning).toHaveAttribute('data-notice', 'warning');
    expect(warning).toHaveTextContent(/cannot be started from here/);

    await user.click(within(warning).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', system)).toBeNull();
    expect(screen.getByRole('link', { name: 'Send a message in Chat' })).toHaveAttribute(
      'href',
      '/chat',
    );
    const field = screen.getByLabelText('Loop');
    expect(field).toHaveValue('');
    expect(within(field).queryByText('chat')).toBeNull();
    expect(field).toHaveAccessibleDescription(/System chat loops start from Chat/);
    expect(screen.queryByRole('region', { name: 'Start a run' })).toBeNull();
    expect(api.callsTo('GET', /\/versions$/)).toHaveLength(0);
    expect(writes(api)).toHaveLength(0);
  });

  it('keeps the version choice when the no manual trigger warning is closed, and on rereads (#626)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const cronOnly = api.addLoop(cronOnlyLoop(), { published: true });
    const first = api.loops.get(cronOnly.id)!.current!;
    render(<NoticeAnnouncer />);
    const view = renderApp(newRunPath(cronOnly.id), api);
    const launcher = await screen.findByRole('region', { name: 'Start a run' });
    const version = () => within(launcher).getByLabelText('Version');
    const noTrigger = { name: 'No manual trigger' };
    const warning = await within(launcher).findByRole('group', noTrigger);
    expect(warning).toHaveAttribute('data-notice', 'warning');
    await waitFor(() => expect(spoken(/has no manual trigger/, 'polite')).toHaveLength(1));

    await user.click(within(warning).getByRole('button', { name: 'Dismiss notice' }));
    expect(within(launcher).queryByRole('group', noTrigger)).toBeNull();
    await waitFor(() => expect(spoken(/has no manual trigger/)).toHaveLength(0));
    expect(spoken(/dismiss/i)).toHaveLength(0);
    // Still nothing to start: the version stays chosen, and help says what to do instead.
    expect(within(launcher).queryByRole('button', { name: 'Start run' })).toBeNull();
    expect(version()).toHaveValue(first.id);
    expect(within(launcher).getByText(/version with a manual trigger/)).toBeInTheDocument();
    expect(within(launcher).getByRole('link', { name: 'Open it in the editor' })).toHaveAttribute(
      'href',
      `/loops/${cronOnly.id}/edit`,
    );

    // A version published meanwhile brings new objects, but the version chosen is the same, still
    // with no manual trigger: its warning stays closed, and nothing is said.
    const next = api.publishVersion(cronOnly.id, withInput('cron only'));
    void view.queryClient.invalidateQueries({ queryKey: ['loops'] });
    await waitFor(() => expect(within(version()).getAllByRole('option')).toHaveLength(2));
    expect(version()).toHaveValue(first.id);
    expect(within(launcher).queryByRole('group', noTrigger)).toBeNull();
    expect(spoken(/has no manual trigger/)).toHaveLength(0);

    // The new version can start: choosing it shows its form, and nothing is sent until Start run.
    await user.selectOptions(version(), next.id);
    expect(await within(launcher).findByRole('button', { name: 'Start run' })).toBeEnabled();
    expect(within(launcher).queryByText(/version with a manual trigger/)).toBeNull();
    expect(runStarts(api)).toHaveLength(0);
    expect(writes(api)).toHaveLength(0);
  });
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
