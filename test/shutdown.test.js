// The server's own end: whatever way the host goes away, a run a call waits on
// and an open chat are ended with one interrupt and their teardown runs, even
// when the host kills the server meanwhile; a detached run goes on.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { connect, FAKE } from "./helpers.js";

const ENTRY = new URL("../dist/index.js", import.meta.url).pathname;
const RUN = { ref: "acme/widget", input: "do the thing" };

async function until(what, fn, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const read = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");

function alive(pid) {
  assert.ok(pid > 0, `${pid} is no process id`);
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The server as a host starts it: its own process, spoken to over its standard streams. */
async function serverProcess(t, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentry-mcp-host-"));
  const files = { pid: join(dir, "pid"), torn: join(dir, "torn"), state: join(dir, "state") };
  const child = spawn(process.execPath, [ENTRY], {
    cwd: dir,
    env: {
      ...process.env,
      AGENTRY_BIN: FAKE,
      AGENTRY_MCP_STATE: files.state,
      FAKE_ARGV: join(dir, "argv"),
      FAKE_VERSION: "0.7.99",
      FAKE_RUN_PID: files.pid,
      FAKE_RUN_TORN: files.torn,
      ...env,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    const pid = Number(read(files.pid));
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  });
  const exited = new Promise((resolve) =>
    child.on("exit", (code, signal) => resolve(signal ?? code)),
  );
  const waiting = new Map();
  let text = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    const lines = (text + d).split("\n");
    text = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m.result);
    }
  });
  let ids = 0;
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = ++ids;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0" },
  });
  send({ method: "notifications/initialized" });
  /** Previews the call, confirms it and returns the confirm's answer, which a waited run gives only at its end. */
  const consented = async (name, args) => {
    const p = await request("tools/call", { name, arguments: args });
    const { digest } = JSON.parse(p.content[0].text);
    return { answer: request("tools/call", { name, arguments: { ...args, confirm: digest } }) };
  };
  return { child, exited, files, consented, request };
}

/** A CLI whose `schedule pause` and `setup` take a while and say in the file done how they ended. */
function slowCLI() {
  const dir = mkdtempSync(join(tmpdir(), "agentry-mcp-slow-"));
  const files = {
    bin: join(dir, "agentry"),
    started: join(dir, "started"),
    done: join(dir, "done"),
  };
  writeFileSync(
    files.bin,
    `#!/usr/bin/env bash
case "$1 $2" in
  "schedule pause")
    echo $$ > "${files.started}"; sleep 0.8; echo paused; echo finished >> "${files.done}" ;;
  "setup --json")
    trap 'echo tearing down >&2; echo interrupted >> "${files.done}"; exit 1' INT
    echo $$ > "${files.started}"; for i in $(seq 200); do sleep 0.05; done; echo '{}' ;;
  *) exec "${FAKE}" "$@" ;;
esac
`,
    { mode: 0o755 },
  );
  return files;
}

const ways = {
  SIGTERM: (s) => s.child.kill("SIGTERM"),
  SIGINT: (s) => s.child.kill("SIGINT"),
  "the end of standard input": (s) => s.child.stdin.end(),
  "standard input's end, then two signals": (s) => {
    s.child.stdin.end();
    setTimeout(() => s.child.kill("SIGTERM"), 150);
    setTimeout(() => s.child.kill("SIGTERM"), 300);
  },
};

for (const [way, go] of Object.entries(ways)) {
  test(`${way} ends a run a call waits on with one interrupt, and the server waits for its teardown`, async (t) => {
    const s = await serverProcess(t, { FAKE_RUN_SLEEP: "60", FAKE_RUN_TEARDOWN: "0.8" });
    await s.consented("agentry_run", RUN);
    const pid = Number(await until("the run", () => read(s.files.pid)));
    go(s);
    assert.equal(await s.exited, 0);
    assert.equal(read(s.files.torn), "torn-down");
    assert.equal(alive(pid), false, "the run is still going");
    // A server started later says what became of it.
    const { client } = await connect({ AGENTRY_MCP_STATE: s.files.state });
    const listed = JSON.parse(
      (await client.callTool({ name: "agentry_run_status", arguments: {} })).content[0].text,
    );
    assert.deepEqual(
      listed.runs.map((r) => [r.state, r.exitClass]),
      [["cancelled", "cli"]],
    );
  });
}

