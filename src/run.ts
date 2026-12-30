/**
 * Runs, setup and validate. A run is one CLI process the server waits on: `agentry run --mode autonomous
 * --output-format json`, its stderr forwarded as MCP progress when the host
 * sent a progress token and kept as `log`, its stdout the CLI's result
 * envelope passed through with `receiptsDir`, `resultFile` and `outDir`
 * beside it. The runner's isolation and receipts are untouched: the server
 * invokes `agentry run` exactly as a person would.
 *
 * Consent is the same two calls as install (src/consent.ts). The preview is
 * `run --plan --json`: the compiled plan — exactly what a
 * run would enforce (the contract, the tools, the gateway, the proxy, the
 * budgets) — with the attestation verdict and every refusal a run would
 * meet, printed without asking or recording anything.
 * The digest is over that whole plan, the machine's readiness for it
 * (`agentry doctor`, src/readiness.ts) and the summary in words the person
 * reads. The consented flags are spelled in consent.ts only; this file
 * hands it the argv to append to, and the preview carries neither.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";

import { deliverablesBack } from "./deliverables.js";
import { fingerprint, localPackPaths } from "./snapshot.js";
import { ArgumentError, bool, flag, value } from "./argv.js";
import {
  canonical,
  confirmed,
  consentedArgv,
  isConsent,
  planRefusals,
  previewText,
  runPlan,
  type Consent,
  type PlanRefusal,
} from "./consent.js";
import type { Driver } from "./driver.js";
import { runOutcome, tail, toolJSON, toolText as text } from "./envelope.js";
import {
  isReadiness,
  readiness as readinessOf,
  readinessWords,
  runhostReadiness,
  type Readiness,
} from "./readiness.js";
import { defaultOutDir, type RunRecord } from "./runs.js";

/**
 * The budget the server assumes when neither the call nor the compiled plan
 * names one (the policy's own default); the plan's budget is what a run
 * without timeoutSeconds gets, and the server's backstop sits past it.
 */
export const DEFAULT_RUN_TIMEOUT_SECONDS = 900;
/** After the timeout's SIGINT, how long the CLI's teardown gets before SIGKILL. */
export const TEARDOWN_GRACE_MS = 60_000;
/** setup pulls and builds images; minutes, bounded. */
const SETUP_TIMEOUT_MS = 30 * 60 * 1000;

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/**
 * Forwards stderr lines as progress notifications when the host asked for
 * them. A notification that cannot be delivered (the host went away
 * mid-run) is dropped: the run's own result still comes back.
 */
export function progressSink(extra: Extra): ((line: string) => void) | undefined {
  const token = extra._meta?.progressToken;
  if (token === undefined) return undefined;
  let n = 0;
  return (line) => {
    n += 1;
    extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken: token, progress: n, message: line.slice(0, 500) },
      })
      .catch(() => {});
  };
}

export interface SetupArgs {
  provider?: string;
  model?: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  skipImages?: boolean;
  policy?: string;
}

/**
 * agentry_setup: `setup --json`. The server gives the CLI no terminal, and
 * setup without one fills every gap from its provider table instead of
 * asking, so no consent flag is needed; the key NAME only ever crosses.
 */
export async function setup(d: Driver, a: SetupArgs, extra: Extra): Promise<CallToolResult> {
  if (a.provider === "agentry" && (a.apiKeyEnv || a.baseUrl || a.model)) {
    throw new ArgumentError(
      "provider agentry pays with your Agentry credits through the registry the CLI is signed in to: give no apiKeyEnv, baseUrl or model",
    );
  }
  const argv = ["setup", "--json"];
  flag(argv, "provider", a.provider);
  flag(argv, "model", a.model);
  flag(argv, "api-key-env", a.apiKeyEnv);
  flag(argv, "base-url", a.baseUrl);
  flag(argv, "policy", a.policy);
  bool(argv, "skip-images", a.skipImages);
  return d.run("agentry_setup", argv, {
    onStderrLine: progressSink(extra),
    timeoutMs: SETUP_TIMEOUT_MS,
    graceMs: TEARDOWN_GRACE_MS,
  });
}

/** The run modes the CLI compiles a plan for. */
export type RunMode = "autonomous" | "interactive";

export interface RunArgs {
  ref?: string;
  local?: string;
  input?: string;
  inputFile?: string;
  files?: string[];
  knowledge?: string[];
  voice?: boolean;
  noVoice?: boolean;
  voiceFile?: string;
  maxTurns?: number;
  maxCost?: number;
  intake?: Record<string, string>;
  timeoutSeconds?: number;
  adapter?: string;
  /** The saved model the run is on, by name or id (`--model`); the default when omitted. */
  model?: string;
  /**
   * The saved model that is the Agentry harness's overseer for this run
   * (`--overseer`), or "off"; the computer's own setting when omitted.
   */
  overseer?: string;
  out?: string;
  deliverTo?: string;
  destinations?: string[];
  noDestination?: boolean;
  reportTheme?: string;
  reportDesign?: string;
  intakeTokens?: Record<string, string>;
  hostKeys?: Record<string, string>;
  hostPasswords?: Record<string, string>;
  hostPassphrases?: Record<string, string>;
  hostSudoPasswords?: Record<string, string>;
  policy?: string;
  registry?: string;
  confirm?: string;
  acceptUnsigned?: boolean;
  acceptUnscanned?: boolean;
  detach?: boolean;
  /** A remote runhost of this computer's to run on (`--on`). */
  on?: string;
  /**
   * The person's agreement to what the release uses on their computer:
   * each application it names, by id, an application they choose when the
   * release asks for one, and computer use; and
   * `allowScreen` for a computer use that asks for the whole screen
   * (`--allow-screen`).
   */
  desktop?: DesktopArgs;
}

