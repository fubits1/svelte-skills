import { containsCredential, protectCli, redactText, writeDiagnostic } from "./shared/redaction.mjs";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { sanitize, storyNameFromExport } from "storybook/internal/csf";

import {
  changedQueries,
  deriveWidths,
  selectedWidths,
} from "./plan/breakpoints.mjs";

import {
  caseKey,
  requiresAccessProof,
  validAccessIntent,
} from "./shared/evidence.mjs";

protectCli(import.meta.main);

const [manifestFile, planFile, ...indexFiles] = process.argv.slice(2);
assert(
  planFile,
  "Usage: node plan.mjs MANIFEST NEW_PLAN [BASE_INDEX CANDIDATE_INDEX]",
);
const relativePrefix = /^\.\//;
const identifier = /^[a-z0-9][a-z0-9-]*$/;
const planOrigin = "http://localhost";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const manifest = read(manifestFile);
const indexedStories = indexFiles.flatMap((file) =>
  Object.values(read(file).entries),
);
const cases = [];
const ids = new Set();

function checkKeys(object, allowed) {
  assert(
    object && typeof object === "object" && !Array.isArray(object),
    "Expected an object",
  );
  for (const key of Object.keys(object))
    assert(allowed.includes(key), "Unexpected field: " + key);
}

function hasStrings(values) {
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    values.every((value) => typeof value === "string" && value.trim())
  );
}

function matchesExport(story, name) {
  if (story.exportName) return story.exportName === name;

  return story.id.split("--").at(-1) === sanitize(storyNameFromExport(name));
}

function selectedStories(entry) {
  assert(
    indexFiles.length === 2,
    "Supply saved base and candidate Storybook index.json files",
  );
  assert(
    typeof entry.file === "string" && entry.file.length,
    "Story needs file",
  );
  assert(
    Object.hasOwn(entry, "exports") !== Object.hasOwn(entry, "tag"),
    "Select exports or a tag",
  );
  if ("exports" in entry) assert(hasStrings(entry.exports), "Expected nonempty export names");
  if ("tag" in entry) {
    assert(
      typeof entry.tag === "string" && entry.tag.trim(),
      "Expected tag name",
    );
  }

  const stories = indexedStories.filter(
    (story) =>
      story.type === "story" &&
      story.importPath.replace(relativePrefix, "") === entry.file,
  );
  const selected = entry.exports
    ? entry.exports.flatMap((name) => {
        const matches = stories.filter((story) => matchesExport(story, name));
        assert(matches.length, entry.file + " has no indexed export " + name);
        return matches;
      })
    : stories.filter((story) => story.tags?.includes(entry.tag));
  assert(selected.length, "Empty story selection: " + entry.id);
  const visual = selected.filter(
    (story) => !story.tags?.includes("logic-only"),
  );
  const storyIds = [...new Set(visual.map((story) => story.id))].sort(
    (left, right) => left.localeCompare(right, "en"),
  );
  return storyIds.map((id) => ({
    suffix: "--" + id,
    path: "/iframe.html?viewMode=story&id=" + encodeURIComponent(id),
  }));
}

function isLocalPath(path) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//")
  ) {
    return false;
  }
  if (path.includes("\\") || path.trim() !== path) return false;

  return new URL(path, planOrigin).origin === planOrigin;
}

function checkSteps(steps) {
  assert(Array.isArray(steps) && steps.length, "State needs ordered steps");
  for (const step of steps) {
    const fields = {
      click: [],
      hover: [],
      openModal: [],
      waitFor: [],
      fill: ["value"],
      scroll: ["top", "left"],
    };
    assert(
      Object.hasOwn(fields, step.action),
      "Unknown action: " + step.action,
    );
    checkKeys(step, ["action", "selector", ...fields[step.action]]);
    assert(
      typeof step.selector === "string" && step.selector.trim(),
      "Step needs selector",
    );
    if (step.action === "fill") {
      assert(typeof step.value === "string", "fill needs a string value");
    }
    if (step.action === "scroll") {
      assert(
        Number.isFinite(step.top) && Number.isFinite(step.left ?? 0),
        "scroll needs numeric offsets",
      );
    }
  }
}

