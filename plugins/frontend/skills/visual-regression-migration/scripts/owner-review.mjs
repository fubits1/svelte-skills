import { protectCli, redactData } from "./shared/redaction.mjs";
// Local review page: one card per failed screenshot pair with an "Accept" checkbox.
// Usage: node owner-review.mjs [port]
import { createServer } from "node:http";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { reviewPassed } from "./review/review-result.mjs";
import { bindingFor, reviewCategories, sameBinding } from "./review/acceptance.mjs";
import { digest } from "./shared/evidence.mjs";
import { join, resolve } from "node:path";

protectCli(import.meta.main);

const reviewDirectory = resolve("review");
const reportPath = join(reviewDirectory, "report.json");
const acceptedPath = join(reviewDirectory, "accepted.json");
const port = Number(process.argv[2] ?? 23400);

const readReport = () =>
  redactData(JSON.parse(readFileSync(reportPath, "utf8")));
const images = new Map();

const loadAccepted = () =>
  existsSync(acceptedPath)
    ? JSON.parse(readFileSync(acceptedPath, "utf8"))
    : {};
function saveAccepted(accepted) {
  const decisions = Object.entries(accepted).map(([key, binding]) => [
    key,
    redactData(binding),
  ]);
  writeFileSync(acceptedPath + ".tmp", JSON.stringify(Object.fromEntries(decisions), null, 2) + "\n");
  renameSync(acceptedPath + ".tmp", acceptedPath);
}

const escape = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

function countAccepted(pairs, accepted, categories) {
  return pairs.filter((pair) => accepted[pair.key] && categories[pair.key] !== "acceptance stale").length;
}

function renderPage() {
  const accepted = loadAccepted();
  const { pairs } = readReport();
  const categories = reviewCategories(pairs, accepted);
  const failed = pairs.filter(
    (pair) => !reviewPassed(pair, categories[pair.key]) || categories[pair.key],
  );
  const cards = failed
    .map((pair, index) => {
      const binding = bindingFor(pair);
      const checked = sameBinding(binding, accepted[pair.key]);
      const attachments = [];
      for (const [phase, group] of [
        ["", pair],
        ["final", pair.final],
      ]) {
        if (!group) continue;

        for (const [label, image] of [
          ["", group],
          ...Object.entries(group.companions ?? {}),
        ]) {
          for (const item of image?.attachments ?? []) {
            images.set(item.hash, item.path);
            attachments.push({
              ...item,
              name: [phase, label, item.name].filter(Boolean).join(" "),
            });
          }
        }
      }
      const shots = attachments
        .map(
          (a) =>
            `<figure><figcaption>${escape(a.name)}</figcaption><img loading="lazy" src="/img?h=${encodeURIComponent(a.hash)}"></figure>`,
        )
        .join("");
      return `<section id="p${index}" class="${checked ? "done" : ""}">
<label><input type="checkbox" name="accept" data-key="${escape(pair.key)}" data-binding="${escape(JSON.stringify(binding ?? null))}" ${binding ? "" : "disabled"} ${checked ? "checked" : ""}> Accept as new baseline</label>
<h2 translate="no">${escape(pair.key)}</h2><p>${escape(categories[pair.key] ?? "")} ${escape(pair.message ?? "")}</p><div class="shots">${shots}</div></section>`;
    })
    .join("\n");
  return `<!doctype html><meta charset="utf-8"><title>Visual review</title>
<style>
body{font:14px system-ui;margin:16px;background:#1b1b1b;color:#ddd}
header{position:sticky;top:0;background:#1b1b1b;padding:8px 0;z-index:1}
section{border:1px solid #444;margin:12px 0;padding:8px;&.done{opacity:.45}}
label{font-size:16px;font-weight:600;cursor:pointer}
input{transform:scale(1.4);margin-right:8px}
h2{font-size:13px;word-break:break-all;margin:6px 0}
.shots{display:flex;gap:8px;overflow-x:auto}
figure{margin:0}
img{max-width:560px;border:1px solid #555;background:#fff}
</style>
<header><b><span id="total">${failed.length}</span> review pairs</b> · accepted: <span id="count">${countAccepted(pairs, accepted, categories)}</span></header>
${cards}
<script>
const numbers = new Intl.NumberFormat(navigator.languages)
for (const id of ['total', 'count']) {
	const counter = document.getElementById(id)
	counter.textContent = numbers.format(Number(counter.textContent))
}
document.addEventListener('change', async (event) => {
	const box = event.target
	if (!box.dataset.key) return

	const response = await fetch('/accept', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: box.dataset.key, binding: JSON.parse(box.dataset.binding), accepted: box.checked }) })
	if (!response.ok) { location.reload(); return }
	const { count } = await response.json()
	document.getElementById('count').textContent = numbers.format(count)
	box.closest('section').classList.toggle('done', box.checked)
})
</script>`;
}

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (request.method === "GET" && url.pathname === "/") {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "frame-ancestors 'none'",
    });
    return response.end(renderPage());
  }
  if (request.method === "GET" && url.pathname === "/img") {
    const hash = url.searchParams.get("h");
    const file = images.get(hash);
    if (!file || !existsSync(file)) {
      response.writeHead(404);
      return response.end();
    }
    const bytes = readFileSync(file);
    if (digest(bytes) !== hash) {
      response.writeHead(409);
      return response.end();
    }
    response.writeHead(200, { "content-type": "image/png" });
    return response.end(bytes);
  }
  if (request.method === "POST" && url.pathname === "/accept") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        response.writeHead(400);
        return response.end();
      }
      const { key, binding, accepted: on } = payload ?? {};
      const { pairs } = readReport();
      const current = bindingFor(pairs.find((pair) => pair.key === key));
      if (
        typeof on !== "boolean" ||
        !Object.hasOwn(binding ?? {}, "companions") ||
        !sameBinding(current, binding)
      ) {
        response.writeHead(400);
        return response.end();
      }
      const accepted = loadAccepted();
      if (on) accepted[key] = { ...current, at: new Date().toISOString() };
      else delete accepted[key];
      saveAccepted(accepted);
      response.writeHead(200, { "content-type": "application/json" });
      const categories = reviewCategories(pairs, accepted);
      response.end(
        JSON.stringify({
          count: countAccepted(pairs, accepted, categories),
        }),
      );
    });
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(port, "127.0.0.1", () =>
  console.log(`Review page: http://127.0.0.1:${server.address().port}/`),
);
