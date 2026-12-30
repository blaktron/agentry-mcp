/**
 * What tells a process from a later one that was given its id: when it
 * started, as the system counts it. A process id alone names whatever holds
 * it now, so nothing is signalled on an id a file holds without this.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

/**
 * The start of the process pid, as a string that is the same each time it
 * is read and differs for another process; undefined when there is no such
 * process, or where the system has no way to say it.
 */
export async function processStart(pid: number): Promise<string | undefined> {
  if (process.platform === "linux") {
    const [stat, boot] = await Promise.all([
      readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""),
      readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => ""),
    ]);
    // The second field is the command in parentheses, which may hold spaces
    // and parentheses of its own; the start time is the 22nd field.
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    return ticks ? `${boot.trim()} ${ticks}` : undefined;
  }
  if (process.platform === "win32") return undefined;
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-o", "lstart=", "-p", String(pid)],
      // The same words whatever the language and the time zone are by then.
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000 },
      (err, stdout) => resolve(err ? undefined : stdout.trim() || undefined),
    );
  });
}