export interface DesktopArgs {
  applications?: string[];
  choose?: boolean;
  computerUse?: boolean;
  allowScreen?: boolean;
}

/** The compiled plan's fields the summary in words reads; everything else passes through. */
export interface CompiledPlan {
  budgets?: { timeoutSeconds?: number; maxTurns?: number; maxCostUsd?: number };
  capabilities?: {
    egressMode?: string;
    egressHosts?: string[];
    fsReadMode?: string;
    fsReadPaths?: string[];
    fsWriteMode?: string;
    fsWritePaths?: string[];
    execCommands?: string[];
    dataAccess?: string[];
    webTools?: boolean;
    webRender?: boolean;
    targetHosts?: string[];
    /** The skills the release ships, which the run reads with skill_read. */
    shippedSkills?: { name: string; description?: string }[];
    browser?: unknown;
    desktop?: {
      servers?: {
        id: string;
        application?: string;
        tools?: { name: string; class?: string }[];
        narrowed?: boolean;
        chosen?: boolean;
      }[];
      computerUse?: string;
      windows?: string[];
      chooseWindows?: boolean;
    };
  };
  tools?: string[];
  harness?: {
    adapter?: string;
    model?: string;
    /** The saved model the plan was compiled on. */
    savedModel?: { id: string; name: string };
    agent?: { env?: { fromInference?: boolean }[] };
    host?: { env?: { fromInference?: boolean }[] };
    modelSignIn?: { provider?: string };
  };
  [k: string]: unknown;
}

/** The run plan the CLI prints; the fields consent reads. */
export interface RunPlan {
  ref: string;
  version: string;
  digest: string;
  mode: string;
  modes: string[];
  summary?: string;
  /** The compiled plan, canonical: what the run enforces. */
  plan: CompiledPlan;
  /** The receipt's runPlanSha256 for that plan. */
  planSha256: string;
  contract: unknown;
  contractDigest: string;
  attestation: string;
  keyId?: string;
  signed: boolean;
  installed?: { version: string; dir: string };
  diff?: { widened?: string[]; narrowed?: string[] };
  needsConfirmation: boolean;
  reason?: string;
  /** Every refusal a run would meet; read through planRefusals. */
  refusals?: PlanRefusal[];
  /** Deprecated by the CLI: refusals[0].message, read when refusals is absent. */
  refusal?: string;
}

/**
 * The target as argv: a workspace directory, or a registry ref — the
 * call's own for the preview, and for the run the one the preview resolved
 * (ns/name@version), never the floating ref the call carried.
 */
/** What a run on a runhost does not carry yet, by argument; the CLI refuses the same. */
const NOT_ON_A_RUNHOST: [keyof RunArgs, string][] = [
  ["local", "local (a runhost runs a published release)"],
];

/** What only a CLI whose `--on` carries the whole job takes on a runhost. */
const ON_A_RUNHOST_WITH_JOBS: [keyof RunArgs, string][] = [
  ["files", "files"],
  ["knowledge", "knowledge"],
  ["voice", "voice"],
  ["voiceFile", "voiceFile"],
  ["intake", "intake"],
  ["intakeTokens", "intakeTokens"],
  ["deliverTo", "deliverTo"],
  ["destinations", "destinations"],
  ["reportTheme", "reportTheme"],
  ["reportDesign", "reportDesign"],
  ["hostKeys", "target-host sign-ins"],
  ["hostPasswords", "target-host sign-ins"],
  ["hostPassphrases", "target-host sign-ins"],
  ["hostSudoPasswords", "target-host sign-ins"],
];

/** Whether a call gave argument v at all. */
function given(v: unknown): boolean {
  return (
    v !== undefined &&
    v !== false &&
    !(Array.isArray(v) && v.length === 0) &&
    !(typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0)
  );
}

/** A runhost's name, as the CLI names them. */
const RUNHOST_NAME = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** Checks `on` and what it cannot carry, before anything is planned. */
function checkOn(d: Driver, a: RunArgs, mode: RunMode): void {
  if (a.on === undefined) return;
  if (!d.features.runhosts)
    throw new ArgumentError(
      "this agentry CLI has no run --on; update the CLI to v0.6.1017 or later to run on a remote runhost",
    );
  if (!RUNHOST_NAME.test(a.on))
    throw new ArgumentError(
      `on ${JSON.stringify(a.on)} is not a runhost's name (see agentry_runhost_list)`,
    );
  for (const [k, what] of NOT_ON_A_RUNHOST)
    if (given(a[k])) throw new ArgumentError(`a run on a runhost does not take ${what} yet`);
  if (mode === "interactive" && !d.features.runhostSessions)
    throw new ArgumentError(
      "this agentry CLI cannot run a session on a remote runhost (its run has no --detach); update the CLI, or start the session on this computer",
    );
  if (given(a.model) && !d.features.runhostModels)
    throw new ArgumentError(
      "this agentry CLI cannot run on a saved model on a runhost (its run --on takes no --model); update the CLI to v0.7.39 or later, or leave model out",
    );
  if (given(a.adapter) && !d.features.runhostSignIns)
    throw new ArgumentError(
      "this agentry CLI's run --on takes no adapter; update the CLI to v0.7.6 or later, or leave adapter out",
    );
  if (!d.features.runhostJobs)
    for (const [k, what] of ON_A_RUNHOST_WITH_JOBS)
      if (given(a[k]))
        throw new ArgumentError(
          `this agentry CLI's run --on does not carry ${what}; update the CLI to v0.6.1019 or later, or run on this computer`,
        );
}

