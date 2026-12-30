/**
 * The runs this server starts, each under an id a host can ask about and
 * cancel. A blocking run is the CLI process a tool call waits on; a
 * detached run is one the tool call does not wait for, and it outlives this
 * server. Either way the CLI has its own process group and writes to files:
 * a signal meant for this server does not reach it, and it can finish its
 * teardown when this server is killed, where a write to a closed pipe would
 * end it. Every run leaves a record under the state directory
 * (AGENTRY_MCP_STATE, else ~/.agentry/mcp), so a server started later can
 * say what became of a run it did not start: still going (its process
 * answers), ended (the envelope the CLI wrote to its stdout file or to
 * result.json in its output folder), or lost (the process is gone and it
 * wrote no result). The CLI's own output folder is untouched: result.json
 * and the receipts are where `agentry run` puts them, and `agentry runs`
 * lists them.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { interrupt, type CliResult } from "./cli.js";
import type { Driver } from "./driver.js";
import { tail, toToolResult } from "./envelope.js";
import { processStart } from "./process.js";

/** How long an ended run's record and log are kept before the listing removes them. */
const KEEP_RECORDS_MS = 14 * 24 * 60 * 60 * 1000;
/** How many narration lines a blocking run keeps in memory for the status tool. */
const PROGRESS_LINES = 40;
/** How often a blocking run's narration is read from its log. */
const FOLLOW_MS = 200;

export type RunState = "running" | "ended" | "cancelled" | "lost";

/** What the state directory holds for one run; the fields a later server reads. */
export interface RunRecord {
  id: string;
  /** The tool that started it. */
  tool: string;
  /** What runs, for the listing: the QuickAgent's ref, or the built-in's name. */
  what: string;
  detached: boolean;
  pid?: number;
  /** When the process pid started (processStart): what a later process with the same id does not match. */
  pidStart?: string;
  startedAt: string;
  endedAt?: string;
  state: RunState;
  /** The run's output folder when known: given to a detached run, read from the envelope after a blocking one. */
  outDir?: string;
  /** The result.json the output folder held before this run, by its stamp; "" for none. It is not this run's result. */
  resultBefore?: string;
  /** Where the CLI's stdout (its envelope) and stderr (its narration) go. */
  stdoutFile?: string;
  logFile?: string;
  /** Set once a cancel was asked for, whichever way the run then ended. */
  cancelRequested?: boolean;
  /** Set when the server's timeout past the run's own budget ended it. */
  timedOut?: boolean;
  /** The CLI's result once the run ended, as toToolResult shaped it. */
  raw?: CallToolResult;
}

export interface StartOptions {
  id?: string;
  tool: string;
  what: string;
  argv: string[];
  detached: boolean;
  /** The output folder the argv names, when the caller chose it. */
  outDir?: string;
  timeoutMs: number;
  graceMs: number;
  /** A blocking run's narration, forwarded as it arrives. */
  onStderrLine?: (line: string) => void;
  /** Called once the run has ended, whatever the outcome (a temp input file is removed here). */
  onEnd?: () => Promise<void> | void;
}

/** A run this process holds: its record and, while it runs, the process. */
interface Held {
  record: RunRecord;
  progress: string[];
  lines: number;
  /** Cancels the blocking run (aborts its signal) or interrupts the detached process. */
  cancel?: () => void;
  /** Resolves with the CLI's result when the run ends. */
  done: Promise<CallToolResult>;
}

/** What the status tool reports: the record, and the narration so far. */
export interface RunStatus {
  record: RunRecord;
  progress: { lines: number; tail: string };
  /** Set when the record was found but its process and files say nothing more. */
  note?: string;
}

export class RunRegistry {
  private readonly held = new Map<string, Held>();
  /** Set once the server is going: no run starts any more. */
  private closing = false;
  /** One write of a record at a time, in order, so a start and an end that race land in order. */
  private readonly saving = new Map<string, Promise<void>>();
  private saves = 0;

  constructor(private readonly d: Driver) {}

