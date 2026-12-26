import { errorLine, redactData, redactFixture } from "../shared/redaction.mjs";
import assert from "node:assert/strict";
import { digest } from "../shared/evidence.mjs";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { frameDocumentStub } from "./capture-scope.mjs";
import { isDeepStrictEqual } from "node:util";

export { digest };

export async function retainAppRecording(
  verify,
  answers,
  notes,
  saveAnswers,
  saveFailure,
) {
  if (verify && Object.keys(answers).length) {
    try {
      await verify.waitForIdle();
      verify();
    } catch (error) {
      saveFailure(
        redactData({ notes: [...new Set([...notes, error.message])] }),
      );
      return;
    }
    saveAnswers(redactFixture(answers));
  } else saveFailure(redactData({ notes }));
}

export function readAppRecording(directory, stem) {
  const failure = path.join(directory, stem + ".record-failure.json");
  if (existsSync(failure)) {
    const { notes } = JSON.parse(readFileSync(failure, "utf8"));
    throw new Error(
      "App recording failed: " + redactData(notes, "notes").join(", "),
    );
  }
  return JSON.parse(readFileSync(path.join(directory, stem + ".json"), "utf8"));
}

export function readSeedAnswers(directory, filename, origin) {
  if (!directory) return {};

  const file = path.join(directory, filename);
  if (!existsSync(file)) return {};

  const seed = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(
    seed.origin,
    origin,
    "Seed origin must match the capture origin",
  );
  assert(
    seed.answers &&
      typeof seed.answers === "object" &&
      !Array.isArray(seed.answers),
    "Expected seed answers",
  );
  return seed.answers;
}

function comparablePoll(answer) {
  const headers = Object.fromEntries(
    Object.entries(answer.headers ?? {}).filter(
      ([name]) => !["connection", "keep-alive"].includes(name.toLowerCase()),
    ),
  );
  return { ...answer, headers };
}

const livePostPaths = new Set();

function redactAnswer(answer, key, notificationPollKey) {
  const { headers, body } = redactFixture(answer);
  if (key === notificationPollKey) delete headers.date;

  return { ...answer, headers, body };
}

function persistedReplies(exchanges) {
  return exchanges.map(({ label, request, status, body }) => [
    label,
    digest(Buffer.from(request, "base64")),
    status,
    digest(Buffer.from(body ?? "", "base64")),
  ]);
}

function fixtureGroups(replies) {
  return Object.groupBy(replies, ([label, request]) =>
    JSON.stringify([label, request]),
  );
}

export function assertFixtureHash(
  pin,
  observed,
  records,
  observation,
  pagePath,
  phase,
) {
  if (pin === observed) return;

  let pathname = new URL(pagePath, "http://localhost").pathname;
  let group = phase;
  if (records.exchanges && observation.groups) {
    const expected = fixtureGroups(persistedReplies(records.exchanges));
    const actual = observation.groups;
    const keys = [
      ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
    ].sort();
    const mismatch = keys.find(
      (key) => !isDeepStrictEqual(expected[key], actual[key]),
    );
    if (mismatch !== undefined) {
      const [label] = JSON.parse(mismatch);
      pathname = new URL(
        label.slice(label.indexOf(" ") + 1),
        "http://localhost",
      ).pathname;
      group = digest(mismatch);
    }
  }
  assert.equal(
    pin,
    observed,
    "fixtureHash mismatch path=" + pathname + " group=" + group,
  );
}

export function fixtureGroupDigests(groups) {
  return Object.fromEntries(
    Object.entries(groups).map(([key, rows]) => [
      key,
      digest(JSON.stringify(rows)),
    ]),
  );
}

