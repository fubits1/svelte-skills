/**
 * Frozen harness copies live in directories named harness-copy-<id>. A score
 * report records that name.
 */
export function harnessName(scriptsDir) {
  return scriptsDir.match(/harness-copy-[^/\\]+/)?.[0];
}
