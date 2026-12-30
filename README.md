# agentry-mcp

An MCP server that drives the `agentry` CLI already installed on your
machine, so a coding agent (Claude Code, Codex or any MCP host) can search a
registry, read a QuickAgent's capability contract, verify a release, check the
machine, install and remove QuickAgents, run them and hold an interactive
session with one. Tool results are the CLI's own JSON. Anything that writes or
runs asks for the same consent the CLI asks for on a terminal.

It is a local stdio server written in TypeScript on the official
[`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk).
It bundles no CLI: the login, consent memory and runner policy are the
CLI's.

## Prerequisites

- Node 24 or newer.
- The `agentry` CLI on the machine, found through `AGENTRY_BIN` or `PATH`
  (see the [CLI documentation](https://docs.secureagentry.net/runner/)). The
  server runs `agentry --version` at start and refuses to start below
  `MIN_CLI_VERSION` (`src/cli.ts`) or without `install --plan` and
  `run --plan`.
- Signing in (`agentry login`) is done once in a terminal; the server uses
  that login and never sees the token.

## Build, test and lint

```sh
npm ci
npm run build      # tsc into dist/
npm test           # builds, then runs the tests against a fake agentry CLI
npm run check      # typecheck, prettier, prose gate, tests
npm run format     # prettier --write
npm run workflows-check  # no fork-reachable workflow job on a self-hosted runner (python3 with PyYAML)
```

`scripts/package.sh <version> <out-dir>` builds the downloadable tarball and
`node scripts/package-smoke.mjs <tarball>` unpacks it and starts the server.
CI runs both on every pull request.

## Register it with a coding agent

The server is `dist/index.js`, from a source build or from an unpacked
`agentry-mcp-<version>.tar.gz`.

**Claude Code**

```sh
claude mcp add agentry -- node /path/to/agentry-mcp/dist/index.js
```

**Codex**

```sh
codex mcp add agentry -- node /path/to/agentry-mcp/dist/index.js
```

Either host can pass `AGENTRY_BIN` when the CLI is not on its `PATH`:

```sh
claude mcp add agentry -e AGENTRY_BIN=/path/to/agentry -- node /path/to/agentry-mcp/dist/index.js
codex mcp add agentry --env AGENTRY_BIN=/path/to/agentry -- node /path/to/agentry-mcp/dist/index.js
```

[SKILL.md](SKILL.md) is a skill for the host (copy it to
`~/.claude/skills/agentry/SKILL.md` or `~/.codex/skills/agentry/SKILL.md`)
that covers installation, registration, consent, runs, sessions, Knowledge,
Writing Voice and authoring.

## Tools

Read tools run one CLI command with an argv built from typed arguments, never
a shell string. The result is the CLI's JSON in an envelope with `exitClass`
and the CLI's last stderr lines as `log`.

| Tool                         | Runs                                                                                                      | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentry_search`             | `agentry search --json`; with `org`, `agentry search --org --json` (CLI v0.7.49 or later)                 | results, facets, total; with `org`, the QuickAgents the person's organization requires or offers (ref, version, mode, organization, registry), read from its managed settings on this computer                                                                                                                                                                                                                                                                                               |
| `agentry_info`               | `agentry info --json`                                                                                     | the agent, its latest published version, the capability contract, whether it carries an attestation (signed or unsigned), and how to run it: its questions and how to answer each, the files it takes, its keys and its guide (CLI 0.6.1011 or later)                                                                                                                                                                                                                                        |
| `agentry_verify`             | `agentry verify --json`                                                                                   | the digest match and the attestation's verdict                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `agentry_whoami`             | `agentry whoami --json`                                                                                   | signed-in account and tier                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `agentry_builtins`           | `agentry builtins --json`                                                                                 | embedded package refs and archive digests                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `agentry_knowledge_list`     | `agentry knowledge list --json`                                                                           | local packs or an organization's shared packs                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `agentry_voice_status`       | `agentry voice status --json`                                                                             | local and account Voice metadata and review                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `agentry_voice_show`         | `agentry voice show --json`                                                                               | the Writing Voice kept on this computer, its VOICE.md                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `agentry_doctor`             | `agentry doctor --json`                                                                                   | machine readiness: policy, provider key **name**, docker, images, exec catalog                                                                                                                                                                                                                                                                                                                                                                                                               |
| `agentry_schedule_list`      | `agentry schedule list --json`                                                                            | the schedules on this computer: repeat, next run, output folder, paused, `held` (why one does not run now) and `run.unsafeMode`; with `on`, a runhost's (`agentry runhost schedules <on> --json`, CLI v0.7.11 or later): next run, what each keeps in its store, its runs' jobs                                                                                                                                                                                                              |
| `agentry_schedule_show`      | `agentry schedule show <id> --json`                                                                       | one schedule: its QuickAgent, repeat, next occurrences, paused, its runs, `held` and `run.unsafeMode`                                                                                                                                                                                                                                                                                                                                                                                        |
| `agentry_schedule_pause`     | `agentry schedule pause <id>` or `agentry schedule resume <id>`, then `agentry schedule show <id> --json` | the schedule as `agentry_schedule_show` gives it, paused or resumed                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `agentry_managed_show`       | `agentry managed show --json`                                                                             | the managed settings the person's organization sets, as this computer holds them (CLI v0.7.35 or later): per organization its version, and per setting its value, whether it is `locked` or a default, and whether this computer's Agentry applied it. Exit 11 (no run may start) comes back as exit class `policy` with the CLI's reason in `log`                                                                                                                                           |
| `agentry_managed_refresh`    | `agentry managed refresh`, then `agentry managed show --json`                                             | the same, after the CLI read them from the registry again; a refresh the CLI refuses (not signed in) returns its words and shows nothing                                                                                                                                                                                                                                                                                                                                                     |
| `agentry_connections_list`   | `agentry connections list --json`                                                                         | the OAuth connections kept for QuickAgent versions' MCP servers, never a token                                                                                                                                                                                                                                                                                                                                                                                                               |
| `agentry_model_signins_list` | `agentry model-signins list --json`                                                                       | deprecated, use `agentry_providers_list`: the model sign-ins local runs can spend, never a token                                                                                                                                                                                                                                                                                                                                                                                             |
| `agentry_providers_list`     | `agentry providers list --json`                                                                           | the providers the saved models are paid with, each with its credential's kind and state and the saved models on it; for one a sign-in or connected account pays, that account, when it was made and last used; and `signIns`, every kept sign-in and connected account with the provider it pays for and whether a provider here uses it (CLI v0.7.41 or later), never a key or a token                                                                                                      |
| `agentry_models_list`        | `agentry models list --json`, or with `on` `agentry runhost model <on> --json`                            | the saved models on this computer (each a provider and a model id under the person's name for it, with `compactAt`, the size in tokens at which the Agentry harness summarises a conversation, when the person set one) and which is the default, never a key, with what a model server of the person's own was found to do (`endpoint`) and the setting to look at when it gets something wrong (`endpointWarnings`); with `on`, the saved models that runhost holds (CLI v0.7.39 or later) |
| `agentry_report_design_list` | `agentry report-design list --json`                                                                       | the account's report design library: each design's name, the built-in it started from, which is the default and which images it carries (CLI v0.7.22 or later)                                                                                                                                                                                                                                                                                                                               |
| `agentry_report_design_show` | `agentry report-design show --json`                                                                       | the report design a run's PDFs would take, and what chose it                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `agentry_destinations_list`  | `agentry destinations list --json`                                                                        | the saved destinations (name, kind, host, on my network) and the QuickAgents each is a default for, never a secret                                                                                                                                                                                                                                                                                                                                                                           |
| `agentry_runhost_list`       | `agentry runhost list --json`                                                                             | this computer's remote runhosts: name, address, host key fingerprint, owner, server CLI version, system, and the saved models it holds as this computer last read them                                                                                                                                                                                                                                                                                                                       |

`agentry_run` and `agentry_session_start` take `model`, a saved model's name
or id from `agentry_models_list`, to run on that saved model instead of the
default (`agentry run --model`, CLI v0.7.39 or later). Its provider's
credential pays, and the harness follows that credential unless `adapter`
names one. The preview's summary names the saved model, and a run on another
model is another plan and needs its own confirm. A name the computer does not
have is refused by the CLI, never replaced by the default. With `on`, `model`
is still one of this computer's saved models (CLI v0.7.39 or later), and its
credential alone travels with the run to the runhost, nothing of any other
saved model; the preview says so. Saving, editing,
removing or checking a saved model, changing the default and adding a
provider stay in a terminal or the desktop, and so does making a schedule
(`agentry schedule add --model`); `agentry_schedule_show` names the saved
model each schedule runs on. A model's sampling and its cap on one answer, for
a model on a server of your own (`model.sampling` and `model.maxOutputTokens`,
CLI v0.7.53 or later), are set in the runner policy, not through a tool
([the model's settings](https://docs.secureagentry.net/runner/#the-models-settings-on-a-server-of-your-own)).
So is how hard a hosted model reasons on the runner's own harness
(`model.effort`, or a saved model's `effort`: `low` to `max`, `high` when left
out; CLI v0.7.66 or later;
[reasoning effort](https://docs.secureagentry.net/runner/#reasoning-effort)).

A runhost holds some of this computer's saved models (up to 10), and its
persistent agents and schedules each run on one of them or on its default.
`agentry_runhost_list` returns each runhost's `models` as this computer last
read them (absent until first read), and `agentry_models_list` with `on`
(`agentry runhost model <on> --json`, CLI v0.7.39 or later) asks the runhost
now: each saved model's `id`, `name`, `provider`, `model`, `contextWindow`,
`default`, its `kind` (`key`, `no-key`, `sign-in` or `credits`), a `refusal`
when a turn on it would be refused there now, and the agents and schedules
that name it (`users`), then the runhost's `default` and `max`. Making a saved
model available on a runhost, taking one away and choosing its default stay in
a terminal (`agentry runhost model <runhost> --add|--remove|--default`): adding
one reads a key from the person's keychain or signs the runhost in from their
browser, and removing one revokes a credential, which no host's model may do.

`agentry_run` takes `on`, a remote runhost's name from `agentry_runhost_list`,
to run there instead of on this computer (`agentry run --on`, CLI v0.6.1017 or
later). The release is verified on this computer and sent over SSH with the
model key; the runhost verifies it again, runs it under gVisor and seals the
output to this computer, which opens it into the output folder. The preview's
readiness is `agentry runhost doctor` for that runhost. With CLI v0.6.1019 or
later a run on a runhost takes what a run on this computer takes: `files`,
`knowledge`, the voice arguments, `intake` and `intakeTokens`, `reportTheme` or `reportDesign`,
`deliverTo` and `destinations`. The secrets and intake answers are gathered on
this computer and sent with the files for that run alone; the runhost delivers
to the destinations and deletes everything it was sent when the run ends. A
target host is reached from the runhost with this computer's sign-in, and
only when this computer already knows the host's key. With CLI v0.7.3 or
later a run whose model is Agentry credits pays with the runhost's own
credits token, a token that can only pay for model use, which the person
gives the runhost in a terminal with `agentry runhost model <name> --provider
agentry`, approving it in their browser; `agentry runhost store <name>
--remove credits` and `agentry runhost remove` revoke it. Both stay terminal
commands. With CLI v0.7.6 or later a run whose model is a Claude, ChatGPT or
Copilot plan uses the runhost's own sign-in, which the person makes in a
terminal with `agentry runhost model <name> --sign-in claude|chatgpt|copilot`
from their browser, and `adapter` may be given with `on`: `claude` and `codex`
run there as their images, `claude-image` and `codex-image`, since a runhost
runs no harness as a host process. A destination on the person's own network
is not taken on a runhost yet.

`agentry_session_start` takes `on` as well, with a CLI whose `run` has
`--detach`: the session runs on the runhost and the session tools drive it as
they drive one here. A dropped connection leaves it there to its idle timeout.
Following a run whose connection dropped (`agentry runhost attach`), and
listing, collecting and cancelling a runhost's jobs (`agentry runhost jobs`,
`collect`, `cancel`), are terminal commands.

The persistent agent tools take `on` too (CLI v0.7.14 or later):
`agentry_agent_list`, `agentry_agent_show`, `agentry_agent_start`,
`agentry_agent_stop`, `agentry_agent_send`, `agentry_agent_steer` and
`agentry_agent_tasks` drive the agent on that runhost (`agentry agent … --on <name>`), where it runs under the
runhost's service on the runhost's own model. `agentry_agent_grant` names the
runhost `runhost`, because its `on` is the switch, and so does
`agentry_agent_sites`. The preview of a start that needs agreement, a switch, a
host list or a model says which computer it is for in `computer`, and its
`digest` confirms the change on that computer only. Giving the runhost its
agents' model (`agentry runhost model <name> --provider …`, an API key) and
storing an agent's secret or git host account there (`agentry agent secret set
--on`, `agentry agent configure --account --on`) stay in a terminal, because
they take a key or a secret.

Setting a runhost up (`agentry runhost add`), removing it (`agentry runhost
remove`), pairing another computer with it or taking this one off (`agentry
runhost pair`, `agentry runhost unpair`), changing its settings and choosing its
model stay in a terminal. Each takes an administrator's sign-in to the person's
server, a sign-in in the browser, or a change only the person decides on, and a
host agent never holds those. So does making a schedule there (`agentry schedule
add --on`), whose consent names what the runhost's store will keep, and moving
one to another saved model the runhost holds (`agentry schedule edit <id> --on
<runhost> --model <name|default>`, CLI v0.7.44 or later); listing a runhost's
schedules, with the saved model each runs on, is `agentry_schedule_list` with
`on`. So does `agentry runhost update`, which installs
this computer's CLI on the person's server; the CLI also does it by itself on
the first runhost command after it updates. A run on a runhost whose CLI is not
this computer's version is refused, naming both versions: the person runs
`agentry runhost update <name>` in a terminal, or updates this computer's CLI
when the runhost's is newer.

Writing and running tools take two calls. The first, without `confirm`, runs
the CLI's plan mode, writes nothing and returns what consent would cover plus
a `question`, the words the person is asked with, and a `digest`: an
HMAC-SHA-256, under a key only the server process holds, over exactly those
facts and that question. The second carries that digest. The server plans again,
refuses if anything changed, and only then runs the command. `--yes`,
`--allow-unsigned` and `--allow-unscanned` reach the CLI from no other path
(CI checks this). An unsigned release needs `acceptUnsigned: true` on the
confirm, an unscanned one `acceptUnscanned: true`; other refusals stop the
confirm. When the host supports MCP elicitation, the server also asks the
person the preview's `question` before the write; a host that asks in its own
way can show the same words.

| Tool                     | Runs                                                                 | Returns                                                           |
| ------------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `agentry_install`        | `agentry install --plan --json`, then `agentry install --json --yes` | the preview with a `digest`, then the install result              |
| `agentry_uninstall`      | `agentry uninstall --plan --json`, then `agentry uninstall --json`   | the preview with a `digest`, then what was removed                |
| `agentry_list_installed` | `agentry list --json`                                                | every install record, with `present` (its directory still exists) |

| Tool                 | Runs                                                                                                                                 | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentry_setup`      | `agentry setup --json` (with or without the image pulls)                                                                             | the policy as configured — provider, model, the key's variable **name** — and whether the images are ready                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `agentry_run`        | `agentry run --plan --json` and `agentry doctor <ref> --json`, then `agentry run --mode autonomous --output-format json` consented   | the summary in words, the readiness block and the run plan with a `digest`, then the CLI's result envelope with `receiptsDir`, `resultFile`, `outDir` beside it, and the run's deliverables; a failure class is a tool error                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `agentry_deliver`    | `agentry deliver RUN-FOLDER --json` consented                                                                                        | a preview of the run's deliverables, the folder and the destinations with a `digest`, then the CLI's deliveries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `agentry_run_status` | no command: reads the run's record, its narration and the envelope the CLI wrote (its stdout, or `result.json` in the output folder) | the run's state (running, ended, cancelled, lost), its progress, and once ended the run tool's own result; without an id, every run on record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `agentry_run_show`   | `agentry runs show RUN --json`                                                                                                       | what a finished run did, read from its receipts: the run's status, exit class and timing, every model request (tokens, context, tool calls), per-tool totals, repeated calls, how the conversation grew, and `unavailable`, what could not be read (CLI v0.7.65 or later). A run of the Agentry harness is shown in full, another harness's as far as its events go. Give `id` (a run this server started) or `run` (a run folder, or a run's id or folder name under `dir`). Read-only; writing a run's transcript stays in the terminal: `agentry runs show RUN --transcript`                                                                                |
| `agentry_run_export` | `agentry runs export RUN --json`                                                                                                     | a finished run written to a file as an ATIF v1.8 trajectory (the Agent Trajectory Interchange Format) for a trace viewer or an evaluation tool: the task, each model reply with its reasoning, tool calls and results, and each request's tokens and cost, from the receipts as they were masked (CLI v0.7.66 or later). Two calls, as a write: the preview names the run, the file (`out`, or `receipts/trajectory.atif.json` in the run's folder) and whether one is there already; the confirm writes it and returns `path` and `notInRecord`, what the run's record did not hold. Takes `id` or `run` as `agentry_run_show` does. Nothing is sent anywhere |
| `agentry_run_cancel` | no command: sends the run's record's process SIGINT, SIGKILL after a minute                                                          | the run as `agentry_run_status` reports it once it has ended, or still running if the teardown is not done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `agentry_validate`   | `agentry validate DIR --json`                                                                                                        | the rules, scan findings and scaffold lines as data, with the stages it ran and those only the registry runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Managed settings are what an organization's admins set for their members:
for example, that members may not turn on Unsafe Mode. `agentry_managed_show`
reads them as this computer holds them, and names who set each value, whether
it is locked (the person cannot change it) or a default (it applies until they
choose otherwise), and whether this computer's Agentry applies it. With CLI v0.7.55 or later it
also lists this computer's machine settings, which its administrator deploys:
`machine` says where they were read, the registry they pin and the
organization they require, and their settings come as the document of "this
computer's administrator". When a
locked value stops runs from starting, the CLI exits 11 and its reason comes
back in `log`. The tools that write the person's settings through the CLI
(`agentry_setup`, `agentry_agent_model`) pass the CLI's refusal of a locked
value through unchanged, in no words of this server's own. An organization
can also configure the person's Assistant and Coding agent (CLI v0.7.51 or
later). `agentry_agent_show` lists those fields under `managed`, and the
roster entries it puts on an agent carry `grantedBy: "organization"`, the
`organization` and, when locked, `locked`. `agentry_agent_grant` refuses to
switch a locked entry off before it previews anything. A schedule's `held`
says why it does not run now: its consents were given in Unsafe Mode and the
managed settings forbid it; it runs again once they stop forbidding it.
Changing managed settings is an admin's act in the organization's console and
has no tool here.

`agentry_setup`'s `provider` is one of `anthropic`, `openai`, `google`,
`vultr` (Vultr Serverless Inference, key variable `VULTR_INFERENCE_API_KEY`;
CLI v0.6.1000 or later), `openrouter`, `poe`, `huggingface` or `custom` (with
`baseUrl`), each paid by a key whose variable **name** the call gives, or
`agentry` (CLI v0.6.1005 or later), paid with the Agentry credits of the
account the CLI is signed in to, which takes no key variable, base URL or model. Signing
in with a provider's own account (_Connect your account_) stays in a terminal
(`agentry setup`) or the desktop.

Which container harness runs use, Docker Agent (the default) or the Agentry
harness, is the person's choice for every later run, made in a terminal with
`agentry harness use` (CLI v0.7.57 or later). No tool changes it.
A saved model's `compactAt`, in `agentry_models_list`, is the size in tokens at
which the Agentry harness summarises a long conversation when that comes before
its share of the model's window; setting it is `agentry models edit <name>
--compact-at <tokens>` in a terminal (0 clears it; CLI v0.7.68 or later). See
https://docs.secureagentry.net/runner/ for the summary point.
The Agentry harness can also have an overseer: a second model, one of the saved
models, that reads the whole run, writes the summaries that replace a long
conversation, words the message for a run going round in circles, reads a
turn's end against the task and checks the run every few calls. Choosing it is
the person's, once, in a terminal (`agentry harness overseer <saved-model>|off`)
or the desktop, and no tool sets it. `overseer` on `agentry_run` and
`agentry_session_start` (`--overseer`) uses one for that run, or `off`, and the
preview says a second model will read the run: pass it only when the person
asked. The run's whole conversation goes to that model's provider, and its
requests count in the run's cost and `maxCost`.
`agentry_setup`'s result names the harness runs use in `harness`, and
`agentry_doctor` has a `harness` check that names it and fails when that
harness does not reach the model. `adapter` on a run or a session still names
the harness of that one.

When the person's organization sets the model in its managed settings (CLI
v0.7.46 or later), a call that gives no `provider` takes the organization's
choice: `agentry`, paid with the organization's credits or with its own model
key, which stays with the registry, or the provider and model it names. The
CLI says which in `log`. If the organization locks the model step, another
provider or model is refused with the CLI's sentence and exit class `policy`.

A run's preview is the CLI's compiled run plan with the attestation verdict
and every refusal a run would meet, under `plan`, with two things read before
the person is asked: `summary`, the contract in words (what runs and for how
long, the model and how it is paid, what the run may reach on the network,
what it reads and writes, where its result goes, every refusal, and whether
it can start), and `readiness`, the report of `agentry doctor <ref> --json`
(`doctor --local DIR` for a workspace): whether the model key's variable is
set, the container engine answers, the images are present, the registry
sign-in holds and each declared secret resolves, each check as the CLI wrote
it with its remedy, and `ready` when none failed and the model and the engine
were among the checks. Both are in the digest, so
a key set or an engine stopped between the two calls refuses the confirm. A
run whose exit class is not `ok` comes back as a tool error (`isError`)
whose content is still the envelope, with the CLI's `exitClassName`,
`exitClassMeaning` and `retryLikelyHelps` beside `exitClass` when the CLI
printed them. A run stops at `timeoutSeconds`, or at the
runner policy's own budget when the call names none: the CLI ends it, the
server sends SIGINT 30 s later if the process is still there, and kills it
60 s after that. A run asked for its answer at that limit may still carry a
`result` and deliverables, and its envelope's `windDown` says when it was
told. Progress streams as MCP progress notifications when the
host asks for them.

A run blocks its tool call until it ends, which can be many minutes. When
the host cancels the call, the server sends the CLI SIGINT, as Ctrl-C would,
so its teardown runs and its receipts and envelope are written; MCP delivers
no result for a cancelled call, so the envelope is kept under a run id and
`agentry_run_status` (without an id) lists it. When the host goes away, by a
signal or by closing the server's standard input, the server ends every run a
call waits on and an open chat the same way, lets a short command it is running
finish, and leaves once all that is done; a run finishes its teardown even when
the server is killed meanwhile. A confirm with `detach: true` returns the run's
id at once; the run writes to `out`, or to `./agentry-out/<ns>-<name>-<id>`
under the working folder, and goes on if the server stops. `agentry_run_status` reports its
progress (the narration's line count and tail) while it runs and, once it
ends, the same result the blocking call returns: the envelope, the
deliverables, a failure class as a tool error. `agentry_run_cancel` sends it
SIGINT and waits up to `waitSeconds` for the envelope; a run an earlier server
started gets it only while its process is still the one its record names. The
digest is the same for a waited and a detached start: `detach` is not among the consent facts.
`agentry_draft`, `agentry_review`, `agentry_knowledge_build` and
`agentry_voice_build` and `agentry_report_design_build` take `detach` too. Every run leaves a record under
`AGENTRY_MCP_STATE` (default `~/.agentry/mcp`), so a server started later
reports a run it did not start by its process and its files: still running,
ended with the envelope read from the run's stdout file or the output
folder's `result.json` (never one that was there before the run), or lost when its process is gone and it wrote no
result. Records of ended runs are removed after 14 days.

A run's deliverables, the files it was for, come back after the envelope.
Text ones (Markdown, plain text, CSV, JSON, YAML, XML, HTML) are embedded
resources, up to 256 KiB each and 1 MiB in all. Every other one is a resource
link: to the copy the run delivered with `deliverTo` (or the CLI's
`deliver.folder` setting) when that copy still matches, else to the file in the
run folder. Each file is read through no link and must match the size and
SHA-256 the runner listed before it is inlined or linked; one that does not is
withheld. A link names the file as it was when the server checked it; the
envelope carries each file's SHA-256 for a reader that opens it later. The
envelope's `deliverables` says what came of each file, and why
one was linked rather than inlined, or withheld. `deliverTo` needs a CLI with
`run --deliver-to`.

The run preview's `delivery` says where the run sends its result: the folder,
and the saved destinations, the call's `destinations` or else the default set
the person saved for that QuickAgent (`noDestination` sends to none). The
default set is in the digest, so one changed between the preview and the
confirm refuses the confirm. `reportTheme` picks a built-in theme for the
run's PDFs, and `reportDesign` a design of the person's library by name or
id, or a file holding one (`agentry_report_design_list` lists the library;
CLI v0.7.22 or later). An input source's token and a target host's password, passphrase
or sudo password are passed as the **name** of an environment variable
(`intakeTokens`, `hostPasswords`, `hostPassphrases`, `hostSudoPasswords`) and
a host key as a file path (`hostKeys`); otherwise the CLI uses what the
person saved in the system keychain. The preview's `signIns` and the
question put to the person name each variable and the source or host it
signs in to, since its value goes there. A release that uses applications
on the person's own computer (`capabilities.desktop`; CLI v0.7.33 or later) runs
only with `desktop`: `applications` names each application id the preview
names once the person agreed (any application's id, such as `blender` or
`my-cad`, through its MCP server or its windows; Agentry Desktop resolves it
to an application the person approved), `choose` agrees to an application the
person chooses when the run starts (CLI v0.7.35 or later), `computerUse`
agrees to its computer use, and `allowScreen` passes `--allow-screen` for a
whole-screen one; an id missing or unknown is refused, naming it. The run uses
them through Agentry Desktop, which must be running on the person's computer
(on this computer, or with `on` the one that follows the run), asks before
code runs inside an application, logs each call, and stops on the person's
Stop. Adding and approving applications (Settings → Your computer), the
system's permissions and opening an application stay in Agentry Desktop. A session's preview names its
destinations too: a session delivers at its end. The destination list shows a
destination's host, never its path or secret, so one saved again under the
same name and host reads as the same destination. `agentry_deliver` sends a run already
made to a folder or to saved destinations again, behind the same two calls.

Interactive sessions launch `agentry run --mode interactive
--session-protocol --output-format json`, with JSON-line commands on stdin
and an event pipe on descriptor 3. One session runs at a time. Windows uses
the terminal CLI because the pipe protocol is unavailable there.

`agentry_session_steer` sends a message into the turn the agent is still
working on: a turn whose send went past its limit, the opening task, or a send
another call is waiting on. Where the session's harness takes a message during
a turn, it joins the conversation after the tool calls the agent is running,
and the turn's reply is collected with `agentry_session_send` as before. The
default harness takes a message only between turns, and says so; so does a
CLI older than v0.7.56, by name. The message counts as one of the session's
user messages.

| Tool                    | Runs                                                                                                                                                         | Returns                                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentry_session_start` | `agentry run --plan --json --mode interactive` and `agentry doctor <ref> --json`, then `agentry run --mode interactive` consented, over the session protocol | the summary, the readiness block and the plan with a `digest`, then the session id, the output folder and the receipts directory                  |
| `agentry_session_send`  | a JSON send command to the open chat session                                                                                                                 | the agent's reply as the events receipt recorded it, the tools it called, the usage                                                               |
| `agentry_session_steer` | a JSON steer command to the open chat session, into the turn in flight (CLI v0.7.56 or later)                                                                | whether the session took the message; a tool error when no turn is in flight, the harness takes a message only between turns, or the CLI is older |
| `agentry_session_add`   | a consented JSON add command to the open chat session                                                                                                        | staged file submission; collect its notice or refusal with send                                                                                   |
| `agentry_session_close` | a JSON end command to the open chat session, then the CLI's teardown                                                                                         | why the session ended, the envelope's status and result, the transcript, the receipts directory; a failure class is a tool error                  |

Persistent agents run in the background once started and keep their
conversation from one start to the next: the Assistant, the Coding agent and
the persistent QuickAgents installed from a registry. Main runs only in Agentry
Desktop. Every tool that names an agent takes a built-in's name (`assistant`,
`coder`) or a published agent's `ns/name`. Installing a registry agent
and uninstalling it (CLI v0.7.4 or later) are two calls like an install: the
install preview is `agentry install --plan --json` plus the persona from
`agentry info`, and lists the agent's persistent capabilities (what it may do
beyond a run), the knowledge it ships, its subagents with the reason each
gives and its persona, with a `digest`; the CLI resolves the version each
subagent is pinned to while it installs, and the result names them. A release
that is unsigned, unscanned or not persistent is refused, and before CLI v0.7.8
an update of an agent already installed stays at a terminal, where the CLI
previews it. With CLI v0.7.19 or later a running agent takes an update at its
next turn, its conversation continuing, and an uninstall stops it first; an
older CLI refuses both while it runs. The
uninstall preview says what goes and what stays: the conversation and files stay
unless `removeData` is set, which also needs the agent's reference as
`confirmRef` (the CLI's `--confirm`). A subagent is a roster entry
(`subagent:<ns>/<name>`, with a `:ask` switch that asks the person before each
run), switched with `agentry_agent_grant`. So is each application on the
person's computer an agent may use through Agentry Desktop (`desktop:<id>`,
with `desktop:<id>:exec`, the agreement that its code runs without asking,
and `desktop:computer`, CLI v0.7.34 or later); Agentry Desktop's Settings →
Your computer and the system's permissions stay in the app. A remote server
that signs in by OAuth uses the person's own connection (CLI v0.7.53 or
later): until they make it in a terminal with `agentry agent connect <name>`,
`agentry_agent_show` lists the server `needs-sign-in` and the agent starts
without it. No tool makes or removes that connection. A roster entry's
`state` says what it waits for (CLI v0.6.159 or later): `pending` applies at
the agent's next turn; `installing` is a server still being installed, which
the agent runs without until it turns `pending`; `failed` is a server that
could not be installed or started, with `reason` saying why, and switching
its entry on with `agentry_agent_grant` (or off, then on) installs it again. A question the agent puts to the
person during a send is asked through the host's elicitation and answered with
what the person says; a host that cannot ask leaves it unanswered and the send
reports `awaitingPerson`. A start that would give the agent something
the person has not agreed to on this computer, and every roster switch, are
two calls like an install: the preview lists each consent sentence with a
`digest`, and the confirm re-reads them and refuses any change. A send is one
`agentry agent attach --json` process that leaves the agent running; another
chat's turn in flight makes it busy. Windows uses `agentry agent chat` in a
terminal because the pipe protocol is unavailable there. The roster names the
agent's skills, stored secrets (by name, never a value), git host accounts,
heartbeat, the Assistant's `meetings` switch (CLI v0.6.195 or later: with
the heartbeat on, it lets the Assistant ask Agentry Desktop to record the
meetings on the person's calendar that they asked it to record, each armed
window shown and cancelled in the desktop), calendar feeds (`calendar:<name>`)
and offered servers, and a grant
switches any of them. The
Assistant's mail servers (Google Workspace, `server:gog`; Microsoft 365 and Outlook.com, `server:ms365`; Fastmail, `server:url-api-fastmail-com-mcp`) are on its roster only
while their mail provider is enabled. Adding a skill, storing a secret, giving
an account, choosing the Assistant's mail providers (`agentry agent configure
assistant --mail-provider`), each provider's sign-in (`--google-client`, `--google-sign-in`, `--microsoft-client`, `--microsoft-sign-in`, and Fastmail's token, `--fastmail-token` and `--no-fastmail`), the Assistant's calendar feeds
(`agentry agent configure assistant --calendar-feed <name>` and
`--no-calendar-feed <name>`, which take a calendar's secret iCal address;
needs CLI v0.6.205 or later), exporting the memory,
removing a task and the Assistant's three resets (`agentry agent reset
assistant --history`, `--keep-credentials`, and plain `reset`) stay in a
terminal or the desktop: each takes a file, a value or a sign-in that belongs on
the person's own screen, or removes what the person set up. With CLI v0.7.19 or
later none of them needs the agent stopped: a running agent takes each at its
next turn.

Each agent runs on one of this computer's saved models (CLI v0.7.39 or
later): the one it names, or the default it follows. `agentry_agent_list` and
`agentry_agent_show` return it as `model` (`savedModel`, `model`,
`followsDefault`, or `refusal` when its next turn would be refused for it), and
a running agent's `status.savedModel` names its segment's.
`agentry_agent_model` moves an agent to another saved model, or back to the
default, in two calls; with `on` it moves the agent on that runhost to one of
the saved models the runhost holds, and refuses one it does not hold by name,
with what it does hold, before anything is confirmed, and its digest covers
`on`: the preview names the model it runs on and the one it
would move to, with a `digest`, and the confirm re-reads both and refuses any
change. A running agent takes the move at its next turn without a stop, and is
told. No new agreement is asked: the model's provider was set up by the
person. A turn on a saved model the computer no longer has, or cannot use,
fails and never runs on another. The rest of `agentry agent configure` stays in
a terminal or the desktop.

| Tool                       | Runs                                                                                                                                                                                                                                                                   | Returns                                                                                                                                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentry_agent_list`       | `agentry agent list --json`                                                                                                                                                                                                                                            | each agent, whether it is running, stopped, disabled or desktop only, and its saved model (CLI v0.7.39 or later)                                                                                                                                                                   |
| `agentry_agent_show`       | `agentry agent show <name> --json`                                                                                                                                                                                                                                     | its state, segment, roster (each entry's `state`: `pending`, `installing` or `failed` with its `reason`), share folder, usage and the transcript's end; for a registry agent its reference, version, persona, packs and subagent pins, and its subagent runs (CLI v0.7.8 or later) |
| `agentry_agent_install`    | `agentry agent install <ns/name> --plan --json` (before CLI v0.7.8, `agentry install --plan` and `agentry info`), then `agentry agent install <ns/name@version> --json` consented                                                                                      | the capabilities, persona, knowledge and subagent pins and, for an update, the installed release and its widening, with a `digest`; then the agent's record                                                                                                                        |
| `agentry_agent_uninstall`  | `agentry agent show <name> --json`, then `agentry agent uninstall <name> [--remove-data --confirm <ns/name>] --json`                                                                                                                                                   | what goes and what stays with a `digest`, then whether the data was removed                                                                                                                                                                                                        |
| `agentry_agent_start`      | `agentry agent start <name> --json`, consented with `--yes` when agreement is needed                                                                                                                                                                                   | the running status, or what needs agreement with a `digest`                                                                                                                                                                                                                        |
| `agentry_agent_stop`       | `agentry agent stop <name> --json`                                                                                                                                                                                                                                     | the stop's status and the segment's result file                                                                                                                                                                                                                                    |
| `agentry_agent_send`       | `agentry agent attach <name> --json`, one turn over the session protocol                                                                                                                                                                                               | the agent's reply, the tools it called and the usage, or busy                                                                                                                                                                                                                      |
| `agentry_agent_steer`      | `agentry agent attach <name> --json`, a `steer` into the turn in flight (CLI v0.7.58 or later)                                                                                                                                                                         | `steered`, or the refusal: no turn, the agent's own turn or a harness that takes none, an older CLI                                                                                                                                                                                |
| `agentry_agent_grant`      | `agentry agent show <name> --json`, then `agentry agent grant` consented                                                                                                                                                                                               | the entry and its sentence with a `digest`, then the changed roster; switching a `failed` server on installs it again                                                                                                                                                              |
| `agentry_agent_sites`      | `agentry agent show <name> --json`, then `agentry agent configure <name> --browser-site\|--fetch-site <host>` and `--no-browser-site\|--no-fetch-site <host>`, consented                                                                                               | the entry, its sentence, its host list now and the change, with a `digest`; then the roster (a CLI with `--browser-site` and `--fetch-site`)                                                                                                                                       |
| `agentry_agent_messengers` | `agentry agent messenger list <name> --json` (with `on`, `--on <on>` too)                                                                                                                                                                                              | each messenger's account, switch, pairing and connection, never a credential (a CLI with `agent messenger list`); adding, pairing, testing and removing one stay in a terminal                                                                                                     |
| `agentry_agent_model`      | `agentry agent show <name> --json` and `agentry models list --json` (with `on`: `agentry agent show <name> --on <on> --json` and `agentry runhost model <on> --json`), then `agentry agent configure <name> --model <id\|default> --json` (with `on`, `--on <on>` too) | the model it runs on and the one it would move to, with a `digest`; then the roster (CLI v0.7.39 or later)                                                                                                                                                                         |
| `agentry_agent_tasks`      | `agentry agent tasks <name> [pause\|resume <task>] --json`                                                                                                                                                                                                             | each task's schedule, state, next and last fire, or the changed tasks                                                                                                                                                                                                              |
| `agentry_agent_compact`    | `agentry agent show <name> --json`, then `agentry agent compact <name> --json`                                                                                                                                                                                         | what it does and spends with a `digest`, then how it compacted: in place (`swap: in-place`, with `saveFailed` when the save to memory after it did not finish) or into a fresh conversation (`swapped`)                                                                            |

Authoring tools use operation previews, since the CLI offers no compiled plan
mode for them. The preview names the command, input fingerprints, output, web
choice, budgets, policy digest, embedded-package digests and current
Knowledge and Voice metadata; the confirm re-reads those facts and refuses
changes. These runs use the person's keys and can incur model, AI Review and
search charges.

| Tool                          | Runs                                                      | Returns                                                                                                                                            |
| ----------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentry_draft`               | `agentry draft --output-format json`                      | the operation's summary, readiness and facts with a `digest`, then the draft/package and receipts                                                  |
| `agentry_review`              | `agentry review DIR --json`                               | the same preview, then the Examiner report and expected or undetermined gate outcome                                                               |
| `agentry_knowledge_build`     | `agentry knowledge create/add --output-format json`       | the same preview (the sources it will fetch among the facts), then the Creator build report and receipts, or why an add found nothing new to write |
| `agentry_voice_build`         | `agentry voice create/improve/edit --output-format json`  | the same preview, then the Voice Writer build report, each page's outcome, receipts                                                                |
| `agentry_report_design_build` | `agentry report-design design/cover --output-format json` | the same preview, then the Report Designer's result (`reportDesign`: name, cover, previews, where it was written), receipts                        |

A knowledge build takes git repositories (`repos`, https, with `@ref` for a
branch, tag or commit) and file addresses (`urls`) beside its files, and a
voice takes pages of the person's writing (`urls`). The CLI fetches each one
before the run, through a proxy to its host alone, and the preview lists every
address with the host it reaches. A voice's pages are read by AI Review with
the person's own TypeSafe key before the Voice Writer reads them, so a voice
with `urls` needs that key. A private repository's access token is the one
saved for its host in the system keychain; the server never takes or passes a
token (`--source-token` stays in a terminal). Both need a CLI that has them:
the server checks at start and asks for an update otherwise.

`agentry_report_design_build` runs the Report Designer: `job: design` writes a
whole report design from a `brief`, starting from `from` (one of the account's
designs, a built-in theme or a design file) when given, with a `logo`, up to
four reference `images` it looks at and never keeps, and up to two https
`urls` about the person or brand; `job: cover` writes a custom Typst cover
page for the design named by `design`, with images it may draw. The preview
lists the files it reads, each address with the host it reaches, and that
every page is read by AI Review with the person's own TypeSafe key. The design
is written under the output folder (`design/design.json`) and nothing is added
to the account: `--save`, `agentry report-design import`, `use` and `delete`
stay in a terminal. It needs CLI 0.7.23 or later; the server checks at start
and refuses the tool with a request to update otherwise.

`job: design` also takes one `document`, a PDF or a Word document (`.docx`)
up to 20 MB, that the Designer builds the design around: it looks at the
first twelve pages of a PDF, reads a Word document's theme, header, footer and
pictures (no Word layout is rendered), and can take the logo from it. With
CLI 0.7.29 or later it also reads the pictures a PDF's pages draw, and the
design can keep the cover page's artwork and a custom cover modelled on the
cover page; never a whole page or the document's text. The
preview lists the document among the files read and says it is read in full
and kept only for the run: the CLI checks it like any input and stages images
and text it makes from it, never the document itself. It needs CLI 0.7.26 or
later.

Not exposed: signing in (`agentry login`, `agentry connect`, `agentry
providers add`, and its deprecated alias `agentry model-signins add`),
removing a provider or a kept sign-in (`agentry providers remove`), adding, changing, checking or
removing saved models and choosing the default (`agentry models`), publishing (`agentry publish`), shipping a Knowledge
pack with a QuickAgent (`agentry knowledge ship`, `agentry draft --ship`, and
the per-pack confirmation `agentry publish` asks), forking and yanking,
adding, editing, pausing or removing schedules, saving or removing
destinations and default sets, adding, replacing, picking the default or deleting a report design,
Knowledge import/upload/download/export/delete, Voice
set/attach/delete and account upload/download, enabling, configuring and
resetting a persistent agent (`agentry agent enable`, `configure`, `reset`;
the Assistant's mail providers and its three resets among them), installing a
persistent agent from a folder (`agentry agent install --local`),
`agentry files ensure`, choosing the container harness
(`agentry harness use`),
Unsafe Mode and vulnerable-server lifts, and a build's source tokens. Those
stay in a terminal.

Shipping a Knowledge pack publishes its contents: everyone who can download
the release can read the pack, and it stays in that version. The person
confirms each pack in a terminal, so `agentry_draft` takes no `ship` argument
and no tool passes `--ship`, `--namespace` or `--yes`. A draft reads the packs
named in `knowledge` and ships none of them.

The server has no credential store. Tools take key names and never return
their values.

## Terminal-only commands

Every command of the CLI is either run by a tool above or listed here, with
the reason it stays in a terminal or the desktop. A test holds this list and
the tools against the CLI's command tree (`spec/cli-commands.txt`, read from
the CLI's help with `node scripts/cli-commands.mjs <agentry>`), so a command
the CLI gains is given a tool or a row here before the server ships.

`agentry acp <ref>` is not a tool by design. It serves one QuickAgent over the
Agent Client Protocol on stdin and stdout to an editor or an orchestrating
agent that launches it, so it is a server a client starts, not a command that
returns. An agent that already has this server uses `agentry_run` or the
`agentry_session_*` tools instead, and a person points an ACP client at
`agentry acp <ref>` themselves. An ACP client is asked before any run starts:
the run's plan and consent reach it as a permission request, and a client that
cannot show it, declines it or does not answer starts no run.

| Command                             | Why it stays in a terminal                                                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agentry acp`                       | is the Agent Client Protocol server itself, which a host starts directly instead of this one                                                                                                                                                                             |
| `agentry agent chat`                | an interactive terminal interface, not a command a program reads                                                                                                                                                                                                         |
| `agentry agent connect`             | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry agent disable`             | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent enable`              | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent memory export`       | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry agent messenger add`       | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent messenger manifest`  | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent messenger pair`      | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent messenger remove`    | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent messenger test`      | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent reset`               | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent secret list`         | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent secret remove`       | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent secret set`          | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent skill add`           | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent skill list`          | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry agent skill remove`        | configures a persistent agent's accounts, messengers, skills or secrets, each of which takes a sign-in, a key or a file the person holds; a messenger's credential is typed where the person sees the prompt, and its pairing code is sent from the person's own account |
| `agentry browser ensure`            | fetches or builds a runner image; agentry_run and agentry_setup do it when a run needs it                                                                                                                                                                                |
| `agentry builtins publish`          | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry connect`                   | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry connections client list`   | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry connections client remove` | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry connections client set`    | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry connections remove`        | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry destinations add`          | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry destinations default`      | changes what every later run takes or where its results go, which the person decides once in a terminal or the desktop                                                                                                                                                   |
| `agentry destinations remove`       | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry files ensure`              | fetches or builds a runner image; agentry_run and agentry_setup do it when a run needs it                                                                                                                                                                                |
| `agentry fork`                      | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry harness overseer`          | chooses the second model every later run of the Agentry harness reads it with, which the person decides once in a terminal or the desktop                                                                                                                                |
| `agentry harness use`               | changes what every later run takes or where its results go, which the person decides once in a terminal or the desktop                                                                                                                                                   |
| `agentry init`                      | writes a new workspace in a folder of the person's; agentry_draft drafts one from a description                                                                                                                                                                          |
| `agentry knowledge delete`          | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry knowledge download`        | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry knowledge export`          | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry knowledge import`          | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry knowledge ship`            | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry knowledge upload`          | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry login`                     | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry logout`                    | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry model-signins add`         | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry model-signins remove`      | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry models add`                | changes the saved models every later run, schedule and agent may take, or checks one by asking its provider (a Claude subscription's check spends one message), which the person decides in a terminal or the desktop                                                    |
| `agentry models check`              | changes the saved models every later run, schedule and agent may take, or checks one by asking its provider (a Claude subscription's check spends one message), which the person decides in a terminal or the desktop                                                    |
| `agentry models default`            | changes the saved models every later run, schedule and agent may take, or checks one by asking its provider (a Claude subscription's check spends one message), which the person decides in a terminal or the desktop                                                    |
| `agentry models edit`               | changes the saved models every later run, schedule and agent may take, or checks one by asking its provider (a Claude subscription's check spends one message), which the person decides in a terminal or the desktop                                                    |
| `agentry models remove`             | changes the saved models every later run, schedule and agent may take, or checks one by asking its provider (a Claude subscription's check spends one message), which the person decides in a terminal or the desktop                                                    |
| `agentry open`                      | acts on this computer's folders and desktop (lists the runs made from here, or opens a folder in the file manager)                                                                                                                                                       |
| `agentry profiles list`             | changes the stored MCP profiles, which hold the keys a QuickAgent's servers use                                                                                                                                                                                          |
| `agentry profiles remove`           | changes the stored MCP profiles, which hold the keys a QuickAgent's servers use                                                                                                                                                                                          |
| `agentry providers add`             | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry providers remove`          | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry publish`                   | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry report-design delete`      | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry report-design export`      | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry report-design import`      | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry report-design use`         | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry runhost add`               | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runhost attach`            | follows or collects a job on a remote runhost; agentry_run with `on` starts and follows its own runs                                                                                                                                                                     |
| `agentry runhost cancel`            | follows or collects a job on a remote runhost; agentry_run with `on` starts and follows its own runs                                                                                                                                                                     |
| `agentry runhost collect`           | follows or collects a job on a remote runhost; agentry_run with `on` starts and follows its own runs                                                                                                                                                                     |
| `agentry runhost jobs`              | follows or collects a job on a remote runhost; agentry_run with `on` starts and follows its own runs                                                                                                                                                                     |
| `agentry runhost pair`              | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runhost remove`            | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runhost set`               | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runhost status`            | follows or collects a job on a remote runhost; agentry_run with `on` starts and follows its own runs                                                                                                                                                                     |
| `agentry runhost store`             | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry runhost unpair`            | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runhost update`            | sets up, pairs, updates or removes a remote runhost, which takes the person's own server and sign-in                                                                                                                                                                     |
| `agentry runs`                      | acts on this computer's folders and desktop (lists the runs made from here, or opens a folder in the file manager)                                                                                                                                                       |
| `agentry schedule add`              | makes, changes or removes a schedule, which runs a QuickAgent later with nobody asked; the person does it in a terminal or the desktop                                                                                                                                   |
| `agentry schedule check-signed-out` | checks this computer's keychain and login session for running schedules signed out, which the person sets up in a terminal                                                                                                                                               |
| `agentry schedule edit`             | makes, changes or removes a schedule, which runs a QuickAgent later with nobody asked; the person does it in a terminal or the desktop                                                                                                                                   |
| `agentry schedule remove`           | makes, changes or removes a schedule, which runs a QuickAgent later with nobody asked; the person does it in a terminal or the desktop                                                                                                                                   |
| `agentry schedule reseal`           | signs in or out, or takes a credential: the person types it where they can see the prompt, never through a host's model                                                                                                                                                  |
| `agentry schedule run`              | runs a schedule's QuickAgent now on the consent given when the schedule was made; agentry_run asks for a run's consent itself                                                                                                                                            |
| `agentry schedule sync`             | makes, changes or removes a schedule, which runs a QuickAgent later with nobody asked; the person does it in a terminal or the desktop                                                                                                                                   |
| `agentry voice attach`              | changes what every later run takes or where its results go, which the person decides once in a terminal or the desktop                                                                                                                                                   |
| `agentry voice delete`              | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry voice download`            | deletes, downloads, exports or imports a kept pack, voice, design or memory on this computer; the person does it in a terminal or the desktop                                                                                                                            |
| `agentry voice set`                 | changes what every later run takes or where its results go, which the person decides once in a terminal or the desktop                                                                                                                                                   |
| `agentry voice upload`              | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |
| `agentry yank`                      | publishes to the registry or changes what the person's account holds there; a person decides that in a terminal or on the site                                                                                                                                           |

## Layout

| Path                 | Contents                                                                |
| -------------------- | ----------------------------------------------------------------------- |
| `src/`               | the server: CLI seam, consent, runs, sessions, tools                    |
| `test/`              | tests against a fake `agentry` CLI (`fake-agentry.sh`)                  |
| `scripts/`           | packaging, the prose gate and the workflow fork-guard check             |
| `spec/`              | the CLI command tree the parity test reads (`scripts/cli-commands.mjs`) |
| `secureagentry-mcp/` | a separate registry-API server with its own build, see its README       |

## Licence

MIT, see [LICENSE](LICENSE). Security reports: [SECURITY.md](SECURITY.md).

## Documentation

- [Agentry MCP server](https://docs.secureagentry.net/agentry/mcp/)
- [The `agentry` CLI](https://docs.secureagentry.net/runner/)