function target(a: RunArgs, resolvedRef?: string): string[] {
  if ((a.ref === undefined) === (a.local === undefined)) {
    throw new ArgumentError(
      "give exactly one of ref (a registry QuickAgent) or local (a workspace directory)",
    );
  }
  if (a.input !== undefined && a.inputFile !== undefined) {
    throw new ArgumentError("give input (text) or inputFile (a path), not both");
  }
  return a.local !== undefined
    ? ["--local", value("local", a.local)]
    : [value("ref", resolvedRef ?? (a.ref as string))];
}

/**
 * The flags both the preview and the run carry: they shape the plan.
 * --timeout only when the call named one; otherwise the compiled plan's own
 * budget (the policy's) is what the run gets.
 */
function commonFlags(argv: string[], a: RunArgs, mode: RunMode): void {
  argv.push("--mode", mode);
  bool(argv, "allow-screen", a.desktop?.allowScreen);
  flag(argv, "timeout", a.timeoutSeconds);
  flag(argv, "max-turns", a.maxTurns);
  flag(argv, "max-cost", a.maxCost);
  for (const pack of a.knowledge ?? []) flag(argv, "knowledge", pack);
  if ([a.voice, a.noVoice, a.voiceFile !== undefined].filter(Boolean).length > 1)
    throw new ArgumentError("choose only one of voice, noVoice or voiceFile");
  bool(argv, "voice", a.voice);
  bool(argv, "no-voice", a.noVoice);
  flag(argv, "voice-file", a.voiceFile);
  flag(argv, "adapter", a.adapter);
  flag(argv, "model", a.model);
  flag(argv, "overseer", a.overseer);
  flag(argv, "policy", a.policy);
  flag(argv, "registry", a.registry);
  for (const f of a.files ?? []) argv.push("--file", value("files", f));
  for (const [id, v] of Object.entries(a.intake ?? {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(id))
      throw new ArgumentError(`intake id ${JSON.stringify(id)} is not an identifier`);
    argv.push("--intake", `${id}=${value(`intake.${id}`, v)}`);
  }
}

/** A list in words, or what to say when it is empty. */
function listed(items: string[] | undefined, none: string): string {
  return items?.length ? items.join(", ") : none;
}

/**
 * The model and how it is paid for, from the compiled plan's harness: a
 * credits session token means Agentry credits, a model sign-in the person's
 * plan, otherwise the key the policy names. A plan without a harness block
 * says only what it says.
 */
function modelWords(p: RunPlan): string {
  const h = p.plan.harness;
  if (!h?.model) return "Model: as the runner policy sets it.";
  const named = h.savedModel ? `the saved model ${h.savedModel.name} (${h.model})` : h.model;
  const credits = [...(h.agent?.env ?? []), ...(h.host?.env ?? [])].some((e) => e.fromInference);
  const paid = credits
    ? "paid with your Agentry credits"
    : h.modelSignIn
      ? `spends your ${h.modelSignIn.provider ?? "model"} plan through its sign-in`
      : "paid with the provider key the runner policy names";
  return `Model: ${named}, ${paid}.`;
}

/**
 * What a run with an overseer says to the person: a second model reads the
 * whole run, what it is shown goes to that model's provider, and its requests
 * are part of the run's cost. Nothing for a run with none named.
 */
function overseerWords(a: RunArgs): string {
  if (a.overseer === undefined) return "";
  if (a.overseer.trim().toLowerCase() === "off") return "The run has no overseer.";
  return (
    `A second model, the saved model ${JSON.stringify(a.overseer)}, is the run's overseer: it reads the whole run (the task, ` +
    `what the model says and what the tools return) and advises the run's model, so all of it goes to that model's provider, and ` +
    `its requests count in the run's cost and its limit. It never ends the run or answers a permission.`
  );
}

/**
 * What a run on a runhost with a saved model sends: that model's credential
 * and no other.
 */
function runhostModelWords(a: RunArgs): string {
  if (a.on === undefined || a.model === undefined) return "";
  return (
    `The run is on this computer's saved model ${JSON.stringify(a.model)}: its credential alone travels with the run ` +
    `to the runhost ${a.on}, and nothing of any other saved model.`
  );
}

/** A run's budget in words: the wall clock, the cost cap and the tool-call cap, each when set. */
export function budgetWords(
  seconds: number | undefined,
  maxCost?: number,
  maxTurns?: number,
): string {
  return [
    seconds ? `up to ${seconds} s` : "",
    maxCost ? `at most $${maxCost}` : "",
    maxTurns ? `at most ${maxTurns} tool calls` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * The contract in words, for the person: what runs and for how long, the
 * model and how it is paid, what the run may reach on the network, what it
 * reads and writes, where its result goes, what it signs in with, every
 * refusal, and the readiness lines. Everything here is read from the plan
 * the digest covers; the summary is in the digest too.
 */
export function runSummary(
  p: RunPlan,
  a: RunArgs,
  mode: RunMode,
  timeoutSeconds: number,
  sends: { folder: string; destinations: string[] },
  secrets: SignIn[],
  refusals: PlanRefusal[],
  ready: Readiness,
): string {
  const cap = p.plan.capabilities ?? {};
  const budgets = p.plan.budgets ?? {};
  const verb = mode === "interactive" ? "Start an interactive session with" : "Run";
  const network =
    cap.egressMode === "all"
      ? "any host on the network"
      : cap.egressMode === "hosts"
        ? `only ${listed(cap.egressHosts, "the hosts it declares")}`
        : "no network";
  const extras = [
    cap.webTools ? "web search and fetch through the gateway" : "",
    cap.webRender ? "page rendering" : "",
    cap.browser ? "a browser" : "",
    cap.targetHosts?.length ? `the target hosts ${cap.targetHosts.join(", ")}` : "",
    cap.shippedSkills?.length
      ? `the skills it ships (${cap.shippedSkills.map((s) => s.name).join(", ")})`
      : "",
    desktopWords(cap.desktop),
    cap.dataAccess?.length ? `data access: ${cap.dataAccess.join(", ")}` : "",
  ].filter(Boolean);
  const reads =
    cap.fsReadMode === "none" || cap.fsReadMode === undefined
      ? "nothing of yours"
      : cap.fsReadMode === "workspace"
        ? "the workspace"
        : `${cap.fsReadMode}${cap.fsReadPaths?.length ? ` (${cap.fsReadPaths.join(", ")})` : ""}`;
  const writes =
    cap.fsWriteMode === "none" || cap.fsWriteMode === undefined
      ? "only its report under the output folder"
      : `${cap.fsWriteMode}${cap.fsWritePaths?.length ? ` (${cap.fsWritePaths.join(", ")})` : ""}, and its report`;
  const budget = budgetWords(
    mode === "interactive" ? undefined : timeoutSeconds,
    a.maxCost ?? budgets.maxCostUsd,
    a.maxTurns ?? budgets.maxTurns,
  );
  const lines = [
    `${verb} ${p.ref} (${p.mode}; attestation ${p.attestation}${p.signed ? ", signed" : ""})` +
      `${budget ? `, ${budget}` : ""}.`,
    ...(a.on !== undefined
      ? [
          `Where: the remote runhost ${a.on}, over SSH. This computer verifies the release and sends it with the ` +
            `model key, the secrets and intake answers it gathers here, and the run's files; the runhost verifies ` +
            `it again, runs it under gVisor, delivers to its destinations, deletes what it was sent, and seals the ` +
            `output to this computer, which opens it into the output folder. The plan below is this computer's ` +
            `compile of the same release.`,
          ...(a.adapter === "claude" || a.adapter === "codex"
            ? [
                `On the runhost no harness runs as a host process: ${a.adapter} runs as its image, ${a.adapter}-image, ` +
                  `in a container under gVisor.`,
              ]
            : []),
        ]
      : []),
    modelWords(p),
    ...(runhostModelWords(a) ? [runhostModelWords(a)] : []),
    `Network: ${network}${extras.length ? `; also ${extras.join("; ")}` : ""}.`,
    `Reads: ${reads}. Writes: ${writes}.` +
      `${cap.execCommands?.length ? ` Runs the commands: ${cap.execCommands.join(", ")}.` : ""}` +
      `${a.files?.length ? ` Given read-only: ${a.files.join(", ")}.` : ""}` +
      `${a.knowledge?.length ? ` Knowledge: ${a.knowledge.join(", ")}.` : ""}`,
    `Tools served: ${listed(p.plan.tools, "none")}.`,
    `Delivers to: ${sends.folder}${sends.destinations.length ? `; destinations ${sends.destinations.join(", ")}` : "; no destination"}.`,
    ...(secrets.length ? [`Signs in with: ${secrets.map(describeSignIn).join("; ")}.`] : []),
    ...(refusals.length
      ? [`The CLI would refuse: ${refusals.map((r) => r.message).join("; ")}.`]
      : []),
    ...readinessWords(ready),
  ];
  return lines.join("\n");
}

/**
 * The facts the run digest covers: the whole compiled plan (so a policy,
 * an image, a tool or a budget that changed between the calls changes the
 * digest), the release it came from and its attestation, the refusals, and
 * the call's own contribution to the run — the intake answers, the files
 * and the input file it hands the run, where the output lands, the budget.
 * The task input as text is not among them: it is the model's to compose,
 * and it changes nothing about what the run may reach.
 */
function runFacts(p: RunPlan, a: RunArgs, timeoutSeconds: number, refusals: PlanRefusal[]) {
  return {
    desktop: a.desktop ?? null,
    ref: p.ref,
    version: p.version,
    archiveDigest: p.digest,
    mode: p.mode,
    plan: p.plan,
    planSha256: p.planSha256,
    contract: p.contract,
    contractDigest: p.contractDigest,
    attestation: p.attestation,
    refusals,
    intake: a.intake ?? {},
    files: a.files ?? [],
    knowledge: a.knowledge ?? [],
    voice: a.voice ?? false,
    noVoice: a.noVoice ?? false,
    voiceFile: a.voiceFile ?? "",
    maxTurns: a.maxTurns ?? null,
    maxCost: a.maxCost ?? null,
    model: a.model ?? "",
    overseer: a.overseer ?? "",
    registry: a.registry ?? "",
    inputFile: a.inputFile ?? "",
    out: a.out ?? "",
    deliverTo: a.deliverTo ?? "",
    destinations: a.destinations ?? [],
    noDestination: a.noDestination ?? false,
    reportTheme: a.reportTheme ?? "",
    reportDesign: a.reportDesign ?? "",
    intakeTokens: a.intakeTokens ?? {},
    hostKeys: a.hostKeys ?? {},
    hostPasswords: a.hostPasswords ?? {},
    hostPassphrases: a.hostPassphrases ?? {},
    hostSudoPasswords: a.hostSudoPasswords ?? {},
    timeoutSeconds,
  };
}

/**
 * What a matched, accepted confirm hands the run: the consent to append
 * the flags for, the plan the digest covered, the budget it named.
 */
export interface RunConsent {
  consent: Consent;
  plan: RunPlan;
  timeoutSeconds: number;
}

/**
 * The two-call consent for a run in either mode: preview = the CLI's run
 * plan, digest over it; confirm = a Consent for the caller to run with.
 * The preview never lifts the unsigned gate: the CLI reports `attestation:
 * unsigned` (a release with no attestation) or `local` (a workspace) with
 * its refusal, and only a confirm carrying acceptUnsigned — the person's
 * word — lifts it. `unscanned` (admitted without a scan) is the same shape
 * with its own word, acceptUnscanned. Any other refusal the plan lists (a
 * declared server with a known vulnerability, a signature no key verifies)
 * stops the confirm. Returns the preview or the tool error to hand back,
 * or the consent.
 */
export async function runConsent(
  d: Driver,
  a: RunArgs,
  mode: RunMode,
  tool: string,
): Promise<RunConsent | CallToolResult> {
  if (a.deliverTo !== undefined && !d.features.deliverTo)
    throw new ArgumentError(
      "this agentry CLI has no run --deliver-to; update the CLI to deliver a run's files to a folder",
    );
  if ((a.destinations?.length || a.noDestination) && !d.features.destinations)
    throw new ArgumentError(
      "this agentry CLI has no run --destination; update the CLI to send a run's result to a destination",
    );
  if (a.destinations?.length && a.noDestination)
    throw new ArgumentError("give destinations or noDestination, not both");
  if (a.reportTheme && a.reportDesign)
    throw new ArgumentError("give reportTheme or reportDesign, not both");
  if (a.model !== undefined && !d.features.savedModels)
    throw new ArgumentError(
      "this agentry CLI has no run --model; update the CLI to v0.7.39 or later to choose a saved model, or leave model out",
    );
  if (a.overseer !== undefined && !d.features.overseer)
    throw new ArgumentError(
      "this agentry CLI has no run --overseer; update the CLI to choose an overseer for a run, or leave overseer out",
    );
  // The flags only the run carries are checked before anything is planned.
  deliveryFlags([], a);
  checkOn(d, a, mode);
  const planArgv = ["run", ...target(a), "--plan", "--json"];
  commonFlags(planArgv, a, mode);
  const planned = await runPlan<RunPlan>(d, `${tool} (plan)`, planArgv);
  if (!planned.ok) return planned.result;
  const { plan, log } = planned;
  const unsigned = plan.attestation === "unsigned" || plan.attestation === "local";
  const unscanned = plan.attestation === "unscanned";
  // The budget the run gets: the call's, else the compiled plan's (the
  // policy's), else the server's assumption.
  const timeoutSeconds =
    a.timeoutSeconds ?? plan.plan.budgets?.timeoutSeconds ?? DEFAULT_RUN_TIMEOUT_SECONDS;
  // Every refusal the run would meet, shown before the person consents,
  // not only the first.
  const refusals = planRefusals(plan, { unsigned, unscanned });
  if (typeof refusals === "string") return text(`${tool}: ${refusals}`, true);
  // What the release uses on the person's computer is shown in the
  // preview; the agreement to it is the confirm's to carry.
  const desktopRefusal = desktopAgreement(plan.plan, a.desktop);
  const desktopNeeds =
    desktopRefusal &&
    !desktopRefusal.startsWith("desktop.applications names") &&
    !desktopRefusal.startsWith("this release uses nothing") &&
    !desktopRefusal.startsWith("desktop.choose is for")
      ? desktopRefusal
      : null;
  if (desktopRefusal && (a.confirm !== undefined || !desktopNeeds))
    return text(`${tool}: ${desktopRefusal}`, true);
  const attachmentInputs = [];
  for (const path of [
    ...(a.files ?? []),
    ...(a.voiceFile ? [a.voiceFile] : []),
    ...(await localPackPaths(a.knowledge ?? [], d.cwd)),
  ])
    attachmentInputs.push({ path, digest: await fingerprint(path, d.cwd) });
  let knowledgeState: unknown = null;
  if (a.knowledge?.length) {
    const argv = ["knowledge", "list", "--json"];
    flag(argv, "registry", a.registry);
    const state = await runPlan<unknown>(d, tool, argv);
    if (!state.ok) return state.result;
    knowledgeState = state.plan;
  }
  const voiceArgv = ["voice", "status", "--json"];
  flag(voiceArgv, "registry", a.registry);
  const voice = await runPlan<unknown>(d, tool, voiceArgv);
  if (!voice.ok) return voice.result;
  // Where the run (or the session, at its end) sends its result: the
  // call's destinations, else the QuickAgent's default set, which the
  // person saved and may change between the preview and the confirm.
  let destinationsState: unknown = null;
  if (
    d.features.destinations &&
    !a.noDestination &&
    (a.destinations?.length || a.local === undefined)
  ) {
    const state = await runPlan<unknown>(d, tool, ["destinations", "list", "--json"]);
    if (!state.ok) return state.result;
    destinationsState = state.plan;
  }
  const sends = delivery(a, plan, destinationsState);
  const secrets = signIns(a);
  // Whether the run can start: doctor on this machine and the release the
  // plan resolved (its install, its declared secrets), re-read at confirm
  // like every other fact, so a key set or an engine stopped between the
  // two calls changes the digest.
  // On a runhost, the runhost's own doctor says whether it can run: its
  // engine, gVisor and images. The model key travels from here, and the CLI
  // refuses the run before anything is sent when it is not set.
  const ready =
    a.on !== undefined
      ? await runhostReadiness(d, tool, a.on)
      : await readinessOf(d, tool, {
          ...(a.local !== undefined ? { local: a.local } : { ref: plan.ref }),
          policy: a.policy,
          registry: a.registry,
          adapter: a.adapter,
        });
  if (!isReadiness(ready)) return ready;
  const summary = runSummary(plan, a, mode, timeoutSeconds, sends, secrets, refusals, ready);
  const facts = {
    ...runFacts(plan, a, timeoutSeconds, refusals),
    on: a.on ?? null,
    attachmentInputs,
    knowledgeState,
    voiceState: voice.plan,
    delivery: sends,
    signIns: secrets,
    readiness: ready,
    summary,
  };

  const ask =
    `${mode === "interactive" ? "Start a session with" : "Run"} ${plan.ref}${a.on !== undefined ? ` on the remote runhost ${a.on}` : ""} (${plan.mode}` +
    `${mode === "interactive" ? "" : `, up to ${timeoutSeconds}s`})? Contract: ${canonical(plan.contract)}. ` +
    `${a.model !== undefined ? `${modelWords(plan)} ` : ""}` +
    `${overseerWords(a) ? `${overseerWords(a)} ` : ""}` +
    `${runhostModelWords(a) ? `${runhostModelWords(a)} ` : ""}` +
    `${a.deliverTo !== undefined ? `Copies its deliverables to ${a.deliverTo}. ` : ""}` +
    `${sends.destinations.length ? `Sends its result and deliverables to ${sends.destinations.join(", ")}. ` : ""}` +
    `${secrets.length ? `Signs in with: ${secrets.map(describeSignIn).join("; ")}. ` : ""}` +
    `Attestation: ${plan.attestation}.${plan.reason ? ` The CLI would ask because: ${plan.reason}.` : ""} ` +
    readinessWords(ready).join(" ");
  if (a.confirm === undefined) {
    return previewText(
      {
        summary,
        ...(desktopNeeds ? { desktopNeeds } : {}),
        readiness: ready,
        unsigned,
        unscanned,
        refusals,
        timeoutSeconds,
        delivery: sends,
        ...(secrets.length ? { signIns: secrets } : {}),
        plan,
        log: tail(log),
        writes: false,
      },
      facts,
      ask,
    );
  }
  const ok = await confirmed(d.server, tool, a.confirm, facts, {
    unsigned,
    acceptUnsigned: a.acceptUnsigned,
    unscanned,
    acceptUnscanned: a.acceptUnscanned,
    refusals,
    ask,
  });
  if (!isConsent(ok)) return ok;
  return { consent: ok, plan, timeoutSeconds };
}

/**
 * agentry_run: the consent above, then one CLI process. Blocking, the
 * server waits on it and a cancel from the host (the request's signal)
 * sends the CLI SIGINT, so its teardown runs and its envelope is kept under
 * the run's id for agentry_run_status. Detached, the run is started in its
 * own process group and its id comes back at once. The consent is the same
 * either way: `detach` is not among the digest's facts.
 */
export async function run(d: Driver, a: RunArgs, extra: Extra): Promise<CallToolResult> {
  const c = await runConsent(d, a, "autonomous", "agentry_run");
  if (!isRunConsent(c)) return c;
  const task = await taskInput(a);
  const id = d.runs.newId();
  // A detached run gets its output folder up front, so its status can be
  // read from the folder whatever becomes of this server.
  const out = a.out ?? (a.detach ? defaultOutDir(d.cwd, c.plan.ref, id) : undefined);
  let started;
  try {
    started = await d.runs.start({
      id,
      tool: "agentry_run",
      what: c.plan.ref,
      argv: runArgv({ ...a, out }, c, "autonomous", task.path),
      detached: a.detach === true,
      // The record names the folder as the CLI will see it: resolved
      // against the working folder every CLI process gets.
      outDir: out === undefined ? undefined : resolve(d.cwd ?? process.cwd(), out),
      onStderrLine: progressSink(extra),
      // The CLI enforces --timeout itself; the server's own limit sits
      // past it so the CLI's teardown is what ends the run.
      timeoutMs: c.timeoutSeconds * 1000 + d.runTimeoutSlackMs,
      graceMs: TEARDOWN_GRACE_MS,
      onEnd: () => task.done(),
    });
  } catch (err) {
    await task.done();
    throw err;
  }
  if (a.detach) return detachedStart(started.record);
  const onAbort = () => d.runs.cancel(id).catch(() => {});
  if (extra.signal.aborted) onAbort();
  else extra.signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await decorateRun(await started.done, d.cwd);
  } finally {
    extra.signal.removeEventListener("abort", onAbort);
  }
}

/** What a detached start returns: the id to ask about, where the run writes, and the two tools that follow it. */
export function detachedStart(r: RunRecord): CallToolResult {
  return toolJSON({
    id: r.id,
    state: r.state,
    detached: true,
    tool: r.tool,
    what: r.what,
    startedAt: r.startedAt,
    pid: r.pid,
    outDir: r.outDir,
    next:
      "agentry_run_status with this id reports the run's progress and, once it ends, its result; " +
      "agentry_run_cancel stops it. The run goes on if this server stops.",
  });
}

/**
 * The task input as a `--input` path: the call's own file, or its text
 * written 0600 to a temp file that `done` removes whatever happened.
 */
export async function taskInput(a: RunArgs): Promise<{ path?: string; done(): Promise<void> }> {
  if (a.input === undefined) {
    return { path: a.inputFile, done: async () => {} };
  }
  const tmp = await mkdtemp(join(tmpdir(), "agentry-mcp-run-"));
  const path = join(tmp, "input.txt");
  await writeFile(path, a.input, { mode: 0o600 });
  return { path, done: () => rm(tmp, { recursive: true, force: true }) };
}

/**
 * The argv for a consented run in either mode: the target the digest
 * covered, the mode and the flags that shaped the plan, the output folder,
 * the task input, and the consented flags last. An autonomous run's
 * stdout is its result envelope; the interactive driver adds its protocol
 * flags and collects the event stream separately.
 */
export function runArgv(a: RunArgs, c: RunConsent, mode: RunMode, inputPath?: string): string[] {
  const argv = ["run", ...target(a, c.plan.ref)];
  if (mode === "autonomous") argv.push("--output-format", "json");
  commonFlags(argv, a, mode);
  flag(argv, "pin", a.local === undefined ? c.plan.digest : undefined);
  flag(argv, "on", a.on);
  flag(argv, "out", a.out);
  deliveryFlags(argv, a);
  if (inputPath !== undefined) argv.push("--input", value("inputFile", inputPath));
  return consentedArgv(argv, c.consent);
}

/** An environment variable's name, never its value. */
function envName(name: string, v: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v))
    throw new ArgumentError(
      `${name} takes the NAME of an environment variable holding the secret, never the secret itself`,
    );
  return v;
}

