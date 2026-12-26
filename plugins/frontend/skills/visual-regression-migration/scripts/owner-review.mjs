import { protectCli, redactData } from "./shared/redaction.mjs";
// Local review page: one card per failed screenshot pair with an "Accept" checkbox.
// Usage: node owner-review.mjs [port]
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { acceptedFile, attachmentsVerified } from "./review/coverage.mjs";
import { reviewPassed } from "./review/review-result.mjs";
import { bindingFor, reviewCategories, sameBinding } from "./review/acceptance.mjs";
import { digest } from "./shared/evidence.mjs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

protectCli(import.meta.main);

const reportPath = process.env.VRT_REPORT || resolve("review", "report.json");
const acceptedPath = acceptedFile();
const pending = acceptedPath + ".tmp";
const session = "/" + randomUUID() + "/";
const port = Number(process.argv[2] ?? 23400);

const readReport = () =>
  redactData(JSON.parse(readFileSync(reportPath, "utf8")));
const images = new Map();

const loadAccepted = () =>
  existsSync(acceptedPath)
    ? JSON.parse(readFileSync(acceptedPath, "utf8"))
    : {};
function saveDecision(key, binding, on) {
  // SQLite releases the writer lock even if the process dies before the rename.
  const lock = new DatabaseSync(acceptedPath + ".lock");
  try {
    lock.exec("BEGIN IMMEDIATE");
    const accepted = loadAccepted();
    if (on) accepted[key] = { ...binding, at: new Date().toISOString() };
    else delete accepted[key];
    const decisions = Object.entries(accepted).map(([id, value]) => [id, redactData(value)]);
    rmSync(pending, { force: true });
    writeFileSync(pending, JSON.stringify(Object.fromEntries(decisions), null, 2) + "\n", {
      flag: "wx", mode: 0o600,
    });
    renameSync(pending, acceptedPath);
    return accepted;
  } catch (error) {
    if (error.errcode === 5) return; // SQLITE_BUSY
    throw error;
  } finally {
    lock.close();
  }
}

const escape = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

function countAccepted(categories) {
  return Object.values(categories).filter((category) => category === "accepted by owner").length;
}

function currentCategories(pairs, accepted) {
  const categories = reviewCategories(pairs, accepted);
  for (const pair of pairs) {
    if (!attachmentsVerified(pair)) categories[pair.key] = "attachment verification failed";
  }
  return categories;
}

function renderPage() {
  const accepted = loadAccepted();
  const { pairs } = readReport();
  const categories = currentCategories(pairs, accepted);
  const failed = pairs.filter(
    (pair) => !reviewPassed(pair, categories[pair.key]) || categories[pair.key],
  );
  const cards = failed
    .map((pair, index) => {
      const binding = categories[pair.key] === "attachment verification failed" ? undefined : bindingFor(pair);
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
            `<figure><figcaption>${escape(a.name)}</figcaption><img loading="lazy" src="img?h=${encodeURIComponent(a.hash)}"></figure>`,
        )
        .join("");
      return `<section id="p${index}" class="${checked ? "done" : ""}">
<label><input type="checkbox" name="accept" data-key="${escape(pair.key)}" data-binding="${escape(JSON.stringify(binding ?? null))}" ${binding ? "" : "disabled"} ${checked ? "checked" : ""}> Accept as new baseline</label>
<h2 translate="no">${escape(pair.key)}</h2><p><span>${escape(categories[pair.key] ?? "")}</span> ${escape(pair.message ?? "")}</p><div class="shots">${shots}</div></section>`;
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
<header><b><span id="total">${failed.length}</span> review pairs</b> · accepted: <span id="count">${countAccepted(categories)}</span></header>
<fieldset style="border:0;padding:0;margin:0">${cards}</fieldset>
<script>
const numbers = new Intl.NumberFormat(navigator.languages)
for (const id of ['total', 'count']) {
	const counter = document.getElementById(id)
	counter.textContent = numbers.format(Number(counter.textContent))
}
document.addEventListener('change', async (event) => {
	const box = event.target
	if (!box.dataset.key) return

	const cards = box.closest('fieldset')
	cards.disabled = true
	try {
		const response = await fetch('accept', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ key: box.dataset.key, binding: JSON.parse(box.dataset.binding), accepted: box.checked })
		})
		if (!response.ok) { location.reload(); return }

		const { count, category } = await response.json()
		document.getElementById('count').textContent = numbers.format(count)
		const card = box.closest('section')
		card.classList.toggle('done', box.checked)
		card.querySelector('p span').textContent = category
		cards.disabled = false
	} catch {
		location.reload()
	}
})
</script>`;
}

const server = createServer((request, response) => {
  const host = "127.0.0.1:" + server.address().port;
  response.setHeader("cache-control", "no-store");
  if (
    request.headers.host !== host || !request.url.startsWith(session) ||
    (request.method === "POST" && request.headers.origin !== "http://" + host)
  ) {
    response.writeHead(403);
    return response.end();
  }
  const url = new URL(request.url, "http://" + host);
  if (request.method === "GET" && url.pathname === session) {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "frame-ancestors 'none'",
      "referrer-policy": "same-origin",
    });
    return response.end(renderPage());
  }
  if (request.method === "GET" && url.pathname === session + "img") {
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
  if (request.method === "POST" && url.pathname === session + "accept") {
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
      const pair = pairs.find((pair) => pair.key === key);
      const current = pair && attachmentsVerified(pair) && bindingFor(pair);
      if (
        typeof on !== "boolean" ||
        !Object.hasOwn(binding ?? {}, "companions") ||
        !sameBinding(current, binding)
      ) {
        response.writeHead(400);
        return response.end();
      }
      const accepted = saveDecision(key, current, on);
      if (!accepted) {
        response.writeHead(409);
        return response.end();
      }

      response.writeHead(200, { "content-type": "application/json" });
      const categories = currentCategories(pairs, accepted);
      response.end(
        JSON.stringify({
          count: countAccepted(categories),
          category: categories[key] ?? "",
        }),
      );
    });
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(port, "127.0.0.1", () =>
  console.log(`Review page: http://127.0.0.1:${server.address().port}${session}`),
);
