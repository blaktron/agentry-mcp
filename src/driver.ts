/**
 * Driver: one found CLI and one way to run it. Tools register themselves on
 * the server with the SDK's own shape and wrap their handler in `guard`, so
 * an ArgumentError (a value that looks like a flag, an empty ref) becomes a
 * tool error rather than a crash.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { ArgumentError } from "./argv.js";
import { ALL_FEATURES, runCli, type CliFeatures, type CliOptions, type CliResult } from "./cli.js";
import { toToolResult } from "./envelope.js";
import { RunRegistry } from "./runs.js";
import type { ProtocolSession } from "./session.js";

/**
 * The one interactive session a server holds at a time: the open one,
 * or a reservation while a start is between its consent and its spawn.
 */
export interface SessionSlot {
  current?: ProtocolSession;
  reserved: boolean;
}

export class Driver {
  constructor(
    readonly server: McpServer,
    readonly bin: string,
    /** The options every CLI process gets: the working directory, the extra environment, the tests' timeout. */
    readonly defaults: CliOptions = {},
    /**
     * How long past a run's own --timeout the server waits before SIGINT:
     * the CLI's budget is what should end a run, the server's limit is the
     * backstop. Tests shorten it.
     */
    readonly runTimeoutSlackMs = 30_000,
    /** What the found CLI supports beyond the version floor. */
    readonly features: CliFeatures = ALL_FEATURES,
  ) {}

  readonly sessions: SessionSlot = { reserved: false };

  /** The runs this server started, blocking and detached, by id. */
  readonly runs = new RunRegistry(this);

  /** The extra environment and working directory every CLI process gets (including the session protocol process). */
  get env(): Record<string, string> | undefined {
    return this.defaults.env;
  }
  get cwd(): string | undefined {
    return this.defaults.cwd;
  }

  /** The commands a call waits on now, runs aside. */
  private readonly commands = new Set<Promise<CliResult>>();
  private readonly closing = new AbortController();

  /** Runs `agentry argv…` and returns what became of it. */
  async cli(argv: string[], opts: CliOptions = {}): Promise<CliResult> {
    const o = { ...this.defaults, ...opts };
    // Only a command with a teardown is interrupted when the server goes.
    if (o.graceMs)
      o.signal = o.signal ? AbortSignal.any([o.signal, this.closing.signal]) : this.closing.signal;
    const command = runCli(this.bin, argv, o);
    this.commands.add(command);
    try {
      return await command;
    } finally {
      this.commands.delete(command);
    }
  }

  /** Runs `agentry argv…` and returns the envelope or the error. */
  async run(what: string, argv: string[], opts: CliOptions = {}): Promise<CallToolResult> {
    return toToolResult(what, await this.cli(argv, opts));
  }

  /**
   * Waits, at most waitMs, for the commands calls wait on: the CLI ends at a
   * write to a pipe this process no longer holds, in the middle of what it
   * was changing. One with a teardown (a setup, an agent's start) gets the
   * interrupt first; a short one finishes.
   */
  async closeCommands(waitMs: number): Promise<void> {
    this.closing.abort();
    let late = false;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve();
      }, waitMs);
    });
    while (this.commands.size > 0 && !late) {
      await Promise.race([Promise.allSettled(this.commands), limit]);
      // A call that reads back what it changed starts its next command here.
      await new Promise((resolve) => setImmediate(resolve));
    }
    clearTimeout(timer);
  }
}

/** Runs a handler; an ArgumentError is the tool's answer, not the server's crash. */
export async function guard(
  name: string,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ArgumentError) {
      return { content: [{ type: "text", text: `${name}: ${err.message}` }], isError: true };
    }
    throw err;
  }
}
