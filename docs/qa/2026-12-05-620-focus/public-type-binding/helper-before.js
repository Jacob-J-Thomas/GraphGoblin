"use strict";
const RUN_COMMANDS = [/Pause/, /Resume/, /Cancel run/, 'Replay...'];
function runCommands(page, runId) {
    const heading = page.getByRole('heading', { name: `Run ${runId}` });
    const header = page.locator('header').filter({ has: heading });
    return RUN_COMMANDS.map((name) => header.getByRole('button', { name }));
}
