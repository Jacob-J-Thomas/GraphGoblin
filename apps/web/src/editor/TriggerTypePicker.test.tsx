import { TriggerConfigSchema } from '@graphgoblin/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { manualTriggerConfig } from '../__fixtures__/triggers.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { TriggerTypePicker } from './TriggerTypePicker.js';

describe('TriggerTypePicker', () => {
  it.each(['cron', 'webhook', 'event', 'poll'] as const)(
    'links the inactive %s guidance to its selector',
    (type) => {
      render(
        <SchemaForm
          schema={TriggerConfigSchema}
          label="Trigger config"
          value={{ type, enabled: false }}
          onChange={vi.fn()}
          unionPickers={{ '': TriggerTypePicker }}
        />,
      );
      const selector = screen.getByLabelText('Trigger type');
      const guidance = screen.getByText(/This entry stays inactive until/);
      expect(guidance.id).not.toBe('');
      expect(selector.getAttribute('aria-describedby')?.split(' ')).toContain(guidance.id);
      expect(selector).toHaveAccessibleDescription(/This entry stays inactive until/);
      if (type === 'poll') {
        expect(selector).toHaveAccessibleDescription(/With Items configured/);
        expect(selector).toHaveAccessibleDescription(/Poll probes run on the GraphGoblin server/);
      }
    },
  );

  it('offers the configured variant of an inactive entry without changing its trigger kind', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SchemaForm
        schema={TriggerConfigSchema}
        label="Trigger config"
        value={{ type: 'cron', enabled: false }}
        onChange={onChange}
        unionPickers={{ '': TriggerTypePicker }}
      />,
    );
    const type = screen.getByLabelText('Trigger type');
    expect(type).toHaveDisplayValue('Cron (inactive)');
    expect(screen.getByText(/stays inactive until/)).toBeInTheDocument();
    await user.selectOptions(type, 'cron');
    expect(type).toHaveDisplayValue('Cron');
    expect(type).not.toHaveAccessibleDescription(/stays inactive until/);
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ type: 'cron' });
    expect(onChange.mock.lastCall?.[0].enabled).not.toBe(false);
    expect(screen.getByLabelText('Enabled')).toBeChecked();
    await user.selectOptions(type, 'cron-inactive');
    expect(onChange.mock.lastCall?.[0]).toMatchObject({ type: 'cron', enabled: false });
  });
  it('uses type and signing literals when every schema title is changed to the same text', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const schema = z.union(
      TriggerConfigSchema.options.map((option) => option.meta({ title: 'Renamed config' })),
    );
    render(
      <SchemaForm
        schema={schema}
        label="Trigger config"
        value={manualTriggerConfig()}
        onChange={onChange}
        unionPickers={{ '': TriggerTypePicker }}
      />,
    );
    const type = screen.getByLabelText('Trigger type');
    for (const triggerType of ['cron', 'poll', 'event', 'webhook']) {
      await user.selectOptions(type, triggerType);
      expect(onChange.mock.lastCall?.[0]).toMatchObject({ type: triggerType });
    }
    expect(screen.queryByLabelText('Signing protocol')).not.toBeInTheDocument();
    await user.selectOptions(type, 'manual');
    expect(type).toHaveDisplayValue('Manual');
  });
});
