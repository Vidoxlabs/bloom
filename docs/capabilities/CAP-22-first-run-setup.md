# CAP-22: First-run setup in the terminal

- ID: `CAP-22`
- Title: First-run setup in the terminal
- Lead: `bloom`
- Touches: `seed`
- Horizon: `now`
- Milestone: `M3`
- CLI phase: `P2`
- Status: `in-progress`
- Claim: `specified`
- Depends on: `CAP-20` (the agent definition record), `CAP-21` (the autonomy policy record)
- Research: unavailable (no corpus; see Evidence)

## Why

A person opens the workspace for the first time and has to end up with an agent they chose:
a model route, a workflow style, an autonomy level, a way to be asked questions, the context
routes they turned on, and a first agent. The product rule is that nothing is preselected
and no level appears because nothing was picked. Without a scripted setup, every consumer
invents its own questions, and the easy defaults are the dangerous ones.

`CAP-22` renders the umbrella's canonical setup script in bloom's terminal and writes the
records seed owns: the answers, the agent definition, and the autonomy policy.

## What it does

- `bloom setup` renders the eight steps from a byte-identical copy of the umbrella's
  `setup-script.json`, with its digest recorded and checked at load. The autonomy step opens
  with nothing chosen and accepts only an explicit 1 to 5, and says so when the input is
  anything else.
- The model-route step records the kinds the person chose, in order, with their labels. A
  subscription route is recorded and reported not runnable yet by readiness; no route is
  preselected. The questions step records inbox, inline, or digest. Context routes are
  recorded only.
- The first agent starts from a template that fits seed's `agent.template` contract, or
  from a blank page; the person still names it, describes its character, and gives it a job.
- The review screen lists every answer with the setting it can be changed at, and nothing is
  written until Finish.
