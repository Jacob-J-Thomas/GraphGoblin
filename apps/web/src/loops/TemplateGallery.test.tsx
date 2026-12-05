import { createGraphGoblinClient, templates as templateApi } from '@graphgoblin/api-client';
import {
  LoopDefinitionSchema,
  TemplateDraftResponseSchema,
  type TemplateCatalogEntry,
  type TemplateDraftResponse,
} from '@graphgoblin/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import {
  id,
  implementationTemplateEntry,
  loopNameConflictProblem,
  qaTemplateEntry,
  reviewTemplateEntry,
  starterTemplateEntry,
  TS,
} from '../__fixtures__/fake-api.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { LOOP_NAME_RULE } from '../lib/loop-names.js';
import { TemplateGallery } from './TemplateGallery.js';

function editableDraft(entry: TemplateCatalogEntry): TemplateDraftResponse {
  const loopId = id(`${entry.manifest.id}-draft`);
  const draftId = id(`${entry.manifest.id}-version`);
  const definition = LoopDefinitionSchema.parse({
    ...minimalLoop(),
    name: entry.manifest.title,
  });
  return TemplateDraftResponseSchema.parse({
    loop: {
      id: loopId,
      ownerId: 'local',
      name: entry.manifest.title,
      draftVersionId: draftId,
      createdAt: TS,
      updatedAt: TS,
    },
    draft: {
      id: draftId,
      loopId,
      version: 1,
      status: 'draft',
      definition,
      createdAt: TS,
    },
    issues: [],
  });
}

/** The shared announcer's channel, as the notice tests read it. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

/** The gallery as the app shows it: inside a router, beside the one shared announcer. */
function withAnnouncer(gallery: ReactElement) {
  return (
    <MemoryRouter>
      {gallery}
      <NoticeAnnouncer />
    </MemoryRouter>
  );
}

/**
 * Draft creation through the real API client, answering each request with the next of `answers`,
 * so a refusal is the client's own `LOOP_NAME_CONFLICT` error. `name` is sent only when given.
 */
function apiDraft(...answers: (() => Response)[]) {
  const client = createGraphGoblinClient({
    baseUrl: 'http://graphgoblin.test',
    fetch: () => Promise.resolve(answers.shift()!()),
  });
  return vi.fn((templateId: string, name?: string) =>
    templateApi.createDraft(client, templateId, name === undefined ? {} : { name }),
  );
}

