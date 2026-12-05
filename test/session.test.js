// Interactive sessions over the pty the server owns:
// the start is the run's consent in interactive mode and carries no
// consent flag on the preview; a two-turn conversation with the reply from
// the events receipt; the per-turn timeout leaves the session open; a
// session the CLI ended on idle is reported so on the next send; one
// session at a time; close returns the transcript and the receipts; the
// screen an error quotes has its control sequences stripped while the raw
// stream is kept; the slash commands are not turns.
//
// A session is a child process the server keeps open, and an open child
// keeps the test runner alive. Every test's client is closed after it, pass
// or fail, which closes the server and ends any session still open, so a
// failed assertion fails the run instead of hanging it.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, test } from "node:test";

import { ALL_FEATURES } from "../dist/cli.js";
import { stopSessionsOnClose } from "../dist/session.js";
import { connect as connectServer, receivedArgv, scratchArgv } from "./helpers.js";

const clients = [];

// A turn that stays in flight until a steer has been answered (30 s at most),
// so a steer test never depends on how fast the host runs the turn.
const HOLD_TURN = { FAKE_TURN_DELAY: "30", FAKE_TURN_UNTIL_STEER: "1" };

async function connect(env) {
  const c = await connectServer(env);
  // As the entry point does: closing the transport ends the open chat.
  stopSessionsOnClose(c.driver);
  clients.push(c.client);
  return c;
}

afterEach(async () => {
  while (clients.length) await clients.pop().close();
});

/**
 * The argv the session's CLI was launched with. The start returns once the
 * process is spawned, which can be before the CLI has recorded its argv, so
 * this waits for that record rather than reading the file once.
 */
async function launchArgv(argvFile) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const last = receivedArgv(argvFile).at(-1);
    if (last?.includes("--session-protocol")) return last;
    if (Date.now() > deadline)
      assert.fail(`the session's CLI recorded no launch argv; last: ${last}`);
    await sleep(25);
  }
}

/**
 * Waits until the fake CLI process, whose id it recorded in pidFile, has
 * exited, then gives the server's event loop (this one: the server runs in
 * the test process) time to read what the process left in its pipes and to
 * see it exit. Neither the idle clock nor the start-up of a loaded host is a
 * duration a test can sleep through.
 */
async function processExited(pidFile) {
  const deadline = Date.now() + 15_000;
  let pid;
  for (;;) {
    if (pid === undefined) {
      try {
        pid = Number(readFileSync(pidFile, "utf8")) || undefined;
      } catch {
        // not written yet
      }
    }
    if (pid !== undefined) {
      try {
        process.kill(pid, 0);
      } catch (err) {
        if (err.code === "ESRCH") break;
      }
    }
    if (Date.now() > deadline) assert.fail(`the session's CLI did not exit; pid ${pid}`);
    await sleep(25);
  }
  await sleep(100);
}

/**
 * Waits until the session's CLI has begun its turns-th turn, read from its
 * events receipt, so a steer is sent while that turn is in flight however
 * slowly the host starts it.
 */
async function turnStarted(argvFile, turns = 1) {
  const argv = await launchArgv(argvFile);
  const events = join(argv[argv.indexOf("--out") + 1], "receipts", "events.ndjson");
  const deadline = Date.now() + 15_000;
  for (;;) {
    let text = "";
    try {
      text = readFileSync(events, "utf8");
    } catch {
      // not written yet
    }
    if ((text.match(/"user_turn"/g) ?? []).length >= turns) return;
    if (Date.now() > deadline) assert.fail(`the session began no turn ${turns}`);
    await sleep(25);
  }
}

async function call(client, name, args) {
  return client.callTool({ name, arguments: args });
}

async function startSession(client, extra = {}) {
  const args = { ref: "acme/widget", ...extra };
  const p = await call(client, "agentry_session_start", args);
  assert.equal(p.isError, undefined, p.content[0].text);
  const preview = JSON.parse(p.content[0].text);
  assert.equal(preview.writes, false);
  assert.equal(preview.plan.mode, "interactive");
  const s = await call(client, "agentry_session_start", { ...args, confirm: preview.digest });
  assert.equal(s.isError, undefined, s.content[0].text);
  return { preview, session: JSON.parse(s.content[0].text) };
}