  /** Where the records go: AGENTRY_MCP_STATE, else ~/.agentry/mcp. */
  get stateDir(): string {
    const env = this.d.env ?? {};
    return (
      env.AGENTRY_MCP_STATE ??
      process.env.AGENTRY_MCP_STATE ??
      join(env.HOME ?? process.env.HOME ?? homedir(), ".agentry", "mcp")
    );
  }

  private get recordsDir(): string {
    return join(this.stateDir, "runs");
  }

  newId(): string {
    return randomBytes(6).toString("hex");
  }

  /**
   * Starts a run. A blocking one is ended with this server (close); a
   * detached one is left to run when this process ends.
   */
  async start(o: StartOptions): Promise<Held> {
    const id = o.id ?? this.newId();
    if (!/^[0-9a-f]{12}$/.test(id))
      throw new Error(`run id ${JSON.stringify(id)} is not one this server makes`);
    await mkdir(this.recordsDir, { recursive: true, mode: 0o700 });
    const record: RunRecord = {
      id,
      tool: o.tool,
      what: o.what,
      detached: o.detached,
      startedAt: new Date().toISOString(),
      state: "running",
      ...(o.outDir
        ? { outDir: o.outDir, resultBefore: await stamp(join(o.outDir, "result.json")) }
        : {}),
    };
    if (this.closing) throw new Error("the server is closing; nothing was started");
    const held: Held = { record, progress: [], lines: 0, done: Promise.resolve({ content: [] }) };
    this.held.set(id, held);
    const settle = async (r: CliResult) => {
      record.raw = toToolResult(o.tool, r);
      record.endedAt = new Date().toISOString();
      record.state = record.cancelRequested ? "cancelled" : "ended";
      if (r.timedOut) record.timedOut = true;
      if (!record.outDir) {
        const out = outDirOf(record.raw);
        if (out) record.outDir = out;
      }
      held.cancel = undefined;
      await this.save(record);
      await o.onEnd?.();
      return record.raw;
    };
    held.done = this.spawn(o, held).then(settle);
    // The record is written once the process is started, pid included.
    if (record.pid) record.pidStart = await processStart(record.pid);
    await this.save(record);
    return held;
  }

  /**
   * Ends every blocking run this server holds, as the host's cancel does,
   * and waits for each one's teardown; its grace bounds the wait. Detached
   * runs go on. No run starts after this.
   */
  async close(): Promise<void> {
    this.closing = true;
    const waited = [...this.held.values()].filter(
      (h) => !h.record.detached && h.record.state === "running",
    );
    await Promise.allSettled(
      waited.map(async (h) => {
        await this.cancel(h.record.id);
        await h.done;
      }),
    );
  }

