import { protectCli, writeDiagnostic } from "./shared/redaction.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readJson } from "./shared/evidence.mjs";
import { identifyTree } from "./plan/tree-identity.mjs";

const args = process.argv.slice(2);
const validScope = /^[A-Za-z_][\w-]*$/;
protectCli(import.meta.main);

const whitespace = /\s/;
const changeKind = /^[AMDT]$|^R\d+$/;
const sharedInput =
  /(?:\.(?:css|s[ac]ss|less|styl|pcss|postcss)|(?:^|\/)(?:package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|(?:svelte|vite|postcss|tailwind)\.config\.[^/]+))$/i;
const comparePaths = (left, right) => left.localeCompare(right, "en");
const save = (file, value) => writeDiagnostic(file, value, { flag: "wx" });
const git = (tree, ...flags) =>
  execFileSync("git", ["--no-optional-locks", "-C", tree, ...flags], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 128 * 1024 * 1024,
  });

function splitPaths(output) {
  return output.split("\0").filter(Boolean);
}

function approvedFiles(tree) {
  if (!process.env.VRT_BASE_OVERRIDES) return [];
  const files = [];
  for (const entry of readJson(process.env.VRT_BASE_OVERRIDES)) {
    if (entry.source !== "candidate-worktree" || entry.deleted || entry.modified) continue;
    const file = entry.path;
    assert(!path.isAbsolute(file) && !file.split("/").includes(".."), "Expected a project path");
    if (existsSync(path.join(tree, file))) files.push(file);
  }
  return files;
}

async function loadConfig(tree, file) {
  return file ? (await import(pathToFileURL(path.resolve(tree, file)).href)).default : {};
}

async function createScopeMap(tree, configFile) {
  process.chdir(tree);
  const require = createRequire(path.resolve("package.json"));
  const { compile, preprocess } = require("svelte/compiler");
  const config = await loadConfig(".", configFile);
  const files = existsSync(".git")
    ? splitPaths(
        git(
          ".",
          "ls-files",
          "-z",
          "--cached",
          "--others",
          "--exclude-standard",
          "--",
          "*.svelte",
        ),
      )
    : globSync("**/*.svelte", {
        exclude: [
          "**/node_modules/**",
          "**/.*",
          "build/**",
          "dist/**",
          "coverage/**",
        ],
      });
  files.push(...approvedFiles(".").filter((file) => file.endsWith(".svelte")));
  const owners = Object.create(null);
  for (const file of [...new Set(files)].sort(comparePaths)) {
    if (!existsSync(file)) continue;

    const filename = path.resolve(file);
    const source = readFileSync(filename, "utf8");
    const code = config.preprocess
      ? (await preprocess(source, config.preprocess, { filename })).code
      : source;
    const options = { ...config.compilerOptions, filename, css: "external" };
    const marker = "vrt-scope-probe";
    assert(!code.includes(marker), "Scope probe already occurs in " + file);
    const marked =
      compile(code, { ...options, cssHash: () => marker }).css?.code ?? "";
    const index = marked.indexOf(marker);
    owners[file] = [];
    if (index === -1) continue;

    const actual = compile(code, options).css?.code ?? "";
    assert.equal(
      actual.slice(0, index),
      marked.slice(0, index),
      "Unstable compiler output for " + file,
    );
    const occurrences = marked.split(marker).length - 1;
    const length =
      marker.length + (actual.length - marked.length) / occurrences;
    const token = actual.slice(index, index + length);
    assert(
      Number.isInteger(length) &&
        validScope.test(token) &&
        marked.replaceAll(marker, token) === actual,
      "Supply a build-derived scope map for " + file,
    );
    owners[file] = [token];
  }
  return owners;
}

function ownersByToken(map) {
  assert(
    map && typeof map === "object" && !Array.isArray(map),
    "Expected path-to-token map",
  );
  const owners = new Map();
  for (const [file, tokens] of Object.entries(map)) {
    assert(
      Array.isArray(tokens) &&
        tokens.every(
          (token) =>
            typeof token === "string" && token && !whitespace.test(token),
        ),
      file,
    );
    for (const token of new Set(tokens)) {
      const files = owners.get(token) ?? [];
      files.push(file);
      owners.set(token, files);
    }
  }
  return owners;
}

function uniqueScopes(map, owners, file, exists) {
  if (!exists) return [];

  assert(Object.hasOwn(map, file), "Missing component in scope map: " + file);
  for (const token of map[file]) {
    assert.equal(
      owners.get(token).length,
      1,
      "Ambiguous scope " + token + ": " + owners.get(token).join(", "),
    );
  }
  return map[file];
}

export async function componentHasStyle(tree, file) {
  const source = readFileSync(path.resolve(tree, file), "utf8");
  return Boolean(await parseComponentStyle(tree, file, source));
}

export async function parseComponentStyle(tree, file, source, { loose = false } = {}) {
  const previous = process.cwd();
  process.chdir(tree);
  try {
    const { parse, preprocess } = createRequire(path.resolve("package.json"))("svelte/compiler");
    const config = await loadConfig(".", process.env.VRT_SVELTE_CONFIG);
    const filename = path.resolve(file);
    const processors = [config.preprocess ?? [], { style: () => ({ code: "" }) }].flat();
    const stripped = await preprocess(source, processors, { filename });
    return parse(stripped.code, { modern: true, loose }).css;
  } finally {
    process.chdir(previous);
  }
}

