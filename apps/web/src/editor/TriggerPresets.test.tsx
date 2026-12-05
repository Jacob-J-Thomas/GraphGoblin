import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Buffer } from 'node:buffer';
import { runInNewContext } from 'node:vm';
import { TriggerConfigSchema, type NodeInput } from '@graphgoblin/contracts';
import { describe, expect, it, vi } from 'vitest';
import { manualTriggerConfig, triggerConfig } from '../__fixtures__/triggers.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { TriggerPresets as PresetPanel } from './TriggerPresets.js';
import { newLoopDefinition } from './model.js';
import { previewGitHubPreset, type GitHubPresetPreview } from './github-fragment.js';
import { useMemo, type ComponentProps } from 'react';
import { useEditorStore } from './store.js';
import { canApplyGitHubPreset, validGitHubRepository } from './trigger-presets.js';

function TriggerPresets({
  extraNodes,
  ...props
}: Omit<ComponentProps<typeof PresetPanel>, 'definition' | 'triggerId'> & {
  /** More nodes for the generated loop, after its trigger and exit; pass a stable array. */
  extraNodes?: readonly NodeInput[];
}) {
  const definition = useMemo(() => {
    const def = newLoopDefinition('preset');
    def.nodes[0] = { ...def.nodes[0]!, config: props.config } as NodeInput;
    if (extraNodes) def.nodes.push(...extraNodes);
    return def;
  }, [props.config, extraNodes]);
  return <PresetPanel {...props} definition={definition} triggerId="start" />;
}

/** The shared announcer's channel, read as notice.test.tsx reads it. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

/** A saved webhook trigger whose signing scheme the editor does not support. */
const unsupportedSigning = (secretRef = 'saved') => ({
  type: 'webhook',
  authentication: { type: 'custom-hmac', secretRef },
});

/** A node that fails validation, so every preset preview of the loop reviews an error. */
const UNLABELED_EXIT: readonly NodeInput[] = [
  { id: 'unlabeled', kind: 'exit', label: '', config: {} },
];

interface GhSpawnOptions {
  encoding: string;
  maxBuffer: number;
  timeout: number;
  windowsHide: boolean;
  shell: boolean;
}

interface GhSpawnResult {
  status: number | null;
  stdout: string;
  error?: Error | undefined;
}

function executeGhProgram(program: string, result: GhSpawnResult) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let spawn: { command: string; args: string[]; options: GhSpawnOptions } | undefined;
  let thrown: unknown;
  const childProcess = {
    spawnSync: (command: string, args: string[], options: GhSpawnOptions) => {
      spawn = { command, args, options };
      return result;
    },
  };
  const fakeProcess = {
    stdout: { write: (value: string): void => void stdout.push(value) },
    stderr: { write: (value: string): void => void stderr.push(value) },
    exit: (code: number): never => {
      throw new Error(`exit:${code}`);
    },
  };
  try {
    runInNewContext(
      program,
      {
        Buffer,
        process: fakeProcess,
        require: (specifier: string) => {
          if (specifier !== 'node:child_process')
            throw new Error(`unexpected module: ${specifier}`);
          return childProcess;
        },
      },
      { timeout: 1000 },
    );
  } catch (error) {
    thrown = error;
  }
  return { stdout: stdout.join(''), stderr: stderr.join(''), spawn, thrown };
}