  private spawn(o: StartOptions, held: Held): Promise<CliResult> {
    const { record } = held;
    const stdoutFile = join(this.recordsDir, `${record.id}.stdout`);
    const logFile = join(this.recordsDir, `${record.id}.log`);
    record.stdoutFile = stdoutFile;
    record.logFile = logFile;
    const out = openSync(stdoutFile, "w", 0o600);
    const log = openSync(logFile, "w", 0o600);
    const defaults = this.d.defaults;
    let child;
    try {
      child = spawn(this.d.bin, o.argv, {
        cwd: defaults.cwd,
        env: { ...process.env, ...defaults.env },
        stdio: ["ignore", out, log],
        // On Windows a process group of its own is a console window of its
        // own, which only a run that outlives this server is given.
        detached: o.detached || process.platform !== "win32",
      });
    } finally {
      // The child holds its own copies of the two descriptors.
      closeSync(out);
      closeSync(log);
    }
    if (o.detached) child.unref();
    record.pid = child.pid;
    const narration = o.detached
      ? undefined
      : followLines(logFile, (line) => {
          held.lines += 1;
          held.progress.push(line);
          if (held.progress.length > PROGRESS_LINES) held.progress.shift();
          o.onStderrLine?.(line);
        });
    return new Promise<CliResult>((resolveResult) => {
      let ended: "timeout" | "cancel" | undefined;
      let dropHardKill = () => {};
      const end = (why: "timeout" | "cancel") => {
        if (ended) return;
        ended = why;
        dropHardKill = interrupt(child, o.graceMs);
      };
      const timer =
        o.timeoutMs > 0
          ? setTimeout(() => {
              end("timeout");
            }, o.timeoutMs)
          : undefined;
      held.cancel = () => end("cancel");
      // The timer must not keep this process alive for a run meant to outlive it.
      if (o.detached) timer?.unref();
      child.on("error", (err) => {
        if (timer) clearTimeout(timer);
        narration?.();
        resolveResult({ code: -1, stdout: "", stderr: "", spawnError: err.message });
      });
      child.on("close", async (code, signal) => {
        if (timer) clearTimeout(timer);
        dropHardKill();
        narration?.();
        const stdout = await readFile(stdoutFile, "utf8").catch(() => "");
        const stderr = await readFile(logFile, "utf8").catch(() => "");
        if (ended && (signal || code === null)) {
          resolveResult({
            code: -1,
            stdout,
            stderr,
            spawnError:
              `${ended === "timeout" ? `timed out after ${o.timeoutMs}ms` : "was cancelled"} and was killed; ` +
              `SIGINT went unanswered for ${o.graceMs}ms, so the CLI's teardown may not have run — check for leftover agentry-* containers`,
          });
        } else if (ended) {
          resolveResult({
            code: code ?? -1,
            stdout,
            stderr,
            ...(ended === "timeout" ? { timedOut: true } : { cancelled: true }),
          });
        } else if (signal)
          resolveResult({ code: -1, stdout, stderr, spawnError: `killed by ${signal}` });
        else resolveResult({ code: code ?? -1, stdout, stderr });
      });
    });
  }

  /**
   * Asks a run to stop: SIGINT to the CLI, so its teardown runs and it
   * writes its envelope; SIGKILL after the grace if it is still there. A run
   * an earlier server started is read from its files first; one still going
   * gets the SIGINT by its process id, only while that is still the process
   * the record names, and only once, since a second one ends the CLI before
   * its teardown is done.
   */
  async cancel(id: string): Promise<RunStatus | undefined> {
    const held = this.held.get(id);
    if (held) {
      if (held.record.state === "running") {
        held.record.cancelRequested = true;
        held.cancel?.();
        await this.save(held.record);
      }
      return this.status(id);
    }
    const s = await this.status(id);
    if (!s || s.record.state !== "running" || s.record.cancelRequested) return s;
    const { record } = s;
    if (!record.pid || (await holderOf(record)) !== "the run") {
      return {
        ...s,
        note:
          "nothing was signalled: a process with the run's id answers, and this computer cannot tell whether it is " +
          `still the run. If it is (process ${record.pid}), the person can end it themselves`,
      };
    }
    record.cancelRequested = true;
    try {
      process.kill(record.pid, "SIGINT");
    } catch {
      // gone between the check and the signal
    }
    await this.save(record);
    return this.status(id);
  }