test("a server killed while a run tears down does not cut the teardown short", async (t) => {
  const s = await serverProcess(t, { FAKE_RUN_SLEEP: "60", FAKE_RUN_TEARDOWN: "1.5" });
  await s.consented("agentry_run", RUN);
  const pid = Number(await until("the run", () => read(s.files.pid)));
  // What a host does that gives a server little time.
  s.child.stdin.end();
  await new Promise((r) => setTimeout(r, 300));
  s.child.kill("SIGKILL");
  assert.equal(await s.exited, "SIGKILL");
  await until("the run's end", () => !alive(pid));
  assert.equal(read(s.files.torn), "torn-down");
  const { client } = await connect({ AGENTRY_MCP_STATE: s.files.state });
  const { runs } = JSON.parse(
    (await client.callTool({ name: "agentry_run_status", arguments: {} })).content[0].text,
  );
  const one = await client.callTool({
    name: "agentry_run_status",
    arguments: { id: runs[0].id },
  });
  const o = JSON.parse(one.content[0].text);
  assert.equal(o.state, "cancelled");
  assert.equal(o.result.error, "interrupted");
  assert.match(o.progress.tail, /containers removed/);
});

test("a detached run goes on when the server ends", async (t) => {
  const s = await serverProcess(t, { FAKE_RUN_SLEEP: "60" });
  const { answer } = await s.consented("agentry_run", { ...RUN, detach: true });
  assert.equal(JSON.parse((await answer).content[0].text).state, "running");
  const pid = Number(await until("the run", () => read(s.files.pid)));
  s.child.stdin.end();
  assert.equal(await s.exited, 0);
  assert.equal(alive(pid), true);
  assert.equal(read(s.files.torn), "");
});

test("the end of standard input ends an open chat", async (t) => {
  const s = await serverProcess(t);
  const { answer } = await s.consented("agentry_session_start", { ref: "acme/widget" });
  const started = await answer;
  assert.equal(started.isError, undefined, started.content[0].text);
  const pid = Number(await until("the chat", () => read(s.files.pid)));
  assert.equal(alive(pid), true);
  s.child.stdin.end();
  assert.equal(await s.exited, 0);
  assert.equal(alive(pid), false, "the chat is still going");
});

test("the end of standard input lets a short command finish, and its answer goes out", async (t) => {
  const cli = slowCLI();
  const s = await serverProcess(t, { AGENTRY_BIN: cli.bin });
  const answer = s.request("tools/call", {
    name: "agentry_schedule_pause",
    arguments: { id: "y34k0ku5us", action: "pause" },
  });
  await until("the command", () => read(cli.started));
  s.child.stdin.end();
  assert.equal(await s.exited, 0);
  assert.equal(read(cli.done), "finished");
  assert.ok((await answer).content);
});

test("the end of standard input interrupts a command that has a teardown", async (t) => {
  const cli = slowCLI();
  const s = await serverProcess(t, { AGENTRY_BIN: cli.bin });
  void s.request("tools/call", { name: "agentry_setup", arguments: {} });
  await until("the command", () => read(cli.started));
  s.child.stdin.end();
  assert.equal(await s.exited, 0);
  assert.equal(read(cli.done), "interrupted");
});

test("a run whose CLI is gone when it starts is an error, and the server goes on", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "agentry-mcp-gone-"));
  const bin = join(dir, "agentry");
  // Removed by the confirm's last look at this computer, right before the run.
  writeFileSync(
    bin,
    `#!/usr/bin/env bash
case "$1" in doctor) [ -e "${dir}/confirming" ] && rm "${bin}" ;; esac
exec "${FAKE}" "$@"
`,
    { mode: 0o755 },
  );
  const s = await serverProcess(t, { AGENTRY_BIN: bin });
  const p = await s.request("tools/call", { name: "agentry_run", arguments: RUN });
  const { digest } = JSON.parse(p.content[0].text);
  writeFileSync(join(dir, "confirming"), "");
  const r = await s.request("tools/call", {
    name: "agentry_run",
    arguments: { ...RUN, confirm: digest },
  });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /could not run .*ENOENT/);
  const runs = await s.request("tools/call", { name: "agentry_run_status", arguments: {} });
  assert.equal(JSON.parse(runs.content[0].text).runs.length, 1);
});