checkKeys(manifest, [
  "version",
  "entries",
  "widths",
  "print",
  "breakpoints",
  "baseIdentity",
  "baseOverrides",
]);
assert(manifest.widths !== undefined, "manifest.widths is required");
const runWidths = selectedWidths(manifest.widths);
assert(
  manifest.print === undefined || typeof manifest.print === "boolean",
  "Expected boolean manifest.print",
);
const uncovered = [];
assert(
  manifest.version === 1 &&
    Array.isArray(manifest.entries) &&
    manifest.entries.length,
  "Expected version 1 and entries",
);
const settings = manifest.breakpoints ?? {};
const queries = await changedQueries(
  process.env.VRT_BASE,
  process.env.VRT_PROJECT,
  JSON.parse(process.env.VRT_INPUTS),
);
for (const [file, owners] of Object.entries(settings.entriesByFile ?? {})) {
  assert(
    hasStrings(owners) &&
      owners.every((owner) =>
        manifest.entries.some((entry) => entry.id === owner),
      ),
    "Invalid entry mapping for " + file,
  );
}
for (const entry of manifest.entries) {
  const common = [
    "id",
    "kind",
    "widths",
    "auth",
    "print",
    "clip",
    "content",
    "masks",
    "waitMs",
    "waitForLoading",
    "fullContent",
  ];
  const fields = {
    story: ["file", "exports", "tag", "mapCanvas", "fixtureSource"],
    route: ["path", "protected", "account", "readySelector"],
    state: [
      "path",
      "steps",
      "terminal",
      "protected",
      "account",
      "readySelector",
    ],
  };
  assert(Object.hasOwn(fields, entry.kind), "Unknown capture kind");
  checkKeys(entry, [...common, ...fields[entry.kind]]);
  assert(
    typeof entry.id === "string" &&
      identifier.test(entry.id) &&
      !ids.has(entry.id),
    "Invalid or duplicate id",
  );
  ids.add(entry.id);
  if (entry.widths === undefined) entry.widths = runWidths;
  if (entry.print === undefined) entry.print = false;

  assert(typeof entry.print === "boolean", "Expected boolean entry.print");
  assert(
    !entry.print || manifest.print === true,
    "Entry print requires manifest.print to be true",
  );
  assert(
    ["authenticated", "anonymous"].includes(entry.auth),
    "Use a valid auth mode",
  );
  const {
    widths,
    probes,
    uncovered: missing,
  } = deriveWidths(entry, queries, settings);
  for (const width of widths) {
    assert(
      runWidths.includes(width),
      "Width outside manifest.widths: " + width,
    );
  }
  if (entry.print) {
    assert(
      entry.auth === "anonymous",
      "Only public entries may opt into print",
    );
  }
  if (requiresAccessProof(entry)) {
    assert(
      validAccessIntent(entry),
      "Authenticated rows need a numeric account, grant and success-only marker",
    );
    checkKeys(entry.account, ["user", "tenant"]);
  } else
    assert(entry.account === undefined, "Unexpected account on public row");
  if (entry.content !== undefined) {
    assert(
      typeof entry.content === "string" && entry.content.trim(),
      "Invalid content selector",
    );
  }
  if (entry.clip !== undefined) {
    assert(typeof entry.clip === "string" && entry.clip.trim(), "Invalid clip");
  }

  if (entry.masks !== undefined) {
    assert(
      Array.isArray(entry.masks) &&
        (!entry.masks.length || hasStrings(entry.masks)),
      "Invalid masks",
    );
  }

  for (const flag of ["waitForLoading", "fullContent", "mapCanvas"]) {
    if (entry[flag] !== undefined) {
      assert.equal(typeof entry[flag], "boolean", "Invalid " + flag);
    }
  }
  if (entry.readySelector !== undefined) {
    assert(
      typeof entry.readySelector === "string" && entry.readySelector.trim(),
      "Invalid readySelector",
    );
  }
  if (entry.fixtureSource !== undefined) {
    assert.equal(entry.fixtureSource, "candidate", "Invalid fixture source");
  }

  if (entry.waitMs !== undefined) {
    assert(
      Number.isSafeInteger(entry.waitMs) && entry.waitMs >= 0,
      "Invalid waitMs",
    );
  }

  if (entry.kind === "state") {
    checkSteps(entry.steps);
    assert(
      typeof entry.terminal === "string" && entry.terminal.trim(),
      "State needs a terminal selector",
    );
  }
  if (entry.kind !== "story") assert(isLocalPath(entry.path), "Use a local route");

  uncovered.push(...missing);
  entry.widths = widths;
  const paths =
    entry.kind === "story"
      ? selectedStories(entry)
      : [{ path: entry.path, suffix: "" }];
  for (const { path, suffix } of paths) {
    for (const width of entry.widths) {
      for (const medium of entry.print ? ["screen", "print"] : ["screen"]) {
        for (const [probe, containers] of probes.entries()) {
          const key =
            entry.id +
            suffix +
            "--" +
            width +
            "--" +
            medium +
            (probe ? "--container-" + probe : "");
          assert(caseKey.test(key), "Invalid case key: " + key);
          cases.push({
            key,
            baseIdentity:
              manifest.baseOverrides?.[key] ?? manifest.baseIdentity,
            terminal: entry.terminal,
            fullContent: entry.fullContent,
            waitForLoading: entry.waitForLoading,
            readySelector: entry.readySelector,
            mapCanvas: entry.mapCanvas,
            fixtureSource: entry.fixtureSource,
            kind: entry.kind,
            containers,
            path,
            width,
            print: medium === "print",
            auth: entry.auth,
            account: entry.account,
            protected: entry.protected,
            steps: entry.steps ?? [],
            clip: entry.clip,
            content: entry.content,
            masks: entry.masks ?? [],
            waitMs: entry.waitMs ?? 0,
          });
        }
      }
    }
  }
}
assert(
  new Set(cases.map((item) => item.key)).size === cases.length,
  "Duplicate case key",
);
if (manifest.baseOverrides || manifest.baseIdentity !== undefined) {
  assert(
    /^[a-f0-9]{64}$/.test(manifest.baseIdentity),
    "Pin a default base identity digest",
  );
  for (const [key, hash] of Object.entries(manifest.baseOverrides ?? {})) {
    assert(
      cases.some((entry) => entry.key === key) && /^[a-f0-9]{64}$/.test(hash),
      "Invalid base override: " + key,
    );
  }
}
// A cookie header requires a name=value pair. Scan fill text without changing what the browser types.
const checked = JSON.stringify(cases, (key, value) => {
  if (key !== "value" || typeof value !== "string") return value;

  assert(!containsCredential(value.replace(/^cookie:\s*(?!.*=)/i, "")), "Plan contains credentials");
  return undefined;
});
assert(!containsCredential(checked), "Plan contains credentials");
writeDiagnostic(
  planFile + ".manifest.json",
  { ...manifest, uncovered },
  { flag: "wx" },
);
writeFileSync(planFile, JSON.stringify(cases, null, 2) + "\n", { flag: "wx", mode: 0o600 });
process.stdout.write(
  `${cases.length} required cases, ${uncovered.length} uncovered rules in ${redactText(planFile)}.manifest.json\n`,
);
