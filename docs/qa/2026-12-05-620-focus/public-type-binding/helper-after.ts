const RUN_COMMANDS = [/Pause/, /Resume/, /Cancel run/, 'Replay...'] as const;

function runCommands(page: Page, runId: string): [Locator, Locator, Locator, Locator] {
  const heading = page.getByRole('heading', { name: `Run ${runId}` });
  const header = page.locator('header').filter({ has: heading });
  const button = (name: RegExp | string) => header.getByRole('button', { name });
  const [pause, resume, cancel, replay] = RUN_COMMANDS;
  return [button(pause), button(resume), button(cancel), button(replay)];
}
