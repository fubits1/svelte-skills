import { format } from "node:util";
import { isUtf8 } from "node:buffer";
import { writeFileSync } from "node:fs";

const field =
  "(?:password|passwd|api[_-]?key|client[_-]?secret|cookies?|set[-_]?cookies?2?|authorization|proxy-authorization|x-(?:auth|csrf|xsrf)[\\w-]*|x-api-key|x-access-token|jsessionid|session(?:[_-]?id)?|remember[-_]?me|(?:(?:access|refresh|auth|session)[_-]?)?token)";
const privateField = new RegExp("^" + field + "$", "i");
const headerContainer = /^(?:rawHeaders|headers)$/i;
const assignment = new RegExp(
  '(?<![\\w-])["\\x27]?' +
    field +
    '["\\x27]?\\s*[:=][ \\t]*(?:"(?:\\\\.|[^"\\\\])*"|\\x27(?:\\\\.|[^\\x27\\\\])*\\x27|[^\\r\\n&]+)',
  "gi",
);
const foldedHeader = new RegExp(
  "^([ \\t]*(?:[>\\u2190\\u2192-]+[ \\t]*)?" +
    field +
    "[ \\t]*:)[^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*",
  "gim",
);
const diagnosticHeader = new RegExp(
  "(?<![\\w-])" + field + '["\\x27]?[ \\t]*:.*$',
  "i",
);
const headerPair = new RegExp(
  '(["\\x27])' + field + '\\1\\s*,\\s*(["\\x27])(?:\\\\.|(?!\\2)[^\\\\])*\\2',
  "gi",
);
const namedHeader = new RegExp(
  '(["\\x27])name\\1\\s*:\\s*(["\\x27])' +
    field +
    '\\2\\s*,\\s*(["\\x27])value\\3\\s*:\\s*(["\\x27])(?:\\\\.|(?!\\4)[^\\\\])*\\4',
  "gi",
);
const userinfo =
  /(\b[a-z][a-z\d+.-]{0,31}:\/\/|(?<![^\s("'=])\/\/)[\w.!$&'()*+,;=:%~-]+@(?=[\w\[])/gi;
const queryCredential =
  /([?&;])(?:password|passwd|token|api[_-]?key|client[_-]?secret)=[^&#\s"']+/gi;
const bearer = /\bbearer[ \t]+[^\s"',;&<>]+/gi;
const jwt = /\b(eyJ[\w-]*\.[\w-]+)\.[\w-]+/g;

export function redactText(text) {
  return text
    .replace(headerPair, "[redacted]")
    .replace(namedHeader, "[redacted]")
    .replace(foldedHeader, "[redacted]")
    .replace(userinfo, "$1")
    .replace(queryCredential, "$1[redacted]")
    .replace(assignment, "[redacted]")
    .replace(bearer, "[redacted]")
    .replace(jwt, "$1.");
}

export function errorLine(message) {
  const first = String(message).split(/[\r\n\u2028\u2029]/, 1)[0];
  return redactText(
    first
      .replace(diagnosticHeader, "[redacted]")
      .replace(
        /\b(?:request\s*body|response\s*body|postData|fixture\s*body|body)["\x27]?\s*[:=].*$/i,
        "[redacted]",
      ),
  );
}

function embedded(text) {
  if (/^\s*[\[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text);
      const safe = redactFixture(parsed);
      return JSON.stringify(parsed) === JSON.stringify(safe)
        ? text
        : JSON.stringify(safe);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return redactText(text);
}

function decodeBase64(text) {
  if (!text || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return;

  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") === text) return bytes;
}

function encoded(text) {
  const bytes = decodeBase64(text);
  if (!bytes) return embedded(text);

  const encoding = isUtf8(bytes) ? "utf8" : "latin1";
  const original = bytes.toString(encoding);
  const safe = embedded(original);
  return original === safe
    ? text
    : Buffer.from(safe, encoding).toString("base64");
}

function privateHeader(item) {
  const name = Array.isArray(item) ? item[0] : item?.name;
  return typeof name === "string" && privateField.test(name);
}

function privateValue(name, value, parent, fixture) {
  if (/^session$/i.test(parent) && /^(id|key|secret)$/i.test(name)) return true;
  if (fixture && !headerContainer.test(parent) && /^session$/i.test(name) &&
      value && typeof value === "object" && !Array.isArray(value)) return false;
  return privateField.test(name);
}

function sanitize(value, key, fixture) {
  if (Array.isArray(value)) {
    if (!headerContainer.test(key)) {
      return value.map((item) => sanitize(item, key, fixture));
    }
    if (
      value.length % 2 === 0 &&
      value.every((item) => typeof item === "string")
    ) {
      return value
        .filter((_, index) => !privateField.test(value[index - (index % 2)]))
        .map(redactText);
    }
    return value
      .filter((item) => !privateHeader(item))
      .map((item) => sanitize(item, key, fixture));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([name, item]) =>
            (fixture ||
              !/^(?:body|postData|requestBody|responseBody|fixtureBody|requestTrace|stack)$/i.test(
                name,
              )) &&
            !privateValue(name, item, key, fixture) &&
            !(
              name === "value" &&
              headerContainer.test(key) &&
              privateHeader(value)
            ),
        )
        .map(([name, item]) => [
          redactText(name),
          sanitize(item, name, fixture),
        ]),
    );
  }
  if (typeof value !== "string") return value;
  if (/^(body|request)$/i.test(key)) return encoded(value);
  if (
    !fixture &&
    /^(error|errors|failure|errorText|reason|notes|detail|message)$/i.test(key)
  ) {
    return errorLine(value);
  }
  return embedded(value);
}

export function redactFixture(value, key = "") {
  return sanitize(value, key, true);
}

export function redactData(value, key = "") {
  return sanitize(value, key, false);
}

export function writeFixture(file, data, options) {
  writeFileSync(
    file,
    JSON.stringify(redactFixture(data), null, 2) + "\n",
    options,
  );
}

export function writeDiagnostic(file, data, options) {
  const safe = redactData(data);
  writeFileSync(file, JSON.stringify(safe, null, 2) + "\n", options);
  return safe;
}

export function printDiagnostic(stream, ...parts) {
  const safe = parts.map((part) =>
    typeof part === "string" ? errorLine(part) : redactData(part),
  );
  stream.write(format(...safe) + "\n");
}

export function reportFailure(error) {
  printDiagnostic(
    process.stderr,
    error instanceof SyntaxError
      ? "Invalid input syntax"
      : errorLine(error.message),
  );
  process.exitCode = 1;
}

// Keep Node's default uncaught-exception formatter from expanding assertion operands and stacks.
export function protectCli(main) {
  if (main) {
    process.on("uncaughtException", (error) => {
      reportFailure(error);
      process.exit(1);
    });
  }
}

const indicators =
  /cookie|authorization|x-(?:auth|csrf|xsrf|api-key|access-token)|session|remember[-_]?me|token|bearer|eyJ|\/\/[^\s/@?#]+@|password|passwd|api[_-]?key|client[_-]?secret/i;

function containsText(text) {
  if (!indicators.test(text)) return false;

  return [
    headerPair,
    namedHeader,
    foldedHeader,
    userinfo,
    queryCredential,
    assignment,
    bearer,
    jwt,
  ].some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function containsCredential(text) {
  if (!/^\s*[\[{]/.test(text)) return containsText(text);

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return containsText(text);
  }
  function inspect(item, key) {
    if (typeof item === "string") {
      if (containsText(item)) return true;
      if (/^(body|request)$/i.test(key)) {
        const bytes = decodeBase64(item);
        if (bytes) {
          return containsCredential(
            bytes.toString(isUtf8(bytes) ? "utf8" : "latin1"),
          );
        }
      }
      return false;
    }
    if (!item || typeof item !== "object") return false;
    if (headerContainer.test(key)) {
      if (Array.isArray(item)) {
        return item.some(
          (entry, index) =>
            privateHeader(entry) ||
            (index % 2 === 0 &&
              typeof entry === "string" &&
              privateField.test(entry) &&
              item[index + 1]) ||
            inspect(entry, index),
        );
      }
      if (privateHeader(item) && item.value) return true;
    }
    return Object.entries(item).some(
      ([name, child]) =>
        containsText(name) ||
        (privateValue(name, child, key, true) && Boolean(child)) ||
        inspect(child, name),
    );
  }
  return inspect(value, "");
}
