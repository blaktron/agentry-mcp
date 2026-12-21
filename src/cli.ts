/**
 * The seam to the person's `agentry` binary: found through AGENTRY_BIN or
 * on PATH, checked once at start, and invoked with an argv assembled from
 * typed arguments — never a shell string. The server never downloads,
 * bundles or updates the CLI: it is the person's, with the person's login,
 * consent memory and runner policy.
 */

import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";

/** The current tool surface requires the CLI's Knowledge, Voice, built-ins and session protocol. */
export const MIN_CLI_VERSION = "0.6.63";

/**
 * What this CLI can do beyond the floor, probed from its help at start so a
 * call that needs a newer CLI says so instead of failing on an unknown flag.
 */
export interface CliFeatures {
  /** `run --deliver-to` and the run envelope's deliverables block. */
  deliverTo: boolean;
  /** `run --destination`, `agentry destinations` and `agentry deliver`. */
  destinations: boolean;
  /** `knowledge create|add --repo` and `--url`: a build from a repository or an address. */
  buildSources: boolean;
  /** `voice create|improve|edit --url`: samples from web addresses. */
  voiceURLs: boolean;
  /** `report-design design|cover`: the Report Designer's jobs. */
  reportDesigner: boolean;
  /** `report-design design --document`: a design built around a document. */
  designDocument: boolean;
  /** `agent attach --json` and JSON from `agent start|stop`: persistent agents for a program. */
  agents: boolean;
  /** `agent tasks <name> [pause|resume|remove <task>] --json`: an agent's tasks. */
  tasks: boolean;
  /** `agent compact <name> --json`: a summary in place, or an upkeep turn and a fresh conversation. */
  compact: boolean;
  /** `agent install <ns/name>` and `agent uninstall <name>`: persistent agents from the registry. */
  publishedAgents: boolean;
  /** `agent install --plan`: the persona, the subagent pins and an update, previewed by the CLI. */
  agentPlans: boolean;
  /** `agent install` of a running agent, taken at its next turn, and `agent uninstall` stopping one. */
  runningUpdates: boolean;
  /** `run --on <runhost>`: a run on one of the person's remote runhosts. */
  runhosts: boolean;
  /** `run --on` carrying the run's secrets, files and intake, not a bare release alone. */
  runhostJobs: boolean;
  /** `run --on` with `--detach`: jobs that outlive the connection, and sessions on a runhost. */
  runhostSessions: boolean;
  /** `run --on` on the runhost's own plan sign-in, with an adapter: claude and codex as their images. */
  runhostSignIns: boolean;
  /** `runhost schedules <name> --json`: the schedules a runhost runs with nobody present. */
  runhostSchedules: boolean;
  /** `agent … --on <runhost>`: the persistent agents on a remote runhost. */
  runhostAgents: boolean;
  /** `run --model` and `models list --json`: a run on any of the computer's saved models. */
  savedModels: boolean;
  /** `run --overseer`: a run with a second model, the Agentry harness's overseer, reading it. */
  overseer: boolean;
  /** `agent configure --model` and the agents' `model` in `agent list|show --json`. */
  agentModels: boolean;
  /** `agent configure --browser-site` and `--fetch-site`: the hosts a persistent agent's browser or fetch may reach. */
  agentSiteLists: boolean;
  /** `agent messenger list --json`: the messengers a persistent agent is reached on. */
  agentMessengers: boolean;
  /** `run --on --model` and `runhost model <runhost> --json`: a run on a saved model, and the saved models a runhost holds. */
  runhostModels: boolean;
  /** `agent configure --on --model`: an agent on a runhost moved to a saved model the runhost holds. */
  agentRunhostModels: boolean;
  /** `managed show --json` and `managed refresh`: the managed settings an organization sets. */
  managedSettings: boolean;
  /** `runs export RUN --json`: a finished run written as a trajectory. */
  runsExport: boolean;
}