test("a two-turn session: the preview, the protocol over pipes, replies from fd 3, close with the record", async () => {
  const { client, argvFile } = await connect();
  const { session } = await startSession(client);
  assert.match(session.sessionId, /^s-/);
  assert.equal(session.ref, "acme/widget@1.0.0");
  assert.equal(session.mode, "interactive");
  assert.equal(session.launched, true);
  const started = await launchArgv(argvFile);
  const argv = receivedArgv(argvFile);
  assert.deepEqual(argv[0].slice(0, 6), [
    "run",
    "acme/widget",
    "--plan",
    "--json",
    "--mode",
    "interactive",
  ]);
  assert.ok(!argv[0].includes("--yes") && !argv[0].includes("--allow-unsigned"));
  assert.deepEqual(started.slice(0, 4), ["run", "acme/widget@1.0.0", "--mode", "interactive"]);
  assert.ok(started.includes("--output-format") && started.includes("--session-protocol"));
  assert.ok(started.includes("--out") && started.includes("--yes"));

  const t1 = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "what is in the note?",
  });
  assert.equal(t1.isError, undefined, t1.content[0].text);
  const turn1 = JSON.parse(t1.content[0].text);
  assert.equal(turn1.reply, "echo: what is in the note?");
  assert.deepEqual(turn1.toolCalls, ["fs_read"]);
  assert.equal(turn1.usage.inputTokens, 10);
  assert.equal(turn1.ended, undefined);

  const t2 = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "and\nthe second line?",
  });
  const turn2 = JSON.parse(t2.content[0].text);
  assert.equal(turn2.reply, "echo: and\nthe second line?", "multiline text stays JSON data");

  const c = await call(client, "agentry_session_close", { sessionId: session.sessionId });
  assert.equal(c.isError, undefined, c.content[0].text);
  const closed = JSON.parse(c.content[0].text);
  assert.equal(closed.reason, "finished");
  assert.equal(closed.exitCode, 0);
  assert.equal(closed.forced, false);
  assert.equal(closed.status, "ok");
  assert.equal(closed.result, "final: finished");
  assert.ok(existsSync(closed.transcript), "the transcript is where close says");
  assert.match(readFileSync(closed.transcript, "utf8"), /what is in the note\?/);
  assert.equal(closed.receiptsDir, `${closed.outDir}/receipts`);
  assert.ok(existsSync(closed.cliLog));
});

test("close without finish sends /quit; the reason says so", async () => {
  const { client } = await connect();
  const { session } = await startSession(client);
  const c = await call(client, "agentry_session_close", {
    sessionId: session.sessionId,
    finish: false,
  });
  assert.equal(JSON.parse(c.content[0].text).reason, "quit");
});

test("one session at a time: a second start is refused naming the open one; send and close need the right id", async () => {
  const { client } = await connect();
  const { session } = await startSession(client);
  const again = await call(client, "agentry_session_start", { ref: "acme/widget" });
  assert.equal(again.isError, true);
  assert.match(
    again.content[0].text,
    new RegExp(`session ${session.sessionId} .* is open; one session at a time`),
  );
  const wrong = await call(client, "agentry_session_send", { sessionId: "s-nope", text: "hi" });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /the open session is/);
  await call(client, "agentry_session_close", { sessionId: session.sessionId });
  const none = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "hi",
  });
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /no session is open/);
  // And a new one can start now.
  const { session: next } = await startSession(client);
  assert.notEqual(next.sessionId, session.sessionId);
  await call(client, "agentry_session_close", { sessionId: next.sessionId });
});