  /** Waits up to waitMs for the run to leave the running state, then reports it. */
  async waitForEnd(
    id: string,
    waitMs: number,
    signal?: AbortSignal,
  ): Promise<RunStatus | undefined> {
    const until = Date.now() + waitMs;
    for (;;) {
      const s = await this.status(id);
      if (!s || s.record.state !== "running" || Date.now() >= until || signal?.aborted) return s;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /** The run as it stands, from this process when it holds it, else from its record and files. */
  async status(id: string): Promise<RunStatus | undefined> {
    const held = this.held.get(id);
    if (held) {
      return {
        record: held.record,
        progress: held.record.detached
          ? await this.logTail(held.record)
          : { lines: held.lines, tail: held.progress.join("\n") },
      };
    }
    const record = await this.load(id);
    if (!record) return undefined;
    return this.refresh(record);
  }

  /**
   * A record this process did not write: a run still marked running is
   * judged by its files and its process. The files win over a living
   * process, and a process that took the run's id later is not the run's.
   */
  private async refresh(record: RunRecord): Promise<RunStatus> {
    if (record.state !== "running") return { record, progress: await this.logTail(record) };
    const envelope = await this.envelopeOnDisk(record);
    if (envelope) {
      record.raw = toToolResult(record.tool, {
        code: envelope.code,
        stdout: envelope.text,
        stderr: await this.logText(record),
        ...(record.cancelRequested ? { cancelled: true } : {}),
      });
      record.state = record.cancelRequested ? "cancelled" : "ended";
      record.endedAt = envelope.endedAt;
      if (!record.outDir) {
        const out = outDirOf(record.raw);
        if (out) record.outDir = out;
      }
      await this.save(record);
      return { record, progress: await this.logTail(record) };
    }
    if ((await holderOf(record)) !== "nobody") {
      return {
        record,
        progress: await this.logTail(record),
        note: "started by an earlier server process; its process still answers",
      };
    }
    record.state = "lost";
    record.endedAt = new Date().toISOString();
    await this.save(record);
    return {
      record,
      progress: await this.logTail(record),
      note:
        "its process is gone and it wrote no result" +
        (record.outDir ? ` (no result.json under ${record.outDir})` : "") +
        "; `agentry runs` lists the runs under the output directory",
    };
  }

  /** The envelope a run wrote, from its stdout file or its output folder's result.json. */
  private async envelopeOnDisk(
    record: RunRecord,
  ): Promise<{ text: string; code: number; endedAt: string } | undefined> {
    const candidates = [
      ...(record.stdoutFile ? [record.stdoutFile] : []),
      ...(record.outDir ? [join(record.outDir, "result.json")] : []),
    ];
    for (const file of candidates) {
      const text = await readFile(file, "utf8").catch(() => "");
      if (text.trim() === "") continue;
      if (file !== record.stdoutFile && !(await isOwnResult(record, file))) continue;
      let env: unknown;
      try {
        env = JSON.parse(text);
      } catch {
        continue;
      }
      if (!env || typeof env !== "object") continue;
      const e = env as { exitCode?: unknown; status?: unknown };
      const code = typeof e.exitCode === "number" ? e.exitCode : e.status === "ok" ? 0 : 1;
      const endedAt = await stat(file)
        .then((s) => s.mtime.toISOString())
        .catch(() => new Date().toISOString());
      return { text, code, endedAt };
    }
    return undefined;
  }

  private async logText(record: RunRecord): Promise<string> {
    return record.logFile ? readFile(record.logFile, "utf8").catch(() => "") : "";
  }

  private async logTail(record: RunRecord): Promise<{ lines: number; tail: string }> {
    const text = await this.logText(record);
    const lines = text === "" ? 0 : text.trimEnd().split("\n").length;
    return { lines, tail: tail(text) };
  }

  /** Every run on record, newest first; ended records past their keep time are removed. */
  async list(): Promise<RunStatus[]> {
    const names = await readdir(this.recordsDir).catch(() => [] as string[]);
    const out: RunStatus[] = [];
    const seen = new Set<string>();
    for (const name of names) {
      const m = /^([0-9a-f]{12})\.json$/.exec(name);
      if (!m || !m[1]) continue;
      const id = m[1];
      seen.add(id);
      const s = await this.status(id);
      if (!s) continue;
      const endedAt = s.record.endedAt ? Date.parse(s.record.endedAt) : NaN;
      if (
        s.record.state !== "running" &&
        !this.held.has(id) &&
        Date.now() - endedAt > KEEP_RECORDS_MS
      ) {
        await this.forget(s.record);
        continue;
      }
      out.push(s);
    }
    for (const [id, h] of this.held) if (!seen.has(id)) out.push(await this.statusOfHeld(h));
    return out.sort((a, b) => b.record.startedAt.localeCompare(a.record.startedAt));
  }

  private async statusOfHeld(h: Held): Promise<RunStatus> {
    return (
      (await this.status(h.record.id)) ?? { record: h.record, progress: { lines: 0, tail: "" } }
    );
  }

  private async forget(record: RunRecord): Promise<void> {
    for (const f of [join(this.recordsDir, `${record.id}.json`), record.stdoutFile, record.logFile])
      if (f) await rm(f, { force: true }).catch(() => {});
  }

  private async load(id: string): Promise<RunRecord | undefined> {
    if (!/^[0-9a-f]{12}$/.test(id)) return undefined;
    const text = await readFile(join(this.recordsDir, `${id}.json`), "utf8").catch(() => undefined);
    if (text === undefined) return undefined;
    try {
      const r = JSON.parse(text) as RunRecord;
      return r && typeof r === "object" && r.id === id ? r : undefined;
    } catch {
      return undefined;
    }
  }

  /** Writes the record whole, through a rename, so a reader sees one version or the other. */
  private save(record: RunRecord): Promise<void> {
    const text = JSON.stringify(record);
    const prev = this.saving.get(record.id) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        await mkdir(this.recordsDir, { recursive: true, mode: 0o700 });
        const file = join(this.recordsDir, `${record.id}.json`);
        const tmp = `${file}.${process.pid}.${(this.saves += 1)}.tmp`;
        await writeFile(tmp, text, { mode: 0o600 });
        await rename(tmp, file);
      });
    this.saving.set(record.id, next);
    return next;
  }
}

