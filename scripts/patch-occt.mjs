/**
 * Патч glue-файла opencascade.js для работы в Node ESM (geometry-check).
 *
 * Emscripten-сборка экспортирует ESM, но node-ветка использует `__dirname` и
 * `require`, которых нет в ESM. Заменяем их на import.meta.url и заранее
 * подготовленные глобали (см. geometry-check: __occtNodeFs/__occtNodePath).
 * Браузерная ветка не трогается: эти выражения там не выполняются.
 * Скрипт идемпотентен; запускается на postinstall.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const glue = path.join(root, "node_modules", "opencascade.js", "dist", "opencascade.wasm.js");

if (!fs.existsSync(glue)) {
  console.log("[patch-occt] glue не найден — пропуск (пакет не установлен)");
  process.exit(0);
}

let src = fs.readFileSync(glue, "utf8");
if (src.includes("__occtNodeFs")) {
  console.log("[patch-occt] уже пропатчен");
  process.exit(0);
}

const replacements = [
  ['scriptDirectory=__dirname+"/"', 'scriptDirectory=new URL(".",import.meta.url).pathname+"/"'],
  ['nodeFS=require("fs")', "nodeFS=globalThis.__occtNodeFs"],
  ['nodePath=require("path")', "nodePath=globalThis.__occtNodePath"],
];

for (const [oldText, newText] of replacements) {
  if (!src.includes(oldText)) {
    console.error(`[patch-occt] якорь не найден: ${oldText}`);
    process.exit(1);
  }
  src = src.split(oldText).join(newText);
}

fs.writeFileSync(glue, src);
console.log("[patch-occt] glue пропатчен для Node ESM (3 замены)");