test("a session the CLI ended on idle is reported closed on the next send, with the reason", async () => {
  const pidFile = scratchArgv();
  const { client } = await connect({ FAKE_SESSION_IDLE: "1", FAKE_SESSION_PID: pidFile });
  const { session } = await startSession(client);
  // The idle clock starts when the CLI does, which can be well after the
  // start returns on a loaded host: wait for the CLI to have ended.
  await processExited(pidFile);
  const r = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "still there?",
  });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /ended \(idle_timeout\); nothing was sent/);
  const c = await call(client, "agentry_session_close", { sessionId: session.sessionId });
  const closed = JSON.parse(c.content[0].text);
  assert.equal(closed.reason, "idle_timeout");
  assert.equal(closed.status, "ok");
});

test("a turn past its timeout leaves the session open; the next send waits for that late reply and holds its own text back", async () => {
  const { client } = await connect({ FAKE_TURN_DELAY: "2" });
  const { session } = await startSession(client);
  const slow = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "slow one",
    turnTimeoutSeconds: 1,
  });
  assert.equal(slow.isError, true);
  assert.match(slow.content[0].text, /no reply to "slow one" within 1s; the session is still open/);
  // The chat is still on "slow one": this send is not typed into it.
  const held = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "next",
    turnTimeoutSeconds: 10,
  });
  assert.equal(held.isError, undefined, held.content[0].text);
  const late = JSON.parse(held.content[0].text);
  assert.equal(late.sent, false);
  assert.equal(late.lateReplyTo, "slow one");
  assert.equal(late.reply, "echo: slow one");
  const next = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "next",
    turnTimeoutSeconds: 10,
  });
  const turn = JSON.parse(next.content[0].text);
  assert.equal(turn.sent, true);
  assert.equal(turn.reply, "echo: next");
  const c = await call(client, "agentry_session_close", { sessionId: session.sessionId });
  // Two turns were taken by the chat, no more: "next" was typed once.
  assert.equal(
    (readFileSync(JSON.parse(c.content[0].text).transcript, "utf8").match(/"user_turn"/g) ?? [])
      .length,
    2,
  );
});

test("a startup failure is reported by send and close after process launch", async () => {
  const pidFile = scratchArgv();
  const { client } = await connect({ FAKE_SESSION_FAIL_START: "1", FAKE_SESSION_PID: pidFile });
  const { session } = await startSession(client);
  // The CLI stops right after it starts, which can be well after the start
  // returns on a loaded host: wait for the CLI to have exited.
  await processExited(pidFile);
  const sent = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "hello",
  });
  assert.equal(sent.isError, true);
  assert.match(sent.content[0].text, /CLI exited 13.*gateway image/s);
  const closed = JSON.parse(
    (await call(client, "agentry_session_close", { sessionId: session.sessionId })).content[0].text,
  );
  assert.equal(closed.exitCode, 13);
});

test("the chat's own commands are not turns; an empty turn is refused; the preview never carries a consent flag", async () => {
  const { client, argvFile } = await connect({ FAKE_RUN_ATTEST: "unsigned" });
  const p = await call(client, "agentry_session_start", { ref: "acme/widget" });
  const preview = JSON.parse(p.content[0].text);
  assert.equal(preview.unsigned, true);
  const noAccept = await call(client, "agentry_session_start", {
    ref: "acme/widget",
    confirm: preview.digest,
  });
  assert.equal(noAccept.isError, true);
  assert.match(noAccept.content[0].text, /acceptUnsigned: true/);
  const s = await call(client, "agentry_session_start", {
    ref: "acme/widget",
    confirm: preview.digest,
    acceptUnsigned: true,
  });
  assert.equal(s.isError, undefined, s.content[0].text);
  const id = JSON.parse(s.content[0].text).sessionId;
  for (const text of ["   ", ""]) {
    const r = await call(client, "agentry_session_send", { sessionId: id, text });
    assert.equal(r.isError, true);
  }
  for (const text of ["/finish", "hi\n/add /home/me/.ssh/id_rsa", "hi\u001b"]) {
    const r = await call(client, "agentry_session_send", { sessionId: id, text });
    assert.equal(r.isError, undefined, r.content[0].text);
    assert.equal(JSON.parse(r.content[0].text).reply, `echo: ${text}`);
  }
  const argv = receivedArgv(argvFile);
  for (const a of argv)
    if (a.includes("--plan")) assert.ok(!a.includes("--yes") && !a.includes("--allow-unsigned"));
  assert.ok(argv.at(-1).includes("--allow-unsigned"));
  await call(client, "agentry_session_close", { sessionId: id });
});

