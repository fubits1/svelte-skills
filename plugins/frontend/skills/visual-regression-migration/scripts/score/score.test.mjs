{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { storyTargetSizeProblem, symmetricCaptureProblem } =
    await import("../score.mjs");

  // A centred story root: when its height shrinks by 4px the root moves down by 2px and the tight crop follows.
  const side = (origin, rect) => ({
    shotGeometry: {
      main: {
        innerHeight: 900,
        unroundedDocumentOrigin: origin,
        targetDocumentRect: rect,
      },
      viewport: {
        innerHeight: 900,
        innerWidth: 968,
        window: { scrollX: 0, scrollY: 0 },
      },
    },
    ownerEvidence: { rewrites: [] },
  });
  const base = side(
    { x: 428.34375, y: 402 },
    { x: 428.34375, y: 402, width: 111.3125, height: 96 },
  );
  const shorter = side(
    { x: 428.34375, y: 404 },
    { x: 428.34375, y: 404, width: 111.3125, height: 92 },
  );
  const story = { kind: "story" };

  test("a centred story root that moved with its own height does not fail the origin check", () => {
    assert.equal(symmetricCaptureProblem(base, shorter, story), undefined);
  });

  test("the same pair still fails the origin check for any other witness", () => {
    assert.match(
      symmetricCaptureProblem(base, shorter, { kind: "app" }) ?? "",
      /crop origin/i,
    );
    assert.match(symmetricCaptureProblem(base, shorter) ?? "", /crop origin/i);
  });

  test("a centred story whose box shrank 80 px in width keeps its origin check off", () => {
    const wide = side(
      { x: 400.5, y: 410.5 },
      { x: 400.5, y: 410.5, width: 200, height: 80 },
    );
    const narrow = side(
      { x: 440.5, y: 420.5 },
      { x: 440.5, y: 420.5, width: 120, height: 60 },
    );
    assert.equal(symmetricCaptureProblem(wide, narrow, story), undefined);
    assert.match(
      symmetricCaptureProblem(wide, narrow, {}) ?? "",
      /crop origin/i,
    );
  });

  test("a story target that sits elsewhere inside its crop still fails", () => {
    const moved = side(
      { x: 428.34375, y: 404 },
      { x: 428.34375, y: 409, width: 111.3125, height: 92 },
    );
    assert.match(
      symmetricCaptureProblem(base, moved, story) ?? "",
      /position/i,
    );
  });

  test("a story pair without target geometry fails", () => {
    const missing = side({ x: 428.34375, y: 404 }, undefined);
    assert.match(
      symmetricCaptureProblem(base, missing, story) ?? "",
      /position/i,
    );
  });

  test("the target box size is compared for stories only", () => {
    assert.match(storyTargetSizeProblem(base, shorter, story) ?? "", /size/i);
    assert.equal(storyTargetSizeProblem(base, base, story), undefined);
    assert.equal(
      storyTargetSizeProblem(base, shorter, { kind: "app" }),
      undefined,
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const scorer = await import("../score.mjs");

  const record = (origin, rewrites = []) => ({
    shotGeometry: {
      main: { innerHeight: 1420, unroundedDocumentOrigin: origin },
      viewport: {
        innerHeight: 900,
        innerWidth: 968,
        window: { scrollX: 0, scrollY: 17 },
      },
    },
    ownerEvidence: { rewrites },
  });

  test("identical cropped pixels cannot conceal a shifted card", () => {
    const base = record({ x: 5, y: 20 });
    for (const [x, y] of [
      [5, 32],
      [5.501, 20],
    ]) {
      assert.match(
        scorer.symmetricCaptureProblem(base, record({ x, y })),
        /origin/i,
      );
    }
    assert.equal(
      scorer.symmetricCaptureProblem(base, record({ x: 5.5, y: 20.5 })),
      undefined,
    );
  });

  test("one-sided height, sticky and scrollport writes invalidate equal pixels", () => {
    const origin = { x: 0, y: 0 };
    for (const property of ["height", "inset", "overflow-x", "overflow-y"]) {
      const rewrite = {
        path: "html/body/main",
        property,
        oldValue: "",
        newValue: "auto",
      };
      assert.match(
        scorer.symmetricCaptureProblem(
          record(origin),
          record(origin, [rewrite]),
        ),
        /rewrite/i,
      );
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const score = await import("../score.mjs");
  const { sharp } = await import("./pixels.mjs");

  test("only changed pixels inside a painted GIF rectangle implicate the pin", async () => {
    const geometry = {
      clipSpace: "document",
      clip: { x: 8, y: 6 },
      window: { scrollX: 3, scrollY: 2 },
      gifPins: [{ bounds: { x: 6, y: 5, width: 1, height: 1 } }],
    };
    const side = async (points, main = geometry) => {
      const pixels = Buffer.alloc(4 * 4 * 3);
      for (const [x, y] of points) pixels[(4 * y + x) * 3] = 255;
      return {
        bytes: await sharp(pixels, {
          raw: { channels: 3, height: 4, width: 4 },
        })
          .png()
          .toBuffer(),
        record: { shotGeometry: { main } },
      };
    };
    const base = await side([]);
    assert.equal(
      await score.pinnedPixelProblem(
        base,
        await side([
          [0, 0],
          [2, 2],
        ]),
      ),
      undefined,
    );
    assert.match(
      await score.pinnedPixelProblem(base, await side([[1, 1]])),
      /Pinned GIF/,
    );
    const shifted = { ...geometry, clip: { x: 9, y: 7 } };
    assert.match(
      await score.pinnedPixelProblem(base, await side([[0, 0]], shifted)),
      /Pinned GIF/,
    );
  });

  test("Companion pins protect viewport and overlay pixels", async () => {
    for (const name of ["viewport", "overlay"]) {
      const make = async (red) => ({
        bytes: await sharp(Buffer.from([red, 0, 0]), {
          raw: { width: 1, height: 1, channels: 3 },
        })
          .png()
          .toBuffer(),
        record: {
          shotGeometry: {
            main: { clipSpace: "viewport", gifPins: [] },
            [name]: {
              clipSpace: "viewport",
              gifPins: [{ bounds: { x: 0, y: 0, width: 1, height: 1 } }],
            },
          },
        },
      });
      assert.equal(
        await score.pinnedPixelProblem(await make(0), await make(1), name),
        "Pinned GIF capture pixels differ",
      );
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { resolveScssParser } = await import("../shared/style-helpers.mjs");
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { join } = await import("node:path");
  const { test } = await import("node:test");
  const evidence = await import("../shared/evidence.mjs");
  const { indexCaptures } = await import("../score.mjs");

  const entryId = "story-src-lib-example-stories-pop";
  const storyId = "example-pop--ünïcode";
  const file = "src/lib/example/stories/Pop.stories.svelte";
  const widths = [968, 1920];

  function workspace(t) {
    const directory = mkdtempSync(join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true }));
    return directory;
  }

  test("indexed non-ASCII export keys survive planning, capture filenames and score indexing", (t) => {
    const folder = workspace(t);
    const manifest = join(folder, "manifest.json");
    const index = join(folder, "index.json");
    const plan = join(folder, "plan.json");
    const entry = {
      id: entryId,
      kind: "story",
      file,
      exports: ["Ünïcode"],
      auth: "anonymous",
      mapCanvas: true,
      fixtureSource: "candidate",
    };
    writeFileSync(
      manifest,
      JSON.stringify({ version: 1, widths, entries: [entry] }),
    );
    writeFileSync(
      index,
      JSON.stringify({
        entries: {
          [storyId]: {
            id: storyId,
            type: "story",
            importPath: "./" + file,
            exportName: "Ünïcode",
          },
        },
      }),
    );
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../plan.mjs"), manifest, plan, index, index],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          VRT_INPUTS: "[]",
          VRT_BASE: folder,
          VRT_PROJECT: folder,
          VRT_SCSS_PARSER: resolveScssParser(),
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const rows = JSON.parse(readFileSync(plan));
    const keys = widths.map(
      (width) => entryId + "--" + storyId + "--" + width + "--screen",
    );
    assert.deepEqual(
      rows.map((row) => row.key),
      keys,
    );
    writeFileSync(
      join(folder, "selected.json"),
      JSON.stringify(rows.map((row) => row.key)),
    );
    assert.deepEqual([...indexCaptures([folder]).keys()], keys);
    for (const [i, row] of rows.entries()) {
      assert.equal(row.mapCanvas, true);
      assert.equal(row.fixtureSource, "candidate");
      assert.equal(
        new URL(row.path, "http://localhost").searchParams.get("id"),
        storyId,
      );
      assert.equal(
        evidence.captureStem(row.key, "final") + ".png",
        keys[i] + ".png",
      );
      assert.equal(
        evidence.captureStem(row.key, "initial") + ".json",
        keys[i] + ".initial.json",
      );
    }
  });

  test("score selection rejects dots and path separators in case keys", (t) => {
    const folder = workspace(t);
    for (const separator of [".", "/", "\\"]) {
      for (const id of [storyId, "example-pop--default"]) {
        const key = entryId + "--" + id + separator + "x--968--screen";
        writeFileSync(join(folder, "selected.json"), JSON.stringify([key]));
        assert.throws(
          () => indexCaptures([folder]),
          /invalid capture selection/,
        );
      }
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { registerHooks } = await import("node:module");
  const { test } = await import("node:test");

  test("the negative control only accepts failures caused by altered pixels", async () => {
    const { isPixelFailure } = await import("../score.mjs");
    const pair = { passed: false, differing: 1 };
    assert.ok(isPixelFailure(pair));
    for (const reason of [
      "Pinned GIF capture pixels differ",
      "Original capture pixels differ",
    ]) {
      assert.ok(isPixelFailure({ ...pair, reason }));
    }
    assert.ok(!isPixelFailure({ ...pair, reason: "Blank content box" }));
    assert.ok(!isPixelFailure({ ...pair, passed: true }));
    assert.ok(!isPixelFailure({ ...pair, differing: 0 }));
  });

  async function controlFailure(t, expected, recorded = true) {
    const stubs = {
      "node:fs":
        "export const mkdirSync = () => {}, copyFileSync = null, readFileSync = null, writeFileSync = null",
      "./score/pixels.mjs": "export const sharp = null, decodeRgba = null",
      "./score.mjs": `
			export const readJson = () => [{key: 'pilot', kind: 'story'}], readThreshold = Number
			export const indexCaptures = ([port]) => port
			export const isPixelFailure = null
			export const readCapture = port => ({record: {treeHash: 'same', origin: ${recorded ? "'http://localhost:' + port" : "undefined"}}})
			export const score = () => ({pairs: [{passed: false, reason: 'capture inputs differ'}]})
		`,
    };
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (
          context.parentURL?.includes("/controls.mjs?") &&
          Object.hasOwn(stubs, specifier)
        ) {
          return {
            shortCircuit: true,
            url: "data:text/javascript," + encodeURIComponent(stubs[specifier]),
          };
        }
        return next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
    t.mock.property(process, "argv", [
      "node",
      "controls",
      "plan",
      "targets",
      "4100",
      "4101",
      "output",
      "pilot",
    ]);
    await assert.rejects(
      import("../controls.mjs?recorded=" + recorded),
      expected,
    );
  }

  test("controls name the recorded origin for mismatched captures", (t) =>
    controlFailure(t, /Recapture the control at http:\/\/localhost:4100/));
  test("control input failures ask for identical settings", (t) =>
    controlFailure(t, /Capture inputs differ\. Use identical settings/, false));
}

{
  const { default: assert } = await import("node:assert/strict");
  const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { default: path } = await import("node:path");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const { digest } = await import("../shared/evidence.mjs");
  const { compareImages, sharp } = await import("./pixels.mjs");

  function workspace(t) {
    const directory = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true }));
    return directory;
  }

  const white = (width = 4, height = 2) =>
    sharp({ create: { width, height, channels: 4, background: "white" } });
  const dot = (bytes, left, top, background, size = 1) =>
    sharp(bytes)
      .composite([
        {
          input: {
            create: { width: size, height: size, channels: 4, background },
          },
          left,
          top,
        },
      ])
      .png()
      .toBuffer();

  const markRecord = {
    contentBox: { left: 16.6875, top: 16, width: 58.640625, height: 30 },
    shotGeometry: {
      main: {
        clipSpace: "document",
        clip: { x: 438, y: 419, width: 92, height: 62 },
      },
      viewport: {
        innerWidth: 968,
        innerHeight: 900,
        window: { scrollX: 0, scrollY: 0 },
      },
    },
  };

  async function compareMarkViewports(t, candidateMark) {
    const folder = workspace(t);
    const { innerWidth, innerHeight } = markRecord.shotGeometry.viewport;
    const empty = await white(innerWidth, innerHeight).png().toBuffer();
    const painted = (left, top) => dot(empty, left, top, "black", 16);
    const base = await painted(455, 435);
    const candidate = candidateMark ? await painted(...candidateMark) : empty;
    const candidateRecord = {
      ...markRecord,
      contentBox: { left: 16.25, top: 16, width: 59.5, height: 30 },
    };
    return compareImages(
      "base",
      "candidate",
      path.join(folder, "diff.png"),
      base,
      candidate,
      undefined,
      [],
      [markRecord, candidateRecord],
    );
  }

  for (const [name, mark, blank] of [
    [
      "a sparse mark in its recorded viewport content box counts as rendered",
      [455, 435],
      false,
    ],
    [
      "an empty candidate viewport still counts as blank beside a rendered base",
      undefined,
      true,
    ],
    [
      "a sparse mark outside the scheduled viewport content box cannot prove rendering",
      [17, 16],
      true,
    ],
  ]) {
    test(name, async (t) => {
      assert.equal((await compareMarkViewports(t, mark)).blank, blank);
    });
  }

  // 99.9% of 1920x900 is 1,726,272 pixels, so a 195x60 card with about 1,000 painted pixels leaves the
  // whole viewport "uniform" at 1920 while the 968 viewport (871 pixels of slack) is not.
  const cardRecord = {
    contentBox: { left: 16.5, top: 16, width: 195, height: 60 },
    shotGeometry: {
      main: {
        clipSpace: "document",
        clip: { x: 846, y: 404, width: 228, height: 92 },
      },
      viewport: {
        innerWidth: 1920,
        innerHeight: 900,
        window: { scrollX: 0, scrollY: 0 },
      },
    },
  };

  async function compareCardViewports(t, records) {
    const folder = workspace(t);
    const { innerWidth, innerHeight } = cardRecord.shotGeometry.viewport;
    const empty = await white(innerWidth, innerHeight).png().toBuffer();
    const base = await dot(empty, 875, 436, "black", 32);
    const candidate = await dot(empty, 875, 440, "black", 32);
    return compareImages(
      "base",
      "candidate",
      path.join(folder, "diff.png"),
      base,
      candidate,
      undefined,
      [],
      records,
    );
  }

  test("a card that paints under 0.1% of a 1920 viewport counts as rendered through its content box", async (t) => {
    const result = await compareCardViewports(t, [cardRecord, cardRecord]);
    assert.equal(result.blank, false);
    assert.ok(result.differing > 0);
  });

  test("the same sparse 1920 viewport is blank without a recorded content box", async (t) => {
    assert.equal((await compareCardViewports(t, undefined)).blank, true);
  });

  test("compareImages leaves ignored rectangles out of the differing count and still counts pixels outside", async (t) => {
    const folder = workspace(t);
    const base = await white().png().toBuffer();
    const left = path.join(folder, "left.png");
    const right = path.join(folder, "right.png");
    writeFileSync(left, base);
    writeFileSync(right, await dot(base, 0, 0, "blue"));
    const ignore = [{ x: 0, y: 0, width: 2, height: 2 }];
    const ignored = await compareImages(
      left,
      right,
      path.join(folder, "a.png"),
      undefined,
      undefined,
      undefined,
      ignore,
    );
    assert.equal(ignored.differing, 0);
    assert.equal(ignored.ignoredPixelsDiffer, true);
    writeFileSync(
      right,
      await dot(await dot(base, 0, 0, "blue"), 3, 1, "blue"),
    );
    const outside = await compareImages(
      left,
      right,
      path.join(folder, "b.png"),
      undefined,
      undefined,
      undefined,
      ignore,
    );
    assert.equal(outside.differing, 1);
    const plain = await compareImages(left, right, path.join(folder, "c.png"));
    assert.equal(plain.differing, 2);
  });

  test("the viewport companion of a Storybook panel capture ignores the manager sidebar column", async (t) => {
    const { score, readJson } = await import("../score.mjs");
    const folder = workspace(t);
    const save = (file, value) => writeFileSync(file, JSON.stringify(value));
    const entry = {
      key: "first",
      width: 2,
      storyPanel: { name: "Controls", witness: "row" },
    };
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
    function capture(name, kind, revision) {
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
      save(path.join(directory, "selected.json"), [entry.key]);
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
            targetDocumentRect: { x: 1, y: 0, width: 1, height: 2 },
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
      return directory;
    }
    const left = capture("base", "base", "1");
    const right = capture("candidate", "candidate", "3");
    t.mock.property(process, "env", {
      ...process.env,
      VRT_BASE_IDENTITY: path.join(left, "tree.json"),
      VRT_CANDIDATE_IDENTITY: path.join(right, "tree.json"),
    });
    const sidecar = path.join(right, entry.key + ".json");
    const record = readJson(sidecar);
    async function compare(name, bytes, observations) {
      writeFileSync(path.join(right, entry.key + ".viewport.png"), bytes);
      save(sidecar, {
        ...record,
        ownerEvidence: { ...record.ownerEvidence, ...observations, viewportHash: digest(bytes) },
      });
      return (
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
    }
    const settled = await compare("settled", png, {
      loadersBefore: [], loadersAfter: [], loaderWaits: [{ count: 1 }],
    });
    assert.equal(settled.reason, undefined);
    const sidebar = await compare("sidebar", await dot(png, 0, 1, "blue"));
    assert.equal(sidebar.differing, 0);
    assert.equal(sidebar.companions.viewport.differing, 0);
    assert.doesNotMatch(sidebar.reason ?? "", /companion/i);
    const panel = await compare("panel", await dot(png, 1, 1, "blue"));
    assert.equal(panel.companions.viewport.differing, 1);
    assert.match(panel.reason, /companion/i);
    const plain = { ...entry };
    delete plain.storyPanel;
    const caseHash = digest(JSON.stringify(plain));
    for (const directory of [left, right]) {
      const file = path.join(directory, entry.key + ".json");
      save(file, { ...readJson(file), caseHash });
    }
    writeFileSync(
      path.join(right, entry.key + ".viewport.png"),
      await dot(png, 0, 1, "blue"),
    );
    save(sidecar, {
      ...readJson(sidecar),
      ownerEvidence: {
        viewportHash: digest(await dot(png, 0, 1, "blue")),
        rewrites: [],
      },
    });
    const other = (
      await score(
        [plain],
        [target],
        [left],
        [right],
        path.join(folder, "plain"),
        1,
        false,
        false,
        true,
      )
    ).pairs[0];
    assert.equal(
      other.companions.viewport.differing,
      1,
      "an ordinary story keeps the whole viewport",
    );
  });

  test("the viewport companion hides the caret and waits for finite animations before the shot", async () => {
    const {
      viewportShotOptions,
      finiteAnimationsRunning,
      settleFiniteAnimations,
    } = await import("../capture/capture-page.mjs");
    assert.deepEqual(viewportShotOptions("a/b.png"), {
      path: "a/b.viewport.png",
      animations: "disabled",
      scale: "css",
      caret: "hide",
    });
    assert.deepEqual(viewportShotOptions(undefined), {
      path: undefined,
      animations: "disabled",
      scale: "css",
      caret: "hide",
    });
    const animation = (playState, endTime) => ({
      playState,
      effect: { getComputedTiming: () => ({ endTime }) },
    });
    const running = (list) =>
      runInNewContext("(" + finiteAnimationsRunning + ")()", {
        document: { getAnimations: () => list },
      });
    assert.equal(
      running([
        animation("running", 200),
        animation("running", Infinity),
        animation("finished", 200),
        animation("paused", 200),
      ]),
      1,
    );
    assert.equal(running([animation("pending", 200)]), 1);
    assert.equal(running([]), 0);
    let polls = 0;
    const frames = [
      { evaluate: async () => (polls++ < 2 ? 1 : 0) },
      { evaluate: async () => 0 },
    ];
    await settleFiniteAnimations({ frames: () => frames }, 5000, 1);
    assert.equal(polls, 3);
    await assert.doesNotReject(
      settleFiniteAnimations(
        { frames: () => [{ evaluate: async () => 1 }] },
        20,
        5,
      ),
    );
    const source = readFileSync(
      path.join(import.meta.dirname, "../capture/capture-page.mjs"),
      "utf8",
    );
    const block = source.slice(
      source.indexOf("async function retainScheduledViewport"),
    );
    assert(
      block.indexOf("await settleFiniteAnimations(page)") > 0 &&
        block.indexOf("await settleFiniteAnimations(page)") <
          block.indexOf("evidence.viewportHash"),
      "retainScheduledViewport settles animations before the companion shot",
    );
    assert(block.includes("viewportShotOptions(screenshotPath)"));
  });

  test("an infinite animation lets the viewport paint settle only with animations disabled", async () => {
    const { viewportShotOptions, routePaint } =
      await import("../capture/capture-page.mjs");
    const frames = [
      await white().png().toBuffer(),
      await dot(await white().png().toBuffer(), 1, 1, "red"),
    ];
    const shooter = () => {
      let tick = 0;
      return async (options) =>
        options.animations === "disabled" ? frames[0] : frames[tick++ % 2];
    };
    const entry = { kind: "story", path: "/iframe.html" };
    const paint = (options) => {
      const shoot = shooter();
      return routePaint(entry, () => shoot(options), {}, true);
    };
    assert.deepEqual(await paint(viewportShotOptions("a/b.png")), frames[0]);
    const { animations, ...without } = viewportShotOptions("a/b.png");
    assert.equal(animations, "disabled");
    await assert.rejects(paint(without), /Viewport paint did not settle/);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const capture = await import("../capture/capture-page.mjs");
  const { sharp } = await import("./pixels.mjs");
  const { symmetricCaptureProblem } = await import("../score.mjs");

  test("a moving map must reach a repeatable paint before capture accepts it", async () => {
    const frames = await Promise.all(
      [0, 1, 2, 2, 2].map((value) =>
        sharp(Buffer.from([value, 0, 0, 255]), {
          raw: { width: 1, height: 1, channels: 4 },
        })
          .png()
          .toBuffer(),
      ),
    );
    const expected = frames.at(-1);
    const take = async () => frames.shift();
    assert.deepEqual(
      await capture.stableMapPaint(take, async () => {}),
      expected,
    );
    assert.equal(frames.length, 0);
  });

  test("changed pixels beneath an otherwise identical native sticky fail pair scoring", () => {
    const side = (hash) => ({
      ownerEvidence: { rewrites: [] },
      shotGeometry: {
        main: {
          unroundedDocumentOrigin: { x: 0, y: 0 },
          innerHeight: 1200,
          stickyUnderlays: [{ hash }],
        },
        viewport: {
          innerWidth: 968,
          innerHeight: 900,
          window: { scrollX: 0, scrollY: 0 },
        },
      },
    });
    assert.equal(symmetricCaptureProblem(side("a"), side("a")), undefined);
    assert.match(symmetricCaptureProblem(side("a"), side("b")), /sticky/i);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { acceptablePairNotes } = await import("./capture-notes.mjs");
  const { captureInputsHash } = await import("../shared/evidence.mjs");

  const autocomplete = {
    kind: "failed-api-request",
    detail: "GET fetch /api/items/autocomplete/query",
    aborted: true,
  };
  const frame = {
    kind: "incomplete-request",
    detail: "GET document /shell/iframe.html",
    aborted: true,
  };
  const setupHash = "a".repeat(64);
  const fixtureHash = "b".repeat(64);
  const record = {
    ok: true,
    setupHash,
    fixtureHash,
    inputsHash: captureInputsHash({ setupHash, fixtureHash }),
  };
  const viewport = { differing: 0, blank: false };
  const evidence = { records: [record, record], companions: { viewport } };

  function accepts(base, candidate, context = evidence, blank = false) {
    return acceptablePairNotes(base, candidate, 0, [], blank, context);
  }

  test("matching capture errors fail even when inputs and images agree", () => {
    for (const kind of ["app-bounds", "story-bounds", "page-error", "missing-fixture"]) {
      assert.equal(accepts([{ kind }], [{ kind }]), false, kind);
    }
  });

  test("paired aborted autocomplete and iframe requests allow exact nonblank captures", () => {
    for (const note of [autocomplete, frame]) {
      assert.equal(accepts([note], [{ ...note }]), true);
    }
  });

  test("aborted and failed GET differences pass on either side with verified identical images", () => {
    for (const note of [
      autocomplete,
      frame,
      { ...autocomplete, aborted: false, status: 503 },
      { kind: "failed-request", detail: "GET image /photo.png" },
    ]) {
      assert.equal(accepts([note], []), true);
      assert.equal(accepts([], [note]), true);
      assert.equal(accepts([note], [autocomplete]), true);
    }
  });

  test("mutating requests and other note differences still fail on identical images", () => {
    for (const note of [
      { kind: "incomplete-request", detail: "GET fetch /api/other" },
      ...["POST", "PUT", "PATCH", "DELETE"].map((method) => ({
        ...autocomplete,
        detail: method + " fetch /api/update",
      })),
    ]) {
      assert.equal(accepts([note], []), false);
      assert.equal(accepts([], [note]), false);
      assert.equal(accepts([note], [{ ...note, aborted: false }]), false);
      assert.equal(accepts([autocomplete, note], [autocomplete]), false);
    }
  });

  test("matching notes require every companion and successful captures with verified inputs", () => {
    for (const [base, candidate] of [
      [[frame], [frame]],
      [[], [autocomplete]],
      [[autocomplete], []],
    ]) {
      for (const companions of [
        {},
        { viewport: { ...viewport, blank: true } },
        { viewport: { ...viewport, differing: 1 } },
        { viewport, overlay: { ...viewport, differing: 1 } },
        { viewport: { ...viewport, ignoredPixelsDiffer: true } },
      ]) {
        assert.equal(
          accepts(base, candidate, { ...evidence, companions }),
          false,
        );
      }
      for (const change of [
        { ok: false },
        { lifecycle: "failed" },
        { setupHash: "c".repeat(64) },
        { fixtureHash: "d".repeat(64) },
        { inputsHash: "e".repeat(64) },
      ]) {
        assert.equal(
          accepts(base, candidate, {
            ...evidence,
            records: [record, { ...record, ...change }],
          }),
          false,
        );
      }
      assert.equal(accepts(base, candidate, evidence, true), false);
      assert.equal(
        acceptablePairNotes(base, candidate, 1, [], false, evidence),
        false,
      );
      assert.equal(acceptablePairNotes(base, candidate, 0, [], false), false);
    }
  });
}