/** Appends `--flag id=value` for each entry, the id an identifier. */
function idFlags(
  argv: string[],
  name: string,
  arg: string,
  m: Record<string, string> | undefined,
  check: (name: string, v: string) => string,
): void {
  for (const [id, v] of Object.entries(m ?? {})) {
    if (!/^[A-Za-z0-9_.-]+$/.test(id))
      throw new ArgumentError(`${arg} id ${JSON.stringify(id)} is not an identifier`);
    argv.push(`--${name}`, `${id}=${check(`${arg}.${id}`, v)}`);
  }
}

/**
 * The flags only the run carries, never the plan: where it delivers, the
 * report theme, and the sign-ins for its input sources and target hosts,
 * each by the name of an environment variable or a key file's path.
 */
function deliveryFlags(argv: string[], a: RunArgs): void {
  flag(argv, "deliver-to", a.deliverTo);
  for (const name of a.destinations ?? []) argv.push("--destination", value("destinations", name));
  bool(argv, "no-destination", a.noDestination);
  flag(argv, "report-theme", a.reportTheme);
  flag(argv, "report-design", a.reportDesign);
  idFlags(argv, "intake-token", "intakeTokens", a.intakeTokens, envName);
  idFlags(argv, "host-key", "hostKeys", a.hostKeys, value);
  idFlags(argv, "host-password", "hostPasswords", a.hostPasswords, envName);
  idFlags(argv, "host-passphrase", "hostPassphrases", a.hostPassphrases, envName);
  idFlags(argv, "host-sudo-password", "hostSudoPasswords", a.hostSudoPasswords, envName);
}

