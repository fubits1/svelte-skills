import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  containsCredential,
  errorLine,
  redactData,
  redactFixture,
} from "./redaction.mjs";

test("failed recording sidecar and diagnostic output discard credentials and trace lines", (t) => {
  const dir = mkdtempSync(join(import.meta.dirname, "probe-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = resolve(dir, "failure.json");
  const example = "made-up-regression-value";
  const worker = `
		import { writeFileSync } from 'node:fs'
		import { retainAppRecording } from '../capture/fixtures.mjs'
		const note = 'timeout https://u:' + process.argv[2] + '@example.invalid/\\nrequest trace'
		await retainAppRecording(null, {}, [note], null, data => {
			writeFileSync(process.argv[1], JSON.stringify(data))
			console.log(data.notes.join(' '))
		})
	`;
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", worker, file, example],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0);
  const sidecar = readFileSync(file, "utf8");
  for (const output of [sidecar, run.stdout]) {
    assert.equal(output.includes(example), false);
    assert.equal(output.includes("request trace"), false);
    assert.equal(output.includes("timeout"), true);
  }
});

test("credential patterns are detected and removed from structured and inline evidence", () => {
  const secret = "invented-value-for-local-tests";
  for (const name of [
    "Cookie",
    "cookies",
    "Set-Cookie",
    "Authorization",
    "Proxy-Authorization",
    "token",
    "authToken",
    "auth_token",
    "password",
    "passwd",
    "apiKey",
    "api_key",
    "api-key",
    "clientSecret",
    "client_secret",
    "client-secret",
    "x-auth-token",
    "X-CSRF-Token",
    "X-XSRF-Token",
    "JSESSIONID",
    "SESSION",
    "remember-me",
  ]) {
    for (const input of [
      { headers: { [name]: secret } },
      { headers: [[name, secret]] },
      { rawHeaders: ["accept", "text/plain", name, secret] },
      { headers: [{ name, value: secret }] },
      { body: Buffer.from(JSON.stringify({ [name]: secret })).toString("base64") },
      { notes: ["timeout " + name + ": " + secret] },
      { error: "request failed " + name + "=" + secret },
    ]) {
      assert.equal(containsCredential(JSON.stringify(input)), true);
      const output = JSON.stringify(redactData(input));
      assert.equal(output.includes(secret), false);
      assert.equal(containsCredential(output), false);
      if (input.body) {
        const { body } = redactFixture(input);
        assert.deepEqual(JSON.parse(Buffer.from(body, "base64")), {});
      }
    }
  }
  assert.equal(
    errorLine("request Cookie: first=x&remaining=" + secret).includes(secret),
    false,
  );
  assert.equal(
    errorLine('failed {"body":"' + secret + '"}').includes(secret),
    false,
  );
  for (const text of [
    "Bearer " + secret,
    "https://user:" + secret + "@example.invalid",
    "https://example.invalid/?access_token=" + secret,
    "https://example.invalid/?password=" + secret,
  ]) {
    assert.equal(containsCredential(text), true);
    assert.equal(errorLine(text).includes(secret), false);
  }
});

test("replay preserves application selections, labels and named values", () => {
  const data = {
    selected: ["session", "reports"],
    labels: [["session", "Session reports"], ["other", "Other"]],
    fields: [{ name: "password", value: "Password label" }],
  };
  const body = Buffer.from(JSON.stringify(data)).toString("base64");
  assert.deepEqual(redactFixture({ body }), { body });
  assert.equal(containsCredential(JSON.stringify({ body })), false);
});

test("session responses drop opaque tokens and retain application fields", () => {
  const data = {
    user: { token: "synthetic-marker", tokenCount: 2 },
    session: { id: "session-marker", user: { id: 7, name: "Example" }, token: "synthetic-marker", sessionToken: "opaque" },
  };
  const body = Buffer.from(JSON.stringify(data)).toString("base64");
  assert.equal(containsCredential(JSON.stringify({ body })), true);
  assert.equal(containsCredential("Token: synthetic-marker"), true);
  assert.equal(containsCredential(JSON.stringify({ session: { id: "session-marker" } })), true);
  for (const key of ["sessionToken", "session_token", "session-token"]) {
    const response = { session: { [key]: "opaque", user: { id: 7 } } };
    assert.equal(containsCredential(JSON.stringify(response)), true);
    assert.deepEqual(redactFixture(response), { session: { user: { id: 7 } } });
  }
  const safe = redactFixture({ body });
  assert.deepEqual(JSON.parse(Buffer.from(safe.body, "base64")), {
    user: { tokenCount: 2 },
    session: { user: { id: 7, name: "Example" } },
  });
  assert.equal(containsCredential(JSON.stringify(safe)), false);
  assert.equal(errorLine("token=synthetic-marker"), "[redacted]");
});

test("encoded recording bodies round trip with sensitive fields removed", () => {
  const secret = "invented-encoded-value";
  const source = JSON.stringify({
    text: "€\nmultiline",
    SESSION: secret,
  }).replace("€", "\\u20ac");
  const payload = Buffer.from(source).toString("base64");
  const input = {
    body: payload,
    request: payload,
    headers: [
      ["X-CSRF-Token", secret],
      ["accept", "text/plain"],
    ],
  };
  assert.equal(containsCredential(JSON.stringify({ body: payload })), true);
  const safe = redactFixture(input);
  for (const key of ["body", "request"]) {
    assert.equal(
      isDeepStrictEqual(JSON.parse(Buffer.from(safe[key], "base64")), {
        text: "€\nmultiline",
      }),
      true,
    );
  }
  assert.equal(
    isDeepStrictEqual(safe.headers, [["accept", "text/plain"]]),
    true,
  );
  assert.equal(containsCredential(JSON.stringify(safe)), false);
  assert.equal(
    containsCredential(
      JSON.stringify({
        body: Buffer.from("ordinary response").toString("base64"),
      }),
    ),
    false,
  );
  assert.equal(
    isDeepStrictEqual(
      redactData({ notes: [{ responseBody: secret, requestTrace: secret }] }),
      {
        notes: [{}],
      },
    ),
    true,
  );
});

test("capture diagnostic printer protects stdout", () => {
  const secret = "invented-printer-value";
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
		import { printDiagnostic } from './redaction.mjs'
		printDiagnostic(process.stdout, 'timeout Bearer ' + process.argv[1] + '\\nrequest trace', { body: process.argv[1] })
	`,
      secret,
    ],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
    },
  );
  assert.equal(run.status, 0);
  assert.equal(run.stdout.includes("timeout"), true);
  assert.equal(run.stdout.includes(secret), false);
  assert.equal(run.stdout.includes("request trace"), false);
});
