{
  const { default: assert } = await import("node:assert/strict");
  const { mock, test } = await import("node:test");
  const { installFixtures } = await import("./fixtures.mjs");

  const blockedGet = /GET \/api\/undeclared/;

  await test("recording aborts an undeclared API GET and fails the case", async () => {
    const origin = "http://localhost";
    const route = {
      request: () => ({
        url: () => origin + "/api/undeclared",
        method: () => "GET",
        resourceType: () => "fetch",
        postDataBuffer: () => null,
      }),
      fetch: mock.fn(),
      abort: mock.fn(async () => {}),
      continue: mock.fn(),
    };
    const context = {
      route: (_pattern, handle) => handle(route),
    };
    const verify = await installFixtures(
      context,
      origin,
      ["/api/"],
      [],
      () => false,
      true,
      {},
    );
    assert.equal(route.fetch.mock.callCount(), 0);
    assert.equal(route.continue.mock.callCount(), 0);
    assert.equal(route.abort.mock.callCount(), 1);
    assert.throws(verify, blockedGet);
  });

  await test("recording denies POST even when the live read predicate accepts it", async () => {
    const abort = mock.fn();
    const fetch = mock.fn();
    const context = {
      route: (_pattern, handle) =>
        handle({
          request: () => ({
            url: () => "http://localhost/api/example",
            method: () => "POST",
            resourceType: () => "fetch",
            postDataBuffer: () => null,
          }),
          abort,
          fetch,
        }),
    };
    const verify = await installFixtures(
      context,
      "http://localhost",
      ["/api/"],
      [],
      () => true,
      true,
      {},
    );
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(abort.mock.callCount(), 1);
    assert.throws(verify, /Undeclared live read/);
  });

  await test("recording aborts a request to a foreign origin", async () => {
    const route = {
      request: () => ({
        url: () => "http://host.invalid/script.js",
        method: () => "GET",
      }),
      abort: mock.fn(),
      fulfill: mock.fn(),
      fetch: mock.fn(),
      continue: mock.fn(),
    };
    const context = {
      route: (_, handle) => handle(route),
    };
    const verify = await installFixtures(
      context,
      "http://localhost",
      [],
      [],
      () => false,
      true,
      {},
    );
    assert.equal(
      route.fetch.mock.callCount() + route.continue.mock.callCount(),
      0,
    );
    assert.equal(route.fulfill.mock.callCount(), 0);
    assert.equal(route.abort.mock.callCount(), 1);
    assert.throws(verify, /External resource/);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { test } = await import("node:test");
  const fixtures = await import("./fixtures.mjs");
  const { errorLine } = await import("../shared/redaction.mjs");

  const encode = (text) => Buffer.from(text).toString("base64");
  const label = "GET /api/profile?variant=1";

  async function capture(recording, records, changed = false) {
    let take;
    const context = {
      addInitScript() {},
      exposeBinding(_, handler) {
        take = handler;
      },
      route() {},
      request: {
        get: () => ({
          ok: () => true,
          status: () => 200,
          headers: () => ({ "content-type": "text/javascript" }),
          dispose() {},
        }),
      },
    };
    const observation = {};
    const verify = await fixtures.installFixtures(
      context,
      "http://localhost",
      ["/api/"],
      [],
      () => false,
      recording,
      records,
      "/",
      true,
      { fixtureSource: "candidate", fixtureObservation: observation },
    );
    const original = encode(["eyJmb28i", "mock", "signature"].join("."));
    const row = recording
      ? { label, request: "", status: 200, body: original }
      : take(null, label, "");
    const bytes = Buffer.from(
      changed ? encode("different") : row.body,
      "base64",
    );
    const replies = [
      [label, fixtures.digest(Buffer.alloc(0)), 200, fixtures.digest(bytes)],
    ];
    const hash = await verify({
      evaluate: () => ({
        starts: 1,
        previewStarted: true,
        errors: [],
        replies,
        exchanges: [row],
      }),
    });
    return { hash, observation, original };
  }

  test("recording pins the response after redaction", async () => {
    const records = {};
    const recording = await capture(true, records);
    assert.ok(records.exchanges[0].body !== recording.original);
    const replay = await capture(false, records);
    assert.equal(replay.hash, recording.hash);
  });

  test("changed observed response fails with the request group on the first line", async () => {
    const records = {};
    const recording = await capture(true, records);
    const replay = await capture(false, records, true);
    assert.notEqual(replay.hash, recording.hash);
    assert.throws(
      () =>
        fixtures.assertFixtureHash(
          recording.hash,
          replay.hash,
          records,
          replay.observation,
          "/",
          "final",
        ),
      (error) =>
        /^fixtureHash mismatch path=\/api\/profile group=[0-9a-f]{64}$/.test(
          errorLine(error.message),
        ),
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { digest, installFixtures } = await import("./fixtures.mjs");

  const origin = "http://localhost";
  const path = "/api/repeat";
  const key = digest(JSON.stringify(["GET", path, digest("")]));
  const answer = { status: 200, headers: {}, body: "" };

  test("navigation and recorded redirects can only fetch declared assets", async () => {
    let intercept;
    const redirect = (location) => ({ ...answer, status: 302, headers: { location }, optional: true });
    const verify = await installFixtures(
      {
        route: (_, handle) => {
          intercept = handle;
        },
      },
      origin,
      ["/api/"],
      ["/static/"],
      () => false,
      false,
      { [key]: [redirect("/api/live"), redirect("/static/module.js")] },
      "/search?q=hello world#tab",
    );
    const fetched = [];
    const served = [];
    const redirects = new Map([
      ["/search?q=hello%20world", "./static/index.html"],
      ["/static/app.js", "https://external.invalid/app.js"],
      ["/static/icon", "./icon.png"],
    ]);
    const visit = (pathname, type) => intercept({
      request: () => ({
        url: () => origin + pathname,
        method: () => "GET",
        resourceType: () => type,
        postDataBuffer: () => null,
      }),
      async fetch({ url = origin + pathname, maxRedirects }) {
        assert.equal(maxRedirects, 0);
        fetched.push(url);
        const location = redirects.get(url.slice(origin.length));
        return {
          status: () => location ? 302 : 200,
          headers: () => ({ location }),
          dispose() {},
        };
      },
      fulfill: ({ response }) => served.push(response.status()),
      async abort() {},
    });
    await visit("/search?q=hello%20world", "document");
    await visit("/static/icon", "image");
    await visit("/static/app.js", "script");
    await visit(path, "fetch");
    await visit(path, "script");
    assert.deepEqual(fetched, [
      origin + "/search?q=hello%20world",
      origin + "/static/icon",
      origin + "/static/icon.png",
      origin + "/static/app.js",
    ]);
    assert.deepEqual(served, [200]);
    assert.equal(verify.requestErrors.length, 4);
  });

  test("app replay waits for a late repeat", async (t) => {
    let now = 0;
    let intercept;
    t.mock.method(Date, "now", () => now);
    const verify = await installFixtures(
      {
        route: (_, handler) => {
          intercept = handler;
        },
      },
      origin,
      ["/api/"],
      [],
      () => false,
      false,
      { [key]: [answer, answer] },
      "/page",
    );
    const send = () =>
      intercept({
        request: () => ({
          url: () => origin + path,
          method: () => "GET",
          postDataBuffer: () => null,
          resourceType: () => "fetch",
        }),
        fulfill() {},
      });
    t.mock.method(globalThis, "setTimeout", (resolve, delay) => {
      now += delay;
      if (now === 1000) send().then(resolve);
      else resolve();
    });
    await send();
    await verify.waitForIdle();
    assert.equal(now, 300);
    await verify.waitForIdle({ recordedCounts: true });
    verify();
    assert.equal(now, 1300);
  });

  test("reports every missing count at the map replay deadline", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (resolve, delay) => {
      now += delay;
      resolve();
    });
    const verify = await installFixtures(
      { routeWebSocket() {}, route() {} },
      origin,
      [],
      [],
      () => false,
      false,
      { abc: [answer, answer], def: [answer] },
      "/page",
    );
    await assert.rejects(
      verify.waitForIdle({ recordedCounts: true }),
      /abc 0\/2, def 0\/1/,
    );
    assert.equal(now, 30000);
  });

  test("count-aware settle accepts one identical notification poll", async (t) => {
    let now = 0;
    let intercept;
    const poll = "/api/notifications";
    const pollKey = digest(JSON.stringify(["GET", poll, digest("")]));
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (resolve, delay) => {
      now += delay;
      resolve();
    });
    const verify = await installFixtures(
      {
        route: (_, handler) => {
          intercept = handler;
        },
      },
      origin,
      ["/api/"],
      [],
      () => false,
      false,
      { [pollKey]: [answer, answer] },
      "/page",
      false,
      { repeatableGetPath: poll },
    );
    await intercept({
      request: () => ({
        url: () => origin + poll,
        method: () => "GET",
        postDataBuffer: () => null,
        resourceType: () => "fetch",
      }),
      fulfill() {},
    });
    await verify.waitForIdle({ recordedCounts: true });
    verify();
    assert.equal(now, 300);
  });

  const optional = { ...answer, optional: true };

  async function seededMap(records, recording = false, pathname = path) {
    let intercept;
    const verify = await installFixtures(
      {
        route: (_, handler) => {
          intercept = handler;
        },
      },
      origin,
      ["/api/"],
      [],
      () => false,
      recording,
      records,
      "/page",
    );
    const send = () =>
      intercept({
        request: () => ({
          url: () => origin + pathname,
          method: () => "GET",
          postDataBuffer: () => null,
          resourceType: () => "fetch",
        }),
        fulfill() {},
        async abort() {},
      });
    return { send, verify };
  }

  test("the scheduled page data request still requires live-read permission", async () => {
    const { send, verify } = await seededMap({}, true, "/page/__data.json");
    await send();
    assert.throws(verify, /Undeclared live read: GET \/page\/__data.json/);
  });

  test("unflagged seed count mismatch still fails verification", async () => {
    const { send, verify } = await seededMap({ [key]: [answer, answer] });
    await send();
    assert.throws(
      verify,
      /Both trees must consume the same recorded responses/,
    );
  });

  test("all-optional seed survives zero recording requests and replays on either tree", async () => {
    const records = {
      [key]: [{ ...optional, headers: { "set-cookie": "private" } }],
    };
    const recording = await seededMap(records, true);
    recording.verify();
    assert.deepEqual(records[key], [optional]);
    const unused = await seededMap(records);
    unused.verify();
    const used = await seededMap(records);
    await used.send();
    used.verify();
  });

  test("an optional answer cannot hide a later required answer", async () => {
    await assert.rejects(
      seededMap({ [key]: [optional, answer] }),
      /optional.*required/i,
    );
  });

  test("mixed seed enforces its required count and retains the optional tail", async () => {
    const records = { [key]: [answer, answer, optional] };
    const recording = await seededMap(records, true);
    await recording.send();
    assert.throws(recording.verify, /expected 2 to 3/);
    await recording.send();
    recording.verify();
    assert.equal(records[key].length, 3);
    const replay = await seededMap(records);
    await replay.send();
    assert.throws(replay.verify, /expected 2 to 3/);
    await replay.send();
    replay.verify();
    await replay.send();
    replay.verify();
    await replay.send();
    assert.throws(replay.verify, /Missing recorded response/);
  });

  test("count-aware settle waits only for non-optional seed answers", async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (resolve, delay) => {
      now += delay;
      resolve();
    });
    const { send, verify } = await seededMap({
      [key]: [answer, optional],
      unused: [optional],
    });
    await assert.rejects(
      verify.waitForIdle({ recordedCounts: true }),
      new RegExp(key + " 0/1$"),
    );
    await send();
    await verify.waitForIdle({ recordedCounts: true });
    verify();
  });

  test("optional notification seeds respect zero and the upper bound", async () => {
    const pathname = "/api/notifications";
    const pollKey = digest(JSON.stringify(["GET", pathname, digest("")]));
    const { send, verify } = await seededMap(
      { [pollKey]: [optional] },
      false,
      pathname,
    );
    verify();
    await send();
    verify();
    await send();
    assert.throws(verify, /Missing recorded response/);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { runInNewContext } = await import("node:vm");
  const fixtures = await import("./fixtures.mjs");

  test("candidate replay consumes exact bodies and rejects missing or unused exchanges", () => {
    const row = { label: "GET /api/items", request: "hash", body: "abc" };
    const replay = fixtures.storyReplay([row]);
    assert.throws(() => replay.verify(), /Unused/);
    assert.throws(() => replay.take(row.label, "changed"), /Missing/);
    assert.deepEqual(replay.take(row.label, row.request), row);
    replay.verify();
    assert.throws(() => replay.take(row.label, row.request), /Missing/);
  });

  test("record candidate MSW bytes, then deliver them through the worker reply port on both trees", async () => {
    const origin = "http://localhost";
    async function capture(records, method, recording, localBody) {
      const realm = {
        Headers,
        Response,
        URL,
        crypto,
        Uint8Array,
        location: new URL(origin + "/iframe.html"),
      };
      realm.top = realm;
      const worker = { scriptURL: origin + "/mockServiceWorker.js" };
      let listen;
      realm.navigator = {
        serviceWorker: {
          addEventListener: (_, fn) => {
            listen = fn;
          },
        },
      };
      const evaluate = (fn, input) =>
        runInNewContext("(" + fn + ")(input)", Object.assign(realm, { input }));
      const verify = await fixtures.installFixtures(
        {
          request: {
            get: async () => ({
              ok: () => true,
              status: () => 200,
              headers: () => ({ "content-type": "text/javascript" }),
              dispose() {},
            }),
          },
          route() {},
          addInitScript: evaluate,
          exposeBinding: (name, fn) => {
            realm[name] = async (...args) => fn({}, ...args);
          },
        },
        origin,
        ["/api/"],
        [],
        undefined,
        recording,
        records,
        "/iframe.html?id=demo",
        true,
        { fixtureSource: "candidate" },
      );
      const emit = (type, payload, ports) =>
        listen({ source: worker, data: { type, payload }, ports });
      emit("MOCKING_ENABLED", {});
      const request = {
        id: "1",
        method,
        url: origin + "/api/items",
        body: new TextEncoder().encode(method === "GET" ? "" : '{"item":1,"token":"example"}').buffer,
      };
      const { promise, resolve } = Promise.withResolvers();
      const port = { postMessage: resolve };
      emit("REQUEST", request, [port]);
      port.postMessage({
        type: "MOCK_RESPONSE",
        data: {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(localBody),
        },
      });
      const reply = await promise;
      assert.equal(
        new TextDecoder().decode(reply.data.body),
        "candidate content",
      );
      emit("RESPONSE", {
        request,
        isMockedResponse: true,
        response: { ...reply.data, body: new Response(reply.data.body).body },
      });
      return verify({ evaluate });
    }
    for (const method of ["GET", "POST"]) {
      const records = {};
      const pin = await capture(records, method, true, "candidate content");
      assert.equal(records.exchanges.length, 1);
      assert.equal(await capture(records, method, false, "old base content"), pin);
      assert.equal(await capture(records, method, false, "candidate content"), pin);
    }
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const captureNotes = await import("../score/capture-notes.mjs");
  const { digest, installFixtures } = await import("./fixtures.mjs");

  async function replayOnePoll(responses, repeatableGetPath = "/api/notifications") {
    const origin = "http://localhost";
    const pathname = "/api/notifications";
    const key = digest(JSON.stringify(["GET", pathname, digest("")]));
    let handle;
    const context = {
      route: (_, callback) => {
        handle = callback;
      },
    };
    const verify = await installFixtures(
      context,
      origin,
      ["/api/"],
      [],
      () => false,
      false,
      { [key]: responses },
      "/",
      false,
      { repeatableGetPath },
    );
    const request = {
      method: () => "GET",
      url: () => origin + pathname,
      resourceType: () => "fetch",
      postDataBuffer: () => null,
    };
    await handle({ request: () => request, fulfill() {}, abort() {} });
    return verify;
  }

  test("replay enforces counts unless the policy opts in to repetition", async () => {
    const answer = { status: 200, headers: {}, body: "" };
    const verify = await replayOnePoll([answer, answer], null);
    assert.throws(verify, /same recorded responses/);
  });

  test("notification poll repetition ignores connection lifetime metadata", async () => {
    const answer = { status: 200, headers: {}, body: "" };
    const verify = await replayOnePoll([
      answer,
      {
        ...answer,
        headers: { connection: "keep-alive", "keep-alive": "timeout=5" },
      },
    ]);
    assert.doesNotThrow(verify);
  });

  test("notification poll repetition still requires matching application responses", async () => {
    const answer = { status: 200, headers: {}, body: "" };
    for (const change of [
      { status: 204 },
      { body: "YQ==" },
      { headers: { vary: "Accept" } },
    ]) {
      const verify = await replayOnePoll([answer, { ...answer, ...change }]);
      assert.throws(verify, /same recorded responses/);
    }
  });

  test("replay reports a recorded answer, exhausted occurrence and absent key separately", async () => {
    const origin = "http://localhost";
    const pathname = "/api/example";
    const key = digest(JSON.stringify(["GET", pathname, digest("")]));
    const records = { [key]: [{ status: 500, headers: {}, body: "" }] };
    const recordedResponses = new WeakMap();
    let handle;
    const context = {
      route: (_, callback) => {
        handle = callback;
      },
    };
    await installFixtures(
      context,
      origin,
      ["/api/"],
      [],
      () => false,
      false,
      records,
      "/",
      false,
      {
        recordedResponses,
      },
    );
    for (const [path, expected] of [
      [pathname, "matched"],
      [pathname, "missing-occurrence"],
      [pathname + "/other", "missing-key"],
    ]) {
      const request = {
        method: () => "GET",
        url: () => origin + path,
        resourceType: () => "fetch",
        postDataBuffer: () => null,
      };
      await handle({ request: () => request, fulfill() {}, abort() {} });
      assert.equal(recordedResponses.get(request)?.match, expected);
    }
  });

  test("only matching occurrences of recorded HTTP failures are page behaviour", () => {
    const note = {
      kind: "failed-api-request",
      detail: "GET fetch /api/example",
      status: 500,
      recordedResponse: { key: "a".repeat(64), occurrence: 1, status: 500 },
    };
    const clean = (base, candidate) =>
      captureNotes.acceptablePairNotes(base, candidate, 15);
    assert.equal(clean([note], [structuredClone(note)]), true);
    for (const other of [
      [],
      [note, note],
      [{ ...note, status: 400 }],
      [
        {
          ...note,
          recordedResponse: { ...note.recordedResponse, occurrence: 2 },
        },
      ],
      [{ ...note, recordedResponse: undefined }],
      [{ ...note, detail: "GET fetch /api/other" }],
    ])
      assert.equal(clean([note], other), false);
    assert.equal(clean([note, "page exception"], [note]), false);
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } =
    await import("node:fs");
  const { default: path } = await import("node:path");
  const { default: test } = await import("node:test");
  const { assertStoryFixtures, digest, fixtureGroupDigests } =
    await import("./fixtures.mjs");

  const stem =
    "story-src-lib-example-stories-pop--story-a--default--1920--screen";
  const pinned =
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const request = digest("");
  const group = (label, status, body) => [
    [label, request, status, digest(body)],
  ];
  const grouped = (rows) =>
    Object.fromEntries(
      rows.map((row) => [JSON.stringify([row[0][0], row[0][1]]), row]),
    );

  function folder(t) {
    const directory = mkdtempSync(path.join(import.meta.dirname, "probe-"));
    t.after(() => rmSync(directory, { recursive: true }));
    mkdirSync(directory, { recursive: true });
    return directory;
  }

  const recorded = () =>
    grouped([
      group("GET /api/reassignment/item/item-1", 200, '{"item":1}'),
      group("POST /api/reassignment", 500, '{"success":false}'),
    ]);

  test("a story without a recorded pin says the recording did not complete instead of ENOENT", (t) => {
    assert.throws(
      () => assertStoryFixtures(folder(t), stem, pinned, recorded()),
      /^Error: Missing recorded fixture hash: the recording of this key did not complete$/,
    );
  });

  test("a story whose pin matches passes", (t) => {
    const directory = folder(t);
    writeFileSync(
      path.join(directory, stem + ".fixture-hash.json"),
      JSON.stringify(pinned),
    );
    assert.doesNotThrow(() =>
      assertStoryFixtures(directory, stem, pinned, recorded()),
    );
  });

  test("a differing story pin names the exchange that changed", (t) => {
    const directory = folder(t);
    writeFileSync(
      path.join(directory, stem + ".fixture-hash.json"),
      JSON.stringify(pinned),
    );
    writeFileSync(
      path.join(directory, stem + ".fixture-groups.json"),
      JSON.stringify(fixtureGroupDigests(recorded())),
    );
    const observed = recorded();
    observed[JSON.stringify(["POST /api/reassignment", request])] = group(
      "POST /api/reassignment",
      200,
      '{"success":true}',
    );
    assert.throws(
      () => assertStoryFixtures(directory, stem, "f".repeat(64), observed),
      /^Error: Story fixtures differ from recording: POST \/api\/reassignment replied differently$/,
    );
    const extra = {
      ...recorded(),
      [JSON.stringify(["GET /api/profile", request])]: group(
        "GET /api/profile",
        200,
        "{}",
      ),
    };
    assert.throws(
      () => assertStoryFixtures(directory, stem, "f".repeat(64), extra),
      /^Error: Story fixtures differ from recording: GET \/api\/profile was not recorded$/,
    );
    const missing = recorded();
    delete missing[JSON.stringify(["POST /api/reassignment", request])];
    assert.throws(
      () => assertStoryFixtures(directory, stem, "f".repeat(64), missing),
      /^Error: Story fixtures differ from recording: POST \/api\/reassignment was not requested$/,
    );
  });

  test("a pin recorded without groups keeps the plain message", (t) => {
    const directory = folder(t);
    writeFileSync(
      path.join(directory, stem + ".fixture-hash.json"),
      JSON.stringify(pinned),
    );
    assert.throws(
      () => assertStoryFixtures(directory, stem, "f".repeat(64), recorded()),
      /^Error: Story fixtures differ from recording$/,
    );
  });
}

{
  const { default: assert } = await import("node:assert/strict");
  const { default: test } = await import("node:test");
  const { failedRequestNote, installFixtures } = await import("./fixtures.mjs");

  test("record omits unused seed responses for every request key", async () => {
    const origin = "http://localhost";
    const data = { unused: [{ status: 200, headers: {}, body: "" }] };
    let handle;
    const verify = await installFixtures(
      {
        route: (_, handler) => {
          handle = handler;
        },
      },
      origin,
      ["/api/"],
      [],
      () => false,
      true,
      data,
      "/page",
      false,
    );
    assert.equal(typeof handle, "function");
    verify();
    assert.equal(data.unused, undefined);
  });

  test("failed API responses retain the HTTP status alongside the request evidence", () => {
    const request = {
      url: () => "http://localhost/api/items",
      method: () => "GET",
      resourceType: () => "fetch",
    };
    const expected = {
      kind: "failed-api-request",
      detail: "GET fetch /api/items",
    };
    assert.deepEqual(failedRequestNote(request, ["/api/"]), expected);
    for (const status of [403, 500]) {
      assert.deepEqual(failedRequestNote(request, ["/api/"], status), {
        ...expected,
        status,
      });
    }
  });
}
