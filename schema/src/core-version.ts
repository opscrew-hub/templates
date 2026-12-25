/** A core release's version, such as `0.2.15`. */
export const CORE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Whether `have` is the core release `need` or a later one: never when either is missing or malformed. */
export function coreAtLeast(have: string | undefined, need: string): boolean {
  const parts = (version: string) => CORE_VERSION.exec(version)?.slice(1).map(Number);
  const has = parts(have ?? "");
  const needs = parts(need);
  if (has === undefined || needs === undefined) return false;
  for (const [i, n] of needs.entries()) {
    const h = has[i] ?? 0;
    if (h !== n) return h > n;
  }
  return true;
}
