# Working in this repository

GraphGoblin is a pnpm + Turborepo monorepo in TypeScript. Read `docs/README.md` first; `docs/12-implementation-plan.md` says what is being built now and `docs/decisions/` records settled decisions.

GraphGoblin is a tool built for agents, with human observability in mind. It lets agents automate their own processes so they are easily and cheaply repeatable, and easy to inspect and modify. The recommended way to build a loop is to expose GraphGoblin as an MCP server (`apps/mcp`) and ask an agent to create it; the GraphGoblin management UI mostly exists for observability and small changes. Decision rules and programmatic checks in each loop enforce its required steps and output formats.

Goblin clients are full consumer and power-user apps that use all of GraphGoblin out of the box. [#718](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/718) and [#685](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/685) track their intended pairing model, which shipped pairing does not follow yet. **Create Goblin** will give a new Goblin its own editable copy of the default system loop on the gateway. **Add device** will pair another installation with that gateway and grant access to the selected Goblin, so that Goblin's loop edits will apply on every paired device. The gateway owns each Goblin's loop, history and schedules. Each device will have its own credentials, revocable for that device alone, and will keep local permissions such as microphone consent on the device. [`docs/01-vision-and-scope.md`](docs/01-vision-and-scope.md) holds the canonical vision, and [`docs/15-issue-workflow.md`](docs/15-issue-workflow.md) is the active issue workflow.

`docs/diagrams/README.md` indexes one-page draw.io diagrams of the system and what it talks to, the layers and how they communicate, run execution, the harness integrations, installation and launch, and the delivery flow.

Keep the [shared engine general](docs/01-vision-and-scope.md#shared-engine). When a feature starts in AI-DLC or home automation, identify the reusable operation before changing engine contracts. Keep the workflow's vocabulary, policy and presentation in its loop, integrations and clients.

## Layout

- `packages/contracts` - Zod schemas and types. Depends on zod only.
- `packages/domain` - pure logic over the contracts. No I/O.
- `packages/engine` - executor, run manager, node handlers, written against ports. `@graphgoblin/engine/testing` has fakes for every port.
- `packages/infrastructure` - Node implementations of the engine ports, one folder per concern (`src/sqlite`, `src/fs`, `src/process`, `src/http`, `src/scheduler`), each with its own `index.ts` and an `@graphgoblin/infrastructure/<folder>` subpath. Folders may import each other.
- `packages/adapter-*` - reserved for optional external-service adapters with their own dependency (`adapter-codex`, `adapter-jev`). New packages only at real boundaries: a different runtime, reuse by several apps, or an optional or licence-sensitive dependency (ADR-0014). Otherwise add a folder.
- `apps/*` - composition roots: `api`, `mcp`, `web`, `plugin-codex`, `plugin-claude`.
- `tooling/` - shared config and the repository gate scripts.

Layer rules are enforced by `pnpm check:layers` (declared workspace dependencies) and `pnpm check:deps` (dependency-cruiser). Reach other packages only through their `@graphgoblin/*` entry points.

Node 22 LTS is the supported runtime; installation, development and gates need Node 22.22.2 or later, and other majors are unsupported. Select it for the whole shell before running commands. On this Windows host that is the project-scoped runtime, leaving the machine's own Node untouched: `$env:PATH = "$env:USERPROFILE\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64;$env:PATH"` in PowerShell, or `export PATH="$HOME/.claude/codex-runs/GraphGoblin/runtime/node-v22.23.4-win-x64:$PATH"` in Git Bash. Confirm `node --version` reports `v22.22.2` or later. `.nvmrc`, CI and the container use major 22 (CI and the container take the latest 22.x); root `engines.node` and `devEngines.runtime` declare `^22.22.2`, with `onFail: error` refusing every pnpm command on an older Node 22 or another major. pnpm runs package scripts with the first `node` on PATH. Run gates through pnpm: calling `node_modules/.bin/turbo` directly bypasses this check, and Turbo's cache key ignores the running Node version. See ADR-0040 and ADR-0058.

## Rules

- `tooling` participates in the shared Vitest V8 coverage gate and the Turbo lint pipeline; its independent built-app acceptance suites remain separate.
- Every package must keep unit-test coverage at or above 90% of lines and branches. `pnpm test:coverage` fails otherwise. Do not lower thresholds or add exclusions beyond generated code.
- Native Swift coverage for the macOS launcher follows ADR-0083: at least 90% line and region coverage. The collector/check runs as `pnpm test:macos-coverage` in the macOS CI job. It must account for every production source and executable entry; a partial report or a result below either threshold is not a passing gate. Keep unmapped production sources visible and leave the V8 policy above unchanged. Current execution evidence is recorded under `docs/qa/2026-11-16-macos-launcher/`.
- `pnpm typecheck` runs `tsc -b tsconfig.build.json && tsc -p tsconfig.json` in every TypeScript package (the web app runs `tsc -p tsconfig.json --noEmit`), so test files and fixtures are type-checked too; fix their types rather than casting to `any`. `tooling` is JavaScript: it has lint and coverage, not a typecheck task.
- Tests, lint, and typechecking need no prior build in the TypeScript packages: each lists a `development` export condition pointing at its TypeScript source, which TypeScript, Vitest, and ESLint resolve. Node at runtime loads `dist/`, so run `pnpm build` before starting an app. A new TypeScript workspace package must follow the same export-map shape. `tooling` tests drive the built API and web app: Turbo builds them first, and a direct package test needs `pnpm build` first.
- API subprocess tests build the API first through Turbo's `test` and `test:coverage` task dependencies.
- Only permissive licences (MIT, Apache-2.0, BSD, ISC). `pnpm check:licenses` enforces the allowlist in `tooling/license-allowlist.json`; add a line to `docs/research/licenses.md` for every new dependency.
- Relative imports use explicit `.js` extensions (NodeNext). Zod 4: use `.prefault({})` for object defaults whose fields have defaults.
- Keep docs in sync: a behaviour change updates the relevant numbered doc; a decision change adds an ADR.
- Keep the diagrams in sync too. A change to how the layers communicate (a new app or package, a changed dependency direction, a new protocol, transport or process boundary) updates `docs/diagrams/02-layers.drawio.svg` in the same pull request, and a change that alters what another diagram shows updates that diagram (each diagram's section in `docs/diagrams/README.md` says when). Diagrams are drawn by hand in draw.io, not generated. `pnpm check:diagrams` checks that every diagram opens and is linked from a doc, not that it is accurate.
- UI work follows the presumed shared UI conventions in `docs/09-frontend-and-pwa.md` (see "Shared UI conventions" and "Notices"): less visual noise as a fundamental principle; hide controls that can do nothing, but keep the reason where it tells the user what to do; one standard notice, `Notice` from the component library, whose kind sets its behaviour (reports clear themselves and have an × on the right, warnings and errors stay until that × closes them, decisions have no × and stay until answered, and closing never changes the text), with what the user needs in order to act kept outside closable notices; real modal confirmations; and standardize in the library, never patching one-offs. They are approved conventions for new and changed UI, not a claim that the current UI already follows them; they settle no pending layout, visual or mascot review and never set aside an accessibility need.
- `pnpm check:notices`, which `pnpm lint` runs, holds production web source to that convention: outside `apps/web/src/components/ui/`, a native `<button>`, a `role` of `alert` or `status`, or a polite or assertive `aria-live` region uses the shared library or has an exact reviewed entry in `tooling/scripts/notice-conventions-exceptions.mjs` with its owner, identity, category and a specific purpose. ESLint comments cannot bypass it, and changing an excepted construction makes its entry stale until it is reviewed again with the new identity. See "Shared notice convention guard" in `docs/10-testing-and-quality.md`.
- Clean design over backward compatibility, until the owner says otherwise (2026-10-04): the product is not released and has no production users. Do not build compatibility schemas, deprecated input paths, tolerant parsing of old data shapes, or dual code paths. Change the contract to its clean shape. A schema change within the current format is an ordinary Drizzle migration that keeps existing data; Drizzle migrations are for schema changes only. Stored content that a change makes invalid is never rewritten by migration code: the CHANGELOG upgrade note says which stored values to correct and how (for example the SQL), and the orchestrator corrects the owner's store by hand (ADR-0062). A change of the stored, export or device-draft format moves the current format and refuses older data clearly, with no converter, and the owner resets with `--reset` (ADR-0042); say so, and what exports or clients must change, in the CHANGELOG upgrade notes.
- Before picking up a GitHub issue, read `docs/15-issue-workflow.md` for its gate, routing, and delivery rules.
- Commits carry no assistant attribution of any kind.

## Commands

On Windows PowerShell, call `pnpm.cmd` (the default execution policy blocks `pnpm.ps1`); Git Bash and cmd can use `pnpm` directly.

```
pnpm install
pnpm build
pnpm test:coverage
pnpm lint           # Turbo lint, then the notice convention gate (pnpm check:notices)
pnpm docs:generate  # regenerate docs/reference after a node schema or route change
pnpm check          # typecheck, lint, layers, deps, coverage, licences, generated docs
```
