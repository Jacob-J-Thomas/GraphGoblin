"use strict";
const RUN_COMMANDS = [/Pause/, /Resume/, /Cancel run/, 'Replay...'];
function runCommands(page, runId) {
    const heading = page.getByRole('heading', { name: `Run ${runId}` });
    const header = page.locator('header').filter({ has: heading });
    const button = (name) => header.getByRole('button', { name });
    const [pause, resume, cancel, replay] = RUN_COMMANDS;
    return [button(pause), button(resume), button(cancel), button(replay)];
}
