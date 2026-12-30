/**
 * The persistent-agent tools: list, show, install, uninstall, start, stop,
 * send, grant, model, tasks and compact. The Assistant, the Coding agent and the
 * persistent QuickAgents installed from a registry run in the background
 * once started; Main runs only in Agentry Desktop. Enabling, configuring
 * and resetting an agent stay with the person, in a terminal or the
 * desktop.
 */

import { z } from "zod";

import {
  agentCompact,
  agentGrant,
  agentInstall,
  agentList,
  agentMessengers,
  agentModel,
  agentSend,
  agentSteer,
  agentShow,
  agentSites,
  agentStart,
  agentStop,
  agentTasks,
  agentUninstall,
  DEFAULT_AGENT_TURN_SECONDS,
  TASK_OPS,
} from "../agents.js";
import { guard, type Driver } from "../driver.js";
import { registerTool } from "../toolargs.js";

const name = z
  .string()
  .describe(
    "The agent: `assistant` or `coder`, or a published agent's `ns/name` (agentry_agent_list names them; a name no other agent has also works alone).",
  );

const on = z
  .string()
  .optional()
  .describe(
    "A remote runhost's name (agentry_runhost_list names them): the agent there, which runs on that server under its service. Needs CLI v0.7.14 or later.",
  );

