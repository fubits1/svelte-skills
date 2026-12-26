{
  const { default: assert } = await import("node:assert/strict");
  const { execFileSync, spawn, spawnSync } = await import("node:child_process");
  const {
    appendFileSync,
    copyFileSync,
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
  } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { default: path } = await import("node:path");
  const { createInterface } = await import("node:readline");
  const { test } = await import("node:test");
  const { initRepository } = await import("./shared/isolate-git.mjs");
  const { digest, installFixtures, readSeedAnswers } =
    await import("./capture/fixtures.mjs");
  const { identifyStoryHarness, identifyTree } =
    await import("./plan/tree-identity.mjs");

  const { resolveScssParser } = await import("./shared/style-helpers.mjs");
  const { changedQueries, deriveWidths } = await import("./plan/breakpoints.mjs");
  const { entryMapStyle, measureStory } = await import("./capture/capture-page.mjs");
  const { freezeAttachments, parseListenerPid } =
    await import("./shared/evidence.mjs");

  await test("capture requires one distinct listener PID among lsof fields", () => {
    const port = "4000";
    assert.equal(parseListenerPid("p123\nf3\n", port), "123");
    assert.equal(parseListenerPid("p123\nf3\np123\nf4\n", port), "123");
    assert.throws(
      () => parseListenerPid("p1\nf3\np2\nf4\n", port),
      /Expected one capture server listening on port 4000/,
    );
  });

  await test("fractional element clips use Playwright’s enclosing document pixel bounds", (t) => {
    let rect;
    const view = { innerWidth: 320, innerHeight: 200, scrollX: 0, scrollY: 0 };
    const target = {
      ownerDocument: { defaultView: view },
      checkVisibility: () => true,
      getBoundingClientRect: () => rect,
      querySelectorAll: () => [],
      childNodes: [],
    };
    globalThis.document = { querySelector: () => target };
    t.after(() => {
      delete globalThis.document;
    });
    const measure = (left, top, width, height) => {
      rect = {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
      };
      return measureStory({ clip: "#target" }).image;
    };
    assert.deepEqual(measure(10.8, 5.5, 90.5, 61), [92, 62]);
    assert.deepEqual(measure(10.4, 5, 91.3, 62), [92, 62]);
    assert.deepEqual(measure(9.9995, 4.9995, 91.001, 62.001), [91, 63]);
    view.scrollX = 0.5;
    assert.deepEqual(measure(10.4, 5, 91.3, 62), [93, 62]);
  });

  await test("Vitest can copy a repeated verified attachment", (t) => {
    const folder = workspace(t);
    const source = path.join(folder, "reference.png");
    const bytes = Buffer.from("reference");
    writeFileSync(source, bytes, { mode: 0o400 });
    const image = { path: source, hash: digest(bytes) };
    const target = path.join(folder, "attachment.png");
    for (const attachment of freezeAttachments(
      [image, image],
      path.join(folder, "verified"),
    )) {
      copyFileSync(attachment.path, target);
    }
    assert.deepEqual(readFileSync(target), bytes);
  });

  const unresolvedMedia = /unresolved media/i;
  const narrow = 513;
  const wide = 1317;
  const baseIdentityMismatch = /base identity/;
  await test("unresolved height conditions block a width plan", () => {
    for (const query of [
      "(height <= 680px)",
      "(width > 900px) and (height <= 680px)",
    ]) {
      assert.throws(
        () => deriveWidths({ widths: [wide] }, [{ type: "media", query }], {}),
        unresolvedMedia,
      );
    }
  });

  const entry = { id: "card", kind: "route", path: "/", auth: "anonymous" };

  await test("stylesheet evidence keeps imports in source order", async (t) => {
    t.mock.property(process, "env", { ...process.env, VRT_SCSS_PARSER: resolveScssParser() });
    const { stylesheetEvidence } = await import("./build-binding.mjs");
    const css = `/* @import "ignored"; */ @import "theme.css" layer(theme);
      @import url(card.css); @import url('print.css') print;`;
    assert.deepEqual(stylesheetEvidence(css).imports, ["theme.css", "card.css", "print.css"]);
  });

  function configureMarkup(tree, token) {
    writeFileSync(path.join(tree, "tokens.json"), JSON.stringify({ token }));
    writeFileSync(path.join(tree, "svelte.config.mjs"),
      `import { readFileSync } from "node:fs";
      const { token } = JSON.parse(readFileSync("./tokens.json", "utf8"));
      export default { preprocess: { markup: ({ content }) => ({
        code: content.replace(token, "\\nname.toUpperCase()")
      }) } }`);
  }

  await test("inventory applies the candidate markup preprocessor before parsing", async (t) => {
    const { componentHasStyle } = await import("./inventory.mjs");
    const tree = workspace(t);
    const harness = process.cwd();
    writeFileSync(path.join(tree, "Card.svelte"), "<p>{UPPER name}</p><style>p{color:red}</style>");
    configureMarkup(tree, "UPPER name");
    t.mock.property(process, "env", { ...process.env, VRT_SVELTE_CONFIG: "svelte.config.mjs" });
    assert.equal(await componentHasStyle(tree, "Card.svelte"), true);
    assert.equal(process.cwd(), harness);
    writeFileSync(path.join(tree, "Card.svelte"), "<p>{");
    await assert.rejects(componentHasStyle(tree, "Card.svelte"));
    assert.equal(process.cwd(), harness);
  });

  await test("independent container selectors do not multiply capture counts", () => {
    const names = ["card", "panel", "nav"];
    const queries = names.map((name) => ({ type: "container", query: "#{" + name + "}" }));
    const settings = {
      conditions: Object.fromEntries(names.map((name) => ["#{" + name + "}", name + " (width > 0px)"])),
      containers: { page: Object.fromEntries(names.map((name) => [name, { selector: "." + name }])) },
    };
    const { probes } = deriveWidths({ id: "page", widths: [500, 1000] }, queries, settings);
    assert.equal(probes.length, 7);
    assert.ok(probes.every((probe) => probe.length <= 1));
  });

  await test("Svelte query extraction keeps original lines after markup preprocessing", async (t) => {
    const base = workspace(t);
    const candidate = workspace(t);
    const harness = process.cwd();
    t.mock.property(process, "env", {
      ...process.env,
      VRT_SCSS_PARSER: resolveScssParser(),
      VRT_SVELTE_CONFIG: "svelte.config.mjs",
    });
    for (const [tree, width] of [[base, 700], [candidate, 500]]) {
      configureMarkup(tree, "UPPER name" + width);
      writeFileSync(path.join(tree, "Card.svelte"), `<p>{UPPER name${width}}</p>
        <style lang="scss">
          @media (max-width: 900px) { p { color: red } }
          @media (max-width: ${width}px) { p { color: blue } }
        </style>`);
    }
    const rules = await changedQueries(base, candidate, ["Card.svelte"]);
    assert.deepEqual(rules.map(({ side, query }) => [side, query]), [
      ["base", "(max-width: 700px)"],
      ["candidate", "(max-width: 500px)"],
    ]);
    assert.equal(process.cwd(), harness);
  });

  await test("Svelte query extraction ignores examples inside scripts", async (t) => {
    const candidate = workspace(t);
    t.mock.property(process, "env", { ...process.env, VRT_SCSS_PARSER: resolveScssParser() });
    writeFileSync(path.join(candidate, "Card.svelte"), `
      <script>const sample = '<style>@media (orientation: landscape) { p { color: red } }</style>'</script>
      <style lang="scss">$color: red; @media (max-width: 700px) { p { color: $color } }</style>`);
    const rules = await changedQueries(workspace(t), candidate, ["Card.svelte"]);
    assert.deepEqual(rules.map((rule) => rule.query), ["(max-width: 700px)"]);
  });

  await test("multiline media and container changes include nested queries", async (t) => {
    const base = workspace(t);
    const candidate = workspace(t);
    t.mock.property(process, "env", { ...process.env, VRT_SCSS_PARSER: resolveScssParser() });
    for (const outer of ["@media screen and", "@container card"]) {
      for (const [folder, width] of [[base, 700], [candidate, 500]]) {
        const css = `${outer}\n  (min-width: ${width}px) {
          @media (max-width: 600px) { .card { color: red } }
          @container card (width < 900px) { .card { color: blue } }
        }`;
        writeFileSync(path.join(folder, "card.css"), css);
      }
      const queries = await changedQueries(base, candidate, ["card.css"]);
      const nested = queries.filter((rule) => rule.query === "(max-width: 600px)");
      assert.deepEqual(nested.map((rule) => rule.side), ["base", "candidate"]);
      if (outer.startsWith("@container")) {
        const inner = queries.find((rule) => rule.query === "card (width < 900px)");
        const settings = { containers: { page: { card: { selector: ".card" } } } };
        const run = (widths) => deriveWidths({ id: "page", widths }, [inner], settings);
        assert.equal(run([500, 1000]).uncovered.length, 1);
        assert.deepEqual(run([500, 800, 1000]).probes, [[], [{ selector: ".card", width: 800 }]]);
      }
    }
  });

  function planManifest(t, settings, entries = [entry], queries = []) {
    const folder = workspace(t);
    mkdirSync(path.join(folder, "base"));
    writeFileSync(
      path.join(folder, "card.css"),
      queries
        .map((query) => "@media " + query + " { .card { color: red } }")
        .join("\n"),
    );
    const manifest = path.join(folder, "manifest.json");
    const plan = path.join(folder, "plan.json");
    writeFileSync(
      manifest,
      JSON.stringify({ version: 1, ...settings, entries }),
    );
    execFileSync(
      process.execPath,
      [path.join(import.meta.dirname, "plan.mjs"), manifest, plan],
      {
        env: {
          ...process.env,
          VRT_SCSS_PARSER: resolveScssParser(),
          VRT_PROJECT: folder,
          VRT_BASE: path.join(folder, "base"),
          VRT_INPUTS: '["card.css"]',
        },
        stdio: "pipe",
      },
    );
    return {
      cases: JSON.parse(readFileSync(plan)),
      uncovered: JSON.parse(readFileSync(plan + ".manifest.json")).uncovered,
    };
  }

  await test("fill values survive planning without admitting credentials", (t) => {
    const plan = (value) => planManifest(t, { widths: [narrow] }, [{
      ...entry, kind: "state", terminal: "#done", steps: [{ action: "fill", selector: "#name", value }],
    }]);
    assert.equal(plan("Cookie: Chocolate").cases[0].steps[0].value, "Cookie: Chocolate");
    assert.throws(() => plan("Cookie: name=synthetic"), /credential/i);
    const headers = JSON.stringify({ headers: [{ value: "synthetic", name: "Authorization" }] });
    assert.throws(() => plan(headers), /credential/i);
  });

  await test("manifest requires top-level widths", (t) => {
    assert.throws(
      () => planManifest(t, {}, [{ ...entry, widths: [narrow] }]),
      /manifest\.widths is required/i,
    );
  });

  await test("manifest passes capture readiness and full-content flags to the chunk", (t) => {
    const flags = {
      readySelector: "#ready",
      waitForLoading: true,
      fullContent: true,
    };
    const {
      cases: [row],
    } = planManifest(t, { widths: [narrow] }, [{ ...entry, ...flags }]);
    for (const [key, value] of Object.entries(flags))
      assert.equal(row[key], value);
  });

  await test("entry widths must belong to the run", (t) => {
    assert.throws(
      () =>
        planManifest(t, { widths: [narrow] }, [{ ...entry, widths: [wide] }]),
      /outside manifest\.widths/i,
    );
  });

  await test("run widths are sorted and unmatched media rules are reported", (t) => {
    const queries = [
      `(max-width: ${narrow - 1}px)`,
      `(width: ${narrow}px)`,
      "(40em < width <= 48rem)",
      `(width >= ${wide}px)`,
      `(width > ${wide}px)`,
    ];
    const { cases, uncovered } = planManifest(
      t,
      { widths: [wide, narrow, wide] },
      [entry],
      queries,
    );
    assert.deepEqual(
      cases.map(({ width }) => width),
      [narrow, wide],
    );
    assert.deepEqual(
      uncovered.map(({ query }) => query),
      [queries[0], queries[2], queries[4]],
    );
  });

  await test("print permission adds print cases only for opted-in entries", (t) => {
    const { cases } = planManifest(t, { widths: [wide, narrow], print: true }, [
      { ...entry, print: true, widths: [wide] },
      { ...entry, id: "other", widths: [narrow] },
    ]);
    assert.deepEqual(
      cases.map(({ key, print }) => [key, print]),
      [
        [`card--${wide}--screen`, false],
        [`card--${wide}--print`, true],
        [`other--${narrow}--screen`, false],
      ],
    );
  });

  await test("public print and account-specific screen rows at 968 and 1920", (t) => {
    const account = { user: 1, tenant: 1 };
    const { cases } = planManifest(t, { widths: [968, 1920], print: true }, [
      { ...entry, print: true },
      {
        ...entry,
        id: "private",
        auth: "authenticated",
        account,
        protected: { grant: "viewPage", marker: "#ready" },
      },
    ]);
    assert.deepEqual(
      cases.map((row) => [row.width, row.print, row.account]),
      [
        [968, false, undefined],
        [968, true, undefined],
        [1920, false, undefined],
        [1920, true, undefined],
        [968, false, account],
        [1920, false, account],
      ],
    );
  });

  await test("protected entries cannot opt into public print capture", (t) => {
    assert.throws(
      () =>
        planManifest(t, { widths: [968, 1920], print: true }, [
          {
            ...entry,
            auth: "authenticated",
            account: { user: 1, tenant: 1 },
            print: true,
            protected: { grant: "viewPage", marker: "#ready" },
          },
        ]),
      /public.*print|print.*public/i,
    );
  });

  await test("protected preflight reads the account storage state before checking capture services", (t) => {
    const folder = workspace(t);
    const input = path.join(folder, "plan.json");
    const missing = path.join(folder, "missing-storage-state.json");
    writeFileSync(
      input,
      JSON.stringify([
        {
          key: "reports",
          kind: "route",
          auth: "authenticated",
          account: { user: 1, tenant: 1 },
          protected: { grant: "viewReports", marker: "#reports-ready" },
        },
      ]),
    );
    const result = spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "capture.mjs"),
        input,
        folder,
        folder,
        "HEAD",
        folder,
        "record",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, AUTH_STATE: missing, LIVE_READS_MODULE: "" },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ENOENT.*missing-storage-state/);
  });

  await test("account probe requires an authenticated identity and the scheduled grant", async () => {
    const { probeAccount, verifiedAccess } = await import("./shared/evidence.mjs");
    const account = { user: 1, tenant: 1 };
    const intent = { auth: "authenticated", account, protected: { grant: "viewReports", marker: "#ready" } };
    const context = {};
    const origin = "http://localhost";
    const proof = { authenticated: true, account, effectiveGrants: ["viewReports"] };
    const readAccount = async (session, url) => {
      assert.equal(session, context);
      assert.equal(url, origin);
      return { ...proof, token: "excluded" };
    };
    const result = await probeAccount(context, origin, intent, readAccount);
    assert.deepEqual(result, proof);
    await assert.rejects(probeAccount(context, origin, intent), /readAccount/);
    for (const change of [{ authenticated: false }, { account: { user: 2, tenant: 1 } }, { effectiveGrants: [] }]) {
      const wrong = { ...proof, ...change };
      await assert.rejects(probeAccount(context, origin, intent, async () => wrong));
      assert.equal(verifiedAccess(intent, { access: { ...wrong, visibleMarker: "#ready" } }), false);
    }
    assert.equal(verifiedAccess(intent, { access: { ...result, visibleMarker: "#ready" } }), true);
  });

  await test("a successful nonblank story prepares an independent render-only phase", async () => {
    const { captureStoryPhases } = await import("./shared/evidence.mjs");
    const paths = [];
    const capture = async (path, phase, finalInputsHash) => {
      paths.push([path, phase, finalInputsHash]);
      return { ok: true, blank: false, inputsHash: digest(phase) };
    };
    const story = {
      kind: "story",
      path: "/iframe.html?viewMode=story&id=card--default",
    };
    const { initial } = await captureStoryPhases(story, capture);
    assert(initial.ok);
    assert.deepEqual(paths, [
      [story.path, "final", undefined],
      [story.path + "&embed=true", "initial", digest("final")],
    ]);
    const failed = await captureStoryPhases(story, async (_, phase) => {
      assert.equal(phase, "final");
      return { ok: false, error: "play assertion" };
    });
    assert.equal(failed.initial, undefined);
  });

  await test("capture reports a play assertion even before storyFinished", async (t) => {
    const { capturePage } = await import("./capture/capture-page.mjs");
    const channel = {
      last: (name) =>
        name === "playFunctionThrewException"
          ? [{ message: "expected dialog to close" }]
          : undefined,
    };
    globalThis.__STORYBOOK_ADDONS_CHANNEL__ = channel;
    t.after(() => {
      delete globalThis.__STORYBOOK_ADDONS_CHANNEL__;
    });
    const page = {
      addInitScript() {},
      viewportSize: () => ({ width: 968, height: 900 }),
      emulateMedia: async () => {},
      goto: async () => ({ ok: () => true }),
      waitForFunction: async (check, id) => {
        const value = check(id);
        if (!value) throw new Error("Timed out waiting for storyFinished");

        return { jsonValue: async () => value };
      },
    };
    await assert.rejects(
      capturePage(
        page,
        { kind: "story", path: "/iframe.html?id=card" },
        "http://localhost",
      ),
      /expected dialog to close/,
    );
  });

  await test("print entries require explicit run permission", (t) => {
    for (const print of [undefined, false]) {
      assert.throws(
        () =>
          planManifest(t, { widths: [wide], print }, [
            { ...entry, print: true },
          ]),
        /print.*requires manifest\.print/i,
      );
    }
  });

  await test("media negation survives line breaks and tabs", () => {
    for (const gap of [" ", "\n", "\t"]) {
      const rule = { type: "media", query: `not${gap}(width > 900px)` };
      assert.equal(deriveWidths({ widths: [1000] }, [rule], {}).uncovered.length, 1);
    }
  });

  await test("nested media must match at the same width and medium", () => {
    const query = `print and (width >= ${narrow}px), screen and (width >= ${wide}px)`;
    const rule = { type: "media", query, media: [`(width < ${wide}px)`] };
    const entry = { widths: [narrow, wide] };
    assert.equal(deriveWidths(entry, [rule], {}).uncovered.length, 1);
    assert.deepEqual(
      deriveWidths({ ...entry, print: true }, [rule], {}).uncovered,
      [],
    );
  });

  const digestMismatch = /PNG digest/;
  const widthMismatch = /PNG width mismatch/;
  const missingWidthCheck = /Missing PNG width check/;
  const wrongCheckout = /inside the served tree/;
  const editedBase = /Base inputs differ from BASE_REV/;
  const deniedRequest = /Undeclared live read/;
  const comparePaths = (left, right) => left.localeCompare(right, "en");

  function workspace(t) {
    const directory = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true }));
    return directory;
  }

  function probeRepository(t) {
    const tree = realpathSync(workspace(t));
    const execute = initRepository(tree);
    const git = (...args) => execute(...args).toString("utf8").trim();
    const show = (name) => execute("show", name);
    function commit(files, message) {
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(tree, name)), { recursive: true });
        writeFileSync(path.join(tree, name), content);
      }
      git("add", "--all");
      git("commit", "--quiet", "--no-verify", "-m", message);
      return git("rev-parse", "HEAD");
    }
    return { tree, git, show, commit };
  }

  await test("Storybook refuses another checkout", (t) => {
    const folder = workspace(t);
    for (const side of ["base", "candidate"]) {
      const directory = path.join(folder, side, ".storybook");
      mkdirSync(directory, { recursive: true });
      for (const file of ["main.ts", "preview.ts"])
        writeFileSync(path.join(directory, file), side);
    }
    const base = path.join(folder, "base");
    const candidate = path.join(folder, "candidate");
    assert.notDeepEqual(
      identifyStoryHarness(path.join(base, ".storybook"), base),
      identifyStoryHarness(path.join(candidate, ".storybook"), candidate),
    );
    assert.throws(
      () => identifyStoryHarness(path.join(candidate, ".storybook"), base),
      wrongCheckout,
    );
    const plan = path.join(folder, "plan.json");
    writeFileSync(plan, JSON.stringify([{ key: "pilot", kind: "story" }]));
    const capture = spawnSync(
      process.execPath,
      [
        path.join(import.meta.dirname, "capture.mjs"),
        plan,
        path.join(folder, "run"),
        base,
        "HEAD",
        path.join(folder, "fixtures"),
        "record",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          LIVE_READS_MODULE: "",
          VRT_STORY_HARNESS: path.join(candidate, ".storybook"),
        },
      },
    );
    assert.notEqual(capture.status, 0);
    assert.match(capture.stderr, wrongCheckout);
  });

  await test("base archive overrides", async (t) => {
    const folder = workspace(t);
    const repository = probeRepository(t);
    const project = repository.tree;
    const filename = "package.json";
    const revision = repository.commit(
      {
        [filename]: '{"name":"example","version":"1.0.0"}\n',
        "pnpm-lock.yaml": "lockfileVersion: 1\n",
      },
      "first",
    );
    const commit = repository.commit(
      { [filename]: '{"name":"example","version":"1.0.1"}\n' },
      "second",
    );
    const bytes = repository.show(commit + ":" + filename);
    const overrides = [{ path: filename, commit, sha256: digest(bytes) }];
    const manifest = path.join(folder, "overrides.json");
    const base = path.join(folder, "base");
    mkdirSync(base);
    writeFileSync(path.join(base, filename), bytes);
    writeFileSync(
      path.join(base, "pnpm-lock.yaml"),
      repository.show(revision + ":pnpm-lock.yaml"),
    );
    writeFileSync(manifest, JSON.stringify(overrides));
    t.mock.property(process, "env", {
      ...process.env,
      VRT_PROJECT: project,
      VRT_INPUTS: JSON.stringify([filename, "pnpm-lock.yaml"]),
      VRT_BASE_OVERRIDES: manifest,
    });
    const identify = (name) =>
      identifyTree(base, revision, path.join(folder, name));
    await t.test("listed matching bytes are accepted and recorded", () => {
      assert.deepEqual(identify("match").baseOverrides, overrides);
    });
    await t.test("listed path with wrong hash fails", () => {
      writeFileSync(
        manifest,
        JSON.stringify([{ ...overrides[0], sha256: "0".repeat(64) }]),
      );
      assert.throws(
        () => identify("mismatch"),
        /override SHA-256 mismatch.*package\.json/,
      );
    });
    await t.test(
      "an unlisted difference still fails alongside a valid override",
      () => {
        writeFileSync(manifest, JSON.stringify(overrides));
        appendFileSync(path.join(base, "pnpm-lock.yaml"), "\nchanged");
        assert.throws(
          () => identify("unlisted"),
          /Base inputs differ from BASE_REV: pnpm-lock\.yaml/,
        );
      },
    );
  });

  await test("base archive verifies a new story against the candidate worktree", (t) => {
    const folder = workspace(t);
    const repository = probeRepository(t);
    const project = repository.tree;
    const revision = repository.commit({ "README.md": "example\n" }, "first");
    const story = path.join(project, "src", "Example.stories.svelte");
    const file = path.relative(project, story);
    const base = path.join(folder, "base");
    const copy = path.join(base, file);
    mkdirSync(path.dirname(copy), { recursive: true });
    mkdirSync(path.dirname(story), { recursive: true });
    writeFileSync(story, "story fixture");
    copyFileSync(story, copy);
    const override = {
      path: file,
      source: "candidate-worktree",
      sha256: digest(readFileSync(story)),
    };
    const manifest = path.join(folder, "overrides.json");
    writeFileSync(manifest, JSON.stringify([override]));
    t.mock.property(process, "env", {
      ...process.env,
      VRT_PROJECT: project,
      VRT_INPUTS: JSON.stringify([path.dirname(file)]),
      VRT_BASE_OVERRIDES: manifest,
    });
    const identify = (name) =>
      identifyTree(base, revision, path.join(folder, name));
    assert.deepEqual(identify("match").baseOverrides, [override]);
    appendFileSync(story, "changed");
    assert.throws(
      () => identify("candidate-mismatch"),
      /source SHA-256 mismatch/,
    );
    copyFileSync(copy, story);
    appendFileSync(copy, "changed");
    assert.throws(
      () => identify("base-mismatch"),
      /Base override SHA-256 mismatch/,
    );
    copyFileSync(story, copy);
    writeFileSync(path.join(path.dirname(copy), "extra.svelte"), "unlisted");
    assert.throws(
      () => identify("unlisted"),
      /Base inputs differ from BASE_REV: .*extra\.svelte/,
    );
  });

  await test("candidate records only checksum-matched worktree additions", (t) => {
    const repository = probeRepository(t);
    const folder = repository.tree;
    const file = "Example.stories.svelte";
    const tracked = ".node-version";
    const revision = repository.commit(
      { [tracked]: "1.0.0\n", ".gitignore": "src/theme.css\nsrc/build/\n" },
      "first",
    );
    writeFileSync(path.join(folder, file), "story fixture");
    const override = {
      path: file,
      source: "candidate-worktree",
      sha256: digest("story fixture"),
    };
    const manifest = path.join(folder, "overrides.json");
    const setOverrides = (entries) =>
      writeFileSync(manifest, JSON.stringify(entries));
    t.mock.property(process, "env", {
      ...process.env,
      VRT_PROJECT: folder,
      VRT_INPUTS: JSON.stringify([tracked, file]),
      VRT_BASE_OVERRIDES: manifest,
    });
    const identify = () => identifyTree(folder, revision);
    setOverrides([override]);
    assert.deepEqual(identify().candidateAdditions, [override]);
    setOverrides([{ ...override, source: undefined, commit: revision }]);
    assert.throws(identify, /Candidate has untracked source inputs/);
    setOverrides([{ ...override, sha256: "0".repeat(64) }]);
    assert.throws(identify, /SHA-256 mismatch/);
    writeFileSync(path.join(folder, tracked), "changed");
    setOverrides([
      override,
      { ...override, path: tracked, sha256: digest("changed") },
    ]);
    assert.throws(identify, /Candidate inputs differ from HEAD/);
    const modified = {
      ...override,
      path: tracked,
      modified: true,
      sha256: digest("changed"),
    };
    setOverrides([override, modified]);
    assert.deepEqual(identify().candidateAdditions, [modified, override]);
    setOverrides([override, { ...modified, sha256: override.sha256 }]);
    assert.throws(identify, /SHA-256 mismatch/);

    process.env.VRT_INPUTS = '["src"]';
    const css = "p{color:red}";
    const theme = { ...override, path: "src/theme.css", sha256: digest(css) };
    mkdirSync(path.join(folder, "src/build"), { recursive: true });
    writeFileSync(path.join(folder, theme.path), css);
    setOverrides([]);
    assert.throws(identify, /Candidate has untracked source inputs: src\/theme.css/);
    setOverrides([theme]);
    const identity = identify();
    assert.deepEqual(identity.candidateAdditions, [theme]);
    writeFileSync(path.join(folder, "src/build/output.css"), css);
    assert.deepEqual(identify(), identity);
    writeFileSync(path.join(folder, theme.path), "p{color:blue}");
    assert.throws(identify, /SHA-256 mismatch/);
    setOverrides([{ ...theme, sha256: digest("p{color:blue}") }]);
    assert.notEqual(identify().untrackedHash, identity.untrackedHash);
  });

  await test("candidate accepts an owner-approved deletion only with a deleted entry", (t) => {
    const repository = probeRepository(t);
    const folder = repository.tree;
    const tracked = ".node-version";
    const kept = "package.json";
    const revision = repository.commit(
      { [tracked]: "1.0.0\n", [kept]: '{"name":"example"}\n' },
      "first",
    );
    rmSync(path.join(folder, tracked));
    const manifest = path.join(folder, "overrides.json");
    const setOverrides = (entries) =>
      writeFileSync(manifest, JSON.stringify(entries));
    t.mock.property(process, "env", {
      ...process.env,
      VRT_PROJECT: folder,
      VRT_INPUTS: JSON.stringify([tracked, kept]),
      VRT_BASE_OVERRIDES: manifest,
    });
    const identify = () => identifyTree(folder, revision);
    const deleted = {
      path: tracked,
      source: "candidate-worktree",
      deleted: true,
    };
    setOverrides([deleted]);
    assert.deepEqual(identify().candidateAdditions, [deleted]);
    setOverrides([]);
    assert.throws(
      identify,
      /Candidate inputs differ from HEAD: \.node-version/,
    );
    setOverrides([{ ...deleted, modified: true }]);
    assert.throws(identify, /Deleted candidate override/);
    setOverrides([{ ...deleted, sha256: "0".repeat(64) }]);
    assert.throws(identify, /Deleted candidate override/);
    writeFileSync(path.join(folder, tracked), "1.0.0\n");
    setOverrides([deleted]);
    assert.throws(
      identify,
      /Expected a deleted candidate input: \.node-version/,
    );
  });

  await test("inventory refuses a markup-only change in the base copy", (t) => {
    const folder = workspace(t);
    const repository = probeRepository(t);
    const candidate = repository.tree;
    const base = path.join(folder, "base");
    const files = ["src/One.svelte", "src/Two.svelte"];
    const revision = repository.commit(
      {
        ".gitignore": "node_modules/\n",
        [files[0]]:
          "<p>One</p>\n<style>\n  p {\n    color: red;\n  }\n</style>\n",
        [files[1]]:
          "<p>Two</p>\n<style>\n  p {\n    color: blue;\n  }\n</style>\n",
      },
      "first",
    );
    const project = createRequire(
      path.resolve(process.env.VRT_PROJECT ?? ".", "package.json"),
    );
    const modules = path.join(candidate, "node_modules");
    mkdirSync(modules);
    symlinkSync(
      path.dirname(project.resolve("svelte/package.json")),
      path.join(modules, "svelte"),
      "junction",
    );
    for (const file of files) {
      mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
      cpSync(path.join(candidate, file), path.join(base, file));
    }
    t.mock.property(process, "env", {
      ...process.env,
      VRT_PROJECT: candidate,
      VRT_INPUTS: JSON.stringify(files),
      VRT_BASE_OVERRIDES: "",
    });
    const identity = identifyTree(candidate, revision);
    writeFileSync(
      path.join(candidate, "analysis.txt"),
      "outside render inputs",
    );
    repository.git("add", "analysis.txt");
    assert.deepEqual(identifyTree(candidate, revision), identity);
    writeFileSync(
      path.join(candidate, files[0]),
      "<span>Card</span><style></style>",
    );
    assert.throws(
      () => identifyTree(candidate, revision),
      /Candidate inputs differ from HEAD/,
    );
    const map = path.join(folder, "scopes.json");
    writeFileSync(
      map,
      JSON.stringify(Object.fromEntries(files.map((file) => [file, []]))),
    );
    const inventory = (name, overrides = "") =>
      spawnSync(
        process.execPath,
        [
          path.join(import.meta.dirname, "inventory.mjs"),
          revision,
          candidate,
          map,
          map,
          path.join(folder, name),
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            VRT_PROJECT: candidate,
            VRT_BASE: base,
            VRT_BASE_OVERRIDES: overrides,
            VRT_INPUTS: JSON.stringify(files),
          },
        },
      );
    const clean = inventory("clean.json");
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(
      JSON.parse(readFileSync(path.join(folder, "clean.json")))[0]
        .candidateHasStyle,
      true,
    );
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(folder, "clean.json"))).map(
        (target) => target.file,
      ),
      [files[0]],
    );
    appendFileSync(path.join(base, files[1]), "\n<span>base only</span>\n");
    assert.deepEqual(
      repository.git("diff", "--name-only", revision).split("\n"),
      ["analysis.txt", files[0]],
    );
    const dirty = inventory("dirty.json");
    assert.notEqual(dirty.status, 0, "edited base was accepted");
    assert.match(dirty.stderr, editedBase);
    const overrides = path.join(folder, "overrides.json");
    writeFileSync(overrides, JSON.stringify([{
      path: files[1],
      source: "owner-ruling",
      sha256: digest(readFileSync(path.join(base, files[1]))),
    }]));
    const approved = inventory("approved.json", overrides);
    assert.equal(approved.status, 0, approved.stderr);
    const rows = JSON.parse(readFileSync(path.join(folder, "approved.json")));
    assert.deepEqual(rows.map((row) => row.file), files);
    cpSync(path.join(base, files[1]), path.join(candidate, files[1]));
    writeFileSync(
      path.join(base, files[1]),
      repository.show(revision + ":" + files[1]),
    );
    const mixed = inventory("mixed.json");
    assert.equal(mixed.status, 0, mixed.stderr);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(folder, "mixed.json")))
        .map((target) => target.file)
        .sort(comparePaths),
      [...files].sort(comparePaths),
    );
  });

  await test("a seeded POST is consumed only for an exact match before live forwarding", async (t) => {
    const origin = "http://localhost";
    const pathname = "/api/log/";
    const payload = "page=1";
    const key = digest(JSON.stringify(["POST", pathname, digest(payload)]));
    const answers = {
      [key]: [
        {
          status: 200,
          headers: {},
          body: Buffer.from("local").toString("base64"),
        },
      ],
    };
    const directory = workspace(t);
    writeFileSync(
      path.join(directory, "seed.json"),
      JSON.stringify({ origin, answers }),
    );
    const records = readSeedAnswers(directory, "seed.json", origin);
    let liveCalls = 0;
    let handle;
    const context = {
      routeWebSocket() {},
      route(_pattern, handler) {
        handle = handler;
      },
    };
    const verify = await installFixtures(
      context,
      origin,
      ["/api/"],
      [],
      () => false,
      true,
      records,
    );
    const events = [];
    async function request(method, url, body) {
      await handle({
        request: () => ({
          method: () => method,
          url: () => origin + url,
          resourceType: () => "fetch",
          postDataBuffer: () => Buffer.from(body),
        }),
        fulfill: (answer) => events.push(answer.body.toString()),
        abort: () => events.push("aborted"),
        fetch: () => ++liveCalls,
        continue: () => ++liveCalls,
      });
    }
    await request("POST", pathname, payload);
    assert.deepEqual(events, ["local"]);
    await verify();
    await request("POST", pathname, payload);
    await request("GET", pathname, payload);
    await request("POST", pathname + "2", payload);
    await request("POST", pathname, payload + "2");
    assert.deepEqual(events, [
      "local",
      "aborted",
      "aborted",
      "aborted",
      "aborted",
    ]);
    assert.equal(liveCalls, 0);
    assert.throws(verify, deniedRequest);
  });

  await test("replay notes tolerate only visual asset failures at zero pixels", async () => {
    const { acceptableNotes } = await import("./score/capture-notes.mjs");
    for (const side of ["base", "cand"]) {
      const notes = [
        { kind: "incomplete-request", detail: "GET font " + digest("font") },
        { kind: "incomplete-request", detail: "GET image " + digest("image") },
        {
          kind: "capture-evidence",
          detail: `page-width-${side}-${narrow} Missing completed replay`,
        },
      ];
      assert(!acceptableNotes(notes, 0));
      const assets = notes.slice(0, 2);
      assert(acceptableNotes(assets, 0));
      assert(!acceptableNotes(notes, 1));
      for (const kind of ["missing-fixture", "incomplete-request"]) {
        assert(
          !acceptableNotes(
            [...notes, { kind, detail: "GET fetch /api/data" }],
            0,
          ),
        );
        assert.equal(
          acceptableNotes(
            [...assets, { kind, detail: "GET image /missing" }],
            0,
          ),
          kind === "incomplete-request",
        );
      }
    }
  });

  await test("Failed API image GET retains its data classification", async () => {
    const { failedRequestNote } = await import("./capture/fixtures.mjs");
    const { acceptableNotes } = await import("./score/capture-notes.mjs");
    const request = {
      method: () => "GET",
      resourceType: () => "image",
      url: () => "http://localhost/data/chart.png",
    };
    assert.equal(
      acceptableNotes([failedRequestNote(request, ["/data/"])], 0),
      false,
    );
    assert.equal(
      acceptableNotes([failedRequestNote(request, ["/api/"])], 0),
      true,
    );
  });

  await test("Asset GET cannot excuse an incomplete crop", async () => {
    const { acceptableNotes } = await import("./score/capture-notes.mjs");
    const replay = {
      kind: "capture-evidence",
      detail: "Missing completed replay",
    };
    const bounds = {
      kind: "story-bounds",
      detail: "Content exceeds capture bounds",
    };
    for (const type of ["font", "image", "script", "stylesheet"]) {
      const asset = {
        kind: "incomplete-request",
        detail: "GET " + type + " /build/file",
      };
      assert.equal(acceptableNotes([asset], 0), true, type);
      assert.equal(acceptableNotes([asset, replay], 0), false, type);
      assert.equal(acceptableNotes([bounds, asset, replay], 0), false, type);
      assert.equal(acceptableNotes([bounds, asset, replay], 1), false);
    }
    for (const note of [
      replay,
      { kind: "play-error" },
      { kind: "incomplete-request", detail: "GET document /page" },
      { kind: "incomplete-request", detail: "GET fetch /api/data" },
    ])
      assert.equal(acceptableNotes([note], 0), false);
  });

  await test("Incomplete asset GETs on one side pass only at 0 differing pixels", async () => {
    const { acceptablePairNotes } = await import("./score/capture-notes.mjs");
    const { captureInputsHash } = await import("./shared/evidence.mjs");
    const setupHash = "a".repeat(64);
    const fixtureHash = "b".repeat(64);
    const record = {
      ok: true,
      setupHash,
      fixtureHash,
      inputsHash: captureInputsHash({ setupHash, fixtureHash }),
    };
    const evidence = {
      records: [record, record],
      companions: { viewport: { differing: 0, blank: false } },
    };
    const assets = [
      {
        kind: "incomplete-request",
        detail: "GET script /assets/page-abc.js",
      },
      { kind: "incomplete-request", detail: "GET script /assets/info-abc.js" },
    ];
    const fetch = { kind: "incomplete-request", detail: "GET fetch /api/data" };
    assert.equal(acceptablePairNotes(assets, [], 0, [], false, evidence), true);
    assert.equal(acceptablePairNotes([], assets, 0, [], false, evidence), true);
    assert.equal(
      acceptablePairNotes(assets, [], 1, [], false, evidence),
      false,
    );
    assert.equal(
      acceptablePairNotes([...assets, fetch], [], 0, [], false, evidence),
      false,
    );
  });

  await test("blank threshold includes exactly 999 of 1000 pixels of any one colour", async () => {
    const { isBlankPng, sharp } = await import("./score/pixels.mjs");
    const data = Buffer.alloc(4000, 255);
    async function blank() {
      return isBlankPng(
        await sharp(data, { raw: { width: 1000, height: 1, channels: 4 } })
          .png()
          .toBuffer(),
      );
    }
    data.writeUInt32BE(0x000000ff, 0);
    assert.equal(await blank(), true);
    data.writeUInt32BE(0x101010ff, 4);
    assert.equal(await blank(), false);
  });

  for (const blank of [true, undefined]) {
    await test(
      "mixed component coverage with a " +
        (blank ? "blank" : "unchecked") +
        " pair",
      async () => {
        const { counts } = await import("./review/coverage.mjs");
        const result = counts({
          proofVersion: 3,
          pairs: [
            { key: "good", differing: 0, passed: true, blank: false },
            { key: "other", passed: false, captureStatus: "captured", blank },
          ],
          witnesses: { Mixed: ["good"], Clean: ["good"] },
          attributions: { Mixed: ["other"] },
        });
        assert.equal(result.covered, 1);
        assert.equal(result.uiFail, 2);
      },
    );
  }

  async function readStatsTable(lines) {
    const rows = [];
    while (true) {
      const { value: line, done } = await lines.next();
      assert(!done, "Stats monitor closed before the Vitest UI FAIL row");
      rows.push(line);
      if (line.startsWith("|Vitest UI FAIL|")) return rows;
    }
  }

  await test(
    "live stats count failing tests and show signed changes after a score update",
    { timeout: 10000 },
    async (t) => {
      const report = path.join(workspace(t), "current.json");
      const actual = report + ".png";
      copyFileSync(path.join(import.meta.dirname, "review/acceptance-fixtures/actual.png"), actual);
      const attachments = [{ name: "actual", path: actual, hash: digest(readFileSync(actual)) }];
      const save = (passed) =>
        writeFileSync(
          report,
          JSON.stringify({
            proofVersion: 3,
            pairs: [
              {
                key: "first",
                passed,
                attachments: passed ? attachments : [],
                differing: passed ? 0 : null,
                blank: !passed,
              },
              { key: "second", passed: false, blank: false },
              { key: "third", passed: false },
            ],
            witnesses: { Card: [], Modal: [], Menu: [] },
            attributions: {
              Card: ["first"],
              Modal: ["second"],
              Menu: ["third"],
            },
          }),
        );
      save(false);
      const shared = await import("./proof-watch.mjs");
      assert.equal(shared.counts(JSON.parse(readFileSync(report))).uiFail, 5);
      const watcher = spawn(process.execPath, [
        path.join(import.meta.dirname, "proof-watch.mjs"),
        report,
      ]);
      t.after(() => watcher.kill());
      const lines = createInterface({ input: watcher.stdout })[
        Symbol.asyncIterator
      ]();
      assert.deepEqual((await readStatsTable(lines)).slice(2), [
        "|Accuracy (proven pairs)|0/3 (0.00%)|n/a|",
        "|Coverage|1/3 (33.33%)|n/a|",
        "|Blank pairs|1 confirmed (1 unchecked)|n/a|",
        "|Vitest UI FAIL|5|n/a|",
      ]);
      save(true);
      assert.deepEqual((await readStatsTable(lines)).slice(2), [
        "|Accuracy (proven pairs)|1/3 (33.33%)|+1, +33.33 pp|",
        "|Coverage|2/3 (66.67%)|+1, +33.33 pp|",
        "|Blank pairs|0 confirmed (1 unchecked)|-1|",
        "|Vitest UI FAIL|3|-2|",
      ]);
      // Leave the report unchanged for one watch interval before deleting the image.
      await new Promise((resolve) => setTimeout(resolve, 1250));
      rmSync(actual);
      const missing = await readStatsTable(lines);
      assert.ok(missing.includes("|first|attachment verification failed|-|"));
      assert.equal(missing.at(-1), "|Vitest UI FAIL|5|+2|");
    },
  );

  await test("scoring and provenance", async (t) => {
    const { sharp } = await import("./score/pixels.mjs");
    const { score, readJson } = await import("./score.mjs");
    const folder = workspace(t);
    const save = (path, value) => writeFileSync(path, JSON.stringify(value));
    const plan = [
      { key: "first", width: 2 },
      { key: "second", width: 2 },
    ];
    const target = {
      file: "Card.svelte",
      baseExists: true,
      candidateExists: true,
      baseScopes: ["card"],
      candidateScopes: ["card"],
    };
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "white" },
    })
      .composite([
        {
          input: {
            create: { width: 1, height: 1, channels: 4, background: "red" },
          },
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    function capture(name, kind, revision, entries) {
      const directory = path.join(folder, name);
      mkdirSync(directory);
      const tree = {
        kind,
        revision: revision.repeat(40),
        index: "a".repeat(40),
        workingDiff: "b".repeat(40),
      };
      if (kind === "base") {
        tree.baseOverrides = [
          {
            path: "overrides.json",
            commit: "3".repeat(40),
            sha256: digest("overrides"),
          },
        ];
      }
      const treeHash = digest(JSON.stringify(tree));
      save(path.join(directory, "tree.json"), tree);
      save(path.join(directory, "run.json"), { treeHash });
      save(
        path.join(directory, "selected.json"),
        entries.map((entry) => entry.key),
      );
      for (const entry of entries) {
        writeFileSync(path.join(directory, entry.key + ".png"), png);
        writeFileSync(path.join(directory, entry.key + ".viewport.png"), png);
        save(path.join(directory, entry.key + ".json"), {
          ok: true,
          key: entry.key,
          mode: "replay",
          scopes: ["card"],
          contentBox: { left: 0, top: 0, width: 2, height: 2 },
          state: "visible card",
          notes: [],
          inputsHash: digest("fixture"),
          caseHash: digest(JSON.stringify(entry)),
          treeHash,
          ownerEvidence: { viewportHash: digest(png), rewrites: [] },
          shotGeometry: {
            main: {
              innerHeight: 2,
              unroundedDocumentOrigin: { x: 0, y: 0 },
              targetDocumentRect: { x: 0, y: 0, width: 2, height: 2 },
            },
            viewport: {
              innerHeight: 2,
              innerWidth: 2,
              window: { scrollX: 0, scrollY: 0 },
            },
          },
          widthCheck: { pngWidth: 2, viewportWidth: 2 },
          pngHash: digest(png),
        });
      }
      return directory;
    }
    await t.test(
      "a mandatory native pixel fails even with identical main PNGs",
      async (t) => {
        const [entry] = plan;
        const left = capture("native-base", "base", "1", [entry]);
        const right = capture("native-candidate", "candidate", "3", [entry]);
        const sidecar = path.join(right, entry.key + ".json");
        const native = path.join(right, entry.key + ".viewport.png");
        const record = readJson(sidecar);
        const changed = await sharp(png).negate().png().toBuffer();
        writeFileSync(native, changed);
        save(sidecar, {
          ...record,
          ownerEvidence: {
            ...record.ownerEvidence,
            viewportHash: digest(changed),
          },
        });
        t.mock.property(process, "env", {
          ...process.env,
          VRT_BASE_IDENTITY: path.join(left, "tree.json"),
          VRT_CANDIDATE_IDENTITY: path.join(right, "tree.json"),
        });
        const compare = async (name) =>
          (
            await score(
              [entry],
              [target],
              [left],
              [right],
              path.join(folder, name),
              1,
              false,
              false,
              true,
            )
          ).pairs[0];
        const pair = await compare("native-pixel");
        assert.equal(pair.differing, 0);
        assert(pair.companions.viewport.differing > 0);
        assert.equal(pair.passed, false);
        assert.match(pair.reason, /companion/i);
        const { bindingFor } = await import("./review/acceptance.mjs");
        const changedRecord = readJson(sidecar);
        save(sidecar, {
          ...changedRecord,
          notes: [{ kind: "missing-fixture", detail: "GET image /unrecorded" }],
        });
        const missing = await compare("native-missing-fixture");
        assert.equal(
          missing.reason,
          "Capture problem noted or evidence missing",
        );
        assert.equal(bindingFor(missing), undefined);
        for (const directory of [left, right]) {
          const file = path.join(directory, entry.key + ".json");
          const side = readJson(file);
          const viewport = {
            ...side.shotGeometry.viewport,
            clipSpace: "viewport",
            gifPins: [
              {
                frameIndex: 0,
                reason: "visible animated GIF",
                sourceSha256: digest("same GIF"),
                bounds: { x: 0, y: 0, width: 1, height: 1 },
              },
            ],
          };
          save(file, {
            ...side,
            notes: [],
            shotGeometry: { ...side.shotGeometry, viewport },
          });
        }
        const pinned = await compare("native-changed-pin");
        assert.equal(pinned.reason, "Pinned GIF capture pixels differ");
        assert.equal(bindingFor(pinned), undefined);
        save(sidecar, { ...record, ownerEvidence: { rewrites: [] } });
        assert.match(
          (await compare("native-absent")).reason,
          /missing paired viewport/i,
        );
      },
    );
    const base = capture("base", "base", "1", plan);
    const old = capture("old", "candidate", "2", plan);
    const supplement = capture(
      "supplement",
      "candidate",
      "3",
      plan.slice(0, 1),
    );
    t.mock.property(process, "env", {
      ...process.env,
      VRT_BASE: path.join(folder, "story-base"),
      VRT_PROJECT: path.join(folder, "story-candidate"),
      VRT_BASE_IDENTITY: path.join(base, "tree.json"),
      VRT_CANDIDATE_IDENTITY: path.join(supplement, "tree.json"),
    });
    const run = (name, entries, targets, candidates) =>
      score(entries, targets, [base], candidates, path.join(folder, name), 100);
    await t.test(
      "score proves paired iframe notes only with successful nonblank matching PNGs",
      async () => {
        const { captureInputsHash } = await import("./shared/evidence.mjs");
        const [entry] = plan;
        const left = capture("paired-note-base", "base", "1", [entry]);
        const right = capture("paired-note-candidate", "candidate", "3", [
          entry,
        ]);
        const inputs = {
          setupHash: digest("setup"),
          fixtureHash: digest("fixtures"),
        };
        const notes = [
          {
            kind: "incomplete-request",
            detail: "GET document /shell/iframe.html",
            aborted: true,
          },
        ];
        for (const directory of [left, right]) {
          const file = path.join(directory, entry.key + ".json");
          save(file, {
            ...readJson(file),
            ...inputs,
            inputsHash: captureInputsHash(inputs),
            notes,
          });
        }
        const check = async (name) =>
          (
            await score(
              [entry],
              [target],
              [left],
              [right],
              path.join(folder, name),
            )
          ).pairs[0];
        assert.equal((await check("exact-with-notes")).passed, true);
        const sidecar = path.join(right, entry.key + ".json");
        const record = readJson(sidecar);
        const missing = path.join(folder, "missing-viewport");
        mkdirSync(missing);
        for (const file of [
          "tree.json",
          "run.json",
          "selected.json",
          entry.key + ".json",
          entry.key + ".png",
        ]) {
          writeFileSync(
            path.join(missing, file),
            readFileSync(path.join(right, file)),
          );
        }
        const missingReport = await score(
          [entry],
          [target],
          [left],
          [missing],
          path.join(folder, "missing-with-notes"),
        );
        assert.equal(missingReport.pairs[0].passed, false);
        assert.match(missingReport.pairs[0].reason, /ENOENT.*\.viewport\.png/);
        for (const [name, bytes] of [
          ["larger", await sharp(png).resize(4, 4).png().toBuffer()],
          [
            "blank",
            await sharp({
              create: { width: 2, height: 2, channels: 4, background: "white" },
            })
              .png()
              .toBuffer(),
          ],
        ]) {
          writeFileSync(path.join(right, entry.key + ".viewport.png"), bytes);
          save(sidecar, {
            ...record,
            ownerEvidence: {
              ...record.ownerEvidence,
              viewportHash: digest(bytes),
            },
          });
          const pair = await check(name + "-with-notes");
          assert.equal(pair.differing, 0);
          assert.equal(pair.passed, false);
          assert.equal(pair.blank, name === "blank");
        }
        save(sidecar, { ...record, ok: false });
        assert.match(
          (await check("failed-with-notes")).reason,
          /capture failed/,
        );
      },
    );
    for (const [name, fields] of [
      ["later GIF frame", { path: "/iframe.html?id=story-b--default" }],
      ["native response", { path: "/iframe.html?id=story-c--default" }],
    ])
      await t.test("scored pair rejects candidate-only " + name, async () => {
        const entry = { key: "owner-control", width: 64, ...fields };
        const captures = ["base", "candidate"].map((side, i) =>
          capture(name + side, side, i ? "3" : "1", [entry]),
        );
        const bytes = Buffer.alloc(64 * 64 * 4, 255);
        for (let offset = 0; offset < bytes.length / 2; offset += 4)
          bytes[offset] = 64;
        for (const [index, dir] of captures.entries()) {
          const recordPath = path.join(dir, entry.key + ".json");
          const image = await sharp(bytes, {
            raw: { width: 64, height: 64, channels: 4 },
          })
            .png()
            .toBuffer();
          writeFileSync(path.join(dir, entry.key + ".png"), image);
          const ownerEvidence = { ...readJson(recordPath).ownerEvidence };
          if (name === "later GIF frame") {
            ownerEvidence.gif = {
              frames: ["same", index ? "changed" : "original"],
            };
          }
          if (name === "native response") {
            ownerEvidence.exchanges = [
              {
                key: "same request body",
                occurrences: [index ? "changed" : "original"],
              },
            ];
          }
          save(recordPath, {
            ...readJson(recordPath),
            pngHash: digest(image),
            ownerEvidence,
            mapExclusion: digest(entryMapStyle(entry)),
            contentBox: { left: 0, top: 0, width: 64, height: 64 },
            widthCheck: { pngWidth: 64, viewportWidth: 64 },
          });
        }
        const pair = (
          await score(
            [entry],
            [target],
            [captures[0]],
            [captures[1]],
            path.join(folder, name + "score"),
            100,
          )
        ).pairs[0];
        assert.equal(pair.passed, false);
        assert.equal(pair.reason, "Owner witnesses differ");
        assert.equal(pair.differing, 0);

        const candidate = path.join(captures[1], entry.key + ".json");
        save(candidate, { ...readJson(candidate), state: "loading" });
        const mismatch = await score([entry], [target], [captures[0]], [captures[1]],
          path.join(folder, name + "-state"), 100);
        assert.equal(mismatch.pairs[0].reason, "Different or unknown target state");
      });
    await t.test(
      "supplements have an independent denominator and preserve the failed parent evidence",
      async () => {
        const parent = { key: "parent", width: 2 };
        const crop = {
          key: "parent--component",
          width: 2,
          supplementOf: "parent",
        };
        const entries = [parent, crop];
        const [left, right] = ["base", "candidate"].map((side, i) =>
          capture("evidence-" + side, side, i ? "3" : "1", entries),
        );
        const problems = [
          {
            kind: "failed-api-request",
            detail: "GET fetch /api/items/new",
            status: 400,
          },
          {
            kind: "failed-api-request",
            detail: "GET fetch /api/items/new/options",
            status: 400,
          },
          {
            kind: "incomplete-request",
            detail: "GET fetch /api/suggestions",
            aborted: true,
          },
          { kind: "missing-fixture", detail: "Missing recorded occurrence" },
        ];
        for (const side of [left, right]) {
          const file = path.join(side, "parent.json");
          const notes =
            side === left ? [...problems, "one-sided map exception"] : problems;
          save(file, {
            ...readJson(file),
            ok: false,
            error: "late screenshot failure",
            notes,
            ownerEvidence: {
              expectedResponses: [{ status: 503, occurrence: 1 }],
            },
          });
        }
        const report = await score(
          entries,
          [target],
          [left],
          [right],
          path.join(folder, "supplement-score"),
          100,
        );
        assert.equal(report.pairs.length, 1);
        assert.equal(report.passed, 0);
        assert.deepEqual(report.pairs[0].notes.candidate, problems);
        assert.equal(
          report.pairs[0].notes.base.at(-1),
          "one-sided map exception",
        );
        assert.equal(
          report.pairs[0].ownerEvidence.base.expectedResponses[0].occurrence,
          1,
        );
        assert.equal(report.supplements[0].passed, true);
        assert.equal(report.witnesses[target.file].length, 0);
      },
    );
    function control(name, entries, left, right) {
      const planPath = path.join(folder, name + "-plan.json");
      const targetsPath = path.join(folder, name + "-targets.json");
      const output = path.join(folder, name);
      save(planPath, entries);
      save(targetsPath, [target]);
      execFileSync(process.execPath, [
        path.join(import.meta.dirname, "controls.mjs"),
        planPath, targetsPath, left, right, output, entries[0].key,
      ]);
      return output;
    }

    await t.test("Side-specific story harness", async (t) => {
      const entries = [{ ...plan[0], kind: "story" }];
      const [left, right] = ["base", "candidate"].map((side, index) => {
        const dir = capture("story-" + side, side, index ? "3" : "1", entries);
        const config = path.join(dir, ".storybook");
        mkdirSync(config);
        for (const file of ["main.ts", "preview.ts"])
          writeFileSync(path.join(config, file), side);
        const storyHarness = identifyStoryHarness(config, dir);
        const runFile = path.join(dir, "run.json");
        save(runFile, { ...readJson(runFile), tree: dir, storyHarness });
        const file = path.join(dir, "first.json");
        save(file, {
          ...readJson(file),
          storyHarness,
          svelteKitPayload: { base: "" },
        });
        return dir;
      });
      const compare = async (name, rhs = right, control = false) =>
        (
          await score(
            entries,
            [target],
            [left],
            [rhs],
            path.join(folder, name),
            100,
            control,
          )
        ).pairs[0];
      const pinned = await compare("pinned");
      assert(pinned.passed);
      const payloads = { base: { base: "" }, candidate: { base: "" } };
      assert.deepEqual(pinned.svelteKitPayload, payloads);
      await t.test("state mismatch prevents approval of a shifted crop", async () => {
        const file = path.join(right, "first.json");
        const original = readJson(file);
        const changed = readJson(file);
        changed.shotGeometry.main.targetDocumentRect.x++;
        save(file, { ...changed, state: "different card" });
        const mismatch = await compare("shifted-state");
        save(file, original);
        assert.equal(mismatch.reason, "Different or unknown target state");
      });
      await t.test(
        "asserted screenshots require the planned phase, completed play, bound inputs and nonblank pixels",
        async () => {
          const captureAt = { name: "error before cancel" };
          const entry = { ...entries[0], captureAt };
          const files = [left, right].map((dir) =>
            path.join(dir, "first.json"),
          );
          const records = files.map((file) => readJson(file));
          const setupHash = digest("runner");
          const fixtureHash = digest("fixtures");
          const fields = {
            capturedPhase: captureAt,
            phase: "final",
            lifecycle: "success",
            setupHash,
            fixtureHash,
            inputsHash: digest(JSON.stringify({ setupHash, fixtureHash })),
            caseHash: digest(JSON.stringify(entry)),
          };
          const check = async (name) =>
            (
              await score(
                [entry],
                [target],
                [left],
                [right],
                path.join(folder, name),
                100,
              )
            ).pairs[0];
          try {
            files.forEach((file, index) =>
              save(file, { ...records[index], ...fields }),
            );
            assert.equal((await check("asserted-valid")).passed, true);
            for (const [field, value] of Object.entries({
              capturedPhase: { name: "background" },
              lifecycle: "failed",
              fixtureHash: digest("unbound"),
            })) {
              save(files[1], { ...records[1], ...fields, [field]: value });
              assert.equal(
                (await check("asserted-" + field)).passed,
                false,
                field,
              );
            }
            const blank = await sharp({
              create: { width: 2, height: 2, channels: 4, background: "white" },
            })
              .png()
              .toBuffer();
            files.forEach((file, index) => {
              writeFileSync(path.join(path.dirname(file), "first.png"), blank);
              save(file, {
                ...records[index],
                ...fields,
                pngHash: digest(blank),
              });
            });
            assert.equal(
              (await check("asserted-blank")).reason,
              "Blank content box",
            );
          } finally {
            files.forEach((file, index) => {
              save(file, records[index]);
              writeFileSync(path.join(path.dirname(file), "first.png"), png);
            });
          }
        },
      );
      await t.test(
        "blank final selects paired initial only after successful lifecycle",
        async (t) => {
          const blank = await sharp({
            create: { width: 2, height: 2, channels: 4, background: "white" },
          })
            .png()
            .toBuffer();
          for (const dir of [left, right]) {
            const file = path.join(dir, "first.json");
            const record = readJson(file);
            const fields = {
              phase: "final",
              lifecycle: "success",
              setupHash: digest("runner"),
              fixtureHash: digest("final fixtures"),
            };
            const initialFixtures = digest("initial fixtures");
            const inputs = (fixtureHash) =>
              digest(
                JSON.stringify({ setupHash: fields.setupHash, fixtureHash }),
              );
            fields.inputsHash = inputs(fields.fixtureHash);
            save(path.join(dir, "first.initial.json"), {
              ...record,
              ...fields,
              phase: "initial",
              inputsHash: inputs(initialFixtures),
              fixtureHash: initialFixtures,
              finalInputsHash: fields.inputsHash,
            });
            copyFileSync(
              path.join(dir, "first.viewport.png"),
              path.join(dir, "first.initial.viewport.png"),
            );
            copyFileSync(
              path.join(dir, "first.png"),
              path.join(dir, "first.initial.png"),
            );
            writeFileSync(path.join(dir, "first.png"), blank);
            save(file, { ...record, ...fields, pngHash: digest(blank) });
          }
          const initial = await compare("initial");
          assert.equal(initial.passed, true, initial.reason);
          assert.equal(initial.phase, "initial");
          assert.equal(initial.final.blank, true);
          await t.test("control alters the compared initial phase", () => {
            const copy = path.join(folder, "initial-copy");
            cpSync(left, copy, { recursive: true });
            const output = control("initial-control", entries, left, copy);
            assert.equal(readJson(path.join(output, "red/report.json")).pairs[0].phase, "initial");
          });
          assert.match(initial.message, /blank final.*render-only/i);
          await t.test(
            "closed dialog leaves an empty final viewport on both trees",
            async (t) => {
              const viewport = { width: 968, height: 900 };
              const white = await sharp({
                create: { ...viewport, channels: 4, background: "white" },
              })
                .png()
                .toBuffer();
              for (const dir of [left, right]) {
                const file = path.join(dir, "first.json");
                const image = path.join(dir, "first.viewport.png");
                const original = readJson(file);
                t.after(() => {
                  save(file, original);
                  writeFileSync(image, png);
                });
                writeFileSync(image, white);
                save(file, {
                  ...original,
                  state: digest(""),
                  ownerEvidence: {
                    ...original.ownerEvidence,
                    viewport,
                    viewportHash: digest(white),
                  },
                });
              }
              const pair = await compare("closed-dialog");
              assert.equal(pair.phase, "initial", pair.reason);
              assert.equal(pair.final.companions.viewport.blank, true);
              assert.equal(pair.passed, true, pair.reason);
              const { bindingFor } = await import("./review/acceptance.mjs");
              assert.ok(bindingFor(pair)?.final);
            },
          );
          const file = path.join(right, "first.initial.json");
          const record = readJson(file);
          await t.test(
            "matching render-only sidecars must bind their fixture inputs",
            async () => {
              const leftFile = path.join(left, "first.initial.json");
              const before = readJson(leftFile);
              try {
                for (const file of [
                  leftFile,
                  path.join(right, "first.initial.json"),
                ])
                  save(file, {
                    ...readJson(file),
                    fixtureHash: digest("unbound fixtures"),
                  });
                assert.equal((await compare("unbound")).passed, false);
              } finally {
                save(leftFile, before);
                save(file, record);
              }
            },
          );
          for (const [field, value] of Object.entries({
            phase: "final",
            setupHash: digest("other"),
            fixtureHash: digest("other"),
            lifecycle: "failed",
            finalInputsHash: digest("other"),
          })) {
            save(file, { ...record, [field]: value });
            assert.equal((await compare("bad-initial-" + field)).passed, false);
          }
          writeFileSync(path.join(right, "first.initial.png"), blank);
          save(file, { ...record, pngHash: digest(blank) });
          assert.equal((await compare("blank-initial")).passed, false);
          writeFileSync(path.join(right, "first.initial.png"), png);
          save(file, record);
          const final = path.join(right, "first.json");
          save(final, {
            ...readJson(final),
            ok: false,
            error: "play assertion",
          });
          const failed = await compare("failed-play");
          assert.equal(failed.passed, false);
          assert.match(failed.reason, /play assertion/);
          assert.deepEqual(failed.svelteKitPayload, payloads);
          for (const dir of [left, right]) {
            writeFileSync(path.join(dir, "first.png"), png);
            const file = path.join(dir, "first.json");
            save(file, { ...readJson(file), ok: true, pngHash: digest(png) });
          }
        },
      );
      const sidecar = path.join(right, "first.json");
      const record = readJson(sidecar);
      save(sidecar, {
        ...record,
        storyHarness: readJson(path.join(left, "first.json")).storyHarness,
      });
      assert.equal((await compare("wrong-side")).passed, false);
      save(sidecar, record);
      for (const field of ["fixtureHash", "clock", "harness"]) {
        const { captureInputsHash } = await import("./shared/evidence.mjs");
        const inputs = {
          fixtureHash: "fixture",
          clock: "clock",
          harness: ["driver"],
        };
        const common = captureInputsHash({
          ...inputs,
          storyHarness: record.storyHarness,
        });
        assert.equal(
          common,
          captureInputsHash({ ...inputs, storyHarness: {} }),
        );
        assert.notEqual(
          common,
          captureInputsHash({ ...inputs, [field]: "different" }),
        );
      }
      const noise = path.join(folder, "story-noise");
      cpSync(left, noise, { recursive: true });
      assert((await compare("same-story-tree", noise, true)).passed);
      writeFileSync(path.join(left, ".storybook/preview.ts"), "changed");
      assert.equal(
        (await compare("modified-control", noise, true)).passed,
        false,
      );
      assert.equal((await compare("modified-preview")).passed, false);
    });

    await t.test("Story clip retains small target", async () => {
      const entry = { ...plan[0], clip: "#small", width: 1920 };
      const bytes = await sharp(png)
        .resize(40, 40, { kernel: "nearest" })
        .png()
        .toBuffer();
      const blank = await sharp({
        create: { width: 40, height: 40, channels: 4, background: "white" },
      })
        .png()
        .toBuffer();
      const left = capture("clip-base", "base", "1", [entry]);
      const right = capture("clip-candidate", "candidate", "3", [entry]);
      const widthCheck = {
        viewportWidth: 1920,
        pngWidth: 40,
        clip: { width: 40, height: 40 },
      };
      const contentBox = { left: 0, top: 0, width: 40, height: 40 };
      function set(dir, image, fields = {}) {
        const file = path.join(dir, "first.json");
        writeFileSync(path.join(dir, "first.png"), image);
        save(file, {
          ...readJson(file),
          pngHash: digest(image),
          widthCheck,
          contentBox,
          ...fields,
        });
      }
      set(left, bytes);
      for (const [name, image, fields, expected] of [
        ["tight", bytes, {}, true],
        ["empty", blank, {}, false],
        [
          "viewport",
          bytes,
          { widthCheck: { ...widthCheck, viewportWidth: 40 } },
          false,
        ],
        [
          "height",
          bytes,
          { widthCheck: { ...widthCheck, clip: { width: 40, height: 39 } } },
          false,
        ],
        ["cut", bytes, { contentBox: { ...contentBox, left: -1 } }, false],
      ]) {
        set(right, image, fields);
        const report = await score(
          [entry],
          [target],
          [left],
          [right],
          path.join(folder, "clip-" + name),
          100,
        );
        assert.equal(
          report.pairs[0].passed,
          expected,
          name + ": " + report.pairs[0].reason,
        );
      }
    });

    await t.test("Map layers hidden in every frame", async () => {
      const { mapExclusionStyle, installMapExclusion } =
        await import("./capture/capture-page.mjs");
      const entry = { ...plan[0], path: "/page" };
      const left = capture("map-base", "base", "1", [entry]);
      const right = capture("map-candidate", "candidate", "3", [entry]);
      const compare = async (name) =>
        (
          await score(
            [entry],
            [target],
            [left],
            [right],
            path.join(folder, name),
            100,
          )
        ).pairs[0];
      assert.equal((await compare("missing-map-style")).passed, false);
      const scripts = [];
      await installMapExclusion({
        addInitScript: (...args) => scripts.push(args),
      });
      assert.equal(scripts.length, 1);
      assert.equal(scripts[0][1], mapExclusionStyle);
      for (const selector of [
        ".maplibregl-canvas-container canvas",
        ".maplibregl-canvas",
        ".maplibregl-map .maplibregl-marker",
        ".gm-style",
      ])
        assert(mapExclusionStyle.includes(selector), selector);
      assert.doesNotMatch(
        mapExclusionStyle,
        /(?:^|,)\s*\.maplibregl-marker\b/m,
      );
      for (const dir of [left, right]) {
        const file = path.join(dir, "first.json");
        save(file, {
          ...readJson(file),
          mapExclusion: digest(mapExclusionStyle),
        });
      }
      assert((await compare("recorded-map-style")).passed);
    });

    await t.test("PNG width evidence", async () => {
      const wide = await sharp(png)
        .extend({ right: 1, background: "white" })
        .png()
        .toBuffer();
      const narrow = await sharp(png)
        .resize(1, 2, { fit: "fill" })
        .png()
        .toBuffer();
      const directory = capture("width-candidate", "candidate", "3", plan);
      const record = readJson(path.join(directory, "first.json"));
      async function compare(name, bytes, widthCheck) {
        writeFileSync(path.join(directory, "first.png"), bytes);
        save(path.join(directory, "first.json"), {
          ...record,
          pngHash: digest(bytes),
          widthCheck,
        });
        const report = await run(name, plan.slice(0, 1), [target], [directory]);
        return report.pairs[0];
      }
      const wrong = await compare("wrong-width", narrow, record.widthCheck);
      assert.match(
        wrong.reason ?? "",
        widthMismatch,
        "wrong-width PNG was scored",
      );
      const unchecked = await compare("unchecked", png, undefined);
      assert.match(
        unchecked.reason ?? "",
        missingWidthCheck,
        "unchecked PNG was scored",
      );
      assert((await compare("matching-width", png, record.widthCheck)).passed);
      const { checkPngWidth } = await import("./shared/evidence.mjs");
      assert.throws(() => checkPngWidth(narrow, 2, 3), widthMismatch);
      assert.throws(() => checkPngWidth(wide, 2), widthMismatch);
      const overflow = checkPngWidth(wide, 2, 3);
      const measured = await compare("measured-overflow", wide, overflow);
      assert.equal(measured.differing, 2);
      assert.equal(measured.reason, undefined);
    });
    await t.test("two pinned bases share one denominator", async () => {
      const baseIdentity = digest(
        JSON.stringify({
          ...readJson(path.join(base, "tree.json")),
          revision: "4".repeat(40),
        }),
      );
      const entries = [plan[0], { ...plan[1], baseIdentity }];
      const historical = capture("historical", "base", "4", entries.slice(1));
      const candidate = capture("current", "candidate", "3", entries);
      const report = await score(
        entries,
        [target],
        [historical, base],
        [candidate],
        path.join(folder, "combined"),
        100,
      );
      assert.equal(report.passed, 2);
      for (const pair of report.pairs) {
        assert.deepEqual(
          report.baseOverrides[pair.baseTree],
          readJson(path.join(base, "tree.json")).baseOverrides,
        );
      }
      const wrong = await run("misassigned", entries, [target], [candidate]);
      assert.match(wrong.pairs[1].reason, baseIdentityMismatch);
    });
    await t.test(
      "blank, cut, noted and different-state pairs supply no coverage",
      async () => {
        for (const [name, fields] of [
          ["blank", { contentBox: { left: 1, top: 0, width: 1, height: 2 } }],
          ["cut", { contentBox: { left: -1, top: 0, width: 3, height: 2 } }],
          [
            "fetch",
            {
              notes: [
                { kind: "incomplete-request", detail: "GET fetch /api/data" },
              ],
            },
          ],
          ["noted", { notes: ["navigation destroyed"] }],
          ["state", { state: "loading" }],
        ]) {
          const directory = capture(name, "candidate", "3", plan);
          const file = path.join(directory, "first.json");
          save(file, { ...readJson(file), ...fields });
          const report = await run(
            name + "-report",
            plan.slice(0, 1),
            [target],
            [directory],
          );
          assert.equal(report.passed, 0);
          assert.deepEqual(report.uncovered, ["Card.svelte"]);
          assert.equal(report.pairs[0].blank === true, name === "blank");
        }
      },
    );
    await t.test(
      "identical visible pixels with one-sided missing visual asset notes stay unproven",
      async () => {
        const directory = capture("crop-assets", "candidate", "3", plan);
        const file = path.join(directory, "first.json");
        save(file, {
          ...readJson(file),
          contentBox: { left: 0, top: 0, width: 2, height: 2 },
          notes: ["font", "image", "script", "stylesheet"].map((type) => ({
            kind: "incomplete-request",
            detail: "GET " + type + " /missing",
          })),
        });
        const report = await run(
          "allowed",
          plan.slice(0, 1),
          [{ ...target, candidateScopes: [], candidateHasStyle: false }],
          [directory],
        );
        assert.equal(report.passed, 0);
        assert.equal(
          report.pairs[0].reason,
          "Capture problem noted or evidence missing",
        );
        assert.deepEqual(report.uncovered, [target.file]);
      },
    );
    await t.test(
      "protected route with matching HTTP-200 permission errors supplies no witness",
      async () => {
        const entry = {
          key: "reports",
          kind: "route",
          auth: "authenticated",
          width: 2,
          account: { user: 1, tenant: 1 },
          protected: { grant: "viewReports", marker: "[data-ready]" },
        };
        const dirs = [
          capture("protected-base", "base", "1", [entry]),
          capture("protected-cand", "candidate", "3", [entry]),
        ];
        const response = new Response(
          JSON.stringify({ error: "Missing permission: viewReports" }),
          {
            status: 200,
          },
        );
        assert(response.ok);
        const state = digest((await response.json()).error);
        const check = (name) =>
          score(
            [entry],
            [target],
            [dirs[0]],
            [dirs[1]],
            path.join(folder, name),
            100,
          );
        function observed(dir, access) {
          const file = path.join(dir, entry.key + ".json");
          save(file, { ...readJson(file), state, access });
        }
        for (const dir of dirs)
          observed(dir, { effectiveGrants: [], visibleMarker: null });
        let report = await check("both-denied");
        assert.match(
          report.pairs[0].reason,
          /effective grant or success-only page marker/,
        );
        assert.deepEqual(report.witnesses[target.file], []);
        const access = {
          account: entry.account,
          authenticated: true,
          effectiveGrants: ["viewReports"],
          visibleMarker: entry.protected.marker,
        };
        for (const account of [
          { user: 2, tenant: 1 },
          { user: 1, tenant: 2 },
        ]) {
          for (const dir of dirs) observed(dir, { ...access, account });
          const swapped = await check("swapped-" + account.user);
          assert.equal(swapped.passed, 0, "swapped account scored");
          assert.deepEqual(swapped.uncovered, [target.file]);
        }
        observed(dirs[0], access);
        observed(dirs[1], { ...access, visibleMarker: null });
        assert.equal((await check("missing-marker")).passed, 0);
        observed(dirs[1], { ...access, effectiveGrants: [] });
        assert.equal((await check("missing-grant")).passed, 0);
        for (const dir of dirs) {
          observed(dir, access);
          const file = path.join(dir, entry.key + ".json");
          save(file, { ...readJson(file), state: digest("Reports ready") });
        }
        assert.equal((await check("both-authorized")).passed, 1);
        const input = path.join(folder, "protected-plan.json");
        save(input, [entry]);
        const result = spawnSync(
          process.execPath,
          [
            path.join(import.meta.dirname, "capture.mjs"),
            input,
            folder,
            folder,
            "HEAD",
            folder,
            "record",
          ],
          { encoding: "utf8", env: { ...process.env, AUTH_STATE: "" } },
        );
        assert.equal(result.status, 1);
        assert.match(result.stderr, /AUTH_STATE/);
      },
    );
    await t.test(
      "failed replay attaches the available diagnostic PNG to its row",
      async () => {
        const directory = capture("diagnostic", "candidate", "3", plan);
        writeFileSync(path.join(directory, "first.overlay.png"), png, { mode: 0 });
        save(path.join(directory, "first.json"), {
          ok: false,
          error: "missing POST /panel",
        });
        const report = await run(
          "diagnostic-row",
          [plan[0]],
          [target],
          [directory],
        );
        const [pair] = report.pairs;
        assert.equal(pair.passed, false);
        assert.equal(pair.key, "first");
        assert.match(pair.reason, /missing POST \/panel/);
        assert.deepEqual(
          pair.attachments.map(({ path, hash }) => [path, hash]),
          [
            ...[base, directory].flatMap((dir) =>
              ["first.png", "first.viewport.png"].map((file) => [
                path.join(dir, file),
                digest(png),
              ]),
            ),
          ],
        );
      },
    );

    await t.test(
      "different fixture digests prevent pixel comparison",
      async () => {
        const directory = capture("other-inputs", "candidate", "3", plan);
        const file = path.join(directory, "first.json");
        save(file, { ...readJson(file), inputsHash: digest("changed reply") });
        const { pairs } = await run(
          "incomparable",
          plan.slice(0, 1),
          [target],
          [directory],
        );
        assert.equal(pairs[0].reason, "capture inputs differ");
        assert.equal(pairs[0].differing, null);
      },
    );
    await t.test(
      "one differing pixel fails by default and needs explicit threshold opt-in",
      async () => {
        const entry = [{ key: "icon", width: 1280 }];
        const directories = [
          capture("icon-base", "base", "1", entry),
          capture("icon-candidate", "candidate", "3", entry),
        ];
        for (const [index, directory] of directories.entries()) {
          const image = sharp({
            create: {
              width: 1280,
              height: 900,
              channels: 4,
              background: "white",
            },
          });
          image.composite([
            {
              input: {
                create: {
                  width: 40,
                  height: 40,
                  channels: 4,
                  background: "red",
                },
              },
              left: 18,
              top: 0,
            },
            ...(index
              ? [
                  {
                    input: {
                      create: {
                        width: 1,
                        height: 1,
                        channels: 4,
                        background: "black",
                      },
                    },
                    left: 0,
                    top: 0,
                  },
                ]
              : []),
          ]);
          const bytes = await image.png().toBuffer();
          writeFileSync(path.join(directory, "icon.png"), bytes);
          const file = path.join(directory, "icon.json");
          save(file, {
            ...readJson(file),
            pngHash: digest(bytes),
            contentBox: { left: 0, top: 0, width: 1280, height: 900 },
            widthCheck: { viewportWidth: 1280, pngWidth: 1280 },
          });
        }
        const report = await score(
          entry,
          [target],
          [directories[0]],
          [directories[1]],
          path.join(folder, "icon-report"),
        );
        assert.equal(report.pairs[0].differing, 1);
        assert.equal(report.pairs[0].passed, false);
        assert.equal(report.categories.icon, undefined);
        assert.equal(report.pairs[0].group, "Below accuracy threshold");
        assert.deepEqual(report.witnesses[target.file], ["icon"]);
        assert.deepEqual(report.uncovered, []);
        await assert.rejects(
          score(
            entry,
            [target],
            [directories[0]],
            [directories[1]],
            path.join(folder, "forbidden"),
            99.9,
          ),
          /--allow-threshold/,
        );
        const planFile = path.join(folder, "icon-plan.json");
        const targetsFile = path.join(folder, "icon-targets.json");
        const relaxed = path.join(folder, "relaxed");
        save(planFile, entry);
        save(targetsFile, [target]);
        const args = [
          path.join(import.meta.dirname, "score.mjs"),
          planFile,
          targetsFile,
          ...directories,
          relaxed,
          "99.9",
        ];
        const refused = spawnSync(process.execPath, args, { encoding: "utf8" });
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /requires --allow-threshold/);
        const projectRoot = path.resolve(process.env.VRT_PROJECT ?? ".");
        const sharpModule =
          process.env.VRT_SHARP ||
          createRequire(path.join(projectRoot, "package.json")).resolve("sharp", {
            paths: [projectRoot, path.join(projectRoot, "node_modules/.pnpm")],
          });
        execFileSync(process.execPath, [...args, "--allow-threshold"], {
          env: { ...process.env, VRT_SHARP: sharpModule },
        });
        assert.equal(readJson(path.join(relaxed, "report.json")).passed, 1);
        const file = path.join(directories[1], "icon.json");
        const record = readJson(file);
        for (const [name, note] of [
          [
            "crop",
            { kind: "app-bounds", detail: "Content exceeds capture bounds" },
          ],
          [
            "asset",
            { kind: "incomplete-request", detail: "GET font /missing" },
          ],
        ]) {
          save(file, { ...record, notes: [note] });
          const noted = await score(
            entry,
            [target],
            [directories[0]],
            [directories[1]],
            path.join(folder, name),
            100,
          );
          assert.equal(noted.passed, 0);
          assert.deepEqual(noted.uncovered, [target.file]);
        }
      },
    );
    await t.test("mixed candidate revisions", async () => {
      const report = await run("mixed", plan, [target], [supplement, old]);
      assert(
        report.pairs[0].passed &&
          !report.pairs[1].passed &&
          report.pairs[1].reason.includes("identity"),
        "older fallback certified",
      );
    });
    await t.test("explicit exclusion and unique marker", async () => {
      const report = await run(
        "excluded",
        plan.slice(0, 1),
        [
          target,
          { ...target, file: "Menu.svelte", exclusion: "operator scope" },
        ],
        [supplement],
      );
      assert.deepEqual(report.exclusions, [
        { file: "Menu.svelte", reason: "operator scope" },
      ]);
      assert.deepEqual(report.witnesses[target.file], ["first"]);
    });
    await t.test("empty scope on candidate", async () => {
      const report = await run(
        "empty",
        plan.slice(0, 1),
        [{ ...target, candidateScopes: [] }],
        [supplement],
      );
      assert(
        report.uncovered.includes(target.file),
        "empty scope counted as witness",
      );
      assert.deepEqual(report.oneSided[target.file], [
        { key: "first", side: "base" },
      ]);
    });
    await t.test("replaced PNG", async () => {
      const original = await run(
        "original",
        plan.slice(0, 1),
        [target],
        [supplement],
      );
      assert(original.pairs[0].passed);
      const replacement = await sharp(png)
        .png({ compressionLevel: 0 })
        .toBuffer();
      assert.notEqual(digest(replacement), digest(png));
      writeFileSync(path.join(supplement, "first.png"), replacement);
      const report = await run(
        "replaced",
        plan.slice(0, 1),
        [target],
        [supplement],
      );
      assert(
        !report.pairs[0].passed &&
          report.pairs[0].reason.includes("PNG digest"),
        "replacement accepted by scorer",
      );
      assert.throws(
        () =>
          freezeAttachments(
            original.pairs[0].attachments,
            path.join(folder, "ui"),
          ),
        digestMismatch,
      );
    });
    await t.test("control scores a selected supplement directly", () => {
      const entries = [{ ...plan[0], supplementOf: "parent" }];
      const sides = ["left", "right"].map(name => capture(name + "-supplement", "base", "1", entries));
      control("control-supplement", entries, ...sides);
    });

    await t.test("red control provenance", () => {
      const noise = capture("noise", "base", "1", plan);
      const note = { kind: "failed-request", detail: "GET image /missing" };
      const setupHash = digest("setup");
      const fixtureHash = digest("fixture");
      const inputsHash = digest(JSON.stringify({ setupHash, fixtureHash }));
      for (const dir of [base, noise]) {
        const file = path.join(dir, "first.json");
        save(file, { ...readJson(file), setupHash, fixtureHash, inputsHash, notes: [note] });
      }
      const output = control("controls", plan, base, noise);
      assert.deepEqual(readJson(path.join(noise, "first.json")).notes, [note]);
      const record = readJson(path.join(output, "altered/first.json"));
      assert.equal(record.controlSource.pngHash, digest(png));
      assert.equal(record.controlSource.path, path.join(noise, "first.png"));
      assert.notEqual(record.pngHash, record.controlSource.pngHash);
      assert.equal(
        record.pngHash,
        digest(readFileSync(path.join(output, "altered/first.png"))),
      );
      assert.equal(
        readJson(path.join(output, "red/report.json")).pairs[0].differing,
        4,
      );
    });
    await t.test("Storybook operator setup (static)", async () => {
      const directory = path.join(folder, ".storybook");
      mkdirSync(directory);
      for (const file of ["preview.ts", "main.ts"])
        writeFileSync(path.join(directory, file), "export default {}");
      const { identifyStoryHarness } = await import("./plan/tree-identity.mjs");
      const initial = identifyStoryHarness(directory, folder);
      assert.deepEqual(Object.keys(initial).sort(), ["main.ts", "preview.ts"]);
      writeFileSync(
        path.join(directory, "preview.ts"),
        "export default { loaders: [] }",
      );
      assert.notDeepEqual(initial, identifyStoryHarness(directory, folder));
      const guide = readFileSync(
        new URL("../references/scripts.md", import.meta.url),
        "utf8",
      );
      for (const term of [
        "--config-dir",
        "VRT_STORY_HARNESS",
        "unverified until",
        "operator",
      ])
        assert(guide.includes(term), "guide missing " + term);
    });
  });
}