async function inventory(
  base,
  overrides,
  candidate,
  baseMap,
  candidateMap,
  impacts,
  exclusions,
) {
  const tree = realpathSync(candidate);
  assert.equal(
    realpathSync(git(tree, "rev-parse", "--show-toplevel").trim()),
    tree,
    "Use the candidate repository root",
  );
  const baseFiles = new Set(
    splitPaths(git(tree, "ls-tree", "-r", "--name-only", "-z", base)),
  );
  const currentFiles = new Set(
    splitPaths(
      git(tree, "ls-files", "-z", "--cached", "--others", "--exclude-standard"),
    ).filter((file) => existsSync(path.join(tree, file))),
  );
  const changes = splitPaths(
    git(tree, "diff", "--name-status", "-z", "--find-renames", base, "--"),
  );
  const targets = new Set();
  const original = new Map();
  const changed = new Set();
  for (let index = 0; index < changes.length;) {
    const status = changes[index++];
    const oldFile = changes[index++];
    const file = status.startsWith("R") ? changes[index++] : oldFile;
    assert(
      changeKind.test(status),
      "Resolve unsupported change " + status + " " + file,
    );
    original.set(file, oldFile);
    changed.add(file);
  }
  for (const file of splitPaths(
    git(tree, "ls-files", "-z", "--others", "--exclude-standard"),
  ))
    changed.add(file);

  for (const file of approvedFiles(tree)) {
    if (currentFiles.has(file)) continue;
    currentFiles.add(file);
    changed.add(file);
  }

  // Git compares the candidate with the revision, before approved baseline edits.
  for (const file of new Set(overrides.map((entry) => entry.path))) {
    const served = path.join(process.env.VRT_BASE, file);
    const present = existsSync(served);
    if (present) baseFiles.add(file);
    else baseFiles.delete(file);
    if (changed.has(file) || [...original.values()].includes(file)) continue;
    if (
      present !== currentFiles.has(file) ||
      (present && !readFileSync(served).equals(readFileSync(path.join(tree, file))))
    )
      changed.add(file);
  }

  for (const file of changed) {
    const oldFile = original.get(file) ?? file;
    if (
      sharedInput.test(file) ||
      sharedInput.test(oldFile) ||
      Object.hasOwn(impacts, file)
    ) {
      const consumers = impacts[file];
      assert(
        Array.isArray(consumers) &&
          consumers.length > 0 &&
          consumers.every((item) => typeof item === "string" && item),
        "List affected components for changed input " + file,
      );
      for (const consumer of consumers) targets.add(consumer);
    }
    if (
      file.endsWith(".svelte") ||
      oldFile.endsWith(".svelte") ||
      Object.hasOwn(baseMap, oldFile) ||
      Object.hasOwn(candidateMap, file)
    ) {
      targets.add(file);
    }
  }
  for (const input of Object.keys(impacts))
    assert(changed.has(input), "Impact input absent from diff: " + input);
  assert(
    targets.size,
    "Empty coverage inventory. Map the changed migration inputs to their visual consumers.",
  );
  assert(
    exclusions && typeof exclusions === "object" && !Array.isArray(exclusions),
    "Expected exclusion map",
  );
  for (const [file, reason] of Object.entries(exclusions))
    assert(
      targets.has(file) && typeof reason === "string" && reason.trim(),
      "Invalid exclusion: " + file,
    );
  const baseOwners = ownersByToken(baseMap);
  const candidateOwners = ownersByToken(candidateMap);
  const inventory = [];
  for (const file of [...targets].sort(comparePaths)) {
    const oldFile = original.get(file) ?? file;
    if (Object.hasOwn(exclusions, file)) {
      inventory.push({
        file,
        exclusion: exclusions[file],
        baseScopes: [],
        candidateScopes: [],
      });
      continue;
    }
    const baseExists = baseFiles.has(oldFile);
    const candidateExists = currentFiles.has(file);
    assert(baseExists || candidateExists, "Unknown component " + file);
    let candidateHasStyle;
    if (candidateExists && file.endsWith(".svelte")) {
      candidateHasStyle = await componentHasStyle(tree, file);
    }
    inventory.push({
      file,
      baseExists,
      candidateExists,
      candidateHasStyle,
      baseScopes: uniqueScopes(baseMap, baseOwners, oldFile, baseExists),
      candidateScopes: uniqueScopes(
        candidateMap,
        candidateOwners,
        file,
        candidateExists,
      ),
    });
  }
  return inventory;
}

if (import.meta.main && args[0] === "--scopes") {
  assert(
    args.length === 3 || args.length === 4,
    "Usage: inventory.mjs --scopes TREE OUT.json [SVELTE_CONFIG]",
  );
  const output = path.resolve(args[2]);
  save(output, await createScopeMap(args[1], args[3]));
} else if (import.meta.main) {
  assert(
    args.length >= 5 && args.length <= 7,
    "Usage: inventory.mjs BASE_REV CANDIDATE_ROOT BASE_SCOPES CANDIDATE_SCOPES OUT [IMPACT [EXCLUSIONS]]",
  );
  const [baseRev, tree, before, after, output, impacts, exclusions] = args;
  const baseTree = realpathSync(process.env.VRT_BASE);
  assert.equal(
    realpathSync(process.env.VRT_PROJECT),
    realpathSync(tree),
    "Use VRT_PROJECT as the candidate",
  );
  assert.notEqual(baseTree, realpathSync(tree), "Use a separate served base");
  const revision = git(
    tree,
    "rev-parse",
    "--verify",
    "--end-of-options",
    baseRev + "^{commit}",
  ).trim();
  const workspace = mkdtempSync(path.join(path.dirname(output), ".inventory-"));
  let identity;
  try {
    identity = identifyTree(baseTree, revision, path.join(workspace, "index"));
  } finally {
    rmSync(workspace, { recursive: true });
  }
  save(
    output,
    await inventory(
      revision,
      identity.baseOverrides ?? [],
      tree,
      readJson(before),
      readJson(after),
      impacts ? readJson(impacts) : {},
      exclusions ? readJson(exclusions) : {},
    ),
  );
}
