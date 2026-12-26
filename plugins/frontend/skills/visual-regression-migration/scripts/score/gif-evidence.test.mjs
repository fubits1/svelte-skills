// A 1x1 two-frame GIF: frame one is the first palette colour, frame two uses palette index secondIndex.
function animatedGif(secondIndex, delay, loop) {
  const frame = (index, centiseconds) => [
    0x21,
    0xf9,
    4,
    0,
    centiseconds,
    0,
    0,
    0,
    0x2c,
    0,
    0,
    0,
    0,
    1,
    0,
    1,
    0,
    0,
    2,
    2,
    0x44 + (index << 3),
    1,
    0,
  ];
  return Buffer.from([
    ...Buffer.from("GIF89a"),
    1,
    0,
    1,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    0,
    0,
    0x21,
    0xff,
    11,
    ...Buffer.from("NETSCAPE2.0"),
    3,
    1,
    loop,
    0,
    0,
    ...frame(0, 4),
    ...frame(secondIndex, delay),
    0x3b,
  ]);
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { sharp } = await import("./pixels.mjs");
  const gifs = await import("./gif-evidence.mjs");

  const bytes = animatedGif(1, 5, 0);
  const still = await sharp(bytes).png().toBuffer();

  async function shoot(name, movesOnAttempt) {
    const source = "https://capture.invalid/loader";
    const metadata = await sharp(bytes).metadata();
    const img = {
      currentSrc: source,
      naturalWidth: metadata.width,
      naturalHeight: metadata.height,
      isConnected: true,
      checkVisibility: () => true,
      hasAttribute: () => false,
      removeAttribute() {},
      style: {
        getPropertyValue: () => "",
        getPropertyPriority: () => "",
        setProperty(_, content) {
          this.content = content;
        },
      },
    };
    const bounds = {
      x: 1,
      y: 2,
      width: metadata.width,
      height: metadata.height,
    };
    const handle = {
      img,
      boundingBox: () => ({ ...bounds }),
      evaluate(fn) { return fn(this.img); },
      dispose() {},
      async evaluateHandle(fn, input) {
        const { runInNewContext } = await import("node:vm");
        const state = await runInNewContext("(" + fn + ")(img, input)", {
          img: this.img,
          input,
          Image: class { async decode() {} },
          getComputedStyle: () => ({ content: this.img.style.content || "normal" }),
        });
        return { evaluate: (callback) => callback(state), dispose() {} };
      },
    };
    const images = [handle];
    if (movesOnAttempt === "remove-first") {
      images.push({ ...handle, img: { ...img, style: { ...img.style } } });
    }
    const page = {
      frames: () => [{ locator: () => ({ elementHandles: () => [...images] }) }],
      on(_, listener) {
        const request = {
          url: () => source,
          resourceType: () => "image",
          redirectedFrom: () => null,
        };
        listener({
          request: () => request,
          ok: () => true,
          body: async () => bytes,
        });
      },
    };
    const records = {};
    gifs.trackImageResponses(page, records, undefined);
    const { recordScreenshot, stableOverlayPaint } =
      await import("../capture/capture-page.mjs");
    const target = {
      evaluate: () => ({
        window: { scrollX: 0, scrollY: 0 },
        innerWidth: 800,
        innerHeight: 800,
      }),
    };
    let attempt = 0;
    page.screenshot = () => {
      if (movesOnAttempt === "remove-first" && attempt === 0) images.shift().img.isConnected = false;
      if (movesOnAttempt === "always" || attempt === movesOnAttempt) bounds.x += 5;

      attempt++;
      return still;
    };
    const take = () => recordScreenshot(page, target, {}, records, name);
    return {
      take,
      stable: () => stableOverlayPaint(take, async () => {}),
      attempts: () => attempt,
      records,
    };
  }

  test("a sampled overlay shot retries when its GIF bounds change once, and converges", async () => {
    const run = await shoot("overlay", 0);
    await run.stable();
    assert.equal(run.attempts(), 4);
    assert.equal(run.records.overlay.gifPins.length, 1);
  });

  test("a sampled viewport retries when the first of two GIFs disappears", async () => {
    const run = await shoot("viewport", "remove-first");
    await run.stable();
    assert.equal(run.attempts(), 4);
    assert.equal(run.records.viewport.gifPins.length, 1);
  });

  test("a scheduled main shot stays fatal when its GIF inventory changes, naming the field", async () => {
    const run = await shoot("main", 0);
    await assert.rejects(
      run.stable(),
      /Painted GIF inventory changed during capture \(main: bounds\)/,
    );
    assert.equal(run.attempts(), 1);
  });

  test("a sampled shot whose inventory never settles fails with the inventory error after 30 attempts", async () => {
    const run = await shoot("viewport", "always");
    await assert.rejects(
      run.stable(),
      /Painted GIF inventory changed during capture \(viewport: bounds\)/,
    );
    assert.equal(run.attempts(), 30);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { createHash } = await import("node:crypto");
  const { sharp, decodeRgba } = await import("./pixels.mjs");
  const gifs = await import("./gif-evidence.mjs");
  const { symmetricCaptureProblem } = await import("../score.mjs");

  const bytes = animatedGif(1, 5, 0);
  const hash = (data) => createHash("sha256").update(data).digest("hex");
  const region = { x: 0, y: 0 };
  const side = (gifPins) => ({
    ownerEvidence: { rewrites: [] },
    shotGeometry: {
      main: { gifPins, innerHeight: 100, unroundedDocumentOrigin: region },
      viewport: {
        innerHeight: 100,
        innerWidth: 100,
        window: { scrollX: 0, scrollY: 0 },
      },
    },
  });
  const staticImage = await sharp(bytes).png().toBuffer();

  async function capture(
    data,
    current,
    expected,
    onScreenshot = () => {},
    name = "main",
    mask = [],
  ) {
    const source = "https://capture.invalid/extensionless";
    let painted = current;
    let style;
    const img = {
      currentSrc: source,
      complete: true,
      naturalWidth: 250,
      naturalHeight: 250,
      isConnected: true,
      checkVisibility: () => true,
      hasAttribute: () => false,
      removeAttribute() {},
      style: {
        getPropertyValue: () => "",
        getPropertyPriority: () => "",
        setProperty(_, content) {
          style = content;
          painted = content
            ? Buffer.from(content.split(",")[1].slice(0, -2), "base64")
            : current;
        },
      },
    };
    const metadata = await sharp(data).metadata();
    img.naturalWidth = metadata.width;
    img.naturalHeight = metadata.height;
    const bounds = {
      x: 1,
      y: 2,
      width: metadata.width,
      height: metadata.height,
    };
    const handle = {
      boundingBox: () => bounds,
      evaluate: (fn) => fn(img),
      dispose() {},
      async evaluateHandle(fn, input) {
        const { runInNewContext } = await import("node:vm");
        const state = await runInNewContext("(" + fn + ")(img, input)", {
          img,
          input,
          Image: class {
            async decode() {}
          },
          getComputedStyle: () => ({ content: style || "normal" }),
        });
        return { evaluate: (callback) => callback(state), dispose() {} };
      },
    };
    const context = { locator: () => ({ elementHandles: () => [handle] }) };
    const page = {
      frames: () => [context],
      on(_, listener) {
        const request = {
          url: () => source,
          resourceType: () => "image",
          redirectedFrom: () => null,
        };
        listener({
          request: () => request,
          ok: () => true,
          body: async () => data,
        });
      },
    };
    const records = {};
    gifs.trackImageResponses(page, records, expected);
    const target = {
      evaluate: () => ({
        window: { scrollX: 0, scrollY: 0 },
        innerWidth: 800,
        innerHeight: 800,
      }),
    };
    page.screenshot = () => {
      onScreenshot();
      return painted;
    };
    const { recordScreenshot } = await import("../capture/capture-page.mjs");
    const png = await recordScreenshot(page, target, { mask }, records, name);
    assert.equal(painted, current);
    return { png, record: side(records[name].gifPins) };
  }

  test("different live GIF frames converge to identical decoded pixels", async () => {
    const live = await Promise.all(
      [0, 1].map((page) => sharp(bytes, { page }).png().toBuffer()),
    );
    const original = (await decodeRgba(live[0])).data;
    assert.notEqual(
      Buffer.compare(original, (await decodeRgba(live[1])).data),
      0,
    );
    const [base, candidate] = await Promise.all(
      live.map((current) => capture(bytes, current)),
    );
    for (const tree of [base, candidate])
      assert.equal(
        Buffer.compare(original, (await decodeRgba(tree.png)).data),
        0,
      );
    for (const tree of [base, candidate]) {
      assert.equal(
        tree.record.shotGeometry.main.gifPins[0].sourceSha256,
        hash(bytes),
      );
    }
    assert.equal(
      symmetricCaptureProblem(base.record, candidate.record),
      undefined,
    );
  });

  test("same first frame with different GIF source bytes fails the pair", async () => {
    const changed = Buffer.from(bytes);
    // The logical screen background index is independent of the painted frames.
    changed[11] ^= 1;
    assert.equal(
      Buffer.compare(
        (await decodeRgba(bytes)).data,
        (await decodeRgba(changed)).data,
      ),
      0,
    );
    const [base, candidate] = await Promise.all(
      [bytes, changed].map((data) => capture(data, staticImage)),
    );
    assert.equal(Buffer.compare(base.png, candidate.png), 0);
    assert.match(
      symmetricCaptureProblem(base.record, candidate.record) ?? "",
      /GIF/,
    );
    const expected = gifs.gifSourceManifest(base.record.shotGeometry);
    await assert.rejects(
      capture(changed, staticImage, expected, assert.fail),
      /GIF source differs/,
    );
  });

  test("only fully masked GIFs can be absent from the recording", async () => {
    const replay = (width) => {
      const mask = {
        boundingBox: () => ({ x: 0, y: 0, width, height: 3 }),
        dispose() {},
      };
      return capture(bytes, staticImage, {}, undefined, "main", [
        { elementHandles: () => [mask] },
      ]);
    };
    await assert.rejects(replay(1.5), /GIF source differs/);
    assert.deepEqual((await replay(2)).record.shotGeometry.main.gifPins, []);
  });

  test("a missing recording manifest cannot establish a GIF source mismatch", async () => {
    await assert.rejects(
      capture(bytes, staticImage, null, assert.fail),
      /Missing recorded GIF inventory/,
    );
  });

  test("only one tree pinning fails in either direction", async () => {
    const animated = await capture(bytes, staticImage);
    const still = await capture(staticImage, staticImage);
    assert.equal(Buffer.compare(animated.png, still.png), 0);
    await assert.rejects(
      capture(
        staticImage,
        staticImage,
        gifs.gifSourceManifest(animated.record.shotGeometry),
        assert.fail,
      ),
      /GIF pin count/,
    );
    await assert.rejects(
      capture(bytes, staticImage, {}, assert.fail),
      /GIF source differs/,
    );
    for (const absent of [still.record, side(undefined)]) {
      for (const pair of [
        [animated.record, absent],
        [absent, animated.record],
      ])
        assert.match(symmetricCaptureProblem(...pair) ?? "", /GIF/);
    }
  });

  test("Replay permits a placeholder before the retained GIF sample", async () => {
    const { stableOverlayPaint } = await import("../capture/capture-page.mjs");
    for (const name of ["viewport", "overlay"]) {
      const sequence = async (expected) => {
        let attempts = 0;
        let last;
        await stableOverlayPaint(
          async () => {
            const data = attempts++ ? bytes : staticImage;
            last = await capture(
              data,
              Buffer.from("placeholder"),
              expected,
              () => {},
              name,
            );
            return last.png;
          },
          async () => {},
        );
        assert.equal(attempts, 4);
        const retained = { [name]: last.record.shotGeometry.main };
        if (expected) gifs.verifyGifSources(retained, expected);

        return gifs.gifSourceManifest(retained);
      };
      const recorded = await sequence();
      assert.deepEqual(await sequence(recorded), recorded);
      await assert.rejects(
        sequence({ [name]: [hash("different source")] }),
        /inventory differs from recording/,
      );
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { decodedGif } = await import("./gif-evidence.mjs");

  test("real GIF decoder distinguishes later frame pixels, durations and loop count", async () => {
    const original = await decodedGif(animatedGif(0, 5, 2));
    const different = await decodedGif(animatedGif(1, 7, 3));
    assert.equal(original.width, 1);
    assert.equal(original.height, 1);
    assert.equal(original.frames.length, 2);
    assert.equal(original.frames[0], different.frames[0]);
    assert.notEqual(original.frames[1], different.frames[1]);
    assert.deepEqual(original.delays, [40, 50]);
    assert.deepEqual(different.delays, [40, 70]);
    assert.notEqual(original.loop, different.loop);
  });
}