export function assertStoryFixtures(
  directory,
  stem,
  observedHash,
  observedGroups,
) {
  const pin = path.join(directory, stem + ".fixture-hash.json");
  if (!existsSync(pin)) {
    throw new Error(
      "Missing recorded fixture hash: the recording of this key did not complete",
    );
  }
  if (JSON.parse(readFileSync(pin, "utf8")) === observedHash) return;

  const groups = path.join(directory, stem + ".fixture-groups.json");
  let message = "Story fixtures differ from recording";
  if (existsSync(groups) && observedGroups) {
    const recorded = JSON.parse(readFileSync(groups, "utf8"));
    const observed = fixtureGroupDigests(observedGroups);
    const key = [
      ...new Set([...Object.keys(recorded), ...Object.keys(observed)]),
    ]
      .sort()
      .find((name) => recorded[name] !== observed[name]);
    if (key !== undefined) {
      const [label] = JSON.parse(key);
      const change = !(key in recorded)
        ? "was not recorded"
        : !(key in observed)
          ? "was not requested"
          : "replied differently";
      message += ": " + label + " " + change;
    }
  }
  throw new Error(message);
}

export function storyReplay(rows) {
  const remaining = [...rows];
  return {
    take(label, request) {
      const index = remaining.findIndex(
        (row) =>
          row.label === redactData(label) &&
          row.request === redactFixture(request, "request"),
      );
      assert(index >= 0, "Missing recorded story exchange: " + label);
      return remaining.splice(index, 1)[0];
    },
    verify() {
      assert.equal(remaining.length, 0, "Unused recorded story exchanges");
    },
  };
}

function observeStoryWorker({
  origin,
  paths,
  promoted,
  replay,
  panelId,
  recordedLabels,
  replyDelayMs,
}) {
  if (location.origin !== origin || !navigator.serviceWorker) return;

  const state = (top.__vrtStoryWorker ??= {
    starts: 0,
    previewStarted: false,
    pending: new Map(),
    replies: [],
    errors: [],
  });
  navigator.serviceWorker.addEventListener(
    "message",
    ({ source, data, ports }) => {
      if (source?.scriptURL !== origin + "/mockServiceWorker.js") return;

      const { type, payload } = data;
      if (type === "MOCKING_ENABLED") {
        state.starts++;
        if (
          globalThis === top ||
          (panelId &&
            location.pathname === "/iframe.html" &&
            new URL(location.href ?? origin).searchParams.get("id") === panelId)
        ) {
          state.previewStarted = true;
        }

        return;
      }
      if (type === "REQUEST") {
        const url = new URL(payload.url);
        const guarded =
          paths.some((prefix) => url.pathname.startsWith(prefix)) ||
          (url.origin === origin && payload.mode === "navigate");
        const label =
          payload.method +
          " " +
          (url.origin === origin ? "" : url.origin) +
          url.pathname +
          url.search;
        const reply = { label, guarded };
        if (replyDelayMs && guarded) {
          const port = ports[0];
          const send = port.postMessage.bind(port);
          port.postMessage = (message, ...transfer) => {
            if (message.type !== "MOCK_RESPONSE") return send(message, ...transfer);

            setTimeout(() => send(message, ...transfer), replyDelayMs);
          };
        }
        if (replay && (guarded || recordedLabels.includes(label))) {
          const port = ports[0];
          const send = port.postMessage.bind(port);
          const requestBytes = new Uint8Array(payload.body).toBase64();
          const reserved = globalThis
            .__vrtRecordedAnswer(label, requestBytes)
            .then(
              (answer) => ({ answer }),
              (error) => ({ error }),
            );
          port.postMessage = (message, ...transfer) => {
            if (message.type !== "MOCK_RESPONSE") return send(message, ...transfer);

            reserved
              .then(({ answer, error }) => {
                if (error) throw error;

                // Match the recorded request after redaction, but hash the response the worker delivers.
                reply.label = answer.label;
                reply.request = Uint8Array.fromBase64(answer.request);
                const bytes =
                  answer.body === null
                    ? null
                    : Uint8Array.fromBase64(answer.body);
                send({
                  type: "MOCK_RESPONSE",
                  data: { ...answer, body: bytes },
                });
              })
              .catch((error) => {
                state.errors.push(error.message);
                send({ error: { name: "Error", message: error.message } });
              });
          };
        }
        state.pending.set(payload.id, reply);
        state.replies.push(reply);
        return;
      }
      if (type !== "RESPONSE" && type !== "REQUEST_ERROR") return;

      const id = payload.request.id;
      const reply = state.pending.get(id);
      if (!reply) return;

      state.pending.delete(id);
      if (!reply.guarded && type === "RESPONSE" && !payload.isMockedResponse) return;
      if (
        type === "REQUEST_ERROR" ||
        !payload.isMockedResponse ||
        payload.response.headers?.["content-type"]
          ?.toLowerCase()
          .startsWith("text/event-stream") ||
        (payload.response.status === 500 &&
          payload.response.statusText === "Request Handler Error")
      ) {
        state.errors.push(reply.label);
        return;
      }
      const hash = async (body) => {
        const bytes = await new Response(body).arrayBuffer();
        return Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
      };
      const response = payload.response;
      const [observed, original] = response.body?.tee() ?? [null, null];
      response.body = original;
      const bytes = promoted ? new Response(observed).arrayBuffer() : undefined;
      if (promoted) {
        reply.answer = bytes.then((buffer) => ({
          label: reply.label,
          request: new Uint8Array(payload.request.body).toBase64(),
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          body: observed ? new Uint8Array(buffer).toBase64() : null,
        }));
      }
      reply.digest = Promise.all([
        hash(reply.request ?? payload.request.body),
        bytes ? bytes.then(hash) : hash(observed),
      ]).then(
        ([request, body]) => [reply.label, request, response.status, body],
        () => {
          state.errors.push(reply.label);
        },
      );
    },
    { capture: true },
  );
}