/** The features of a CLI that has them all (the tests' fake, a current CLI). */
export const ALL_FEATURES: CliFeatures = {
  deliverTo: true,
  destinations: true,
  buildSources: true,
  voiceURLs: true,
  reportDesigner: true,
  designDocument: true,
  agents: true,
  tasks: true,
  compact: true,
  publishedAgents: true,
  agentPlans: true,
  runningUpdates: true,
  runhosts: true,
  runhostJobs: true,
  runhostSessions: true,
  runhostSignIns: true,
  runhostSchedules: true,
  runhostAgents: true,
  savedModels: true,
  overseer: true,
  agentModels: true,
  agentSiteLists: true,
  agentMessengers: true,
  runhostModels: true,
  agentRunhostModels: true,
  managedSettings: true,
  runsExport: true,
};

/**
 * What each feature the probe looks for gives a tool, in the words the
 * start-up line uses when the CLI lacks it.
 */
export const FEATURE_TOOLS: Record<keyof CliFeatures, string> = {
  deliverTo: "agentry_run's deliverTo and agentry_deliver",
  destinations: "agentry_run's destination, agentry_deliver and agentry_destinations_list",
  buildSources: "agentry_knowledge_build from a repository or an address",
  voiceURLs: "agentry_voice_build from web addresses",
  reportDesigner: "agentry_report_design_build",
  designDocument: "agentry_report_design_build around a document",
  agents: "agentry_agent_send and the agent tools' JSON",
  tasks: "agentry_agent_tasks",
  compact: "agentry_agent_compact",
  publishedAgents: "agentry_agent_install and agentry_agent_uninstall",
  agentPlans: "agentry_agent_install's preview",
  runningUpdates: "agentry_agent_install on a running agent",
  runhosts: "agentry_run's on (a remote runhost)",
  runhostJobs: "agentry_run's on with the run's secrets, files and intake",
  runhostSessions: "agentry_run's detach and sessions on a runhost",
  runhostSignIns: "agentry_run's on with the runhost's own plan sign-in",
  runhostSchedules: "agentry_schedule_list's on",
  runhostAgents: "the agent tools' on",
  savedModels:
    "agentry_run's and agentry_session_start's model, agentry_models_list and agentry_providers_list",
  overseer: "agentry_run's and agentry_session_start's overseer",
  agentModels: "agentry_agent_model",
  agentSiteLists: "agentry_agent_sites",
  agentMessengers: "agentry_agent_messengers",
  runhostModels:
    "agentry_models_list's on, and agentry_run's and agentry_session_start's model with on",
  agentRunhostModels: "agentry_agent_model's on",
  managedSettings: "agentry_managed_show and agentry_managed_refresh",
  runsExport: "agentry_run_export",
};

/**
 * The start-up note for a CLI that lacks some of what the tools use: which
 * tools or arguments will refuse, and how to get them. Empty when it has
 * everything.
 */
export function missingFeaturesNote(version: string, features: CliFeatures): string {
  const missing = (Object.keys(FEATURE_TOOLS) as (keyof CliFeatures)[]).filter((k) => !features[k]);
  if (missing.length === 0) return "";
  return (
    `agentry ${version} is older than these tools need, so they refuse until the CLI is updated: ` +
    missing.map((k) => FEATURE_TOOLS[k]).join("; ") +
    ". Update the CLI (https://secureagentry.net/download) and restart this server; the server never updates it for you."
  );
}

/** What `agentry --version` said, parsed. */
export interface CliVersion {
  /** The raw string after `agentry version `. */
  raw: string;
  /** The x.y.z part when raw is a release version, else undefined. */
  semver?: string;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Set when the process could not be started or was killed by a signal. */
  spawnError?: string;
  /** Set when the timeout's SIGINT ended the run and the CLI exited by itself. */
  timedOut?: boolean;
  /** Set when the caller's signal ended the run (the host cancelled) and the CLI exited by itself. */
  cancelled?: boolean;
}

export interface CliOptions {
  timeoutMs?: number;
  cwd?: string;
  /** Extra environment on top of the server's own; never a credential. */
  env?: Record<string, string>;
  /** Called with each complete stderr line as it arrives (the CLI's narration). */
  onStderrLine?: (line: string) => void;
  /**
   * How a timeout ends the process: SIGINT first (the CLI's teardown runs
   * on every path), SIGKILL after graceMs if it is still there. Default
   * SIGKILL at once, for the short commands.
   */
  graceMs?: number;
  /**
   * Ends the process the same way a timeout does when it aborts: the host
   * cancelled the call, so the CLI gets SIGINT and its teardown runs.
   */
  signal?: AbortSignal;
  /** Called once the process is started, with its id; a run that can be cancelled later needs it. */
  onSpawn?: (pid: number | undefined) => void;
}