/** A saved destination as `destinations list --json` shows it. */
interface SavedDestination {
  name?: string;
  kind?: string;
  where?: string;
  onMyNetwork?: boolean;
  defaultFor?: string[];
}

/**
 * Where a run would deliver, for the preview and the digest: the folder
 * (the call's, else the CLI's deliver.folder setting) and the destinations,
 * the call's or else the default set saved for this QuickAgent, each as
 * saved (name, kind, host). The list shows a destination's host, never its
 * path or secret, so a destination saved again under the same name and
 * host is the same destination here.
 */
function delivery(a: RunArgs, p: RunPlan, state: unknown) {
  const folder = a.deliverTo ?? "the CLI's deliver.folder setting, if any";
  const rows = (state as { destinations?: SavedDestination[] } | null)?.destinations ?? [];
  const saved = (names: string[]) =>
    names.map((n) => {
      const r = rows.find((row) => row.name === n);
      return r
        ? { name: n, kind: r.kind, where: r.where, onMyNetwork: r.onMyNetwork }
        : { name: n, saved: false };
    });
  if (a.noDestination) return { folder, destinations: [] as string[] };
  if (a.destinations?.length)
    return { folder, destinations: a.destinations, saved: saved(a.destinations) };
  if (a.local !== undefined) return { folder, destinations: [] as string[] };
  const agent = p.ref.split("@")[0] ?? p.ref;
  const names = rows.filter((r) => r.defaultFor?.includes(agent)).map((r) => r.name ?? "");
  return names.length
    ? { folder, destinations: names, defaultSetFor: agent, saved: saved(names) }
    : { folder, destinations: [] as string[] };
}