describe('TriggerPresets', () => {
  it.each([false, true])(
    'previews poll removal or retained-check warning (shared: %s)',
    async (shared) => {
      const setup = {
        owner: 'octo',
        repository: 'service',
        label: 'ready',
        baseBranch: '',
        secretRef: 'hook',
      };
      const definition = previewGitHubPreset(
        newLoopDefinition('poll conversion'),
        'start',
        'issues-labeled',
        setup,
      ).definition;
      definition.nodes.find((node) => node.id === 'event-check')!.label = 'Owner edited check';
      if (shared) {
        definition.nodes.push({
          id: 'shared-start',
          kind: 'trigger',
          label: 'Shared',
          config: manualTriggerConfig(),
        });
        definition.edges.push({
          id: 'shared-edge',
          from: { node: 'shared-start', port: 'out' },
          to: { node: 'restore-output' },
        });
      }
      const original = JSON.stringify(definition);
      const onApply = vi.fn();
      render(
        <PresetPanel
          definition={definition}
          triggerId="start"
          config={definition.nodes[0]!.config}
          onApply={onApply}
        />,
      );
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
      await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
      await user.type(screen.getByLabelText('Repository owner'), 'octo');
      await user.type(screen.getByLabelText('Repository'), 'service');
      await user.type(screen.getByLabelText('Issue label'), 'ready');
      const previewButton = screen.getByRole('button', { name: 'Preview GitHub preset' });
      await user.click(previewButton);
      const preview = screen.getByRole('region', { name: 'Preset preview' });
      if (shared) {
        expect(preview).toHaveTextContent(
          'existing downstream check stays in place and may ignore poll results',
        );
        expect(preview).not.toHaveTextContent('Remove the existing check/restore/exit fragment');
      } else {
        expect(preview).toHaveTextContent('Remove the existing check/restore/exit fragment');
        expect(preview).toHaveTextContent('reconnect its former successor directly to the trigger');
        expect(preview).toHaveTextContent('Owner edited check');
      }
      await user.click(screen.getByRole('button', { name: 'Cancel preview' }));
      expect(JSON.stringify(definition)).toBe(original);
      expect(onApply).not.toHaveBeenCalled();
      await user.click(previewButton);
      await user.click(screen.getByRole('button', { name: 'Apply GitHub preset' }));
      expect(onApply).toHaveBeenCalledWith(
        expect.objectContaining({
          removedNodes: shared
            ? []
            : expect.arrayContaining([expect.objectContaining({ id: 'event-check' })]),
          rewiredEdges: shared
            ? []
            : [expect.objectContaining({ id: 'e1', from: { node: 'start', port: 'out' } })],
        }),
      );
    },
  );

  it.each(['definition', 'draftInputs', 'generation'] as const)(
    'invalidates a graph preview when %s changes',
    async (changed) => {
      const user = userEvent.setup();
      const definition = newLoopDefinition('stale graph');
      const props = {
        definition,
        triggerId: 'start',
        config: definition.nodes[0]!.config,
        draftInputs: {},
        generation: 1,
        onApply: vi.fn(),
      };
      const { rerender } = render(<PresetPanel {...props} />);
      await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
      await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
      await user.type(screen.getByLabelText('Repository owner'), 'octo');
      await user.type(screen.getByLabelText('Repository'), 'service');
      await user.type(screen.getByLabelText('Issue label'), 'ready');
      await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
      rerender(
        <PresetPanel
          {...props}
          definition={changed === 'definition' ? { ...definition, name: 'changed' } : definition}
          draftInputs={
            changed === 'draftInputs'
              ? { 'node:done': { returns: { text: '(', message: 'held' } } }
              : props.draftInputs
          }
          generation={changed === 'generation' ? 2 : 1}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Apply GitHub preset' })).not.toBeInTheDocument();
    },
  );

  it('explicitly reviews replacement of owner edits and held text, and surfaces an apply refusal', async () => {
    const setup = {
      owner: 'octo',
      repository: 'service',
      label: 'ready',
      baseBranch: '',
      secretRef: 'hook',
    };
    const definition = previewGitHubPreset(
      newLoopDefinition('replacement'),
      'start',
      'issues-labeled',
      setup,
    ).definition;
    definition.nodes.find((node) => node.id === 'event-check')!.label = 'Owner edited check';
    const onApply = vi.fn(() => 'The draft changed. Preview again.');
    render(<NoticeAnnouncer />);
    render(
      <PresetPanel
        config={definition.nodes[0]!.config}
        definition={definition}
        triggerId="start"
        draftInputs={{
          'node:event-check': { jsonata: { text: 'unfinished-owner-expression', message: 'held' } },
        }}
        onApply={onApply}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-labeled');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready');
    await user.type(screen.getByLabelText('Signing secret name'), 'hook');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    const preview = screen.getByRole('region', { name: 'Preset preview' });
    expect(preview).toHaveTextContent('including all owner edits');
    expect(preview).toHaveTextContent('Owner edited check');
    expect(preview).toHaveTextContent('unfinished-owner-expression');
    await user.click(screen.getByRole('button', { name: 'Apply GitHub preset' }));
    const refusal = screen.getByRole('group', { name: 'Preset not applied' });
    expect(refusal).toHaveAttribute('data-notice', 'error');
    expect(refusal).toHaveTextContent('The draft changed. Preview again.');
    expect(spoken('assertive')).toHaveTextContent('The draft changed. Preview again.');
    // Closing the refusal leaves the review it refused: its consequences and the held text.
    await user.click(within(refusal).getByRole('button', { name: 'Dismiss notice' }));
    const [consequence] = within(preview).getAllByRole('alert');
    expect(consequence).toHaveTextContent('including all owner edits');
    expect(preview).toHaveTextContent('unfinished-owner-expression');
    expect(definition.nodes).toHaveLength(5);
    await user.click(screen.getByRole('button', { name: 'Cancel preview' }));
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('presents every refused Apply as an error notice of its own, even in the same words', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn(() => 'The draft changed. Preview again.');
    render(
      <>
        <TriggerPresets config={manualTriggerConfig()} onApply={onApply} />
        <NoticeAnnouncer />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    const refusals = () => screen.queryAllByRole('group', { name: 'Preset not applied' });
    const apply = screen.getByRole('button', { name: 'Apply GitHub preset' });

    await user.click(apply);
    expect(refusals()).toHaveLength(1);
    expect(spoken('assertive').children).toHaveLength(1);
    const first = spoken('assertive').firstElementChild;
    expect(first).toHaveTextContent('The draft changed. Preview again.');

    // The same words refused again are another refusal: announced afresh, never stacked.
    await user.click(apply);
    expect(refusals()).toHaveLength(1);
    expect(spoken('assertive').children).toHaveLength(1);
    expect(spoken('assertive').firstElementChild).not.toBe(first);
    expect(spoken('assertive')).toHaveTextContent('The draft changed. Preview again.');

    // Closing removes that notice only; the review stays and the next refusal presents again.
    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(refusals()).toHaveLength(0);
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(screen.getByRole('region', { name: 'Preset preview' })).toBeVisible();
    await user.click(apply);
    expect(refusals()).toHaveLength(1);
    expect(refusals()[0]).toHaveTextContent('The draft changed. Preview again.');
    expect(spoken('assertive')).toHaveTextContent('The draft changed. Preview again.');
    expect(onApply).toHaveBeenCalledTimes(3);
  });

  it('closes a refusal without applying, changing the draft or its history, or ending the review', async () => {
    const user = userEvent.setup();
    const loaded = newLoopDefinition('refused');
    useEditorStore.getState().load('refused-loop', loaded);
    const { fieldErrors, generation, historyEpoch } = useEditorStore.getState();
    // Wired as the node editor wires it, with the values this panel rendered with.
    const expected = { fieldErrors, historyEpoch, generation };
    const onApply = vi.fn((preview: GitHubPresetPreview) =>
      useEditorStore.getState().applyGitHubPreset(preview, expected),
    );
    render(
      <>
        <PresetPanel
          config={loaded.nodes[0]!.config}
          definition={loaded}
          triggerId="start"
          draftInputs={fieldErrors}
          generation={generation}
          historyEpoch={historyEpoch}
          onApply={onApply}
        />
        <NoticeAnnouncer />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    const preview = screen.getByRole('region', { name: 'Preset preview' });

    // An edit lands after this preview rendered, so the store's own fence refuses it.
    useEditorStore.getState().moveNode('done', { x: 400, y: 80 });
    const refused = useEditorStore.getState();
    await user.click(within(preview).getByRole('button', { name: 'Apply GitHub preset' }));
    expect(onApply).toHaveBeenCalledOnce();
    const notice = screen.getByRole('group', { name: 'Preset not applied' });
    expect(notice).toHaveTextContent('The draft changed. Preview the preset again.');
    expect(spoken('assertive')).toHaveTextContent('The draft changed. Preview the preset again.');

    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: 'Preset not applied' })).toBeNull();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(onApply).toHaveBeenCalledOnce();
    const closed = useEditorStore.getState();
    expect(closed.definition).toBe(refused.definition);
    expect(closed.fieldErrors).toBe(refused.fieldErrors);
    expect(closed.past).toBe(refused.past);
    expect(closed.future).toBe(refused.future);
    expect(closed.revision).toBe(refused.revision);
    expect(closed.historyEpoch).toBe(refused.historyEpoch);
    expect(closed.past.map((entry) => entry.label)).toEqual(['move done']);
    // The refused review stays, with its facts and both of its decisions.
    expect(preview).toBeVisible();
    expect(preview).toHaveTextContent('Changed fields');
    expect(within(preview).getByRole('button', { name: 'Apply GitHub preset' })).toBeEnabled();
    expect(within(preview).getByRole('button', { name: 'Cancel preview' })).toBeEnabled();
  });

  it('shows editor captions and row numbers for held Poll fields', async () => {
    const user = userEvent.setup();
    render(
      <TriggerPresets
        config={triggerConfig('poll', {
          intervalSeconds: 60,
          probe: { kind: 'none' },
          fireWhen: 'true',
        })}
        heldInputs={{
          intervalSeconds: {},
          'items.dedupeKey': {},
          'items.maxRunsPerPoll': {},
          'probe.args.0': {},
        }}
        onApply={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Unfinished input will be replaced: Interval seconds, Per-item dedupe key, Items Max runs per poll, Probe Args 1.',
    );
    expect(screen.getByRole('alert')).not.toHaveTextContent('items.dedupeKey');
  });

  it.each(['config', 'heldInputs', 'historyEpoch'] as const)(
    'invalidates a preview after the current %s changes',
    async (changed) => {
      const user = userEvent.setup();
      const onApply = vi.fn();
      const props = { config: manualTriggerConfig(), heldInputs: {}, historyEpoch: 0, onApply };
      const { rerender } = render(<TriggerPresets {...props} />);
      expect(screen.queryByRole('form', { name: 'GitHub preset setup' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
      await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
      expect(screen.getByRole('button', { name: 'Preview GitHub preset' })).toBeDisabled();
      await user.type(screen.getByLabelText('Repository owner'), 'octo');
      await user.type(screen.getByLabelText('Repository'), 'service');
      await user.type(screen.getByLabelText('Issue label'), 'ready');
      await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
      expect(screen.getByRole('region', { name: 'Preset preview' })).toBeVisible();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
      rerender(
        <TriggerPresets
          {...props}
          {...{
            config: changed === 'config' ? manualTriggerConfig() : props.config,
            heldInputs:
              changed === 'heldInputs'
                ? { inputSchema: { text: '{unfinished' } }
                : props.heldInputs,
            historyEpoch: changed === 'historyEpoch' ? 1 : props.historyEpoch,
          }}
        />,
      );
      expect(screen.queryByRole('button', { name: 'Apply GitHub preset' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Preview GitHub preset' })).toBeEnabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Preset preview is out of date. Preview the preset again before applying.',
      );
      expect(onApply).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
      expect(screen.getByRole('region', { name: 'Preset preview' })).toBeVisible();
      expect(screen.getByRole('status')).toBeEmptyDOMElement();
    },
  );

  it('keeps setup optional and requires explicit branch and signing values for a PR preset', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<TriggerPresets config={manualTriggerConfig()} onApply={onApply} />);
    const toggle = screen.getByRole('button', { name: 'Start from a preset' });
    await user.click(toggle);
    await user.selectOptions(screen.getByLabelText('Preset'), 'pull-request-ready');
    expect(screen.queryByLabelText('Issue label')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Pull request base branch'), 'main');
    expect(screen.getByRole('button', { name: 'Preview GitHub preset' })).toBeDisabled();
    await user.type(screen.getByLabelText('Signing secret name'), 'repo-hook');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    expect(screen.getByRole('region', { name: 'Preset preview' })).toHaveTextContent('repo-hook');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Preset preview' })).not.toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
    await user.click(toggle);
    expect(screen.getByLabelText('Pull request base branch')).toHaveValue('main');
    expect(screen.queryByRole('button', { name: 'Apply GitHub preset' })).not.toBeInTheDocument();
  });

  it('previews a signed issue-label graph without changing the trigger until apply', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<TriggerPresets config={manualTriggerConfig()} onApply={onApply} />);
    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-labeled');
    await user.type(screen.getByLabelText('Repository owner'), 'octo-team');
    await user.type(screen.getByLabelText('Repository'), 'service_repo');
    await user.type(screen.getByLabelText('Issue label'), 'Ready "now"');
    await user.type(screen.getByLabelText('Signing secret name'), 'github-hook');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    expect(onApply).not.toHaveBeenCalled();
    const preview = screen.getByRole('region', { name: 'Preset preview' });
    expect(preview).toHaveFocus();
    expect(preview).toHaveTextContent('event-check');
    expect(preview).toHaveTextContent('restore-output');
    expect(preview).toHaveTextContent('quiet-exit');
    expect(preview).toHaveTextContent('rewireEdges');
    await user.click(screen.getByRole('button', { name: 'Apply GitHub preset' }));
    expect(onApply.mock.calls[0]?.[0].definition.nodes[0].config).toMatchObject({
      type: 'webhook',
      authentication: { type: 'hmac-sha256', message: 'body', secretRef: 'github-hook' },
      dedupeKey: '$headers."x-github-delivery"',
    });
    expect(onApply.mock.calls[0]?.[0].definition.nodes[0].config).not.toHaveProperty('filter');
  });

  it('creates a bounded GitHub issue poll and encodes the query label as one argument', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    render(<TriggerPresets config={manualTriggerConfig()} onApply={onApply} />);

    await user.click(screen.getByRole('button', { name: 'Start from a preset' }));
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready for review');
    expect(screen.queryByLabelText('Signing secret name')).not.toBeInTheDocument();
    expect(screen.getByText(/rejects output over 200 issues or 64 KiB/i)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: 'Preset preview' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Apply GitHub preset' }));

    const config = onApply.mock.calls[0]?.[0].definition.nodes[0].config as Record<string, unknown>;
    expect(config).toMatchObject({
      type: 'poll',
      intervalSeconds: 60,
      fireWhen: 'true',
      items: {
        select: 'probe.json',
        dedupeKey: '"octo/service:issue:" & $string(item.number)',
        maxRunsPerPoll: 5,
      },
    });
    const probe = config['probe'] as { command: string; args: string[] };
    expect(probe.command).toBe('node');
    expect(probe.args[0]).toBe('-e');
    const program = probe.args[1]!;
    expect(program).toContain("spawnSync('gh'");
    expect(program).toContain("'--paginate'");
    expect(program).toContain("'--jq'");
    expect(program).toContain('ready%20for%20review');
    expect(program).toContain('@json');
    expect(program).toContain('maxBuffer:65536');
    expect(program).toContain('timeout:55000');
    expect(program).toContain('shell:false');
    expect(program).toContain('lines.length>200');
    expect(program).toContain("Buffer.byteLength(output,'utf8')>65536");
    expect(program).not.toContain('--slurp');

    const parsed = TriggerConfigSchema.parse(config);
    if (parsed.type !== 'poll' || parsed.enabled === false || parsed.probe.kind !== 'script')
      throw new Error('The poll preset did not produce a script probe.');
    const curated = [
      {
        number: 17,
        title: 'first',
        updated_at: '2026-10-07T12:00:00Z',
        url: 'https://github.com/a/1',
      },
      {
        number: 18,
        title: 'second',
        updated_at: '2026-10-07T12:01:00Z',
        url: 'https://github.com/a/2',
      },
    ];
    const execution = executeGhProgram(parsed.probe.args[1]!, {
      status: 0,
      stdout: `${JSON.stringify(curated[0])}\r\n${JSON.stringify(curated[1])}\r\n`,
    });
    expect(execution.thrown).toBeUndefined();
    expect(JSON.parse(execution.stdout)).toEqual(curated);
    expect(execution.spawn).toMatchObject({
      command: 'gh',
      args: expect.arrayContaining(['--paginate', '--jq']),
      options: {
        encoding: 'utf8',
        maxBuffer: 65_536,
        timeout: 55_000,
        windowsHide: true,
        shell: false,
      },
    });

    const failed = executeGhProgram(parsed.probe.args[1]!, {
      status: 1,
      stdout: '',
      error: new Error('private credential text'),
    });
    expect(String(failed.thrown)).toContain('exit:1');
    expect(failed.stderr).toBe('GitHub poll failed or exceeded limits');
    expect(failed.stderr).not.toContain('private credential text');
    expect(failed.stdout).toBe('');
  });

  it('discloses an unknown stored signing scheme without applying a replacement', () => {
    const onApply = vi.fn();
    render(
      <TriggerPresets
        config={{ type: 'webhook', authentication: { type: 'custom-hmac', secretRef: 'saved' } }}
        onApply={onApply}
      />,
    );
    const warning = screen.getByRole('group', { name: 'Unsupported signing scheme' });
    expect(warning).toHaveAttribute('data-notice', 'warning');
    expect(warning).toHaveTextContent('custom-hmac');
    expect(warning).toHaveTextContent('value is preserved');
    expect(within(warning).getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('keeps a closed signing warning closed while the scheme stays unsupported, then presents a new one', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const named = { name: 'Unsupported signing scheme' };
    const words = 'Saved signing scheme custom-hmac is not supported.';
    const view = (config: unknown, historyEpoch: number, generation = 1) => (
      <>
        <TriggerPresets
          config={config}
          generation={generation}
          historyEpoch={historyEpoch}
          onApply={onApply}
        />
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(unsupportedSigning(), 0));
    const toggle = screen.getByRole('button', { name: 'Start from a preset' });
    expect(screen.getByRole('group', named)).toBeVisible();
    expect(spoken('polite')).toHaveTextContent(words);
    expect(toggle).toHaveAccessibleDescription(/custom-hmac/);

    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', named)).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    // The value, still called unsupported, and its deliberate replacement stay with the control.
    expect(screen.getByText('custom-hmac')).toBeVisible();
    expect(toggle).toHaveAccessibleDescription(/custom-hmac.*unsupported.*apply a preset/);

    // The same condition rendered again: a fresh equal config, another secret name, an undo.
    rerender(view(unsupportedSigning(), 1));
    rerender(view(unsupportedSigning('renamed-secret'), 2));
    expect(screen.queryByRole('group', named)).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(toggle).toHaveAccessibleDescription(/custom-hmac/);

    // Recovery ends it; an unsupported scheme afterwards is a new condition, in the same words.
    rerender(view(manualTriggerConfig(), 3));
    expect(screen.queryByRole('group', named)).toBeNull();
    expect(toggle).not.toHaveAccessibleDescription();
    rerender(view(unsupportedSigning(), 4));
    expect(screen.getByRole('group', named)).toBeVisible();
    expect(spoken('polite')).toHaveTextContent(words);

    // So is the same saved scheme in another editor load.
    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', named)).toBeNull();
    rerender(view(unsupportedSigning(), 4, 2));
    expect(screen.getByRole('group', named)).toBeVisible();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('keeps the saved value, validation and the preview decision after the signing warning closes', async () => {
    const user = userEvent.setup();
    const onApply = vi.fn();
    const config = unsupportedSigning();
    render(
      <>
        <TriggerPresets config={config} extraNodes={UNLABELED_EXIT} onApply={onApply} />
        <NoticeAnnouncer />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: 'Unsupported signing scheme' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Start from a preset' });
    await user.click(toggle);
    await user.selectOptions(screen.getByLabelText('Preset'), 'issues-poll');
    await user.type(screen.getByLabelText('Repository owner'), 'octo');
    await user.type(screen.getByLabelText('Repository'), 'service');
    await user.type(screen.getByLabelText('Issue label'), 'ready');
    await user.click(screen.getByRole('button', { name: 'Preview GitHub preset' }));
    const preview = screen.getByRole('region', { name: 'Preset preview' });
    expect(preview).toHaveFocus();
    // The review shows the saved value as it is; the draft's validation error keeps Apply off.
    const current = within(preview).getByRole('region', { name: 'Current configuration' });
    expect(current).toHaveTextContent('custom-hmac');
    expect(within(preview).getAllByRole('alert').length).toBeGreaterThan(0);
    expect(within(preview).getByRole('button', { name: 'Apply GitHub preset' })).toBeDisabled();
    expect(within(preview).getByRole('button', { name: 'Cancel preview' })).toBeEnabled();
    expect(toggle).toHaveAccessibleDescription(/custom-hmac/);
    expect(screen.queryByRole('group', { name: 'Unsupported signing scheme' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(onApply).not.toHaveBeenCalled();
  });

  it('rejects repository path separators before composing the local gh command', () => {
    expect(validGitHubRepository('octo/team', 'service')).toBe(false);
    expect(validGitHubRepository('octo', '../service')).toBe(false);
    expect(
      canApplyGitHubPreset('issues-poll', {
        owner: 'octo/team',
        repository: 'service',
        label: 'ready',
        baseBranch: '',
        secretRef: '',
      }),
    ).toBe(false);
  });
});