export async function identifyFrameMask(note, request, masks) {
  if (!masks?.length || request.resourceType() !== "document") return note;

  try {
    for (
      let frame = request.frame();
      frame.parentFrame();
      frame = frame.parentFrame()
    ) {
      const element = await frame.frameElement();
      try {
        const selector = await element.evaluate(
          (owner, selectors) =>
            selectors.find((selector) => owner.closest(selector)),
          masks,
        );
        if (selector) {
          note.frameMask = selector;
          break;
        }
      } finally {
        await element.dispose();
      }
    }
  } catch {
    // Detached or unavailable frames have no verifiable mask.
  }
  return note;
}

export function failedRequestNote(request, apiPaths, status) {
  const { pathname } = new URL(request.url());
  const api = apiPaths.some((prefix) => pathname.startsWith(prefix));
  return {
    kind: api ? "failed-api-request" : "incomplete-request",
    detail: [request.method(), request.resourceType(), pathname].join(" "),
    ...(request.failure?.()?.errorText === "net::ERR_ABORTED" && {
      aborted: true,
    }),
    ...(status === undefined ? {} : { status }),
  };
}

function requiredAnswerCount(answers) {
  const required = answers.filter((answer) => answer.optional !== true).length;
  assert(
    answers.slice(required).every((answer) => answer.optional === true),
    "Optional fixture answers must follow all required answers",
  );
  return required;
}

