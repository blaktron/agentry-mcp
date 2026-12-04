// agentry_run_show: the CLI's report of a finished run, passed through. A run
// this server started is shown from its own output folder, any other by what
// the CLI takes (a folder, or an id or name under a directory); a run still
// under way, an unknown id, and both or neither of id and run are refused
// before the CLI runs, and a CLI without the command is told what to update to.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { connect, envelope, receivedArgv } from "./helpers.js";

const show = (client, args) => client.callTool({ name: "agentry_run_show", arguments: args });
const shows = (argvFile) => receivedArgv(argvFile).filter((a) => a[0] === "runs");

async function finishedRunId(client, out) {
  const p = await client.callTool({
    name: "agentry_run",
    arguments: { ref: "acme/widget", input: "do the thing" },
  });
  const { digest } = JSON.parse(p.content[0].text);
  const r = await client.callTool({
    name: "agentry_run",
    arguments: { ref: "acme/widget", input: "do the thing", confirm: digest },
  });
  assert.equal(r.isError, undefined, r.content[0].text);
  const listed = await client.callTool({ name: "agentry_run_status", arguments: {} });
  const { runs } = JSON.parse(listed.content[0].text);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].outDir, out);
  return runs[0].id;
}

test("agentry_run_show passes the CLI's report through for a run folder, read-only", async () => {
  const { client, argvFile } = await connect();
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "agentry_run_show");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.openWorldHint, false);
  assert.match(tool.description, /v0\.7\.65/);
  const r = await show(client, { run: "/work/agentry-out/widget-1" });
  const { json } = envelope(r);
  assert.equal(json.exitClass, "ok");
  assert.equal(json.result.agentry, "run-report/v1");
  assert.equal(json.result.run.dir, "/work/agentry-out/widget-1");
  assert.deepEqual(shows(argvFile), [["runs", "show", "/work/agentry-out/widget-1", "--json"]]);
});

test("a run's id or name is looked up under dir", async () => {
  const { client, argvFile } = await connect();
  const r = await show(client, { run: "4f2c9a1e", dir: "/work/agentry-out" });
  assert.equal(r.isError, undefined);
  assert.deepEqual(shows(argvFile), [
    ["runs", "show", "4f2c9a1e", "--dir", "/work/agentry-out", "--json"],
  ]);
});

test("an id of a run this server started shows that run's output folder", async () => {
  const out = mkdtempSync(join(tmpdir(), "agentry-mcp-show-"));
  const { client, argvFile } = await connect({ FAKE_RUN_OUT: out });
  const id = await finishedRunId(client, out);
  const r = await show(client, { id });
  assert.equal(r.isError, undefined, r.content[0].text);
  assert.equal(envelope(r).json.result.run.dir, out);
  assert.deepEqual(shows(argvFile), [["runs", "show", out, "--json"]]);
});

test("an id with no run on record is refused without calling the CLI", async () => {
  const { client, argvFile } = await connect();
  const r = await show(client, { id: "0123456789ab" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /no run "0123456789ab" is on record here/);
  assert.equal(shows(argvFile).length, 0);
});

test("neither id nor run, or both, is refused naming the two", async () => {
  const { client, argvFile } = await connect();
  const none = await show(client, {});
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /give id .* or run/);
  const both = await show(client, { id: "0123456789ab", run: "x" });
  assert.equal(both.isError, true);
  assert.match(both.content[0].text, /not both/);
  const dirWithId = await show(client, { id: "0123456789ab", dir: "d" });
  assert.equal(dirWithId.isError, true);
  assert.match(dirWithId.content[0].text, /dir goes with run/);
  assert.equal(shows(argvFile).length, 0);
});

test("a value that looks like a flag is refused before the CLI runs", async () => {
  const { client, argvFile } = await connect();
  const r = await show(client, { run: "--transcript" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /must not start with "-"/);
  assert.equal(shows(argvFile).length, 0);
});

test("a CLI without the command is told to update to v0.7.65", async () => {
  const { client } = await connect({ FAKE_NO_RUNS_SHOW: "1" });
  const r = await show(client, { run: "4f2c9a1e" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /agentry_run_show: .*no `runs show` command.*v0\.7\.65 or later/);
});

test("a failure of the CLI comes back as a tool error with its words", async () => {
  const words = 'no run "nope" under agentry-out: agentry runs lists them';
  const { client } = await connect({ FAKE_RUNS_SHOW_FAIL: words });
  const r = await show(client, { run: "nope" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /the CLI exited 2 \(usage\)/);
  assert.ok(r.content[0].text.includes(words));
});
