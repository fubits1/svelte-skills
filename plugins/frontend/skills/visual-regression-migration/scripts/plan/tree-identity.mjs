import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { digest, readJson } from "../shared/evidence.mjs";

const generated = [
  "node_modules",
  "build",
  ".svelte-kit",
  ".svelte-check",
  "__screenshots__",
  "__diffs__",
  "test-results",
  "playwright-report",
  "storybook-static",
];
const excluded = [
  ...generated.map((name) => ":(exclude,glob)**/" + name + "/**"),
  ":(exclude,glob)**/.DS_Store",
];

export function identifyStoryHarness(directory, tree) {
  assert(
    directory &&
      realpathSync(directory) === path.join(realpathSync(tree), ".storybook"),
    "Use the .storybook directory inside the served tree",
  );

  const files = {};
  function collect(relative) {
    for (const entry of readdirSync(path.join(directory, relative), {
      withFileTypes: true,
    }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const file = path.join(relative, entry.name);
      if (entry.isDirectory()) collect(file);
      else {
        assert(
          entry.isFile(),
          "Use regular files in the Storybook capture harness: " + file,
        );
        files[file] = digest(readFileSync(path.join(directory, file)));
      }
    }
  }
  collect("");
  assert(
    files["main.ts"] && files["preview.ts"],
    "Record the Storybook main and preview harness",
  );
  return files;
}

export function identifyTree(tree, expectedCommit, workspace) {
  const project = realpathSync(process.env.VRT_PROJECT);
  const configured = JSON.parse(process.env.VRT_INPUTS);
  assert(Array.isArray(configured), "Expected render input paths");
  const inputs = configured;
  assert(
    Array.isArray(inputs) &&
      inputs.length &&
      inputs.every(
        (input) =>
          typeof input === "string" &&
          input.length &&
          !path.isAbsolute(input) &&
          !input.startsWith(":") &&
          !input.split("/").includes(".."),
      ),
    "Set VRT_INPUTS to repository-relative source and build input paths",
  );
  for (const variable of [
    "GIT_INDEX_FILE",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
  ]) {
    assert(
      !process.env[variable],
      "Unset " + variable + " before identifying the served checkout",
    );
  }
  const candidate = tree === project;
  const copy = !existsSync(path.join(tree, ".git"));
  assert(!candidate || !copy, "The candidate must be a Git checkout");
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  const args = ["-C", copy ? project : tree];
  const git = (flags, input) =>
    execFileSync("git", [...args, ...flags], {
      env,
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60_000,
      killSignal: "SIGKILL",
    });
  const id = (flags, input) => git(flags, input).toString().trim();
  assert.equal(
    realpathSync(id(["rev-parse", "--show-toplevel"])),
    copy ? project : tree,
  );
  const revision = id([
    "rev-parse",
    "--verify",
    "--end-of-options",
    (copy ? expectedCommit : "HEAD") + "^{commit}",
  ]);
  assert.equal(
    revision,
    expectedCommit,
    "Supply the full verified commit ID of the served tree",
  );
  if (copy) {
    const gitDir = id(["rev-parse", "--absolute-git-dir"]);
    const objects = id([
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ]);
    mkdirSync(workspace);
    env.GIT_INDEX_FILE = path.resolve(workspace, "index");
    env.GIT_OBJECT_DIRECTORY = path.resolve(workspace, "objects");
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = objects;
    mkdirSync(env.GIT_OBJECT_DIRECTORY);
    args.splice(
      0,
      args.length,
      "-C",
      tree,
      "--git-dir=" + gitDir,
      "--work-tree=" + tree,
      "-c",
      "core.splitIndex=false",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=false",
      "-c",
      "core.hooksPath=/dev/null",
    );
    git(["read-tree", revision]);
  }
  const paths = ["--", ...inputs, ...excluded];
  const names = (flags) => git(flags).toString().split("\0").filter(Boolean);
  function selectedIndex() {
    const staged = git(["ls-files", "--stage", "-z", ...paths]);
    for (const entry of staged.toString().split("\0")) {
      const mode = entry.slice(0, 6);
      if (mode !== "160000" && mode !== "120000") continue;

      const kind = mode === "160000" ? "gitlink" : "symlink";
      const file = entry.slice(entry.indexOf("\t") + 1);
      assert.fail("Unsupported " + kind + " in render inputs: " + file);
    }
    return digest(staged);
  }
  let index = selectedIndex();
  if (!copy) {
    for (const entry of names(["ls-files", "-v", "-z", ...paths])) {
      assert(
        !/^[a-zS] /.test(entry),
        "Input has assume-unchanged or skip-worktree: " + entry.slice(2),
      );
    }
  }
  let candidateAdditions;
  if (candidate) {
    const overrides = process.env.VRT_BASE_OVERRIDES
      ? readJson(process.env.VRT_BASE_OVERRIDES)
      : [];
    const allowed = new Map();
    for (const entry of overrides) {
      if (entry.source !== "candidate-worktree") continue;

      assert(
        entry.commit === undefined && !allowed.has(entry.path),
        "Ambiguous candidate override: " + entry.path,
      );
      assert(
        entry.deleted !== true ||
          (entry.modified === undefined && entry.sha256 === undefined),
        "Deleted candidate override must not carry modified or sha256: " +
          entry.path,
      );
      allowed.set(entry.path, entry);
    }
    const additions = new Set();
    for (const flags of [[], ["--cached"]]) {
      const changes = names([
        "diff",
        ...flags,
        "--name-status",
        "-z",
        "--no-renames",
        "HEAD",
        "--",
        ...inputs,
      ]);
      for (let i = 0; i < changes.length; i += 2) {
        const file = changes[i + 1];
        const entry = allowed.get(file);
        const expectedStatus =
          entry?.deleted === true ? "D" : entry?.modified === true ? "M" : "A";
        assert(
          entry && changes[i] === expectedStatus,
          "Candidate inputs differ from HEAD: " + file,
        );
        additions.add(file);
      }
    }
    for (const file of names(["ls-files", "--others", "-z", ...paths])) {
      assert(
        allowed.has(file) &&
          allowed.get(file).modified !== true &&
          allowed.get(file).deleted !== true,
        "Candidate has untracked source inputs: " + file,
      );
      additions.add(file);
    }
    for (const [file, entry] of allowed) {
      if (entry.deleted !== true) continue;

      assert(
        additions.has(file) && !existsSync(path.join(tree, file)),
        "Expected a deleted candidate input: " + file,
      );
    }
    candidateAdditions = [...additions].sort().map((file) => {
      const entry = allowed.get(file);
      if (entry.deleted === true) return entry;

      const filename = path.join(tree, file);
      assert(
        realpathSync(filename) === filename && lstatSync(filename).isFile(),
        "Expected a regular candidate override: " + file,
      );
      assert.equal(
        digest(readFileSync(filename)),
        entry.sha256,
        "Candidate override SHA-256 mismatch: " + file,
      );
      return entry;
    });
    for (const input of inputs) {
      assert(
        git(["ls-files", "--", input]).length ||
          additions.has(input) ||
          names(["ls-files", "--others", "-z", "--", input, ...excluded]).some(
            (file) => additions.has(file),
          ),
        "Candidate has no tracked input: " + input,
      );
    }
  }
  const workingDiff = id(
    ["hash-object", "--stdin"],
    git(["diff", "--binary", ...paths]),
  );
  if (copy) {
    git(["read-tree", "--empty"]);
    git(["add", "-A", "-f", ...paths]);
    assert(git(["ls-files", "-z"]).length, "Plain copy has no selected inputs");
    index = selectedIndex();
  }
  let baseOverrides;
  if (!candidate) {
    const changed = names([
      "diff",
      ...(copy ? ["--cached"] : []),
      "--no-renames",
      "--name-only",
      "-z",
      revision,
      ...paths,
    ]);
    if (!copy) changed.push(...names(["ls-files", "--others", "-z", ...paths]));

    const allowed = new Set();
    if (process.env.VRT_BASE_OVERRIDES) {
      baseOverrides = JSON.parse(
        readFileSync(process.env.VRT_BASE_OVERRIDES, "utf8"),
      );
      assert(Array.isArray(baseOverrides), "Expected a list of base overrides");
      const baseSources = new Set(
        baseOverrides
          .filter(
            (entry) =>
              entry.commit !== undefined || entry.source === "owner-ruling",
          )
          .map((entry) => entry.path),
      );
      baseOverrides = baseOverrides.filter((entry) => {
        if (entry.source !== "candidate-worktree" || entry.commit !== undefined) return true;
        if (entry.deleted === true || !changed.includes(entry.path)) return false;
        if (entry.modified !== true) return true;

        return (
          !baseSources.has(entry.path) &&
          (entry.path.endsWith(".stories.svelte") ||
            /(?:^|\/)stories\//.test(entry.path) ||
            entry.path.startsWith("src/storybook-helpers/"))
        );
      });
      const selected = new Set([
        ...names(["ls-files", "-z", ...paths]),
        ...changed,
      ]);
      const rulings = new Set(
        baseOverrides
          .filter((entry) => entry.source === "owner-ruling")
          .map((entry) => entry.path),
      );
      const historical = new Set();
      for (const { path: file, commit, source, sha256, deleted } of baseOverrides) {
        const superseded = commit !== undefined && rulings.has(file);
        const seen = superseded ? historical : allowed;
        assert(
          selected.has(file) && !seen.has(file),
          "Unknown or duplicate base override: " + file,
        );
        const filename = path.join(tree, file);
        if (deleted === true) {
          assert(
            source === "owner-ruling" && commit === undefined && sha256 === undefined &&
              changed.includes(file) && !lstatSync(filename, { throwIfNoEntry: false }),
            "Expected a deleted base input: " + file,
          );
          seen.add(file);
          continue;
        }

        assert(
          realpathSync(filename) === filename && lstatSync(filename).isFile(),
          "Expected a regular base override: " + file,
        );
        if (!superseded) {
          assert.equal(
            digest(readFileSync(filename)),
            sha256,
            "Base override SHA-256 mismatch: " + file,
          );
        }
        if (commit === undefined && source !== "owner-ruling") {
          assert.equal(
            source,
            "candidate-worktree",
            "Invalid override source: " + file,
          );
          const candidateFile = path.join(project, file);
          assert(
            realpathSync(candidateFile) === candidateFile &&
              lstatSync(candidateFile).isFile(),
            "Expected a regular candidate override: " + file,
          );
          assert.equal(
            digest(readFileSync(candidateFile)),
            sha256,
            "Override source SHA-256 mismatch: " + file,
          );
        } else if (commit !== undefined) {
          assert.equal(source, undefined, "Ambiguous override source: " + file);
          assert(
            /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit),
            "Invalid override commit: " + file,
          );
          assert.equal(
            id(["rev-parse", "--verify", commit + "^{commit}"]),
            commit,
            "Invalid override commit: " + file,
          );
          assert.equal(
            digest(git(["cat-file", "blob", commit + ":" + file])),
            sha256,
            "Override source SHA-256 mismatch: " + file,
          );
        }
        seen.add(file);
      }
    }
    const unlisted = changed.filter((file) => !allowed.has(file));
    assert(
      !unlisted.length,
      "Base inputs differ from BASE_REV: " + unlisted.join(", "),
    );
  }
  const untracked = copy
    ? []
    : git(["ls-files", "--others", "-z", ...paths])
        .toString()
        .split("\0")
        .filter(Boolean)
        .map((file) => {
          const filename = path.join(tree, file);
          const stat = lstatSync(filename);
          assert(
            stat.isFile() || stat.isSymbolicLink(),
            "Unsupported untracked input: " + file,
          );
          return [
            file,
            stat.mode,
            digest(
              stat.isSymbolicLink()
                ? readlinkSync(filename)
                : readFileSync(filename),
            ),
          ];
        });
  return {
    revision,
    index,
    workingDiff,
    ...(baseOverrides && { baseOverrides }),
    ...(candidateAdditions?.length && { candidateAdditions }),
    untrackedHash: digest(JSON.stringify(untracked)),
    inputs,
    kind: candidate ? "candidate" : copy ? "base-copy" : "base",
  };
}
