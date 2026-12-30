/**
 * What the registry's check of an MCP server version found, in plain words.
 *
 * The registry answers with a status word. Two of them mean the same thing, that
 * no known advisory named the version when it was last checked: `not_affected`,
 * and `safe` from a registry of an earlier release. Neither is a verdict on the
 * server, and "safe" is a word a model repeats to a person, so the words go
 * beside the raw answer. They are the CLI's own.
 */

/** The operation whose answer this reads. */
export const SERVER_SCAN_ACTION = "getMcpServerScan";

/** The words for one answer; undefined when it is not a scan record. */
export function advisoryWords(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const { status, advisories, lastCheckedAt } = data as Record<string, unknown>;
  if (typeof status !== "string") return undefined;

  switch (status) {
    case "not_affected":
    case "safe": {
      const day =
        typeof lastCheckedAt === "string" ? /^\d{4}-\d{2}-\d{2}/.exec(lastCheckedAt) : null;
      return `no known advisories${day ? ` (checked ${day[0]})` : ""}`;
    }
    case "vulnerable":
      return "known advisories";
    case "error":
      return Array.isArray(advisories) && advisories.length > 0
        ? "the registry's last lookup failed; it last knew advisories"
        : "the registry's last lookup failed; it knows no advisories";
    default:
      // Never read as an all-clear: a word this server does not know may mean
      // anything.
      return `an answer this server does not know (${JSON.stringify(status.slice(0, 40))})`;
  }
}