/**
 * Ends a CLI process the way Ctrl-C would: SIGINT first, so the CLI's
 * teardown runs on every path, then SIGKILL after graceMs if it is still
 * there. Without a grace, SIGKILL at once (the short commands). Returns a
 * function that drops the pending SIGKILL once the process has closed.
 */
export function interrupt(
  child: { kill(signal: NodeJS.Signals): boolean },
  graceMs: number | undefined,
): () => void {
  if (graceMs && graceMs > 0) {
    child.kill("SIGINT");
    const hard = setTimeout(() => child.kill("SIGKILL"), graceMs);
    return () => clearTimeout(hard);
  }
  child.kill("SIGKILL");
  return () => {};
}

/** Thrown at start when no usable CLI is found. */
export class CliUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUnavailableError";
  }
}

/** Resolves the binary: AGENTRY_BIN when set, else `agentry` on PATH. */
export async function findCli(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const explicit = env.AGENTRY_BIN;
  if (explicit) {
    await mustBeExecutable(explicit, `AGENTRY_BIN=${explicit} is not an executable file`);
    return explicit;
  }
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "agentry");
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not here
    }
  }
  throw new CliUnavailableError(
    "no `agentry` binary on PATH and AGENTRY_BIN is not set. Install the Agentry CLI " +
      "(https://secureagentry.net/download) or point AGENTRY_BIN at it; this server never " +
      "bundles or downloads one.",
  );
}

async function mustBeExecutable(path: string, message: string): Promise<void> {
  try {
    await access(path, constants.X_OK);
  } catch {
    throw new CliUnavailableError(message);
  }
}

/** Runs the CLI with argv, capturing both streams. Never a shell. */
export function runCli(bin: string, argv: string[], opts: CliOptions = {}): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, argv, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    opts.onSpawn?.(child.pid);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    const finish = (r: CliResult) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    // utf8 on the streams, so a multi-byte character split across chunks
    // does not corrupt the JSON.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (stdout += d));
    let pending = "";
    child.stderr.on("data", (d: string) => {
      stderr += d;
      if (!opts.onStderrLine) return;
      pending += d;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) opts.onStderrLine(line);
    });
    child.on("error", (err) => finish({ code: -1, stdout, stderr, spawnError: err.message }));
    child.on("close", (code, signal) => {
      const ended = timedOut || cancelled;
      const why = timedOut ? `timed out after ${opts.timeoutMs}ms` : "was cancelled";
      if (ended && (signal || code === null)) {
        finish({
          code: -1,
          stdout,
          stderr,
          spawnError:
            `${why} and was killed` +
            (opts.graceMs
              ? `; SIGINT went unanswered for ${opts.graceMs}ms, so the CLI's teardown may not have run — check for leftover agentry-* containers`
              : ""),
        });
      } else if (ended) {
        // SIGINT let the CLI finish its teardown and exit on its own: its
        // exit class is the answer, and the timeout or the cancel is noted.
        finish({
          code: code ?? -1,
          stdout,
          stderr,
          ...(timedOut ? { timedOut: true } : {}),
          ...(cancelled ? { cancelled: true } : {}),
        });
      } else if (signal) finish({ code: -1, stdout, stderr, spawnError: `killed by ${signal}` });
      else finish({ code: code ?? -1, stdout, stderr });
    });
    let dropHardKill = () => {};
    const end = () => {
      if (settled) return;
      dropHardKill = interrupt(child, opts.graceMs);
    };
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      const t = setTimeout(() => {
        timedOut = true;
        end();
      }, opts.timeoutMs);
      child.on("close", () => clearTimeout(t));
    }
    const onAbort = () => {
      if (settled || timedOut) return;
      cancelled = true;
      end();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }
    child.on("close", () => {
      dropHardKill();
      opts.signal?.removeEventListener("abort", onAbort);
    });
  });
}

