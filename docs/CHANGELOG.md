# Changelog

Earlier history lives in git history and [docs/architecture.md](architecture.md).

## Unreleased

### Added

- Add in-chat Guide personalization (skip, pause, resume), explicit workspace safety levels replacing starter defaults, `bloom setup --own-key` terminal handoff, and extended Windows CLI test timeout (CAP-22, bloom#40).
- Open a persistent Guide chat without setup, using a declared on-device model or a labelled scripted demo (CAP-22, bloom#39).
- Specify chat-first web startup, conversational personalization and the advanced setup entry point (CAP-22, bloom#38).

- The web first-run screen: without completed setup, the local web workspace opens on the same eight steps over the same flow module the terminal renders, writes the same records through the same store functions, and refuses real turns with the same typed reasons until setup completes. Nothing is preselected, autonomy included; the page never takes a key (an own-key route shows the one terminal command that runs the operating system's own prompt, and the screen reports when the key is present; a platform without an adapter names the environment setting), and a local-model route takes the endpoint as a field into the private config (CAP-22, bloom#29).
- The Windows credential store adapter: for an own-key route on Windows, a helper child process prompts through the window's own hidden input and writes a generic credential through the Windows credential API (the value never rides a command line, an environment variable, a log, or a config), presence checks print nothing and read no value into the application, the read exists for the provider adapter only, the target name is the closed reference shape, and setup offers the store on Windows because the adapter exists. The unit tests stub the runner; one synthetic round trip through the real store runs on the CI runner only and removes its entry afterwards (CAP-22, bloom#28).
- First-run setup in the terminal: `bloom setup` renders the eight steps of the umbrella's canonical setup script (nothing preselected; the autonomy step takes only an explicit 1 to 5), writes the answers, the agent definition, and the autonomy policy in the data directory through seed's contracts, and reports typed readiness with `bloom setup --status`; `--answers` and `--template` modes for scripts and CI (CAP-22, bloom#22).
- Model keys in the operating system's credential store for own-key routes: setup offers the store's own prompt so the value never passes through Bloom, the private config names the key by a closed reference, the provider adapter reads it at call time only, the doctor and readiness check presence without ever reading the value, and an environment name keeps winning for CI and headless runs (CAP-22, bloom#23).
- Sessions gated on completed setup and the chosen autonomy level: chat and run refuse to start until readiness passes (the demo is exempt), the coding loop's approval gate calls seed's decide over the five action classes with commands classifying upward to external, every card quotes its setting and offers the per-class always-allow override, headless takes no approvals and the approve flag only narrows, and the web workspace refuses real turns without completed setup (CAP-22, bloom#24).
- Secret-free end-to-end smoke as `npm run smoke` and a CI step: setup from an answers fixture, a refusal without setup, one headless session against a fake provider started in the script's own process, one read, one write and one command through the autonomy gate under a standing rule, and the session export asserted (CAP-22, bloom#25).
- Run the deterministic coding smoke dataset with `bloom eval --smoke` and emit case and report events (CAP-14, bloom#16).
- Terminal shell with private endpoint configuration (M1, bloom#1).
- Phase 0 capability ledger scaffold and Bloom lead specifications (`CAP-04`, `CAP-08`, `CAP-10`, `CAP-14`, `CAP-15`) (CAP-01, bloom#2).
- Standalone capability ledger checks and scaffold squash evidence (CAP-02, bloom#3).
- Workspace file tools contained to the workspace root, serialized writes, bounded output, and a command executor that stays disabled until argument containment lands (CAP-04, bloom#4).
- Coding loop for `bloom chat --workspace` and `bloom run --workspace` with strict actions, per-call approvals, streamed text, trace rows, and an allowlisted command gate (CAP-04, bloom#5).
- Pre-dispatch argument checks and output checks sharing one repair turn (CAP-03, bloom#5).
- `bloom doctor --probe` model profile capture, with the coding loop's budget and streaming taken from the saved profile (CAP-16, bloom#7).
- Live-test kit: a sandbox maker, the web workspace's coding view with model rows, tool rows and approval detail, and the `docs/live-test.md` runbook (CAP-04, bloom#8).
- Cloud provider opt-in with `--allow-cloud` in a make-sandbox folder, Gemini OpenAI-compatible probe and error mapping, and opt-in `npm run test:live` (CAP-16, bloom#9).
- Name videsign roles in the terminal trace, and show model and tool budgets with a diff-aware output viewer in the page (CAP-10, bloom#15).

### Changed

- Pin `@vidoxlabs/seed` (`3acc358`) and `@vidoxlabs/drosera` (`aacc589`) to their current `main` commits, so the umbrella's pin bump agrees with what Bloom imports: one commit ahead of each old pin, refreshing that repository's own agent files only, with no exported API or runtime contract change; `package-lock.json` updated to match (CAP-04, bloom#43).
- Pin `@vidoxlabs/seed` (`147837b`) and `@vidoxlabs/drosera` (`1b49e5f`) to their current `main` commits (plain-wording updates only, no exported API or runtime contract change), with `package-lock.json` updated to match (CAP-04, bloom#37).
- Move the drosera pin to the commit the umbrella pins, so the two agree: one commit ahead of the old pin, changing that repository's own agent context only and no exported face; the suite and the smoke pass at the new pin (CAP-04, bloom#27).
- Close the credential-store review findings: the provider name setup asks for fits the closed shape the config reader accepts (a name outside it is refused with the reason and asked again, and never written or keyed), the credential-store offer appears only where the platform has an adapter (elsewhere the own-key route names an environment variable and says so), and `bloom doctor` reports the key by route kind (an environment setting by presence, a store reference through the adapter, no store on a platform without one), reading presence only; the level-5 standing-rule case runs fixture executables the test writes itself, so the suite no longer depends on how Node and npm are installed (CAP-22, bloom#26).
- Harden the command gate: distinct refusal reasons, linked-folder argument containment, `.git` write refusal, git config overrides, npm network-flag refusal, attached short-option paths, `node --run` refusal, and allow-only approvals (CAP-04, bloom#5).
- Terminal cloud providers need `--allow-cloud` inside a make-sandbox folder; while cloud is on, reads ask first, session allow is off, team sessions are refused, and model rows say cloud (CAP-16, bloom#9).
- Pin seed and drosera to the commits their main carries, move the lock file and the recorded seed pin with them, and state both imports in the province note (CAP-04, bloom#14).

### Fixed

- Refuse git options outside a per-subcommand allowlist, any command argument that names a `.git` path, and node options that write files, so a read-looking git command can no longer write repository metadata (CAP-04, bloom#19).
- Open first-run setup (`SETUP_INCOMPLETE`) when a leftover cloud provider is present and setup has not completed a local-model route (including unfinished or non-runnable subscription setups), while keeping `EGRESS_REFUSED` for completed local-model setups configured with a cloud provider (CAP-22, bloom#29).
- Show the web setup welcome once. Submitting an answer appends its new lines, and reloading the page restores the full transcript (CAP-22, bloom#29).
- Resume model configuration after a web setup reload and keep the current choices available when an answer is rejected, and close web first-run test stores and HTTP servers before deleting temp directories on Windows (CAP-22, bloom#29).
- Record headless read grants as `headless-allow-read` without requesting permission (CAP-22, bloom#24).
- Wait for timed-out or aborted workspace shell children to exit before releasing execution and retry Windows temp-directory cleanup, and bound `npm test` with `--test-timeout=60000` (CAP-04, bloom#32).
- Check exact Git dependency revisions and perform a locked install in CI to catch the drift corrected in bloom #27 (CAP-22, bloom#27).
- Check Windows metadata paths against the resolved `.git` directory and use Git to configure the command gate test repository (CAP-04, bloom#5).
- Close the coding-loop test store before deleting its temp tree, and keep fixtures as LF, so Windows CI no longer fails on EBUSY unlinks or CRLF session exports (CAP-04, bloom#5).
- Close the web coding-loop store before deleting its temp tree, and accept CRLF in live-test runbook fences (CAP-04, bloom#8).
- Apply `--template` settings only when the template matches the selected first-agent kind in both setup modes (CAP-22, bloom#22).

### Removed

- The `npm start -- --api-base` option. The web workspace reads its endpoint only from the private `config.json` (CAP-04, bloom#8).