/** One secret a run would read, named for the person: what it signs in to and where it comes from. */
interface SignIn {
  kind: string;
  id: string;
  env?: string;
  path?: string;
  source?: string;
}

/**
 * The secrets the call has the run read, for the preview and the person's
 * question: a variable's value goes to the input source or target host its
 * id names, so the person sees which variable goes where before agreeing.
 */
function signIns(a: RunArgs): SignIn[] {
  const out: SignIn[] = [];
  for (const [id, env] of Object.entries(a.intakeTokens ?? {}))
    out.push({
      kind: "input source token",
      id,
      env,
      source: a.intake?.[id] ?? "the source's saved answer",
    });
  for (const [id, path] of Object.entries(a.hostKeys ?? {}))
    out.push({ kind: "target host key file", id, path });
  for (const [kind, m] of [
    ["target host password", a.hostPasswords],
    ["target host key passphrase", a.hostPassphrases],
    ["target host sudo password", a.hostSudoPasswords],
  ] as const)
    for (const [id, env] of Object.entries(m ?? {})) out.push({ kind, id, env });
  return out;
}

function describeSignIn(s: SignIn): string {
  const from = s.env !== undefined ? `$${s.env}` : `the key file ${s.path}`;
  return s.source !== undefined
    ? `${from} as the ${s.kind} for ${s.id} (${s.source})`
    : `${from} as the ${s.kind} for host ${s.id}`;
}

