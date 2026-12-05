// agentry_run_export: a finished run written to a file as a trajectory, by
// `agentry runs export`. It writes a file, so it takes the two calls of a
// write: the preview reads the run with `runs show` and names the file, the
// confirm writes it. A CLI without the command is told what to update to.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ALL_FEATURES, checkCli } from "../dist/cli.js";
import { FAKE, connect, envelope, receivedArgv } from "./helpers.js";

const exportRun = (client, args) =>
  client.callTool({ name: "agentry_run_export", arguments: args });
const runsCalls = (argvFile) => receivedArgv(argvFile).filter((a) => a[0] === "runs");

function runFolder() {
  const dir = join(mkdtempSync(join(tmpdir(), "agentry-mcp-export-")), "widget-4f2c9a1e");
  mkdirSync(join(dir, "receipts"), { recursive: true });
  return dir;
}

test("agentry_run_export previews, then writes the run into its folder on the person's yes", async () => {
  const dir = runFolder();
  const writes = join(dir, "..", "writes");
  const { client, argvFile, elicitations } = await connect({ FAKE_WRITES: writes }, {}, "accept");
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === "agentry_run_export");
  assert.equal(tool.annotations.readOnlyHint, false);
  assert.equal(tool.annotations.openWorldHint, false);
  assert.match(tool.description, /v0\.7\.66/);
  assert.match(tool.description, /ATIF v1\.8/);

  const p = await exportRun(client, { run: dir });
  assert.equal(p.isError, undefined, p.content[0].text);
  const preview = JSON.parse(p.content[0].text);
  assert.equal(preview.writes, false);
  assert.equal(preview.operation.run.dir, dir);
  assert.equal(preview.operation.run.runId, "4f2c9a1e77b04d21");
  assert.equal(preview.operation.file, join(dir, "receipts", "trajectory.atif.json"));
  assert.equal(preview.operation.replaces, false);
  assert.deepEqual(runsCalls(argvFile), [["runs", "show", dir, "--json"]]);

  const r = await exportRun(client, { run: dir, confirm: preview.digest });
  assert.equal(r.isError, undefined, r.content[0].text);
  const { json } = envelope(r);
  assert.equal(json.exitClass, "ok");
  assert.equal(json.result.path, join(dir, "receipts", "trajectory.atif.json"));
  assert.equal(json.result.schemaVersion, "ATIF-v1.8");
  assert.equal(json.result.notInRecord.length, 1);
  assert.deepEqual(runsCalls(argvFile).slice(1), [
    ["runs", "show", dir, "--json"],
    ["runs", "export", dir, "--format", "atif", "--json"],
  ]);
  assert.equal(elicitations.length, 1);
  assert.match(
    elicitations[0],
    /Write the run in .* as a trajectory to .*trajectory\.atif\.json\?/,
  );
});

test("a file of the person's is named in the preview, and one already there is said to be replaced", async () => {
  const dir = runFolder();
  const work = mkdtempSync(join(tmpdir(), "agentry-mcp-export-out-"));
  const file = join(work, "t.json");
  writeFileSync(file, "{}");
  const { client, argvFile } = await connect({}, { cwd: work });
  const p = await exportRun(client, { run: dir, out: "t.json" });
  const preview = JSON.parse(p.content[0].text);
  assert.equal(preview.operation.file, file);
  assert.equal(preview.operation.replaces, true);
  assert.match(preview.note, /A file is there already and is replaced/);
  const r = await exportRun(client, { run: dir, out: "t.json", confirm: preview.digest });
  assert.equal(r.isError, undefined, r.content[0].text);
  assert.deepEqual(runsCalls(argvFile).at(-1), [
    "runs",
    "export",
    dir,
    "--format",
    "atif",
    "--out",
    file,
    "--json",
  ]);
});

test("a confirm whose run or file changed since the preview writes nothing", async () => {
  const dir = runFolder();
  const writes = join(dir, "..", "writes");
  const { client, argvFile } = await connect({ FAKE_WRITES: writes });
  const preview = JSON.parse((await exportRun(client, { run: dir })).content[0].text);
  writeFileSync(join(dir, "receipts", "trajectory.atif.json"), "{}");
  const r = await exportRun(client, { run: dir, confirm: preview.digest });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /confirm digest does not match/);
  assert.equal(
    runsCalls(argvFile).filter((a) => a[1] === "export").length,
    0,
    "the CLI was asked to export",
  );
});

test("the person's no writes nothing", async () => {
  const dir = runFolder();
  const { client, argvFile } = await connect({}, {}, "decline");
  const preview = JSON.parse((await exportRun(client, { run: dir })).content[0].text);
  const r = await exportRun(client, { run: dir, confirm: preview.digest });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /the person declined; nothing was done/);
  assert.equal(runsCalls(argvFile).filter((a) => a[1] === "export").length, 0);
});

test("standard output, a flag for a value, and neither id nor run are refused before the CLI runs", async () => {
  const { client, argvFile } = await connect();
  for (const [args, words] of [
    [{ run: "4f2c9a1e", out: "-" }, /written to a file and its path returned/],
    [{ run: "--transcript" }, /must not start with "-"/],
    [{ run: "4f2c9a1e", out: "--json" }, /must not start with "-"/],
    [{}, /give id .* or run/],
  ]) {
    const r = await exportRun(client, args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, words);
  }
  assert.equal(runsCalls(argvFile).length, 0);
});

test("a CLI without the command is told to update to v0.7.66, and the probe tells one from the other", async () => {
  const old = await connect({}, {}, undefined, { ...ALL_FEATURES, runsExport: false });
  const r = await exportRun(old.client, { run: "4f2c9a1e" });
  assert.equal(r.isError, true);
  assert.match(
    r.content[0].text,
    /agentry_run_export: .*no `runs export` command.*v0\.7\.66 or later/,
  );
  assert.equal(runsCalls(old.argvFile).length, 0);

  process.env.FAKE_NO_RUNS_EXPORT = "1";
  let features;
  try {
    ({ features } = await checkCli(FAKE));
  } finally {
    delete process.env.FAKE_NO_RUNS_EXPORT;
  }
  assert.equal(features.runsExport, false);
  assert.equal((await checkCli(FAKE)).features.runsExport, true);
});
