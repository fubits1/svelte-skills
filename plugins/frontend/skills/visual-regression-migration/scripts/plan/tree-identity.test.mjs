import { gitTestEnv, initRepository } from "../shared/isolate-git.mjs";

{
  const { default: assert } = await import("node:assert/strict");
  const { default: childProcess, execFileSync } = await import("node:child_process");
  const { default: fs } = await import("node:fs");
  const { syncBuiltinESMExports } = await import("node:module");
  const { default: path } = await import("node:path");
  const { default: test } = await import("node:test");
  const { digest } = await import("../shared/evidence.mjs");
  const { identifyTree } = await import("./tree-identity.mjs");

  function syncMocks(t) {
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
  }

  function probeDirectory(t) {
    const probe = fs.mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => fs.rmSync(probe, { recursive: true }));
    return fs.realpathSync(probe);
  }

  function baseWithChange(t, file, baseBytes = Buffer.from([0, 255, 10]), tag = "H") {
    const project = process.cwd();
    const base = path.join(project, "virtual-base");
    const manifest = path.join(project, "virtual-overrides.json");
    const bytes = Buffer.from([0, 255, 10]);
    const entry = {
      path: file,
      source: "candidate-worktree",
      modified: true,
      sha256: digest(bytes),
    };
    const entries = [entry];
    const files = new Map([
      [path.join(base, file), baseBytes],
      [path.join(project, file), bytes],
    ]);
    t.mock.property(process, "env", {
      ...gitTestEnv(),
      VRT_PROJECT: project,
      VRT_INPUTS: JSON.stringify([file]),
      VRT_BASE_OVERRIDES: manifest,
    });
    t.mock.method(fs, "realpathSync", (name) => name);
    t.mock.method(fs, "existsSync", (name) => name === path.join(base, ".git"));
    t.mock.method(fs, "lstatSync", (name) =>
      files.has(name) ? { isFile: () => true } : undefined,
    );
    t.mock.method(fs, "readFileSync", (name) =>
      name === manifest ? JSON.stringify(entries) : files.get(name),
    );
    t.mock.method(childProcess, "execFileSync", (command, args) => {
      assert.equal(command, "git");
      const [, , operation, ...flags] = args;
      switch (operation) {
        case "rev-parse":
          return Buffer.from(
            flags.includes("--show-toplevel")
              ? base
              : flags
                  .at(-1)
                  .replace("^{commit}", "")
                  .replace("HEAD", "revision"),
          );
        case "cat-file":
          assert.deepEqual(flags, ["blob", overrideCommit + ":" + file]);
          return committedBytes;
        case "hash-object":
          return Buffer.from("working-diff");
        case "diff":
          return Buffer.from(
            flags.includes("--name-only") &&
              !files.get(path.join(base, file))?.equals(revisionBytes)
              ? file + "\0"
              : "",
          );
        case "ls-files":
          if (flags.includes("-v")) return Buffer.from(tag + " " + file + "\0");
          return Buffer.from(flags.includes("--others") ? "" : file + "\0");
        default:
          assert.fail("Unexpected git operation " + operation);
      }
    });
    syncMocks(t);
    return {
      identify: () => identifyTree(base, "revision").baseOverrides,
      files,
      entry,
      entries,
      base,
      project,
    };
  }

  const revisionBytes = Buffer.from("original story");
  const overrideCommit = "1".repeat(40);
  const committedBytes = Buffer.from("committed override");

  for (const tag of ["h", "S", "s"]) {
    test("selected inputs cannot hide changes with index flag " + tag, (t) => {
      const { identify } = baseWithChange(t, "src/Card.svelte", revisionBytes, tag);
      assert.throws(identify, /assume-unchanged|skip-worktree/);
    });
  }

  test("owner ruling supplies base story bytes alongside a candidate modification", (t) => {
    const file = "src/Cards.stories.svelte";
    const { identify, entries } = baseWithChange(t, file, committedBytes);
    const ruling = {
      path: file,
      source: "owner-ruling",
      sha256: digest(committedBytes),
    };
    entries.push(ruling);
    assert.deepEqual(identify(), [ruling]);
  });

  for (const file of ["src/Cards.stories.svelte", "src/Card.svelte"]) {
    test(
      "base uses committed bytes for a paired candidate modification of " +
        file,
      (t) => {
        const { identify, entries } = baseWithChange(t, file, committedBytes);
        const commitEntry = {
          path: file,
          commit: overrideCommit,
          sha256: digest(committedBytes),
        };
        entries.unshift(commitEntry);
        assert.deepEqual(identify(), [commitEntry]);
        entries.reverse();
        assert.deepEqual(identify(), [commitEntry]);
      },
    );
  }

  test("base at BASE_REV accepts a candidate-only story modification", (t) => {
    const { identify } = baseWithChange(
      t,
      "src/lib/stories/Example.stories.svelte",
      revisionBytes,
    );
    assert.deepEqual(identify(), []);
  });

  for (const file of [
    "src/Cards.stories.svelte",
    "stories/root.ts",
    "src/cards/stories/data.ts",
    "src/storybook-helpers/frame.ts",
  ]) {
    test("base verifies copied story bytes for " + file, (t) => {
      const { identify, files, entry, base, project } = baseWithChange(t, file);
      assert.deepEqual(identify(), [entry]);
      const changed = Buffer.from([0, 254, 10]);
      files.set(path.join(project, file), changed);
      assert.throws(identify, /Override source SHA-256 mismatch/);
      files.set(path.join(base, file), changed);
      assert.throws(identify, /Base override SHA-256 mismatch/);
    });
  }

  for (const file of [
    "src/Card.svelte",
    "src/mystories/card.css",
    "src/storybook-helpers-extra/config.ts",
  ]) {
    test("candidate override cannot authorize base drift for " + file, (t) => {
      const { identify } = baseWithChange(t, file);
      assert.throws(identify, /Base inputs differ from BASE_REV/);
    });
  }

  test("base at BASE_REV ignores a candidate-only addition", (t) => {
    const { entry, identify } = baseWithChange(t, "src/Card.svelte", revisionBytes);
    delete entry.modified;
    assert.deepEqual(identify(), []);
  });

  test("base deletion requires an explicit owner ruling and an absent file", (t) => {
    const file = "src/Card.svelte";
    const { identify, files, base, entries } = baseWithChange(t, file);
    files.delete(path.join(base, file));
    assert.throws(identify, /Base inputs differ/);
    const ruling = { path: file, source: "owner-ruling", deleted: true };
    entries.push(ruling);
    assert.deepEqual(identify(), [ruling]);
    files.set(path.join(base, file), Buffer.from("still present"));
    assert.throws(identify, /Expected a deleted base input/);
  });

  test("base accepts the copied candidate SVG addition", (t) => {
    const { identify, entry } = baseWithChange(
      t,
      "public/assets/icons/example.svg",
    );
    delete entry.modified;
    assert.deepEqual(identify(), [entry]);
  });

  test("base rejects duplicate modified story overrides for a copied fixture", (t) => {
    const file = "src/widgets/stories/card.fixture.ts";
    const { identify, entry, entries } = baseWithChange(t, file);
    entries.push({
      path: file,
      source: "candidate-worktree",
      modified: true,
      sha256: entry.sha256,
    });
    assert.throws(identify, /duplicate base override/);
  });

  test("Git fixture writes stay in the probe when a caller sets GIT_INDEX_FILE", (t) => {
    const probe = probeDirectory(t);
    const callerIndex = path.join(probe, "caller-index");
    t.mock.property(process, "env", {
      ...gitTestEnv(),
      GIT_INDEX_FILE: callerIndex,
    });
    const git = initRepository(probe);
    git("read-tree", "--empty");
    assert(fs.existsSync(path.join(probe, ".git", "index")));
    assert(!fs.existsSync(callerIndex));
    assert.equal(process.env.GIT_INDEX_FILE, callerIndex);
  });

  function prepareSelectedInput(t) {
    const tree = probeDirectory(t);
    const git = initRepository(tree);
    const revision = git("hash-object", ".git/config").toString().trim();
    t.mock.property(process, "env", {
      ...gitTestEnv(),
      VRT_PROJECT: tree,
      VRT_INPUTS: '["src"]',
    });
    t.mock.method(childProcess, "execFileSync", (command, args, options) =>
      args.includes("HEAD^{commit}")
        ? Buffer.from(revision)
        : execFileSync(command, args, options),
    );
    syncMocks(t);
    return { tree, git, revision };
  }

  test("a selected gitlink invalidates the tree even when Git reports no changes", (t) => {
    const { tree, git, revision } = prepareSelectedInput(t);
    fs.writeFileSync(
      path.join(tree, ".gitmodules"),
      '[submodule "theme"]\n\tpath = src/theme\n',
    );
    git("config", "submodule.theme.ignore", "all");
    git("update-index", "--add", "--cacheinfo", "160000", revision, "src/theme");
    assert.equal(git("diff", "--cached", "--name-only", "--", "src").length, 0);
    assert.equal(
      git("diff", "--cached", "--ignore-submodules=none", "--name-only", "--", "src").toString(),
      "src/theme\n",
    );
    assert.throws(
      () => identifyTree(tree, revision),
      /Unsupported gitlink.*src\/theme/,
    );
  });

  test("a tracked stylesheet symlink hides changes from both trees", (t) => {
    const { tree, git, revision } = prepareSelectedInput(t);
    const project = probeDirectory(t);
    const stylesheet = path.join(project, "theme.css");
    fs.writeFileSync(stylesheet, "p{color:red}");
    fs.mkdirSync(path.join(tree, "src"));
    fs.symlinkSync(stylesheet, path.join(tree, "src/theme.css"));
    git("add", "src/theme.css");
    fs.writeFileSync(stylesheet, "p{color:blue}");
    assert.equal(git("diff", "--", "src").length, 0);
    for (const checkout of [tree, project]) {
      process.env.VRT_PROJECT = checkout;
      assert.throws(() => identifyTree(tree, revision), /Unsupported symlink.*src\/theme\.css/);
    }
  });

  test("base worktree ruling pins served bytes and preserves commit provenance", (t) => {
    const tree = probeDirectory(t);
    const file = "package.json";
    const git = initRepository(tree);
    for (const version of ["1.0.0", "1.0.1"]) {
      fs.writeFileSync(
        path.join(tree, file),
        JSON.stringify({ name: "example", version }) + "\n",
      );
      git("add", file);
      git("commit", "--quiet", "--no-verify", "-m", "version " + version);
    }
    const revision = git("rev-parse", "HEAD").toString().trim();
    const lastChange = git(
      "log",
      "-1",
      "--format=%H",
      "--diff-filter=M",
      "--",
      file,
    )
      .toString()
      .trim();
    const commit = git("rev-parse", lastChange + "^")
      .toString()
      .trim();
    const historical = {
      path: file,
      commit,
      sha256: digest(git("show", commit + ":" + file)),
    };
    const ruling = {
      path: file,
      source: "owner-ruling",
      sha256: digest(fs.readFileSync(path.join(tree, file))),
    };
    const manifest = path.join(tree, "virtual-base-overrides.json");
    const read = fs.readFileSync;
    let entries;
    t.mock.method(fs, "readFileSync", (name, ...args) =>
      name === manifest ? JSON.stringify(entries) : read(name, ...args),
    );
    syncMocks(t);
    t.mock.property(process, "env", {
      ...gitTestEnv(),
      VRT_PROJECT: path.dirname(tree),
      VRT_INPUTS: JSON.stringify([file]),
      VRT_BASE_OVERRIDES: manifest,
    });
    const identify = (...overrides) => {
      entries = overrides;
      return identifyTree(tree, revision).baseOverrides;
    };
    assert.deepEqual(identify(ruling), [ruling]);
    assert.deepEqual(identify(historical, ruling), [historical, ruling]);
    const invalid = "0".repeat(64);
    assert.throws(
      () => identify(historical, { ...ruling, sha256: invalid }),
      /Base override SHA-256 mismatch/,
    );
    assert.throws(
      () => identify({ ...historical, sha256: invalid }, ruling),
      /Override source SHA-256 mismatch/,
    );
    assert.throws(() => identify(ruling, ruling), /duplicate base override/);
    const current = {
      path: file,
      commit: revision,
      sha256: digest(git("show", revision + ":" + file)),
    };
    if (current.sha256 === ruling.sha256) assert.deepEqual(identify(current), [current]);
    else
      assert.throws(() => identify(current), /Base override SHA-256 mismatch/);
  });

  test("a stalled tree identity command times out and releases the capture process", (t) => {
    const tree = probeDirectory(t);
    initRepository(tree);
    t.mock.property(process, "env", {
      ...gitTestEnv(),
      VRT_PROJECT: tree,
      VRT_INPUTS: '["src"]',
    });
    t.mock.method(
      childProcess,
      "execFileSync",
      (command, args, options) => {
        assert.equal(command, "git");
        // Shorten the production deadline. The child also exits independently if the deadline regresses.
        return execFileSync(
          process.execPath,
          ["-e", 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 500)'],
          {
            ...options,
            timeout:
              options.timeout > 0 ? Math.min(100, options.timeout) : undefined,
          },
        );
      },
    );
    syncMocks(t);
    assert.throws(() => identifyTree(tree, "", ""), {
      code: "ETIMEDOUT",
      signal: "SIGKILL",
    });
  });
}