/**
 * Adds receiptsDir, resultFile and outDir beside the CLI's envelope, and
 * hands back the run's deliverables: what came of each in the envelope, and
 * after it the files themselves, text inline and the rest as links. A run
 * whose exit class is not ok is a tool error carrying that envelope.
 */
export async function decorateRun(r: CallToolResult, cwd?: string): Promise<CallToolResult> {
  if (r.isError) return r;
  const env = JSON.parse(textOf(r)) as {
    result?: { receipts?: { dir?: string }; resultFile?: string; outDir?: string };
    exitClass: string;
    log: string;
    timedOut?: boolean;
  };
  const out = {
    ...env,
    receiptsDir: env.result?.receipts?.dir,
    resultFile: env.result?.resultFile,
    outDir: env.result?.outDir,
  };
  // The run's outcome is the CLI's: a deliverable that cannot be handed
  // back never turns a finished run into a tool error.
  const back = await deliverablesBack(env.result, cwd).catch(() => undefined);
  if (!back) return runOutcome({ content: [{ type: "text", text: JSON.stringify(out) }] });
  const withBack = {
    ...out,
    deliverables: back.deliverables,
    ...(back.truncated ? { deliverablesTruncated: true } : {}),
  };
  return runOutcome({
    content: [{ type: "text", text: JSON.stringify(withBack) }, ...back.content],
  });
}