- The answers, the agent definition (seed's `agent.definition`), and the autonomy policy
  (seed's `autonomy.policy`) are written in the data directory, validated by seed before
  they are written. No record holds a key, a token, or an endpoint; the validators refuse
  those shapes.
- `bloom setup --answers FILE` completes setup from a file, for scripts and CI, and the file
  still has to name a level explicitly. `bloom setup --template FILE` starts from a template
  that fits seed's contract when its kind matches the selected first-agent kind. Both
  setup modes use that rule for template provenance, tool scope, and instructions.
- `bloom setup --status [--json]` reports typed reasons: setup not run, setup incomplete,
  definition or policy outside the contract, no model route, no route that can answer
  (a subscription route is typed as not runnable yet), and seed's own readiness reasons.
- An own-key route stores its key through the operating system's own prompt (`CAP-22.2`):
  the store's command asks the person, the value never passes through bloom, and the private
  config holds only a reference (`apiKeyRef`: store, service, account). The key is read at
  call time, only inside the provider adapter, and never logged, printed, exported, or
  passed to a command. An `apiKeyEnv` name keeps working for CI and headless runs and wins
  when set. `bloom doctor` reports only whether the key is present. On Windows there is no
  store adapter yet; readiness and the doctor say so and name the environment alternative.
- A local-model route takes its endpoint through a setup prompt into the private config
  file; the first route the person chose that needs configuring is the one configured.

### Chat-first web startup

`npm start` opens a persistent Guide chat for first-time and unfinished web setups. Discovery uses a declared on-device provider with a credential-free model list. Guide identifies the scripted demo when no model is available. Configured workspaces keep their setup records, and cloud configs receive `EGRESS_REFUSED` before setup-state evaluation. Starter coding uses an explicitly opened folder and asks before writes. Commands cannot run under the starter policy. The eight steps remain available under advanced setup and in the terminal. See [ADR 0003](../adr/0003-chat-first-workspace.md).

## Contract touchpoints

- `bloom`: this repository's `src/setup/` (the script copy, the flow, the answers mode, the
  record store, and readiness) and `src/cli/setup.mjs` (the command).
- `seed`: `docs/contracts/agent-definition.md` (the definition record and its readiness
  facts) and `docs/contracts/autonomy-policy.md` (the policy record and `decide`).
- The umbrella repository pins the canonical setup script; its check enforces byte equality
  with the copy shipped here, and this slice records the digest.

## Tool IDs and events

### Tool IDs

None defined by this capability.

| Tool ID | Effect | Third-party egress | Owner gate | Summary |
| --- | --- | --- | --- | --- |

### Events

None defined by this capability.

| Event | Emitter | Payload summary |
| --- | --- | --- | --- |

## Acceptance tests

In `test/setup.test.mjs`:

- `the shipped setup script is the canonical copy and preselects nothing`
- `the flow asks every step and the autonomy step takes only an explicit level`
- `the review screen shows every answer with the setting it changes at`
- `look around first leaves setup unfinished and writes nothing`
- `going back at review restarts the flow and answers again`
- `an answers file must name an explicit level`
- `an answers file with a choice the script does not offer is refused`
- `a template that fits seed pre-fills the first agent and passes its tool scope`
- `the setup command only copies template settings for the chosen first-agent kind`
- `a template outside seed's contract is refused with its reasons`
- `setup writes three records that validate and hold no key or endpoint`
- `readiness reports typed reasons and completes with a local provider`
- `readiness types the subscription route and an empty key setting`
- `the command completes setup from an answers file`
- `the command refuses to complete an answers file with no level`

And in `test/credential-store.test.mjs` (the store slice, `CAP-22.2`):

- `the store adapter names each platform's own commands`
- `a key reference is a closed shape and setup offers stable names`
- `the presence check reads only the exit code, never a value`
- `a missing key is reported absent without a value`
- `storing runs the store's own prompt; the value never passes through bloom`
- `the call-time read returns the stubbed value, and only then`
- `an environment name wins over the store; nothing is read without a route to it`
- `the provider reads the key at call time and it stops at the header`
- `readiness completes an own-key route whose key is in the store`
- `the doctor reports the key store by presence, never a value`
- `a coding session keeps the key out of the event store and the export`

And in `test/session-gate.test.mjs` (the gate slice, `CAP-22.3`):

- `every level enforces the design brief table over reads, writes, and commands` (levels 1 to 5)
- `the approval card quotes the setting and its change path`
- `always-allow writes the per-class override and the next call runs on its own`
- `headless honours the level and the approve flag can only narrow it`
- `the command containment still refuses what the gate allowed`
- `chat and run refuse a real session without completed setup, and the demo is exempt`
- `the web workspace refuses real turns without completed setup`

And `scripts/smoke.mjs`, run by `npm run smoke` in CI (`CAP-22.4`): the whole path in one
command, finishing in under a second locally.

## Slices

- `CAP-22.9` (`bloom`, milestone `M3`, status `landed`): conversational Guide personalization, explicit autonomy levels, `bloom setup --own-key` handoff, and Windows CLI timeout fix (bloom#40).
- `CAP-22.8` (`bloom`, milestone `M3`, status `landed`): chat-first startup and the advanced setup entry point (bloom#39).

- `CAP-22.1` (`bloom`, milestone `M3`, status `landed`): the scripted first-run setup, the
  answers and template modes, the three stored records, and typed readiness.
- `CAP-22.2` (`bloom`, milestone `M3`, status `landed`): model keys in the operating
  system's credential store, read at call time only, with presence checks that never read
  the value and an environment name that keeps winning for CI and headless runs.
- `CAP-22.3` (`bloom`, milestone `M3`, status `landed`): sessions gated on completed setup
  and the chosen autonomy level, with every question naming its setting; the coding loop's
  gate calls seed's `decide`, commands classify upward to external, and the web workspace
  refuses real turns without completed setup. In a headless session, `allow-read` grants
  eligible reads directly and records `headless-allow-read` in the trace.
- `CAP-22.4` (`bloom`, milestone `M3`, status `landed`): the secret-free end-to-end smoke
  (`npm run smoke`, `scripts/smoke.mjs`): setup from an answers fixture, a refusal case
  without setup, one headless session against a fake chat-completions provider started in
  the script's own process (local only, no key), one read, one write and one command
  through the autonomy gate under a standing rule, then the session export asserted; a CI
  step runs it on every desktop.

## Non-goals

- The web first-run screen and the desktop shell: later slices, in the umbrella's plan.
- The subscription route's sign-in: recorded, not runnable, until the vendor programs exist.
- The questions inbox UI and pairing: the answers are recorded only.
- A second agent, agent editing, or settings screens: the records are the start of those,
  not those.

## Shared rules and conflicts

- **No default autonomy.** The flow, the answers mode, and the records never fill a level;
  a missing level is a typed refusal (umbrella ADR-0003).
- **Route kinds and labels only.** No record holds a key, a token, or an endpoint (umbrella
  ADR-0004); the key itself goes to the credential store in `CAP-22.2`.
- **Generic templates.** A template that fits seed's contract carries no personal names
  (umbrella ADR-0002). The umbrella's three public example templates are in the draft
  schema and are refused until the umbrella reconciles them to seed's contract; the
  reconciliation is recorded there, not here.
- **The setup script is the umbrella's.** This repository ships a byte-identical copy with
  its digest recorded; the umbrella's check enforces the equality at this pin.

## Open owner decisions

None. The eight steps and their copy are the umbrella's canonical setup script, confirmed
with the product decisions of 2026-11-25.

## Evidence

- `CAP-22.9`: `test/personalization.test.mjs` covers `/api/personalization` skip/pause/resume, explicit autonomy replacement of starter defaults, preserved progress across `writeSetupRecords`, and `bloom setup --own-key` local-only validation; `checks/browser.mjs` exercises pause, reload resume, level picking, and personalized assistant chat in Chromium.
- `test/starter-web.test.mjs` covers Guide replay, detected-model calls with a stub, partial setup, and starter coding decisions. `checks/browser.mjs` exercises chat-first startup and advanced setup with Chromium.

- `CAP-22.1`: `test/setup.test.mjs` exercises the three public Vivarium templates in both
  setup modes. Matching kinds retain template settings. A different kind or a blank agent
  saves an empty tool scope and instruction list with no template provenance.
- `test/locked-git-pins.test.mjs` rejects the historical seed lock drift from bloom#22 and a stale revision with the same version. Verify Bloom compares exact Git revisions and uses `npm ci` to verify the setup and workspace dependencies in the committed lockfile.
- `npm test`: 237 tests on this branch, 236 passing and one synthetic round trip that
  runs only on the Windows CI runner (166 at `CAP-22.1`, 177 at `CAP-22.2`, 184 at
  `CAP-22.3`, 185 at `CAP-22.4`, 190 at `CAP-22.5`, 196 at `CAP-22.6`; `CAP-22.7` adds
  the web first-run cases). `npm run test:network` passes. The real-session suites complete
  setup in their fixtures first, because real sessions now refuse to start without it; the
  recorded byte-stable session fixture regenerates with the card's setting line.
- The web reload case checks that the first answer omits the welcome step already
  shown on the page and that a reload still displays the full transcript.
- The browser checks cover resuming the unfinished model route after reload and using the
  current step's choices after a rejected answer. Controller tests also cover reloading
  after looking around, preserving the instructions for a saved route, trimming own-key
  provider names, requiring local endpoints on the web own-key form, and resuming
  first-run before cloud refusal when setup is incomplete.
- `npm run smoke`: the whole path in one command, observed locally in 0.31 seconds with
  no secret read or sent and no network beyond the loopback server the script itself
  starts; CI runs it on every desktop after the test suite. The store tests run against a stubbed store command
  on PATH, under each store command name, and the POSIX-command suites are skipped on
  Windows; the Windows adapter's unit tests run everywhere through an injected runner,
  and the real Windows store is exercised only on the CI runner, by one synthetic value
  that is removed afterwards.
- The standing-rule case at level 5 runs fixture executables the test writes itself onto
  the runtime's fixed search path, so it passes wherever Node and npm are installed, on a
  search path that holds only the Node install directory, and when the file runs alone.
- The three review findings the merge of `CAP-22.2` left open are each held by a test that
  failed before the fix: the provider name is refused outside the closed shape the config
  reader accepts (and never written or keyed), the store offer appears only where the
  platform has an adapter (otherwise the copy names the environment variable), and the
  doctor's key row reports by route kind, reading presence only.
- `CAP-22.3`: `test/coding-loop.test.mjs` and `test/cli-coding.test.mjs` verify that
  `allow-read` grants reads that would require approval without emitting a permission
  event. The runtime tests also verify refusal of writes and commands that would ask,
  and refusal of reads that would ask under `deny`.
- The no-default rule is held by the flow (invalid input re-asks, never defaults), the
  answers mode (a missing level is a typed refusal and nothing is written), and the shipped
  script (no selected or default key).
- Manual check at the `CAP-22.1` head: each of the umbrella's three public example templates,
  given to `--template`, is refused with the contract reasons, as the reconciliation record
  predicts; the private drafts are the owner's to import and were never read.
- Research attempt: the corpora route returned no evidence (plan and queue, exit 2, no
  registered corpus). The slice is built against the umbrella's published setup script and
  seed's merged contracts; the corpus reconciliation stays open.

- `CAP-22.10`: `test/videsign-alignment.test.mjs` audits workspace style, scripts and markup for inline colors. `checks/browser.mjs` exercises keyboard navigation, focus, approval, both themes and transcript reload with the scripted adapter.

## Changes

- `2026-11-29`: Add conversational Guide personalization, explicit workspace safety selector, `bloom setup --own-key` CLI handoff, and Windows CLI shell timeout margin (CAP-22, bloom#40).
- `2026-11-29`: Open Guide without setup or model credentials while keeping the eight steps under advanced setup (bloom#39).
- `2026-11-29`: Specify the chat-first web workspace and make the eight-step web flow advanced (bloom#38).

- `2026-11-29`: Ensure `createWebWorkspace` opens first-run (`SETUP_INCOMPLETE`) rather than `EGRESS_REFUSED` when a leftover cloud provider is present with unfinished setup or a non-runnable non-local route (such as `subscription`), while preserving `EGRESS_REFUSED` for a completed `local-model` setup with a cloud config (CAP-22, follow-up to bloom#29).
- `2026-11-29`: Apply a template only to the selected first-agent kind in interactive
  setup and answers-file setup (CAP-22, follow-up to bloom#22).
- `2026-11-29`: Verify the committed dependency pins and lockfile used by first-run setup, following the lock repair in bloom#27 (CAP-22).
- `2026-11-28`: Land `CAP-22.7`: the web first-run screen. An unfinished setup opens the
  local workspace on the same eight steps over the same flow module, writes the same
  records through the same store functions, refuses real turns with the typed reasons,
  preselects nothing (autonomy included), and never takes a key: an own-key route shows
  the one terminal command that runs the operating system's own prompt and the screen
  reports when the key is present; a platform without an adapter names the environment
  setting. Each submitted answer returns the new lines for that step, and a reload
  still shows the full transcript. A reload resumes pending model configuration or
  opens the welcome again after looking around. Rejected answers keep the current
  choices enabled for the next try (CAP-22, bloom#29).
- `2026-11-28`: Land `CAP-22.6`: the Windows credential store adapter. A helper child
  process prompts through the window's own hidden input and writes a generic credential
  through the Windows credential API, so the value never rides a command line; presence
  prints nothing, the read exists for the provider adapter only, the target name is the
  closed reference shape, and setup offers the store on Windows because the adapter
  exists. The unit tests stub the runner; one synthetic round trip runs on the CI runner
  only (CAP-22, bloom#28).
- `2026-11-28`: Land `CAP-22.5`: the three review findings from the `CAP-22.2` merge, each
  held by a test that failed first (the closed provider-name shape shared with the config
  reader, the store offer only where the platform has an adapter with the environment
  alternative named plainly, and the doctor's key row reporting by route kind through
  presence only), and the standing-rule case made independent of the Node install through
  fixture executables (CAP-22, bloom#26).
- `2026-11-28`: Land `CAP-22.4`: the secret-free end-to-end smoke as `npm run smoke`, and
  the CI step that runs it (CAP-22, bloom#25).
- `2026-11-28`: Land `CAP-22.3`: sessions gated on completed setup, the coding loop's
  approval gate calling seed's `decide` over the five action classes, cards that quote
  their setting and offer the per-class override, the headless flag that only narrows, and
  the web workspace reading the same readiness (CAP-22, bloom#24).
- `2026-11-29`: Record `headless-allow-read` without making a permission request
  (CAP-22, follow-up to bloom#24).
- `2026-11-28`: Land `CAP-22.2`: the OS credential store for own-key routes, the call-time
  read in the provider adapter, presence checks for readiness and the doctor, and the
  local-model endpoint prompt into the private config (CAP-22, bloom#23).
- `2026-11-28`: Land `CAP-22.1`: the scripted first-run setup, the answers and template
  modes, the three stored records, and typed readiness, on the moved seed pin (CAP-22,
  bloom#22).
- `2026-11-28`: Initial capability specification registered (CAP-22, bloom#22).

- `2026-11-29`: Use the brand v1 mark and wordmark in a chat-first workspace, group assistants, files and settings in the rail, and move named approval cards beside the composer (CAP-22.10).