test("a run preview's digest does not confirm a session: the mode is in the facts", async () => {
  const { client } = await connect({ FAKE_RUN_ATTEST: "unsigned" });
  const runPreview = JSON.parse(
    (await call(client, "agentry_run", { ref: "acme/widget" })).content[0].text,
  );
  const cross = await call(client, "agentry_session_start", {
    ref: "acme/widget",
    confirm: runPreview.digest,
    acceptUnsigned: true,
  });
  assert.equal(cross.isError, true);
  assert.match(cross.content[0].text, /digest does not match/);
});

test("no session result carries a secret value from the server's environment", async () => {
  const { client } = await connect({ OPENAI_API_KEY: "sk-leak-me", AGENTRY_TOKEN: "agy_leak_me" });
  const { preview, session } = await startSession(client);
  const t = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "hello",
  });
  const c = await call(client, "agentry_session_close", { sessionId: session.sessionId });
  for (const r of [
    JSON.stringify(preview),
    JSON.stringify(session),
    t.content[0].text,
    c.content[0].text,
  ]) {
    assert.doesNotMatch(r, /sk-leak-me|agy_leak_me/);
  }
});

test("a steer joins the turn in flight: taken while a turn is past its limit, and the turn's reply is still collected", async () => {
  const { client } = await connect(HOLD_TURN);
  const { session } = await startSession(client);
  const id = session.sessionId;
  const slow = await call(client, "agentry_session_send", {
    sessionId: id,
    text: "slow one",
    turnTimeoutSeconds: 1,
  });
  assert.equal(slow.isError, true);
  const steer = await call(client, "agentry_session_steer", {
    sessionId: id,
    text: "  and the date too\n",
  });
  assert.equal(steer.isError, undefined, steer.content[0].text);
  const taken = JSON.parse(steer.content[0].text);
  assert.equal(taken.steered, true);
  assert.match(taken.note, /collect the turn's reply with agentry_session_send/);
  // The turn's own events were kept while the steer read the stream: the
  // late reply has its tool call and its usage, and what the steer added.
  const held = await call(client, "agentry_session_send", {
    sessionId: id,
    text: "next",
    turnTimeoutSeconds: 10,
  });
  assert.equal(held.isError, undefined, held.content[0].text);
  const late = JSON.parse(held.content[0].text);
  assert.equal(late.lateReplyTo, "slow one");
  assert.equal(late.reply, "echo: slow one + and the date too");
  assert.deepEqual(late.toolCalls, ["fs_read"]);
  assert.equal(late.usage.inputTokens, 10);
  assert.deepEqual(late.errors, []);
  const c = await call(client, "agentry_session_close", { sessionId: id });
  const transcript = readFileSync(JSON.parse(c.content[0].text).transcript, "utf8");
  assert.match(transcript, /"kind": "steer", "text": "and the date too"/);
});

test("a steer while another call waits on the turn is answered there, and that turn's reply is its own", async () => {
  const { client, argvFile } = await connect(HOLD_TURN);
  const { session } = await startSession(client);
  const id = session.sessionId;
  const turn = call(client, "agentry_session_send", {
    sessionId: id,
    text: "long one",
    turnTimeoutSeconds: 30,
  });
  await turnStarted(argvFile);
  const steer = await call(client, "agentry_session_steer", { sessionId: id, text: "more" });
  assert.equal(steer.isError, undefined, steer.content[0].text);
  const reply = JSON.parse((await turn).content[0].text);
  assert.equal(reply.reply, "echo: long one + more");
  assert.deepEqual(reply.errors, []);
  await call(client, "agentry_session_close", { sessionId: id, finish: false });
});

test("a steer the session cannot take is a tool error that says why, and the turn goes on", async () => {
  for (const [how, says] of [
    ["cannot", /harness takes a message only between turns .*docker-agent/],
    [
      "old-cli",
      /installed CLI does not know the steer command, which needs CLI v0\.7\.56 or later/,
    ],
    [
      "cap",
      /the session refused the message \(steer_refused\): the session's limit of 3 messages is reached/,
    ],
  ]) {
    const { client, argvFile } = await connect({ ...HOLD_TURN, FAKE_STEER: how });
    const { session } = await startSession(client);
    const id = session.sessionId;
    const turn = call(client, "agentry_session_send", {
      sessionId: id,
      text: "long one",
      turnTimeoutSeconds: 30,
    });
    await turnStarted(argvFile);
    const steer = await call(client, "agentry_session_steer", { sessionId: id, text: "more" });
    assert.equal(steer.isError, true, how);
    assert.match(steer.content[0].text, says, how);
    // The refusal was the steer's: the turn is answered, with no error of its own.
    const reply = JSON.parse((await turn).content[0].text);
    assert.equal(reply.reply, "echo: long one", how);
    assert.deepEqual(reply.errors, [], how);
    await call(client, "agentry_session_close", { sessionId: id, finish: false });
    await clients.pop().close();
  }
});

test("a steer with no turn in flight, an empty one and one to no session are refused before or by the CLI", async () => {
  const { client } = await connect();
  const none = await call(client, "agentry_session_steer", { sessionId: "s-none", text: "x" });
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /no session is open/);
  const { session } = await startSession(client);
  const id = session.sessionId;
  const idle = await call(client, "agentry_session_steer", { sessionId: id, text: "too early" });
  assert.equal(idle.isError, true);
  assert.match(
    idle.content[0].text,
    /no turn is in flight on session .*send the text with agentry_session_send/,
  );
  const empty = await call(client, "agentry_session_steer", { sessionId: id, text: "  " });
  assert.equal(empty.isError, true);
  assert.match(empty.content[0].text, /text must not be empty/);
  // The session is unharmed: a turn after the refusals is answered.
  const t = await call(client, "agentry_session_send", { sessionId: id, text: "hello" });
  assert.equal(JSON.parse(t.content[0].text).reply, "echo: hello");
  await call(client, "agentry_session_close", { sessionId: id, finish: false });
});

