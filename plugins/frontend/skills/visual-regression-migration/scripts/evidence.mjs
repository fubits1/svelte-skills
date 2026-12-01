import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./fixtures.mjs";

const pngHeader = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

export const caseKey = /^[\p{L}0-9][\p{L}0-9_-]*$/u;

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function captureStem(key, phase) {
  return phase === "initial" ? key + ".initial" : key;
}

const pidField = /^p\d+$/;

export function parseListenerPid(fields, port) {
  const listeners = new Set(
    fields.split("\n").filter((field) => pidField.test(field)),
  );
  assert(
    listeners.size === 1,
    "Expected one capture server listening on port " + port,
  );
  const [listener] = listeners;
  return listener.slice(1);
}

export function captureInputsHash({ storyHarness, ...common }) {
  return digest(JSON.stringify(common));
}

export function verifiedCaptureInputs({ setupHash, fixtureHash, inputsHash }) {
  return (
    [setupHash, fixtureHash].every((hash) => /^[a-f0-9]{64}$/.test(hash)) &&
    inputsHash === captureInputsHash({ setupHash, fixtureHash })
  );
}

export function checkPngWidth(bytes, viewportWidth, contentWidth, clip) {
  assert(
    Number.isSafeInteger(viewportWidth) && viewportWidth > 0,
    "Invalid planned viewport width",
  );
  assert(
    bytes.length >= 33 && bytes.subarray(0, 16).equals(pngHeader),
    "Invalid PNG header",
  );
  const pngWidth = bytes.readUInt32BE(16);
  if (clip) {
    assert.deepEqual(
      [pngWidth, bytes.readUInt32BE(20)],
      [clip.width, clip.height],
      "PNG clip dimensions differ",
    );
    return {
      viewportWidth,
      pngWidth,
      clip: { width: clip.width, height: clip.height },
    };
  }
  if (pngWidth === viewportWidth) return { viewportWidth, pngWidth };

  assert(
    pngWidth > viewportWidth && pngWidth === contentWidth,
    `PNG width mismatch: image ${pngWidth}px, viewport ${viewportWidth}px`,
  );
  return { viewportWidth, pngWidth, contentWidth };
}

export function readVerifiedPng(path, hash) {
  const bytes = readFileSync(path);
  assert.equal(digest(bytes), hash, "PNG digest mismatch: " + path);
  return bytes;
}

export function freezeAttachments(attachments, directory) {
  mkdirSync(directory, { recursive: true });
  return attachments.map(({ hash, path, ...details }) => {
    const bytes = readVerifiedPng(path, hash);
    const snapshot = join(directory, hash + ".png");
    if (existsSync(snapshot)) readVerifiedPng(snapshot, hash);
    else writeFileSync(snapshot, bytes, { flag: "wx", mode: 0o600 });
    return { ...details, path: snapshot };
  });
}

export async function captureStoryPhases(entry, capture) {
  const final = await capture(entry.path, "final");
  if (
    entry.kind !== "story" ||
    entry.captureAt ||
    entry.storyPanel ||
    !final.ok
  )
    return { final };

  // Either replay can be the first to discover a blank final. Freeze both phases independently.
  const url = new URL(entry.path, "http://localhost");
  url.searchParams.set("embed", "true");
  const initial = await capture(
    url.pathname + url.search,
    "initial",
    final.inputsHash,
  );
  return { final, initial };
}

export function requiresAccessProof(entry) {
  return (
    entry.kind !== "story" &&
    (entry.auth === "authenticated" || Boolean(entry.protected))
  );
}

export function validAccessIntent({ auth, account, protected: required }) {
  return (
    auth === "authenticated" &&
    [account?.user, account?.tenant].every(
      (id) => Number.isSafeInteger(id) && id > 0,
    ) &&
    typeof required?.grant === "string" &&
    Boolean(required.grant.trim()) &&
    typeof required.marker === "string" &&
    Boolean(required.marker.trim())
  );
}

export function verifiedAccess(entry, { access }) {
  if (!requiresAccessProof(entry)) return true;
  return (
    validAccessIntent(entry) &&
    access?.account?.user === entry.account.user &&
    access.account.tenant === entry.account.tenant &&
    Array.isArray(access.effectiveGrants) &&
    access.effectiveGrants.includes("permission-logged-in") &&
    access.effectiveGrants.includes(entry.protected.grant) &&
    access.visibleMarker === entry.protected.marker
  );
}

export async function probeAccount(context, origin, entry) {
  const response = await context.request.get(origin + "/api/session", {
    maxRedirects: 0,
  });
  try {
    assert(response.ok(), "Account probe failed");
    const body = await response.json();
    assert(
      body.success && typeof body.token === "string",
      "Missing authenticated session",
    );
    let claims;
    try {
      claims = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url"));
    } catch {
      throw new Error("Invalid account token");
    }
    const account = {
      user: Number(claims.actinguid || claims.uid),
      tenant: Number(claims.actingtid || claims.tid),
    };
    assert.deepEqual(account, entry.account, "Unexpected effective account");
    assert(
      Array.isArray(claims.perms) &&
        claims.perms.every((grant) => typeof grant === "string") &&
        claims.perms.includes("permission-logged-in") &&
        claims.perms.includes(entry.protected.grant),
      "Missing effective grant",
    );
    return { account, effectiveGrants: claims.perms };
  } finally {
    await response.dispose();
  }
}