export function registerAgentTools(d: Driver): void {
  registerTool(
    d.server,
    "agentry_agent_list",
    {
      description:
        "List the persistent agents on this computer with the installed agentry CLI (`agentry agent list --json`): " +
        "each agent's name, the name it goes by, and whether it is running, stopped, disabled or runs only in " +
        "Agentry Desktop, with who runs it and since when. `model` is the saved model it runs on: `savedModel` " +
        "(id and name) and `model` (provider/model id), `followsDefault` when it names none, or `refusal` when " +
        "its next turn would be refused for its model (CLI v0.7.39 or later).",
      inputSchema: { on },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a) => guard("agentry_agent_list", () => agentList(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_show",
    {
      description:
        "Show one persistent agent (`agentry agent show <name> --json`): its state and, for one installed from a " +
        "registry, its `ref`, `version`, `source`, persona (name, whether the person may replace its text), the " +
        "knowledge packs its release ships and its `subagents` as pinned at install (ref, constraint, why, the " +
        "version it resolved to or why it resolved to none, what its contract reaches, its digest). " +
        "`subagentRuns` lists the runs it started of its subagents, newest first, at most 50: the subagent's " +
        "exact version, who granted it, when it started and ended, its outcome or error and the run's own id " +
        "(CLI v0.7.8 or later). `model` is the saved model it runs on, as agentry_agent_list says it, and a " +
        "running agent's `status.savedModel` the one its segment runs on (CLI v0.7.39 or later). " +
        "A subagent's roster entries, `subagent:<ns>/<name>` and its `:ask` switch, say " +
        "whether it is on. It also returns its running segment, its " +
        "roster (each entry's id, kind, what it gives the agent, whether it is on, and what it waits for: its " +
        "folders, memory, heartbeat, skills, stored secrets by name (never a value), git host accounts, the " +
        "servers it is offered and the person's own), the servers it suggests, its share folder, its usage and, " +
        "with `transcript`, the end of its transcript, where the answer to a turn that outlasted " +
        "agentry_agent_send's limit is found. `lastCompaction` is its newest compaction's record: when, why, " +
        "whether a fresh conversation started and, for the Assistant, the memory's fact lines before and after " +
        "(-1 when not counted); the Assistant's `lastConsolidation` is its memory's newest daily tidy. " +
        "A roster entry's `state` says what it waits for: `pending` was switched since the running segment " +
        "started and applies at the next turn; `installing` is a server that is on and not installed yet, so " +
        "the agent runs without it until the install ends and the entry turns `pending` (wait, then send a " +
        "turn); `failed` is a server that could not be installed or started, with `reason` saying why, and " +
        "the agent runs without it until agentry_agent_grant switches it on again (CLI v0.6.159 or later).",
      inputSchema: {
        name,
        on,
        transcript: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Also return the last N lines of the agent's transcript."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a) => guard("agentry_agent_show", () => agentShow(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_messengers",
    {
      description:
        "List the messengers a persistent agent is reached on (`agentry agent messenger list <name> --json`): " +
        "for each, its `kind` and `title` (Telegram, Discord, Slack, Matrix and, with CLI v0.7.76 or later, Signal, " +
        "Google Chat, Teams and SMS), the `account` and `name` of the bot " +
        "or account the person made on that service, its `server` where the kind has one, whether it is switched " +
        "`on`, whether a person is `paired` (and `pairedAt`) or a pairing code is taken (`pairing`, until " +
        "`pairingUntil`), its `connection` while the agent runs (connecting, connected, or why not; empty while " +
        "the agent is stopped), `refused` when the runner policy does not let it run, and its roster `entry` " +
        "(`messenger:<kind>`, which agentry_agent_grant switches). No credential is ever in it. Adding a " +
        "messenger, pairing an account, testing one and removing one take a credential, a code the person sends " +
        "from their own account or a message sent to them, so they stay in a terminal or the desktop: " +
        "`agentry agent messenger add|pair|test|remove`. Needs a CLI with `agent messenger list`.",
      inputSchema: { name, on },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (a) => guard("agentry_agent_messengers", () => agentMessengers(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_install",
    {
      description:
        "Install or update a persistent QuickAgent from a registry as a persistent agent (`agentry agent " +
        "install <ns/name> --json`), in two calls. Without `confirm`: a preview from `agentry agent install " +
        "--plan --json` of the resolved version and its archive digest, the attestation verdict and the " +
        "capability contract: `persistent` (what the agent may do beyond a run: its clock, memory, skills, " +
        "stored secrets, mail, coding toolchain, web, helper tools and the rest), the `knowledge` packs it " +
        "ships, that version's persona (name, file, whether the person may replace its text), and each of its " +
        "`subagents` with the reason it gives, pinned to the version the install would pin, with what that " +
        "version reaches and its digest, or why it resolves to none. For an agent already installed, " +
        "`installedAgent` is its installed release with its pins and `diff` what the update widens. Any " +
        "refusal (a running agent's among them) comes with a `digest`; nothing is written. Show the person all " +
        "of it and only when they agree call again with `confirm` set to that digest: the server plans again, " +
        "refuses if anything changed (a pin included), and installs the version the preview named. The agent " +
        "is enabled and left stopped; agentry_agent_start starts it. A release that is unsigned or unscanned, " +
        "declares files or a target host, or is not persistent is refused. A running agent takes an update at " +
        "its next turn, its conversation continuing (CLI v0.7.19 or later; an older CLI refuses it while it runs). " +
        "A CLI older than v0.7.8 is previewed from `agentry install --plan` and `agentry info`, without the " +
        "pins, and an update stays at its terminal.",
      inputSchema: {
        ref: z
          .string()
          .describe("The persistent QuickAgent: namespace/name, optionally @version or @range."),
        registry: z
          .string()
          .optional()
          .describe("Registry base URL; the CLI's configured default when omitted."),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (a) => guard("agentry_agent_install", () => agentInstall(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_uninstall",
    {
      description:
        "Uninstall a persistent agent that was installed from a registry (`agentry agent uninstall <name> " +
        "--json`), in two calls. Without `confirm`: what goes (its release, the servers installed for it, the " +
        "person's agreement) and what stays (its conversation, its files and everything the person chose for it, " +
        "which installing it again takes up; the files in its share folder always stay), plus a `digest`; " +
        "nothing is removed. With `removeData: true` it also wipes its conversation, files and volumes, which " +
        "cannot be undone: the confirm then needs `confirmRef` set to the agent's reference (`ns/name`, as the " +
        "preview names it), the CLI's own `--confirm`. Show the person which of the two it is and confirm only " +
        "once they agree. The result says whether the data was removed. The built-in agents are disabled, not " +
        "uninstalled, and a running agent is stopped first (CLI v0.7.19 or later; an older CLI refuses it).",
      inputSchema: {
        name,
        removeData: z
          .boolean()
          .optional()
          .describe("Also remove its conversation, files and volumes. Default: keep them."),
        confirmRef: z
          .string()
          .optional()
          .describe(
            "With removeData and `confirm`: the agent's reference, as the preview names it.",
          ),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_uninstall", () => agentUninstall(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_start",
    {
      description:
        "Start an enabled persistent agent in the background (`agentry agent start <name> --json`); its " +
        "conversation continues from where it stopped, and it keeps running after this server goes. When it " +
        "would be given something the person has not agreed to on this computer, nothing starts: the call " +
        "returns `needsAgreement`, each entry with the sentence to agree to, and a `digest`. Show the person " +
        "every line, and only when they agree call again with `confirm` set to that digest. A first start " +
        "can take minutes while the runner builds its images. An agent that is not enabled is enabled by the " +
        "person, in a terminal (`agentry agent enable`) or the desktop.",
      inputSchema: {
        name,
        on,
        policy: z
          .string()
          .optional()
          .describe("The operator policy file; the default when omitted."),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (a) => guard("agentry_agent_start", () => agentStart(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_stop",
    {
      description:
        "Stop a running persistent agent (`agentry agent stop <name> --json`): its segment ends and its " +
        "conversation, its files and its share folder are kept for the next start. Returns the segment's " +
        "result file. Stop only when the person asked: other chats (a terminal, the desktop) may be using it.",
      inputSchema: { name, on },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_stop", () => agentStop(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_send",
    {
      description:
        "Send one turn to a running persistent agent and get its answer (`agentry agent attach <name> --json`): " +
        "`reply` is its assistant turn, with the tools it called and the usage. Other chats may be attached to " +
        "the same agent; while one of theirs has a turn in flight the send is refused as busy and nothing is " +
        `sent. The turn waits up to turnTimeoutSeconds (default ${DEFAULT_AGENT_TURN_SECONDS}); past that the ` +
        "agent finishes the turn on its own, and its answer is in agentry_agent_show's `transcript`. Leaving " +
        "never stops the agent. A persistent agent takes no files through its chat: the person puts them in its " +
        "share folder. Text is sent as JSON data; slash-prefixed text is literal.",
      inputSchema: {
        name,
        on,
        text: z.string().describe("The person's message; multiline text is preserved."),
        turnTimeoutSeconds: z
          .number()
          .int()
          .min(1)
          .max(3600)
          .optional()
          .describe(`How long to wait for the answer (default ${DEFAULT_AGENT_TURN_SECONDS}).`),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (a) => guard("agentry_agent_send", () => agentSend(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_steer",
    {
      description:
        "Send a message into the turn a running persistent agent is still answering, instead of waiting for " +
        "its answer (`agentry agent attach <name> --json`, its steer command): a correction, or one more thing " +
        "to do. It joins a turn a chat sent (this server's agentry_agent_send, the terminal's or the desktop's " +
        "chat), after the tools the agent is running, and the turn's answer is that turn's. Anything else is a " +
        "tool error that says which it was: no turn in flight (send the text with agentry_agent_send), a turn " +
        "the agent runs on its own (a task, a messenger's message, upkeep) or a harness that takes a message " +
        "only between turns (send it once the turn ends), or an installed CLI older than v0.7.58. Leaving never " +
        "stops the agent. Text is sent as JSON data.",
      inputSchema: {
        name,
        on,
        text: z
          .string()
          .describe("The message for the turn in flight; multiline text is preserved."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (a) => guard("agentry_agent_steer", () => agentSteer(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_grant",
    {
      description:
        "Switch an entry of a persistent agent's roster on or off (`agentry agent grant <name> <entry> on|off " +
        "--json`), in two calls. Without `confirm`: a preview of the entry (its id, what it is, the sentence that " +
        "says what it gives the agent), whether it is on now, and a `digest`; nothing changes. Show the person " +
        "the sentence and only when they agree call again with `confirm` set to that digest. A running agent " +
        "takes the change at its next turn and continues the conversation. agentry_agent_show lists the " +
        "entries. Switching on a server whose entry is `failed` (it is on already, so switch it on again, or " +
        "off and then on) installs it again; one that is `installing` needs no switch, only a turn once the " +
        "install has ended. Adding a server, a knowledge pack or a skill, storing a secret, giving an account, the " +
        "Google sign-in, giving or removing a calendar feed, exporting the memory and moving the share folder " +
        "stay in a terminal or the desktop. Switching on an application (`desktop:<id>`) lets the agent use it " +
        "on the person's computer through Agentry Desktop, which answers each call; `desktop:<id>:exec` lets " +
        "code the agent runs inside that application run without Agentry Desktop asking the person each time; " +
        "`desktop:computer` lets it see and use the application's windows. Agentry Desktop's Settings → Your " +
        "computer and the system's own permissions stay in Agentry Desktop.",
      inputSchema: {
        name,
        runhost: on,
        entry: z
          .string()
          .describe(
            "The roster entry's id, as agentry_agent_show lists it: `share`, `knowledge:<pack>`, `server:<id>` (the person's or an offered one) and an offered server's `server:<id>:writes`, `skill:<name>`, `secret:<NAME>`, `messenger:<kind>` (a messenger the person added in a terminal; agentry_agent_messengers lists them), a registry agent's subagent `subagent:<ns>/<name>` and its `subagent:<ns>/<name>:ask` switch (which asks the person before each run), the Assistant's `heartbeat`, `meetings` (which needs `heartbeat` on first) and `calendar:<name>` (a calendar feed), an agent's applications on the person's computer `desktop:<id>` (any application's id, such as `desktop:blender` or `desktop:my-cad`), their code agreement `desktop:<id>:exec` and `desktop:computer` (computer use; CLI v0.7.34 or later), an agent's `web`, `browser` and `fetch` (off until the person agrees; the browser and fetch reach public websites and addresses only, from a list the person sets with agentry_agent_sites) and `unreviewed` (Without AI Review: what the web tools, browser and fetch bring back reaches the agent unread by AI Review, and the browser runs only with it on; show the person its sentence in full and never switch it on unasked), and the Coding agent's `account:<host>`, `commands`, `egress`, `browser`, `dependency-scan`, `devhost` and `port:<name>`.",
          ),
        on: z.boolean().describe("true switches it on, false off."),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_grant", () => agentGrant(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_sites",
    {
      description:
        "Limit a persistent agent's browser or fetch to the hosts the person lists, or take hosts off the list " +
        "(`agentry agent configure <name> --browser-site|--fetch-site <host> --json`), in two calls. A browser or a " +
        "fetch with no list reaches any public address. Without `confirm`: the entry, the sentence the person " +
        "agreed to, its list now and the change asked for, with a `digest`; nothing changes. Show the person the " +
        "list before and after and only when they agree call again with `confirm` set to that digest. A host is a " +
        "name such as api.example.com, or `*.example.com` for a host and its subdomains. Removing a host narrows " +
        "the list; adding one to a list, or emptying it, widens what the agent reaches, so it asks the person's " +
        "agreement again. Switching the browser or fetch on or off, and Without AI Review, are " +
        "agentry_agent_grant's. A list is the person's own setting and never part of an agent's release.",
      inputSchema: {
        name,
        runhost: on,
        entry: z.enum(["browser", "fetch"]).describe("Which entry's list: `browser` or `fetch`."),
        add: z
          .array(z.string())
          .max(64)
          .optional()
          .describe("Hosts to add: api.example.com or *.example.com."),
        remove: z.array(z.string()).max(64).optional().describe("Hosts to take off the list."),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_sites", () => agentSites(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_model",
    {
      description:
        "Move a persistent agent to another of this computer's saved models (`agentry agent configure <name> " +
        "--model <model> --json`), in two calls. With `on`, a remote runhost's name, the agent is the one on that " +
        "runhost and `model` names one of the saved models the runhost holds (agentry_models_list with `on` lists " +
        "them; CLI v0.7.39 or later): a model it does not hold is refused by name before anything is asked, with " +
        "what it does hold, and making one available there stays in a terminal (`agentry runhost model <runhost> " +
        "--add <saved model>`). Without `confirm`: a preview of the model it runs on now (the " +
        "one it names, or the default it follows), the one it would move to, whether it is running, and a " +
        "`digest`; nothing changes. Show the person both and only when they agree call again with `confirm` set " +
        "to that digest. A running agent takes the new model at its next turn without a stop, and is told; on " +
        "another harness its new conversation carries the last exchange. `default` has it follow the default. " +
        "agentry_models_list names the saved models. A turn on a saved model the computer no longer has fails " +
        "and never runs on another. The agent's other settings stay in a terminal or the desktop. If the " +
        "person's managed settings lock the model (agentry_managed_show lists what is locked), the CLI refuses the " +
        "move and its sentence comes back unchanged: show it as it is, in no words of this server's own. Needs " +
        "CLI v0.7.39 or later.",
      inputSchema: {
        name,
        model: z
          .string()
          .describe(
            "The saved model's name or id, as agentry_models_list names it (with `on`, one the runhost holds), or `default` to follow the default.",
          ),
        on: z
          .string()
          .optional()
          .describe(
            "A remote runhost's name (agentry_runhost_list names them): move the agent there to one of the saved models that runhost holds.",
          ),
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_model", () => agentModel(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_tasks",
    {
      description:
        "A persistent agent's tasks (`agentry agent tasks <name> --json`): each task's id, name, cron and zone, " +
        "what it asks, whether it is on or paused, who made it, its next fire, and its last fire with the first " +
        "line of that answer. With `task` and `op`, pause or resume that task and return the tasks as they now " +
        "are. A task is added or changed by asking the agent with agentry_agent_send; removing one stays in a " +
        "terminal or the desktop. Its heartbeat (the `heartbeat` entry, agentry_agent_grant) runs them while it runs.",
      inputSchema: {
        name,
        on,
        task: z.string().optional().describe("The task's id, as the list gives it; with `op`."),
        op: z.enum(TASK_OPS).optional().describe("pause or resume the task; with `task`."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (a) => guard("agentry_agent_tasks", () => agentTasks(d, a)),
  );

  registerTool(
    d.server,
    "agentry_agent_compact",
    {
      description:
        "Compact a running persistent agent's conversation now (`agentry agent compact <name> --json`), in two " +
        "calls. On a harness that summarises its own conversation (the Agentry harness, Codex, Copilot CLI) the " +
        "harness replaces it with a summary in place, and the Assistant then saves what the summary holds to its " +
        "memory; on any other the agent writes a short handoff and goes on in a fresh conversation that opens " +
        "with it, the Assistant saving the conversation to its memory first. Every agent also does this on its " +
        "own when its conversation grows large. Without `confirm`: what it does and spends (one upkeep turn on the person's model plan, " +
        "within its 12 a day) and a `digest`; nothing runs. Show the person, and only when they agree call again " +
        "with `confirm` set to that digest. It can take a few minutes, and up to half an hour on a model server " +
        "of the person's own. The result's `compacted` says how: `swapped` true for a fresh conversation, `swap` " +
        "`in-place` for a summary in place (then `saveFailed`, when present, says the save to memory after it " +
        "did not finish; the compaction stands), with the memory's fact lines before and after for the " +
        "Assistant; a compaction that did not finish is an error. agentry_agent_show's `lastCompaction` keeps it.",
      inputSchema: {
        name,
        confirm: z
          .string()
          .optional()
          .describe("The `digest` a preview of this exact call returned. Omit to preview."),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (a) => guard("agentry_agent_compact", () => agentCompact(d, a)),
  );
}