test("the tool list includes the updated surface", async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  assert.equal(tools.length, 55);
  assert.ok(tools.find((t) => t.name === "agentry_agent_steer"));
  assert.ok(tools.find((t) => t.name === "agentry_session_steer"));
  assert.ok(tools.find((t) => t.name === "agentry_session_start"));
  assert.ok(tools.find((t) => t.name === "agentry_run_show"));
  assert.ok(tools.find((t) => t.name === "agentry_run_export"));
});

test("a session on a runhost: the runhost's doctor is the readiness, the launch carries --on, and a turn and close work as here", async () => {
  const { client, argvFile } = await connect();
  const { preview, session } = await startSession(client, { on: "lab" });
  assert.equal(preview.readiness.checked, "the remote runhost lab");
  assert.match(preview.summary, /Where: the remote runhost lab/);
  const started = await launchArgv(argvFile);
  const i = started.indexOf("--on");
  assert.ok(i > 0 && started[i + 1] === "lab", started.join(" "));
  const t1 = await call(client, "agentry_session_send", {
    sessionId: session.sessionId,
    text: "hello",
  });
  assert.equal(t1.isError, undefined, t1.content[0].text);
  assert.equal(JSON.parse(t1.content[0].text).reply, "echo: hello");
  const c = await call(client, "agentry_session_close", { sessionId: session.sessionId });
  assert.equal(c.isError, undefined, c.content[0].text);
});

test("a CLI that cannot run a session on a runhost is told to update before anything is planned", async () => {
  const { client, argvFile } = await connectServer({}, {}, undefined, {
    ...ALL_FEATURES,
    runhostSessions: false,
  });
  clients.push(client);
  const r = await call(client, "agentry_session_start", { ref: "acme/widget", on: "lab" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /cannot run a session on a remote runhost/);
  assert.ok(!receivedArgv(argvFile).some((a) => a[0] === "run"), "nothing was planned");
});