describe('TemplateGallery', () => {
  it.each([
    starterTemplateEntry(),
    implementationTemplateEntry(),
    reviewTemplateEntry(),
    qaTemplateEntry(),
  ])(
    'offers one Use action for $manifest.id and opens the returned ordinary draft',
    async (entry) => {
      const user = userEvent.setup();
      const response = editableDraft(entry);
      const onCreateDraft = vi.fn(() => Promise.resolve(response));
      const onCreated = vi.fn();
      render(
        <MemoryRouter>
          <TemplateGallery
            templates={[
              starterTemplateEntry(),
              implementationTemplateEntry(),
              reviewTemplateEntry(),
              qaTemplateEntry(),
            ]}
            onCreateDraft={onCreateDraft}
            onCreated={onCreated}
          />
        </MemoryRouter>,
      );
      await user.click(screen.getByRole('button', { name: 'New from template' }));
      expect(screen.getAllByRole('button', { name: /^Use / })).toHaveLength(4);
      expect(screen.queryByRole('button', { name: /Configure|Settings/ })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: `Use ${entry.manifest.title}` }));
      await waitFor(() => expect(onCreated).toHaveBeenCalledWith(response.loop.id));
      expect(onCreateDraft).toHaveBeenCalledExactlyOnceWith(entry.manifest.id);
    },
  );
  it('creates directly without settings or readiness and guards repeated cross-card activation', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const implementation = implementationTemplateEntry();
    let finishCreate!: (response: TemplateDraftResponse) => void;
    let finishHandoff!: () => void;
    const pendingCreate = new Promise<TemplateDraftResponse>((resolve) => {
      finishCreate = resolve;
    });
    const pendingHandoff = new Promise<void>((resolve) => {
      finishHandoff = resolve;
    });
    const onCreateDraft = vi.fn(() => pendingCreate);
    const onCreated = vi.fn(() => pendingHandoff);

    render(
      <MemoryRouter initialEntries={['/loops']}>
        <TemplateGallery
          templates={[entry, implementation]}
          onCreateDraft={onCreateDraft}
          onCreated={onCreated}
        />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'New from template' }));
    const create = screen.getByRole('button', { name: 'Use Quick start' });
    const otherCreate = screen.getByRole('button', { name: 'Use Implementation workflow' });
    expect(create).toBeEnabled();
    expect(screen.getAllByRole('button', { name: /^Use / })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Configure/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/requirements|setup needed/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(entry.manifest.description)).toBeVisible();
    expect(screen.getByText(implementation.manifest.description)).toBeVisible();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    act(() => {
      fireEvent.click(create);
      fireEvent.click(create);
      fireEvent.click(otherCreate);
    });
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreateDraft).toHaveBeenCalledWith('quick-start');
    expect(create).toHaveAttribute('aria-disabled', 'true');
    expect(create).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Creating draft');
    expect(create).not.toBeDisabled();
    expect(otherCreate).toHaveAttribute('aria-disabled', 'true');

    const response = editableDraft(entry);
    await act(async () => {
      finishCreate(response);
      await pendingCreate;
    });
    expect(await screen.findByRole('button', { name: 'Opening draft…' })).toBeInTheDocument();
    fireEvent.click(otherCreate);
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(response.loop.id);

    await act(async () => {
      finishHandoff();
      await pendingHandoff;
    });
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toBeEnabled();
  });

  it('reports create failures without automatically retrying the mutation', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const onCreateDraft = vi.fn(() => Promise.reject(new Error('Draft service unavailable.')));
    const onCreateFailed = vi.fn();

    render(
      <MemoryRouter initialEntries={['/loops']}>
        <TemplateGallery
          templates={[entry]}
          onCreateDraft={onCreateDraft}
          onCreated={() => undefined}
          onCreateFailed={onCreateFailed}
        />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const failed = await screen.findByRole('group', {
      name: 'Could not create the Quick start draft',
    });
    expect(failed).toHaveTextContent('Draft service unavailable.');
    // The advice is not part of the closable notice: it stays, and describes the action.
    expect(screen.getByText(/check the loop list/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toHaveAccessibleDescription(
      /check the loop list/,
    );
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreateFailed).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    expect(onCreateDraft).toHaveBeenCalledTimes(2);
  });

  it('retains the created id and retries editor opening without creating another draft', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const response = editableDraft(entry);
    const onCreateDraft = vi.fn(() => Promise.resolve(response));
    const onCreated = vi
      .fn<(_: string) => void | Promise<void>>()
      .mockRejectedValueOnce(new Error('Editor navigation failed.'))
      .mockResolvedValueOnce(undefined);

    render(
      <MemoryRouter initialEntries={['/loops']}>
        <TemplateGallery templates={[entry]} onCreateDraft={onCreateDraft} onCreated={onCreated} />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const failed = await screen.findByRole('group', {
      name: 'Quick start draft created, but the editor could not be opened',
    });
    expect(failed).toHaveTextContent('Editor navigation failed.');
    const link = screen.getByRole('link', { name: 'Open the created draft' });
    expect(failed).not.toContainElement(link);
    expect(screen.getByRole('link', { name: 'Open the created draft' })).toHaveAttribute(
      'href',
      `/loops/${response.loop.id}/edit`,
    );
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toBeEnabled();
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(2));
    expect(onCreated).toHaveBeenLastCalledWith(response.loop.id);
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toBeEnabled();
  });

  it.each(['success', 'failure'] as const)(
    'keeps keyboard focus after creation %s',
    async (outcome) => {
      const user = userEvent.setup();
      const entry = starterTemplateEntry();
      let finish!: (result: TemplateDraftResponse) => void;
      let fail!: (error: Error) => void;
      const pending = new Promise<TemplateDraftResponse>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      render(
        <MemoryRouter>
          <TemplateGallery
            templates={[entry]}
            onCreateDraft={() => pending}
            onCreated={() => undefined}
            onCreateFailed={() => Promise.reject(new Error('Refresh failed.'))}
          />
        </MemoryRouter>,
      );
      const opener = screen.getByRole('button', { name: 'New from template' });
      opener.focus();
      await user.keyboard('{Enter}');
      await user.tab();
      const create = screen.getByRole('button', { name: 'Use Quick start' });
      expect(create).toHaveFocus();
      await user.keyboard('{Enter}{Enter}');
      expect(create).toHaveFocus();
      expect(create).toHaveAttribute('aria-busy', 'true');
      await act(async () => {
        if (outcome === 'success') finish(editableDraft(entry));
        else fail(new Error('Draft unavailable.'));
        await pending.catch(() => undefined);
      });
      expect(create).toHaveFocus();
      expect(create).not.toHaveAttribute('aria-busy');
      if (outcome === 'failure') {
        const failed = await screen.findByRole('group', {
          name: 'Could not create the Quick start draft',
        });
        expect(failed).toHaveTextContent('Draft unavailable.');
        expect(create).toHaveFocus();
      }
      await user.click(screen.getByRole('button', { name: 'Hide templates' }));
      expect(screen.queryByRole('heading', { name: 'Choose a template' })).not.toBeInTheDocument();
    },
  );

  it('preserves a deliberate focus move while creation is pending', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    let finish!: (result: TemplateDraftResponse) => void;
    const pending = new Promise<TemplateDraftResponse>((resolve) => {
      finish = resolve;
    });
    render(
      <MemoryRouter>
        <TemplateGallery
          templates={[entry]}
          onCreateDraft={() => pending}
          onCreated={() => undefined}
        />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const opener = screen.getByRole('button', { name: 'Hide templates' });
    opener.focus();
    await act(async () => {
      finish(editableDraft(entry));
      await pending;
    });
    expect(opener).toHaveFocus();
  });

  it('closes a create failure silently, keeps its advice and shows a new failure in the same words', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const onCreateDraft = vi.fn(() => Promise.reject(new Error('Draft service unavailable.')));
    const onCreated = vi.fn();
    const onCreateFailed = vi.fn();
    render(
      withAnnouncer(
        <TemplateGallery
          templates={[entry]}
          onCreateDraft={onCreateDraft}
          onCreated={onCreated}
          onCreateFailed={onCreateFailed}
        />,
      ),
    );
    const title = 'Could not create the Quick start draft';
    const words = `${title}. Draft service unavailable.`;
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const failed = await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(words));
    const said = spoken('assertive').firstElementChild;
    // One visible group, not itself a live region: the shared announcer speaks for it.
    expect(failed).not.toHaveAttribute('aria-live');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(spoken('polite')).toBeEmptyDOMElement();
    const use = screen.getByRole('button', { name: 'Use Quick start' });
    expect(use).toHaveFocus();
    expect(use).toBeEnabled();
    expect(use).not.toHaveAttribute('aria-disabled');
    expect(use).toHaveAccessibleDescription(
      'If the request timed out, check the loop list for a draft before trying again.',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreateFailed).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();

    // A new explicit attempt failing in the same words is a new failure, shown and said again.
    await user.click(use);
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent(
      'Draft service unavailable.',
    );
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(words));
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    expect(onCreateDraft).toHaveBeenCalledTimes(2);
    expect(onCreateFailed).toHaveBeenCalledTimes(2);
  });

  it('keeps each card’s closed failure closed across Hide templates and a new template version', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const other = implementationTemplateEntry();
    const onCreateDraft = vi.fn(() => Promise.reject(new Error('Draft service unavailable.')));
    const view = (templates: TemplateCatalogEntry[]) =>
      withAnnouncer(
        <TemplateGallery
          templates={templates}
          onCreateDraft={onCreateDraft}
          onCreated={() => undefined}
        />,
      );
    const { rerender } = render(view([entry, other]));
    const closed = 'Could not create the Quick start draft';
    const kept = 'Could not create the Implementation workflow draft';
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const closing = await screen.findByRole('group', { name: closed });
    await user.click(screen.getByRole('button', { name: 'Use Implementation workflow' }));
    await screen.findByRole('group', { name: kept });
    await waitFor(() => expect(spoken('assertive').children).toHaveLength(2));

    // Closing one card's notice leaves the other card's notice and its announcement alone.
    await user.click(within(closing).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: closed })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: kept })).toBeVisible();
    expect(spoken('assertive').children).toHaveLength(1);
    const said = spoken('assertive').firstElementChild;
    expect(said).toHaveTextContent(`${kept}. Draft service unavailable.`);

    // Hide templates unmounts every card; showing them again neither reopens nor re-announces.
    await user.click(screen.getByRole('button', { name: 'Hide templates' }));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    expect(await screen.findByRole('group', { name: kept })).toBeVisible();
    expect(screen.queryByRole('group', { name: closed })).not.toBeInTheDocument();
    await waitFor(() => expect(spoken('assertive').firstElementChild).toBe(said));

    // A new version remounts each card for the same failures.
    const version = (item: TemplateCatalogEntry) => ({
      ...item,
      manifest: { ...item.manifest, version: '2.1.0' },
    });
    rerender(view([version(entry), version(other)]));
    await waitFor(() => expect(spoken('assertive').firstElementChild).toBe(said));
    expect(spoken('assertive').children).toHaveLength(1);
    expect(screen.getAllByRole('group')).toHaveLength(1);
    expect(screen.getByRole('group', { name: kept })).toBeVisible();
    expect(
      screen.getAllByText(
        'If the request timed out, check the loop list for a draft before trying again.',
      ),
    ).toHaveLength(2);
    expect(onCreateDraft).toHaveBeenCalledTimes(2);
  });

  it('closes an editor-opening failure and keeps the created draft, its link and its reopening', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const response = editableDraft(entry);
    const onCreateDraft = vi.fn(() => Promise.resolve(response));
    const onCreated = vi
      .fn<(_: string) => void | Promise<void>>()
      .mockRejectedValueOnce(new Error('Editor navigation failed.'))
      .mockRejectedValueOnce(new Error('Editor navigation failed.'))
      .mockResolvedValueOnce(undefined);
    const onCreateFailed = vi.fn();
    render(
      withAnnouncer(
        <TemplateGallery
          templates={[entry]}
          onCreateDraft={onCreateDraft}
          onCreated={onCreated}
          onCreateFailed={onCreateFailed}
        />,
      ),
    );
    const title = 'Quick start draft created, but the editor could not be opened';
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const failed = await screen.findByRole('group', { name: title });
    await waitFor(() => expect(spoken('assertive')).toHaveTextContent(title));
    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    // The draft, its link and the way to reopen it outlast the notice; focus moves on to the link.
    const link = screen.getByRole('link', { name: 'Open the created draft' });
    expect(link).toHaveAttribute('href', `/loops/${response.loop.id}/edit`);
    expect(link).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Use Quick start' })).toHaveAccessibleDescription(
      'Use Quick start again to open the same draft.',
    );
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreateFailed).not.toHaveBeenCalled();

    // Use opens the same draft; failing again in the same words, it is shown again.
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent(
      'Editor navigation failed.',
    );
    expect(onCreated).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(3));
    expect(onCreated).toHaveBeenLastCalledWith(response.loop.id);
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /created draft/ })).not.toBeInTheDocument(),
    );
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreateFailed).not.toHaveBeenCalled();
  });

  it('closes a name-in-use warning without ending the review, its field, its help or its choices', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const onCreateDraft = apiDraft(
      () => loopNameConflictProblem('Quick start copy'),
      () => loopNameConflictProblem('Quick start copy 2'),
      () => loopNameConflictProblem('Quick start copy'),
    );
    const onCreated = vi.fn();
    const onCreateFailed = vi.fn();
    render(
      withAnnouncer(
        <TemplateGallery
          templates={[entry]}
          onCreateDraft={onCreateDraft}
          onCreated={onCreated}
          onCreateFailed={onCreateFailed}
        />,
      ),
    );
    const title = 'Name the new Quick start draft';
    const refusal = 'Another loop already has the name this template uses.';
    const explanation = `${LOOP_NAME_RULE} Choose a name for the new draft. Existing loops and the template are not changed.`;
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const warning = await screen.findByRole('group', { name: title });
    expect(warning).toHaveTextContent(refusal);
    await waitFor(() => expect(spoken('polite')).toHaveTextContent(`${title}. ${refusal}`));
    const field = screen.getByRole('textbox', { name: 'Name for the new draft' });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue('Quick start copy');
    expect(field).toHaveAccessibleDescription(explanation);
    await user.clear(field);
    const submit = screen.getByRole('button', { name: 'Create draft' });
    expect(submit).toBeDisabled();

    // Closing the warning removes its words only: the review, its field and its choices stay.
    await user.click(within(warning).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(field).toHaveFocus();
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription(explanation);
    expect(submit).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Use Quick start' })).not.toBeInTheDocument();
    expect(onCreateDraft).toHaveBeenCalledTimes(1);
    expect(onCreateDraft).toHaveBeenLastCalledWith('quick-start');
    expect(onCreateFailed).toHaveBeenCalledTimes(1);

    // A retry under an explicit name is refused too. The field says so and is marked invalid;
    // the warning, of the first refusal, stays closed and is not announced again.
    await user.type(field, 'Quick start copy');
    await user.click(submit);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(onCreateDraft).toHaveBeenLastCalledWith('quick-start', 'Quick start copy');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Another loop already has the name “Quick start copy”.',
    );
    expect(screen.getByRole('button', { name: 'Use “Quick start copy 2”' })).toBeVisible();
    expect(field).toHaveAccessibleDescription(
      /not changed\. Another loop already has the name “Quick start copy”\./,
    );
    expect(screen.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(onCreateFailed).toHaveBeenCalledTimes(2);

    // Cancel ends the review and returns focus to Use; nothing was created or renamed.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const use = screen.getByRole('button', { name: 'Use Quick start' });
    await waitFor(() => expect(use).toHaveFocus());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();

    // A fresh Use refused in the same words starts a new review, whose warning shows again.
    await user.click(use);
    expect(await screen.findByRole('group', { name: title })).toHaveTextContent(refusal);
    await waitFor(() => expect(spoken('polite')).toHaveTextContent(`${title}. ${refusal}`));
    expect(onCreateDraft).toHaveBeenCalledTimes(3);
    expect(onCreateDraft).toHaveBeenLastCalledWith('quick-start');
    expect(onCreateFailed).toHaveBeenCalledTimes(3);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('keeps pending state, the cross-card guard and a deliberate focus move as notices come and go', async () => {
    const user = userEvent.setup();
    const entry = starterTemplateEntry();
    const other = implementationTemplateEntry();
    let fail!: (error: Error) => void;
    const pending = new Promise<TemplateDraftResponse>((_resolve, reject) => {
      fail = reject;
    });
    const onCreateDraft = vi
      .fn<(templateId: string, name?: string) => Promise<TemplateDraftResponse>>()
      .mockRejectedValueOnce(new Error('Draft service unavailable.'))
      .mockReturnValueOnce(pending);
    render(
      withAnnouncer(
        <TemplateGallery
          templates={[entry, other]}
          onCreateDraft={onCreateDraft}
          onCreated={() => undefined}
        />,
      ),
    );
    const first = 'Could not create the Quick start draft';
    const second = 'Could not create the Implementation workflow draft';
    await user.click(screen.getByRole('button', { name: 'New from template' }));
    await user.click(screen.getByRole('button', { name: 'Use Quick start' }));
    const failed = await screen.findByRole('group', { name: first });
    const create = screen.getByRole('button', { name: 'Use Quick start' });
    const otherCreate = screen.getByRole('button', { name: 'Use Implementation workflow' });
    await user.click(otherCreate);
    expect(otherCreate).toHaveAttribute('aria-busy', 'true');

    // Closing the first card's notice changes nothing about the second card's creation.
    await user.click(within(failed).getByRole('button', { name: 'Dismiss notice' }));
    expect(otherCreate).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Creating draft…');
    expect(create).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(create);
    expect(onCreateDraft).toHaveBeenCalledTimes(2);

    // A failure settling after a deliberate focus move shows its notice without taking focus.
    const opener = screen.getByRole('button', { name: 'Hide templates' });
    opener.focus();
    await act(async () => {
      fail(new Error('Draft service unavailable.'));
      await pending.catch(() => undefined);
    });
    expect(await screen.findByRole('group', { name: second })).toBeVisible();
    await waitFor(() => expect(create).not.toHaveAttribute('aria-disabled'));
    expect(opener).toHaveFocus();
    expect(screen.queryByRole('group', { name: first })).not.toBeInTheDocument();
    expect(onCreateDraft).toHaveBeenCalledTimes(2);
  });
});