/** A file as it is now, to tell later whether it was written since; "" when there is none. */
async function stamp(file: string): Promise<string> {
  return stat(file)
    .then((s) => `${s.ino} ${s.size} ${s.mtimeMs}`)
    .catch(() => "");
}

/**
 * Whether the result.json in a run's output folder is the run's own: not
 * the one that was there before it. A record with nothing to compare it to
 * (an earlier version's, or a folder known only later) goes by the time.
 */
async function isOwnResult(record: RunRecord, file: string): Promise<boolean> {
  if (record.resultBefore !== undefined) return (await stamp(file)) !== record.resultBefore;
  const written = await stat(file).then(
    (s) => s.mtimeMs,
    () => 0,
  );
  return written >= Date.parse(record.startedAt) - 2000;
}

/**
 * Who holds a run's process id: the run, nobody (no process, or one that
 * started later and was given the id), or somebody nothing here can tell
 * from the run.
 */
async function holderOf(record: RunRecord): Promise<"the run" | "nobody" | "unknown"> {
  if (!record.pid || !alive(record.pid)) return "nobody";
  const now = await processStart(record.pid);
  if (record.pidStart === undefined || now === undefined)
    return alive(record.pid) ? "unknown" : "nobody";
  return now === record.pidStart ? "the run" : "nobody";
}

/**
 * Hands each complete line written to file to onLine, as it is written.
 * Returns a function that reads what is left and stops; called again, it does
 * nothing, since a process that could not start reports both an error and its
 * end.
 */
function followLines(file: string, onLine: (line: string) => void): () => void {
  const fd = openSync(file, "r");
  const chunk = Buffer.alloc(64 << 10);
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const read = () => {
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      const lines = (pending + decoder.write(chunk.subarray(0, n))).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) onLine(line);
    }
  };
  let timer: NodeJS.Timeout | undefined = setInterval(read, FOLLOW_MS);
  return () => {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    read();
    closeSync(fd);
  };
}

/** Whether a process id answers; one that is another user's answers too. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The output folder the CLI's envelope names, when the result is one. */
function outDirOf(r: CallToolResult): string | undefined {
  const first = r.content[0];
  if (!first || first.type !== "text") return undefined;
  try {
    const env = JSON.parse(first.text) as { result?: { outDir?: unknown } };
    return typeof env.result?.outDir === "string" ? env.result.outDir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The output folder a detached run is given when the call names none: the
 * CLI's own layout, ./agentry-out/<ns>-<name>-<id> under the working
 * folder, with this server's run id where the CLI would put its own, so
 * the folder is known before the run ends and `agentry runs` lists it with
 * the rest.
 */
export function defaultOutDir(cwd: string | undefined, ref: string, id: string): string {
  const slug = ref
    .split("@")[0]!
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return join(resolve(cwd ?? process.cwd()), "agentry-out", `${slug || "run"}-${id}`);
}
