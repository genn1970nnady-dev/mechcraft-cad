/**
 * Проверка политики MechCraft CAD: бесплатно · офлайн · без телеметрии.
 *
 * Запуск: npm run policy
 *
 * Что проверяется:
 *  1. В исходниках приложения нет сетевых API (fetch, XHR, WebSocket, beacon).
 *  2. Нет внешних URL, CDN, аналитик, шрифтов из сети.
 *  3. Нет ключей/токенов/авторизации.
 *  4. Прямые runtime-зависимости — только с бесплатными лицензиями.
 *  5. Нет упоминаний платных тиров/подписок в коде (кроме явных запретов в доках).
 */

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const notes = [];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// --- 1–3. Сканирование исходников -----------------------------------------

const sourceRoots = [
  join(root, "apps/web/src"),
  join(root, "apps/web/index.html"),
  join(root, "packages/cad-kernel/src"),
  join(root, "packages/sketch-solver/src"),
  join(root, "packages/feature-graph/src"),
  join(root, "packages/project-format/src")
];

const forbidden = [
  { re: /\bfetch\s*\(/, msg: "сетевой вызов fetch()" },
  { re: /XMLHttpRequest/, msg: "XMLHttpRequest" },
  { re: /sendBeacon/, msg: "navigator.sendBeacon" },
  { re: /new\s+WebSocket/, msg: "WebSocket" },
  { re: /new\s+EventSource/, msg: "EventSource (SSE)" },
  { re: /https?:\/\/(?!www\.w3\.org\b)/, msg: "внешний URL (не входит в allowlist)" },
  { re: /\bcdn\.|jsdelivr|unpkg|googleapis|gstatic|cloudflare/i, msg: "CDN-ресурс" },
  { re: /google-analytics|gtag\(|yandex.*metrika|sentry|mixpanel|amplitude/i, msg: "аналитика/телеметрия" },
  { re: /\bapi[_-]?key\b|\bBearer\s+[A-Za-z0-9]|authorization:/i, msg: "ключ/токен/авторизация" }
];

// Разрешённые упоминания в доках (политика запрещает — это не нарушение)
const docAllow = /не используется|нет |отсутств|без |бесплатн|запрещ|не предусмотрен|не должен|не должна|не входят|исключ|OFFLINE ONLY/i;

const files = [];
for (const rootPath of sourceRoots) {
  if (rootPath.endsWith(".html") || rootPath.endsWith(".css")) {
    if (existsSync(rootPath)) files.push(rootPath);
  } else {
    files.push(...walk(rootPath));
  }
}

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const { re, msg } of forbidden) {
      if (re.test(line)) {
        failures.push(`${file.replace(root + "/", "")}:${i + 1} — ${msg}: ${line.trim().slice(0, 90)}`);
      }
    }
  });
}
notes.push(`исходников проверено: ${files.length}`);

// --- 4. Лицензии прямых зависимостей --------------------------------------

const FREE_LICENSES = [
  "MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause",
  "0BSD", "Unlicense", "CC0-1.0", "MPL-2.0", "Zlib", "BlueOak-1.0.0",
  // OCCT (opencascade.js): свободная, только локально, wasm поставляется с проектом.
  "LGPL-2.1"
];

const appPkg = JSON.parse(readFileSync(join(root, "apps/web/package.json"), "utf8"));
const kernelPkg = JSON.parse(readFileSync(join(root, "packages/cad-kernel/package.json"), "utf8"));
const depNames = [
  ...Object.keys(appPkg.dependencies || {}),
  ...Object.keys(kernelPkg.dependencies || {})
];

for (const name of depNames) {
  const pkgPath = join(root, "node_modules", name, "package.json");
  if (!existsSync(pkgPath)) {
    failures.push(`зависимость ${name} не установлена`);
    continue;
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const license = typeof pkg.license === "string" ? pkg.license : pkg.license?.type;
  if (!license) {
    failures.push(`у ${name}@${pkg.version} не указана лицензия — нужен аудит перед релизом`);
  } else if (!FREE_LICENSES.some(free => license.includes(free))) {
    failures.push(`${name}@${pkg.version} — лицензия «${license}» не входит в список бесплатных`);
  } else {
    notes.push(`${name}@${pkg.version} — ${license} ✓`);
  }
}

// --- 5. Платные тиры в коде UI --------------------------------------------

const uiFiles = walk(join(root, "apps/web/src"));
for (const file of uiFiles) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (/\b(premium|upgrade|pro-верс|платная|подписк[аи]|trial)\b/i.test(line) && !docAllow.test(line)) {
      failures.push(`${file.replace(root + "/", "")}:${i + 1} — упоминание платного: ${line.trim().slice(0, 90)}`);
    }
  });
}

// --- Итог ------------------------------------------------------------------

console.log("Политика: бесплатно · офлайн · без телеметрии");
for (const note of notes) console.log(`  · ${note}`);
if (failures.length > 0) {
  console.error("\nНАРУШЕНИЯ:");
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log("\n✓ Политика соблюдена: платных функций, облака и телеметрии нет.");