/** Parses `agentry version <raw>`; anything else is not our CLI. */
export function parseVersion(output: string): CliVersion | undefined {
  const m = /^agentry version (\S+)/m.exec(output.trim());
  if (!m || !m[1]) return undefined;
  const raw = m[1].replace(/^v/, "");
  const sv = /^(\d+)\.(\d+)\.(\d+)(?:$|[+-])/.exec(raw);
  // "0.0.0-dev" is a dev build, not a release at 0.0.0.
  if (sv && !raw.endsWith("-dev")) return { raw, semver: `${sv[1]}.${sv[2]}.${sv[3]}` };
  return { raw };
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Runs `agentry --version` once and refuses a missing, foreign or too-old
 * CLI with a message that names the floor. Returns what it found so the
 * server can say it in its start-up line.
 */
export async function checkCli(
  bin: string,
  floor: string = MIN_CLI_VERSION,
): Promise<CliVersion & { floorChecked: boolean; features: CliFeatures }> {
  const r = await runCli(bin, ["--version"], { timeoutMs: 10_000 });
  if (r.spawnError) {
    throw new CliUnavailableError(`${bin} could not be run: ${r.spawnError}`);
  }
  const v = parseVersion(r.stdout);
  if (!v) {
    throw new CliUnavailableError(
      `${bin} did not answer \`--version\` like the Agentry CLI (got ${JSON.stringify(r.stdout.trim().slice(0, 80))}); ` +
        `this server drives the \`agentry\` CLI ${floor} or newer.`,
    );
  }
  if (v.semver !== undefined && compareSemver(v.semver, floor) < 0) {
    throw new CliUnavailableError(
      `${bin} is agentry ${v.raw}; this server needs ${floor} or newer. Update the CLI ` +
        `(https://secureagentry.net/download); the server never updates it for you.`,
    );
  }
  // A build from an untagged tree carries no version to compare, so the
  // output the writing tools need is probed directly as well:
  // `install --plan` and `run --plan` are what the consent previews run.
  for (const command of ["install", "run"]) {
    const help = await runCli(bin, [command, "--help"], { timeoutMs: 10_000 });
    if (help.spawnError || !/--plan\b/.test(help.stdout + help.stderr)) {
      throw new CliUnavailableError(
        `${bin} (agentry ${v.raw}) has no \`${command} --plan\`; this server needs the CLI ` +
          `${floor} or newer. Update the CLI; the server never updates it for you.`,
      );
    }
  }
  const protocol = await runCli(bin, ["run", "--help"], { timeoutMs: 10_000 });
  if (!/--session-protocol\b/.test(protocol.stdout + protocol.stderr))
    throw new CliUnavailableError(
      `${bin} has no run --session-protocol; update the CLI to ${floor} or newer.`,
    );
  for (const command of ["draft", "review", "knowledge", "voice", "builtins"]) {
    const help = await runCli(bin, [command, "--help"], { timeoutMs: 10_000 });
    if (help.spawnError || help.code !== 0)
      throw new CliUnavailableError(
        `${bin} has no ${command} command; update the CLI to ${floor} or newer.`,
      );
  }
  const runHelp = protocol.stdout + protocol.stderr;
  const knowledgeHelp = await runCli(bin, ["knowledge", "create", "--help"], { timeoutMs: 10_000 });
  const voiceHelp = await runCli(bin, ["voice", "create", "--help"], { timeoutMs: 10_000 });
  // An older CLI prints the parent's help for an unknown subcommand, which
  // names no --brief.
  const designerHelp = await runCli(bin, ["report-design", "design", "--help"], {
    timeoutMs: 10_000,
  });
  // A CLI without the subcommand prints the parent's help, so the probe
  // looks for attach's own usage line.
  const attachHelp = await runCli(bin, ["agent", "attach", "--help"], { timeoutMs: 10_000 });
  const tasksHelp = await runCli(bin, ["agent", "tasks", "--help"], { timeoutMs: 10_000 });
  const compactHelp = await runCli(bin, ["agent", "compact", "--help"], { timeoutMs: 10_000 });
  const agentInstallHelp = await runCli(bin, ["agent", "install", "--help"], {
    timeoutMs: 10_000,
  });
  const agentUninstallHelp = await runCli(bin, ["agent", "uninstall", "--help"], {
    timeoutMs: 10_000,
  });
  const schedulesHelp = await runCli(bin, ["runhost", "schedules", "--help"], {
    timeoutMs: 10_000,
  });
  // A CLI without the command prints the help of `agent`, which names no messengers.
  const messengerHelp = await runCli(bin, ["agent", "messenger", "list", "--help"], {
    timeoutMs: 10_000,
  });
  const configureHelp = await runCli(bin, ["agent", "configure", "--help"], { timeoutMs: 10_000 });
  // A CLI without the command prints the root's help, which names no `managed show`.
  const managedHelp = await runCli(bin, ["managed", "show", "--help"], { timeoutMs: 10_000 });
  // A CLI without the subcommand prints the help of `runs`, whose usage line
  // names no RUN.
  const exportHelp = await runCli(bin, ["runs", "export", "--help"], { timeoutMs: 10_000 });
  return {
    ...v,
    floorChecked: v.semver !== undefined,
    features: {
      deliverTo: /--deliver-to\b/.test(runHelp),
      destinations: /--destination\b/.test(runHelp),
      buildSources: /--repo\b/.test(knowledgeHelp.stdout + knowledgeHelp.stderr),
      voiceURLs: /--url\b/.test(voiceHelp.stdout + voiceHelp.stderr),
      reportDesigner:
        !designerHelp.spawnError &&
        designerHelp.code === 0 &&
        /--brief\b/.test(designerHelp.stdout + designerHelp.stderr),
      designDocument:
        !designerHelp.spawnError &&
        designerHelp.code === 0 &&
        /--document\b/.test(designerHelp.stdout + designerHelp.stderr),
      agents: /attach <name> --json/.test(attachHelp.stdout + attachHelp.stderr),
      tasks: /tasks <name> \[pause\|resume/.test(tasksHelp.stdout + tasksHelp.stderr),
      compact: /compact <name>/.test(compactHelp.stdout + compactHelp.stderr),
      publishedAgents:
        /install <ns\/name\[@version\]>/.test(agentInstallHelp.stdout + agentInstallHelp.stderr) &&
        /uninstall <name>/.test(agentUninstallHelp.stdout + agentUninstallHelp.stderr),
      agentPlans:
        /install <ns\/name\[@version\]>/.test(agentInstallHelp.stdout + agentInstallHelp.stderr) &&
        /--plan\b/.test(agentInstallHelp.stdout + agentInstallHelp.stderr),
      runningUpdates: /A running agent takes the update\s+at its next turn/.test(
        agentInstallHelp.stdout + agentInstallHelp.stderr,
      ),
      runhosts: /--on\b/.test(runHelp),
      runhostJobs: /--on\b[^\n]*secrets, files and intake/.test(runHelp),
      runhostSessions: /--detach\b/.test(runHelp),
      runhostSignIns: /--on\b[^\n]*runhost model --sign-in/.test(runHelp),
      runhostSchedules: /schedules <name>/.test(schedulesHelp.stdout + schedulesHelp.stderr),
      runhostAgents: /--on string\s+run the command on the remote runhost/.test(
        attachHelp.stdout + attachHelp.stderr,
      ),
      savedModels: /--model\b/.test(runHelp),
      overseer: /--overseer\b/.test(runHelp),
      agentModels: /--model string\s+the saved model it runs on/.test(
        configureHelp.stdout + configureHelp.stderr,
      ),
      agentSiteLists:
        /--browser-site stringArray/.test(configureHelp.stdout + configureHelp.stderr) &&
        /--fetch-site stringArray/.test(configureHelp.stdout + configureHelp.stderr),
      agentMessengers: /agent messenger list <name>/.test(
        messengerHelp.stdout + messengerHelp.stderr,
      ),
      runhostModels: /--model\b[^\n]*with --on, its credential alone travels with the run/.test(
        runHelp,
      ),
      agentRunhostModels: /--model string[^\n]*with --on, one the runhost holds/.test(
        configureHelp.stdout + configureHelp.stderr,
      ),
      managedSettings: /agentry managed show/.test(managedHelp.stdout + managedHelp.stderr),
      runsExport: /agentry runs export RUN\b/.test(exportHelp.stdout + exportHelp.stderr),
    },
  };
}