export async function installFixtures(
  context,
  origin,
  paths,
  assetPaths,
  mayForward,
  recording,
  records,
  pagePath,
  story = false,
  options = {},
) {
  const scheduled = new URL(pagePath ?? "/", origin);
  const panelId = options.storyPanel && scheduled.searchParams.get("id");
  const dataPath = scheduled.pathname.replace(/\/$/, "") + "/__data.json";
  const isRouteData = (url) => !story && url.pathname === dataPath;
  const isApi = (url) => paths.some((prefix) => url.pathname.startsWith(prefix));
  const isAsset = (url) => assetPaths.some((path) =>
    path.endsWith("/") ? url.pathname.startsWith(path) : url.pathname === path,
  );
  const offlineCanvas = options.mapCanvas === true;
  if (offlineCanvas) assert(story, "Offline canvas capture requires a story");

  const staticRoot = offlineCanvas && realpathSync(options.staticRoot);
  const promoted =
    story && (options.fixtureSource === "candidate" || offlineCanvas);
  let replay;
  if (story) {
    if (promoted && !recording) {
      replay = storyReplay(records.exchanges);
      await context.exposeBinding("__vrtRecordedAnswer", (_, label, request) =>
        replay.take(label, request),
      );
    } else assert.deepEqual(records, {}, "Story data must come from MSW");
    if (!offlineCanvas) {
      const response = await context.request.get(
        origin + "/mockServiceWorker.js",
        {
          maxRedirects: 0,
        },
      );
      try {
        const mime = (response.headers()["content-type"] ?? "")
          .split(";")[0]
          .trim()
          .toLowerCase();
        assert(
          response.ok() &&
            [
              "text/javascript",
              "application/javascript",
              "text/ecmascript",
              "application/ecmascript",
            ].includes(mime),
          "Expected JavaScript at /mockServiceWorker.js, received " +
            response.status() +
            " " +
            mime,
        );
      } finally {
        await response.dispose();
      }
    }
    await context.addInitScript(observeStoryWorker, {
      origin,
      paths,
      promoted,
      panelId,
      replay: Boolean(replay),
      recordedLabels: records.exchanges?.map((row) => row.label) ?? [],
      replyDelayMs: options.replyDelayMs,
    });
  } else {
    assert.equal(typeof mayForward, "function", "Supply a live-read predicate");
  }
  const notificationPollKey = options.repeatableGetPath
    ? digest(JSON.stringify(["GET", options.repeatableGetPath, digest("")]))
    : undefined;
  const dataEntries = () => Object.entries(records);
  const seeds = new Map();
  const requiredByKey = new Map();
  if (!story) {
    for (const [key, answers] of dataEntries()) {
      const required = requiredAnswerCount(answers);
      if (required < answers.length) requiredByKey.set(key, required);
    }
  }
  if (recording && !story) {
    for (const [key, answers] of dataEntries()) {
      if (requiredByKey.has(key)) {
        records[key] = answers.map((answer) => redactAnswer(answer, key, notificationPollKey));
        continue;
      }
      seeds.set(key, answers);
      delete records[key];
    }
  }
  const polls = records[notificationPollKey];
  const firstPoll =
    !recording &&
    !story &&
    !requiredByKey.has(notificationPollKey) &&
    polls?.length
      ? comparablePoll(polls[0])
      : undefined;
  const repeatablePoll =
    firstPoll &&
    polls.every((answer) =>
      isDeepStrictEqual(comparablePoll(answer), firstPoll),
    );
  let previewAdmitted = false;
  const seen = new Map();
  const errors = [];
  const pending = new Set();
  let activity = 0;
  let lastActivity = Date.now();
  const blocked = async (route, message) => {
    errors.push(errorLine(message));
    await route.abort();
  };

  function redirectTarget(request, url, status, headers) {
    if (![301, 302, 303, 307, 308].includes(status)) return;

    const location = new Headers(headers).get("location");
    if (location === null) return;

    // Fulfilling under the original URL would change the base for relative imports.
    assert(
      !["document", "script", "stylesheet"].includes(request.resourceType()),
      "Use the final asset URL for " + url.pathname,
    );
    const target = new URL(location, url);
    assert(
      target.origin === origin &&
        isAsset(target) &&
        !isApi(target) &&
        !isRouteData(target),
      "Redirect outside declared assets",
    );
    return target;
  }

  async function fetchAsset(route, url) {
    for (let hop = 0; hop <= 20; hop++) {
      const response = await route.fetch({ url: url.href, maxRedirects: 0 });
      try {
        const next = redirectTarget(route.request(), url, response.status(), response.headers());
        if (!next) return await route.fulfill({ response });

        url = next;
      } finally {
        await response.dispose();
      }
    }
    return blocked(route, "Too many asset redirects");
  }

  async function serveAsset(route, url) {
    if (!offlineCanvas) {
      return fetchAsset(route, url).catch(() =>
        blocked(route, "Asset fetch or redirect failed: " + url.pathname),
      );
    }

    try {
      const filename = realpathSync(
        path.join(
          staticRoot,
          decodeURIComponent(
            url.pathname === "/" ? "/index.html" : url.pathname,
          ),
        ),
      );
      assert(
        filename.startsWith(staticRoot + path.sep),
        "Asset outside Storybook build",
      );
      await route.fulfill({ path: filename });
    } catch {
      await blocked(route, "Missing offline Storybook asset: " + url.pathname);
    }
  }

  if (offlineCanvas) {
    await context.routeWebSocket("**/*", () =>
      errors.push("Unexpected offline canvas WebSocket"),
    );
  }
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      return blocked(route, "External resource: " + url.origin);
    }

    const method = request.method();
    const routeData = method === "GET" && isRouteData(url);
    const api = routeData || isApi(url);
    const navigation =
      request.resourceType() === "document" &&
      pagePath != null &&
      url.pathname === scheduled.pathname &&
      url.search === scheduled.search;
    const frameStub = frameDocumentStub(request, options, story);
    if (frameStub) return route.fulfill(frameStub);
    if (story) {
      const document = request.resourceType() === "document";
      const manager =
        panelId &&
        url.pathname === "/" &&
        url.searchParams.get("path") === "/story/" + panelId;
      const preview =
        panelId &&
        url.pathname === "/iframe.html" &&
        url.searchParams.get("id") === panelId;
      if (document && manager && method === "GET" && !previewAdmitted) {
        return serveAsset(route, url);
      }
      if (api || (document && (!(navigation || preview) || previewAdmitted))) {
        return blocked(
          route,
          "Request escaped MSW: " + method + " " + url.pathname,
        );
      }
      if (document) {
        previewAdmitted = true;
        if (preview) return serveAsset(route, url);
      }
      if (panelId && method === "GET" && url.pathname === "/favicon.svg") {
        return serveAsset(route, url);
      }
      if (
        !document &&
        method === "GET" &&
        url.pathname === "/mockServiceWorker.js"
      ) {
        return serveAsset(route, url);
      }
    }
    if (!api && (method !== "GET" || !(navigation || isAsset(url)))) {
      return blocked(
        route,
        "Undeclared data or build asset path: " + method + " " + url.pathname,
      );
    }
    if (!api) return serveAsset(route, url);

    const key = digest(
      JSON.stringify([
        method,
        url.pathname + url.search,
        digest(request.postDataBuffer() ?? ""),
      ]),
    );
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    pending.add(request);
    activity++;
    lastActivity = Date.now();
    try {
      const seed = seeds.get(key)?.[index];
      if (seed) (records[key] ??= [])[index] = redactAnswer(seed, key, notificationPollKey);
      if (recording && !requiredByKey.has(key) && !records[key]?.[index]) {
        const livePost =
          !story && method === "POST" && livePostPaths.has(url.pathname);
        const liveGet = method === "GET" && mayForward(method, url);
        if (!(livePost || liveGet)) {
          return await blocked(
            route,
            "Undeclared live read: " + method + " " + url.pathname,
          );
        }
        const response = await route.fetch({ maxRedirects: 0 });
        const body = await response.body();
        const headers = { ...response.headers() };
        delete headers["content-encoding"];
        delete headers["content-length"];
        delete headers["transfer-encoding"];
        const answers = (records[key] ??= []);
        answers[index] = redactAnswer(
          {
            status: response.status(),
            headers,
            body: body.toString("base64"),
          },
          key,
          notificationPollKey,
        );
      }
      const answer =
        repeatablePoll && key === notificationPollKey
          ? polls[0]
          : records[key]?.[index];
      if (!story && options.recordedResponses) {
        const match = answer
          ? "matched"
          : Object.hasOwn(records, key)
            ? "missing-occurrence"
            : "missing-key";
        options.recordedResponses.set(request, {
          match,
          key,
          occurrence: index + 1,
          status: answer?.status,
        });
      }
      if (!answer) {
        return await blocked(
          route,
          "Missing recorded response: " + method + " " + url.pathname,
        );
      }

      const target = redirectTarget(request, url, answer.status, answer.headers);
      if (target) {
        assert.equal(method, "GET", "Cannot replay a non-GET redirect");
        return await serveAsset(route, target);
      }
      await route.fulfill({
        status: answer.status,
        headers: answer.headers,
        body: Buffer.from(answer.body, "base64"),
      });
    } catch (error) {
      errors.push(errorLine(error.message));
      await route.abort().catch(() => {});
    } finally {
      pending.delete(request);
      lastActivity = Date.now();
    }
  });

  const verify = () => {
    assert.equal(errors.length, 0, errors.join(", "));
    assert.equal(pending.size, 0, "API requests still pending at screenshot");
    for (const [key, answers] of story ? [] : dataEntries()) {
      if (repeatablePoll && key === notificationPollKey && seen.has(key)) continue;
      if (requiredByKey.has(key)) {
        const required = requiredByKey.get(key);
        const count = seen.get(key) ?? 0;
        assert(
          count >= required && count <= answers.length,
          "Seeded answers consumed " +
            count +
            " times, expected " +
            required +
            " to " +
            answers.length +
            " for fixture " +
            key,
        );
        continue;
      }
      assert.equal(
        seen.get(key),
        answers.length,
        "Both trees must consume the same recorded responses for fixture " +
          key,
      );
    }
    return digest(JSON.stringify(records));
  };
  verify.waitForIdle = async ({ recordedCounts = false } = {}) => {
    const deadline = Date.now() + 30000;
    const expected =
      recordedCounts && !recording && !story
        ? dataEntries().map(([key, answers]) => [
            key,
            repeatablePoll && key === notificationPollKey
              ? 1
              : (requiredByKey.get(key) ?? answers.length),
          ])
        : [];
    while (true) {
      const short = expected.filter(
        ([key, count]) => (seen.get(key) ?? 0) < count,
      );
      if (!short.length && !pending.size && Date.now() - lastActivity >= 300) break;
      if (short.length && Date.now() >= deadline) {
        const counts = short.map(
          ([key, count]) => key + " " + (seen.get(key) ?? 0) + "/" + count,
        );
        throw new Error(
          "App replay fixture counts short at 30000 ms: " + counts.join(", "),
        );
      }
      assert(Date.now() < deadline, "API requests did not settle");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return activity;
  };
  verify.requestErrors = errors;
  if (!story) return verify;

  return async (page) => {
    const state = await page.evaluate(async () => {
      const worker = globalThis.__vrtStoryWorker;
      const count = worker?.replies.length;
      const pending = Array.from(
        worker?.pending.values() ?? [],
        (reply) => reply.label,
      );
      const replies = await Promise.all(
        (worker?.replies ?? [])
          .filter((reply) => reply.digest)
          .map((reply) => reply.digest),
      );
      return {
        replies,
        exchanges: await Promise.all(
          (worker?.replies ?? [])
            .filter((reply) => reply.answer)
            .map((reply) => reply.answer),
        ),
        starts: worker?.starts,
        previewStarted: worker?.previewStarted,
        errors: [
          ...(worker?.errors ?? []),
          ...pending,
          ...(worker?.replies.length === count
            ? []
            : ["Requests changed during verification"]),
        ],
      };
    });
    assert(
      state.starts === 1 && state.previewStarted,
      "Expected one MSW activation in the preview",
    );
    assert.equal(
      state.errors.length,
      0,
      "Unhandled or pending MSW requests: " + state.errors.join(", "),
    );
    verify();
    let replies = state.replies;
    if (promoted && recording) {
      records.exchanges = redactFixture(state.exchanges);
      replies = persistedReplies(records.exchanges);
    }
    replay?.verify();
    const ordered = fixtureGroups(replies);
    if (options.fixtureObservation) options.fixtureObservation.groups = ordered;

    return digest(
      JSON.stringify(
        Object.keys(ordered)
          .sort()
          .map((key) => ordered[key]),
      ),
    );
  };
}