export interface ValidateArgs {
  dir: string;
  strict?: boolean;
}

/** agentry_validate: `validate DIR --json`; the report comes back whatever the exit. */
export async function validate(d: Driver, a: ValidateArgs): Promise<CallToolResult> {
  const argv = ["validate", value("dir", a.dir), "--json"];
  bool(argv, "strict", a.strict);
  return d.run("agentry_validate", argv);
}

export function isRunConsent(v: RunConsent | CallToolResult): v is RunConsent {
  return !("content" in v);
}

function textOf(r: CallToolResult): string {
  return (r.content[0] as { text: string }).text;
}

type DesktopLine = NonNullable<NonNullable<CompiledPlan["capabilities"]>["desktop"]>;

/** chosenEntry says a plan's server entry is the application the person chooses. */
function chosenEntry(s: NonNullable<DesktopLine["servers"]>[number]): boolean {
  return s.chosen === true || s.id === "chosen";
}

/**
 * declaredApplications are the ids a plan's desktop line names: each
 * application whose server it uses and each whose windows it uses, once, in
 * the line's order. The application the person chooses has no id.
 */
function declaredApplications(line: DesktopLine): string[] {
  const ids = (line.servers ?? []).filter((s) => !chosenEntry(s)).map((s) => s.id);
  for (const w of line.windows ?? []) if (!ids.includes(w)) ids.push(w);
  return ids;
}

/**
 * desktopAgreement holds the call's `desktop` to what the compiled plan uses
 * on the person's computer: each application it names agreed by id, an
 * application the person chooses agreed with `choose` when its server is
 * used, and computer use agreed when it is declared; nothing named the
 * release does not use. The message names what is missing or unknown; null
 * when they agree.
 */
export function desktopAgreement(plan: CompiledPlan, d: DesktopArgs | undefined): string | null {
  const line = plan.capabilities?.desktop;
  const named = d?.applications ?? [];
  if (!line) {
    if (named.length || d?.choose || d?.computerUse || d?.allowScreen)
      return "this release uses nothing on the person's computer: leave desktop out";
    return null;
  }
  const declared = declaredApplications(line);
  const chooses = (line.servers ?? []).some(chosenEntry);
  const unknown = named.filter((id) => !declared.includes(id));
  if (unknown.length)
    return `desktop.applications names ${unknown.join(", ")}, which this release does not use; it uses ${declared.join(", ") || "no application by id"}`;
  if (d?.choose && !chooses)
    return "desktop.choose is for a release that uses an application the person chooses, and this one does not: leave it out";
  const missing = declared.filter((id) => !named.includes(id));
  if (missing.length)
    return `this release uses ${missing.join(", ")} on the person's computer through Agentry Desktop: show the person the preview and pass desktop.applications ${JSON.stringify(declared)} once they agree`;
  if (chooses && !d?.choose)
    return "this release uses an application the person chooses on their computer when the run starts, through its MCP server: show the person the preview and pass desktop.choose true once they agree";
  if (line.computerUse && !d?.computerUse)
    return `this release does computer use on the person's computer (${line.computerUse === "screen" ? "the whole screen" : "the windows of its applications"}): pass desktop.computerUse true once the person agrees`;
  return null;
}

/** desktopWords is the summary's phrase for what the run uses on the person's computer. */
function desktopWords(line: DesktopLine | undefined): string {
  if (!line) return "";
  const apps = (line.servers ?? []).map((s) => {
    const tools = s.tools ?? [];
    const name = chosenEntry(s)
      ? "an application the person chooses when the run starts"
      : !s.application || s.application === s.id
        ? `${s.id} (an application on your computer, as Agentry Desktop resolves it)`
        : s.application;
    if (s.narrowed)
      return `${name}, through its MCP server (tools ${tools.map((t) => t.name).join(", ")})`;
    if (!tools.length) return `${name}, through its MCP server (every tool it lists)`;
    const code = tools.filter((t) => t.class === "exec").length;
    return `${name} (${tools.length} tools${code ? `, ${code} that run code` : ""})`;
  });
  const usesServer = new Set((line.servers ?? []).map((s) => s.id));
  for (const w of line.windows ?? [])
    if (!usesServer.has(w))
      apps.push(
        `${w} (an application on your computer, as Agentry Desktop resolves it), through its windows only`,
      );
  if (line.computerUse === "app") {
    const windows = [...(line.windows ?? [])];
    if (line.chooseWindows) windows.push("an application the person chooses when the run starts");
    apps.push(
      line.windows || line.chooseWindows
        ? `computer use in the windows of ${joinAnd(windows)}`
        : "computer use in the windows of those applications",
    );
  }
  if (line.computerUse === "screen") apps.push("computer use of the whole screen");
  return (
    `on the person's computer through Agentry Desktop, which must be running there: ${apps.join(", ")}; ` +
    "Agentry Desktop asks before code runs, logs each call, and its Stop ends the run's use of the computer"
  );
}

/** joinAnd lists items for a sentence: "a", "a and b", "a, b and c". */
function joinAnd(items: string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
