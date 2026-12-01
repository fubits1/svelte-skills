if (import.meta.main && typeof window === "undefined") {
  const { test } = await import("node:test");
  test.skip("Browser suite runs with vitest.compare.config.mjs");
  const { default: assert } = await import("node:assert/strict");
  const { registerHooks } = await import("node:module");

  await test("compare attaches each frozen diagnostic to the failed scheduled test", async (t) => {
    const attachments = ["base", "candidate"].map((name) => ({
      name,
      path: "/verified/" + name + ".png",
      contentType: "image/png",
    }));
    const report = {
      baseOverrides: {
        pin: [
          {
            path: "dictionary",
            commit: "3".repeat(40),
            sha256: "4".repeat(64),
          },
        ],
      },
      pairs: [
        {
          key: "panel",
          svelteKitPayload: { base: { base: "" }, candidate: { base: "" } },
          expectedBase: "pin",
          passed: false,
          message: "Missing POST /panel",
          diagnostics: attachments.map((a) => a.path),
          attachments,
        },
      ],
      uncovered: [],
    };
    report.categories = {
      stale: "acceptance stale",
      valid: "accepted by owner",
      threshold: "within threshold, 1 px",
    };
    report.accepted = { stale: { at: "old" } };
    report.pairs.push(
      { key: "stale", passed: true },
      { key: "valid", passed: false },
      { key: "threshold", passed: true, differing: 1 },
    );
    const rows = new Map();
    const artifacts = [];
    globalThis.__compareTestApi = {
      describe: (_, register) => register(),
      inject: (key) => {
        assert.equal(key, "visualReport");
        return report;
      },
      test: (name, run) => rows.set(name, run),
      recordArtifact: (task, artifact) => artifacts.push({ task, artifact }),
    };
    t.after(() => {
      delete globalThis.__compareTestApi;
    });
    const stub =
      "data:text/javascript,export const { describe, inject, test, recordArtifact } = globalThis.__compareTestApi";
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (
          specifier === "vitest" &&
          context.parentURL ===
            new URL("./compare.test.mjs?offline", import.meta.url).href
        )
          return { url: stub, shortCircuit: true };
        return next(specifier, context);
      },
    });
    t.after(() => hooks.deregister());
    await import("./compare.test.mjs?offline");
    assert.deepEqual([...rows.keys()].sort(), [
      "panel",
      "stale",
      "threshold",
      "valid",
    ]);
    const task = { id: "panel" };
    const annotations = [];
    const annotate = async (message, attachment) =>
      annotations.push({ message, attachment });
    await assert.rejects(
      rows.get("panel")({ task, annotate }),
      /Missing POST \/panel/,
    );
    assert.deepEqual(annotations.shift(), {
      message: "1 base overrides (listed in report.baseOverrides)",
      attachment: undefined,
    });
    assert.equal(
      annotations.shift().message,
      "SvelteKit payload " + JSON.stringify(report.pairs[0].svelteKitPayload),
    );
    assert.deepEqual(
      annotations,
      attachments.map(({ name, path, contentType }) => ({
        message: name,
        attachment: { path, contentType },
      })),
    );
    assert.equal(artifacts.length, 0);
    annotations.length = 0;
    await assert.rejects(
      rows.get("stale")({ task, annotate }),
      /acceptance stale/,
    );
    await rows.get("valid")({ task, annotate });
    await assert.rejects(
      rows.get("threshold")({ task, annotate }),
      /within threshold, 1 px/,
    );
    assert.deepEqual(
      annotations.map((row) => row.message),
      ["acceptance stale", "accepted by owner", "within threshold, 1 px"],
    );
  });
} else {
  const { reviewPassed } = await import("./review-result.mjs");
  const { describe, inject, recordArtifact, test } = await import("vitest");

  const report = inject("visualReport");
  // Vitest UI addresses a test by group and test position, so a fixed group order keeps saved links valid across rescores.
  const groupOrder = [
    "Identical pixels",
    "Below accuracy threshold",
    "Incomparable",
    "Capture problem noted or evidence missing",
    "Different or unknown target state",
    "Nonzero pixel differences within threshold",
    "Blank content box",
  ];
  const rank = (group) =>
    groupOrder.includes(group) ? groupOrder.indexOf(group) : groupOrder.length;
  for (const [group, pairs] of Object.entries(
    Object.groupBy(report.pairs, (pair) =>
      report.categories?.[pair.key]?.startsWith("within threshold,")
        ? "Nonzero pixel differences within threshold"
        : (report.categories?.[pair.key] ?? pair.group ?? "Incomparable"),
    ),
  ).sort(([a], [b]) => rank(a) - rank(b))) {
    describe(group, () => {
      for (const pair of pairs) {
        test(pair.key, async ({ task, annotate }) => {
          for (const name of pair.unavailableAttachments ?? [])
            await annotate("Attachment unavailable: " + name);
          const overrides =
            report.baseOverrides?.[pair.baseTree ?? pair.expectedBase] ?? [];
          if (overrides.length)
            await annotate(
              `${overrides.length} base overrides (listed in report.baseOverrides)`,
            );
          if (pair.svelteKitPayload)
            await annotate(
              "SvelteKit payload " + JSON.stringify(pair.svelteKitPayload),
            );
          for (const image of pair.coverageAttachments ?? []) {
            await annotate("Coverage screenshot (" + image.name + ")", {
              path: image.path,
              contentType: image.contentType,
            });
          }
          if (pair.diagnostics?.length) {
            for (const { name, path, contentType } of pair.attachments ?? []) {
              await annotate(name, { path, contentType });
            }
          } else if (pair.attachments?.length) {
            await recordArtifact(task, {
              type: "internal:toMatchScreenshot",
              kind: "visual-regression",
              message: pair.message,
              attachments: pair.attachments,
            });
          }
          const category = report.categories?.[pair.key];
          if (category) await annotate(category);
          if (!reviewPassed(pair, category))
            throw new Error(
              [category, pair.message].filter(Boolean).join(" - "),
            );
        });
      }
    });
  }
  for (const file of report.uncovered) {
    test("uncovered " + file, () => {
      throw new Error(
        "Missing paired component evidence for " +
          file +
          ", " +
          report.coverage,
      );
    });
  }
}
