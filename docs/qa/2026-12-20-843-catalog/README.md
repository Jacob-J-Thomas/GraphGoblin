# Model catalog QA for [#843](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/843)

Independent QA by `catalog_qa` on `d45cd9385b8ea164dc0ad2f9764d6c5bb87b2a60` against `8b04cda380271ed7705e434d53aa441187a0e79a`. All checks passed on Windows with Node 22.23.4 and headless Edge 159.0.4402.72.

- **Startup and storage passed.** The fresh catalog listed one enabled harness row each for GPT-6.3 Astra (`gpt-6.3-astra`, suggested `medium`) and Claude Fable 5.2 (`claude-fable-5-2`, suggested `high`). Luna and Opus 5.5 remained the ecosystem defaults. Both previous models ran at `medium`. With only the two new rows removed from the stopped fixture, reopening restored both while preserving prior disabled switches, owner defaults and published configurations.
- **API and capabilities passed.** Claude preflight listed both Fable IDs with five efforts and triggered zero inference calls. Metadata edits and deletions returned 409 for each new model. Unknown switches returned 404. Saving `none` for either owner default returned 400 without changing settings. Each of Codex inference, Codex decisions and Claude inference rejected `none`, a model from the other harness and an unknown suffix with the expected reason.
- **Browser and persistence passed.** Each picker switched from the prior model to the new one, excluded the other harness, kept `low` until changed and published `xhigh`. Settings showed the exact efforts and suggestions. After disabling both models and restarting, the API retained the new owner defaults and all three saved configurations. Each picker showed its saved model as disabled. All three runs failed with `MODEL_DISABLED` before dispatch. Settings re-enabled both models.
- **Dispatch and refusal passed.** The three paths each sent exactly one matching native request per effort across `low`, `medium`, `high`, `xhigh` and `max` and completed successfully. A separate Fable 5.2 request whose usage identified 5.1 failed with `HARNESS_TURN_FAILED`, adapter code `HARNESS_UNSUPPORTED_POLICY` and no resume. The fixture recorded 18 requests in total, including two prior-version turns and this mismatch.

## Reproduce

Run from a clean checkout at the candidate with the packet present, dependencies installed, Node 22 selected, Windows PowerShell 5.1 and Edge available.

```powershell
pnpm.cmd build
node docs/qa/2026-12-20-843-catalog/verify.mjs
```

[The verifier](verify.mjs) starts and closes the built API on ephemeral loopback ports over a temporary store. The upgrade case simulates missing rows in the current schema. [The native fixtures](Harness.cs) capture request arguments and simulate CLI output. This evidence covers GraphGoblin behavior only. It establishes neither provider access nor effective reasoning effort.
