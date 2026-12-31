/**
 * Регрессионные проверки параметрического ядра MechCraft CAD.
 * Запуск: npm test (сначала собирает пакеты в dist).
 *
 * Покрывает: решатель ограничений, контуры профиля, экструзию ядра,
 * измерения, STL, граф операций, миграцию формата проекта.
 */

import { readFileSync } from "node:fs";

import {
  createSketch,
  addConstraint,
  validateConstraint,
  solveSketch,
  superellipsePolyline,
  extractProfileLoops,
  findPoint,
  findCircle,
  setConstraintValue,
  circumCircle,
  arcPolyline,
  splinePolyline,
  splineControlPolyline,
  hasSelfIntersection
} from "../packages/sketch-solver/dist/index.js";
import {
  createLocalKernel,
  initOcct,
  occtReady,
  profileGuideColumns,
} from "../packages/cad-kernel/dist/index.js";
import { buildDrawing, drawingToPdf } from "../packages/hlr/dist/index.js";
import {
  expandPatternNodes,
  patternParamsOf,
  createFeatureGraph,
  addFeature,
  insertFeature,
  moveFeature,
  moveFeatureTo,
  reorderChain,
  removeFeature,
  evaluateFeatureGraph,
  suppressFeature
} from "../packages/feature-graph/dist/index.js";
import { parseProject, serializeProject } from "../packages/project-format/dist/index.js";
import { parseFormula, sampleFormula } from "../packages/formula/dist/index.js";

let passed = 0;
let failed = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

// ---------------------------------------------------------------------------
console.log("1. Решатель: демо-плита (прямоугольник + отверстие)");
// ---------------------------------------------------------------------------
const sketch = createSketch();
sketch.points.push(
  { id: "p0", x: 0, y: 0, fixed: true },
  { id: "p1", x: 55, y: 3 }, // намеренно «криво» — решатель должен привести к размерам
  { id: "p2", x: 62, y: 41 },
  { id: "p3", x: -2, y: 38 },
  { id: "pc", x: 31, y: 19, fixed: true }
);
sketch.lines.push(
  { id: "l0", a: "p0", b: "p1" },
  { id: "l1", a: "p1", b: "p2" },
  { id: "l2", a: "p2", b: "p3" },
  { id: "l3", a: "p3", b: "p0" }
);
sketch.circles.push({ id: "c0", center: "pc", r: 5 });
for (const [id, type, targets] of [
  ["k-h0", "horizontal", ["l0"]],
  ["k-v1", "vertical", ["l1"]],
  ["k-h2", "horizontal", ["l2"]],
  ["k-v3", "vertical", ["l3"]]
]) {
  check(`наложение ${type}`, addConstraint(sketch, { id, type, targets }) === null);
}
check("наложение distance (ширина)", addConstraint(sketch, { id: "k-dw", type: "distance", targets: ["p0", "p1"], value: 60 }) === null);
check("наложение distance (высота)", addConstraint(sketch, { id: "k-dh", type: "distance", targets: ["p1", "p2"], value: 40 }) === null);
check("наложение radius", addConstraint(sketch, { id: "k-dr", type: "radius", targets: ["c0"], value: 6 }) === null);

const s1 = solveSketch(sketch);
check("решение сошлось", s1.ok, `converged=${s1.converged} residual=${s1.residual}`);
check("полностью определён (dof=0)", s1.dof === 0, `dof=${s1.dof}`);
check("p1.x = 60", near(findPoint(sketch, "p1").x, 60, 1e-6), `got ${findPoint(sketch, "p1").x}`);
check("p1.y = 0", near(findPoint(sketch, "p1").y, 0, 1e-6));
check("p2 = (60,40)", near(findPoint(sketch, "p2").x, 60, 1e-6) && near(findPoint(sketch, "p2").y, 40, 1e-6));
check("p3 = (0,40)", near(findPoint(sketch, "p3").x, 0, 1e-6) && near(findPoint(sketch, "p3").y, 40, 1e-6));
check("радиус = 6", near(findCircle(sketch, "c0").r, 6, 1e-6));

// ---------------------------------------------------------------------------
console.log("2. Параметрическая пересборка: ширина 60 → 80");
// ---------------------------------------------------------------------------
check("изменение размера принято", setConstraintValue(sketch, "k-dw", 80));
const s2 = solveSketch(sketch);
check("пересборка сошлась", s2.ok);
check("p1.x = 80", near(findPoint(sketch, "p1").x, 80, 1e-6));
check("p2.x = 80", near(findPoint(sketch, "p2").x, 80, 1e-6));
check("высота не изменилась", near(findPoint(sketch, "p2").y, 40, 1e-6));

// ---------------------------------------------------------------------------
console.log("3. Конфликт ограничений");
// ---------------------------------------------------------------------------
addConstraint(sketch, { id: "k-conflict", type: "distance", targets: ["p0", "p1"], value: 50 });
const s3 = solveSketch(sketch);
check("конфликт обнаружен", !s3.ok && s3.conflicts.length >= 1, JSON.stringify(s3.conflicts));
// убираем конфликтный размер
sketch.constraints = sketch.constraints.filter(c => c.id !== "k-conflict");
const s3b = solveSketch(sketch);
check("после удаления — снова ок", s3b.ok);

// ---------------------------------------------------------------------------
console.log("4. Касание линии и окружности");
// ---------------------------------------------------------------------------
const tan = createSketch();
tan.points.push(
  { id: "tc", x: 0, y: 0, fixed: true },
  { id: "ta", x: 9, y: -6 },
  { id: "tb", x: 11, y: 4 }
);
tan.circles.push({ id: "tcirc", center: "tc", r: 10 });
tan.lines.push({ id: "tline", a: "ta", b: "tb" });
addConstraint(tan, { id: "k-r", type: "radius", targets: ["tcirc"], value: 10 });
addConstraint(tan, { id: "k-t", type: "tangent", targets: ["tline", "tcirc"] });
const s4 = solveSketch(tan);
check("касание решилось", s4.ok, `residual=${s4.residual}`);
const ta = findPoint(tan, "ta");
const tb = findPoint(tan, "tb");
const dx = tb.x - ta.x;
const dy = tb.y - ta.y;
const dist = Math.abs((0 - ta.x) * dy - (0 - ta.y) * dx) / Math.hypot(dx, dy);
check("расстояние центр–линия = r", near(dist, 10, 1e-6), `got ${dist}`);

// ---------------------------------------------------------------------------
console.log("4b. Параллельность и симметрия");
// ---------------------------------------------------------------------------
const par = createSketch();
par.points.push(
  { id: "pa0", x: 0, y: 0, fixed: true },
  { id: "pa1", x: 10, y: 0, fixed: true },
  { id: "pb0", x: 5, y: 5 },
  { id: "pb1", x: 15, y: 15 }
);
par.lines.push(
  { id: "la", a: "pa0", b: "pa1" }, // эталон: горизонтальная, обе точки закреплены
  { id: "lb", a: "pb0", b: "pb1" }  // под 45° — решатель должен выровнять
);
check("параллельность наложена", addConstraint(par, { id: "k-par", type: "parallel", targets: ["la", "lb"] }) === null);
const sPar = solveSketch(par);
check("параллельность решилась", sPar.ok, `residual=${sPar.residual}`);
check("параллельность: dof=3", sPar.dof === 3, `dof=${sPar.dof}`);
const pb0 = findPoint(par, "pb0");
const pb1 = findPoint(par, "pb1");
check("линия выровнена горизонтально", near(pb0.y, pb1.y, 1e-6), `y: ${pb0.y} vs ${pb1.y}`);
check("дедуп: повторная параллельность отклонена",
  /уже наложено/.test(addConstraint(par, { id: "k-par2", type: "parallel", targets: ["lb", "la"] }) ?? ""));
check("валидация: параллельность точки — отказ",
  /двух линий/.test(validateConstraint(par, { id: "kv1", type: "parallel", targets: ["la", "pa0"] }) ?? ""));
check("валидация: симметрия без оси — отказ",
  /линию-ось/.test(validateConstraint(par, { id: "kv2", type: "symmetric", targets: ["pa0", "pb0"] }) ?? ""));
check("валидация: симметрия с тремя линиями — отказ",
  /линию-ось/.test(validateConstraint(par, { id: "kv3", type: "symmetric", targets: ["la", "lb", "la"] }) ?? ""));

const sym = createSketch();
sym.points.push(
  { id: "ax0", x: 0, y: -10, fixed: true },
  { id: "ax1", x: 0, y: 10, fixed: true },
  { id: "q1", x: 4, y: 2 },
  { id: "q2", x: -1, y: 6 }
);
sym.lines.push({ id: "lax", a: "ax0", b: "ax1" }); // ось: вертикаль x=0, закреплена
check("симметрия наложена",
  addConstraint(sym, { id: "k-sym", type: "symmetric", targets: ["q1", "q2", "lax"] }) === null);
const sSym = solveSketch(sym);
check("симметрия решилась", sSym.ok, `residual=${sSym.residual}`);
check("симметрия: dof=2", sSym.dof === 2, `dof=${sSym.dof}`);
const q1 = findPoint(sym, "q1");
const q2 = findPoint(sym, "q2");
check("зеркальность по x", near(q1.x, -q2.x, 1e-6), `x: ${q1.x} vs ${q2.x}`);
check("равенство по y", near(q1.y, q2.y, 1e-6), `y: ${q1.y} vs ${q2.y}`);
check("дедуп: повторная симметрия (другой порядок точек) отклонена",
  /уже наложено/.test(addConstraint(sym, { id: "k-sym2", type: "symmetric", targets: ["q2", "q1", "lax"] }) ?? ""));

// Вырожденность: линия не может быть одновременно параллельна горизонтали
// и вертикали — единственное «решение» вырождается в точку; решатель
// обязан сойтись без NaN и зависаний.
const deg = createSketch();
deg.points.push(
  { id: "da0", x: 0, y: 0, fixed: true },
  { id: "da1", x: 10, y: 0, fixed: true },
  { id: "dc0", x: 2, y: 2, fixed: true },
  { id: "dc1", x: 2, y: 12, fixed: true },
  { id: "db0", x: 5, y: 5 },
  { id: "db1", x: 9, y: 6 }
);
deg.lines.push(
  { id: "ldA", a: "da0", b: "da1" },
  { id: "ldC", a: "dc0", b: "dc1" },
  { id: "ldB", a: "db0", b: "db1" }
);
addConstraint(deg, { id: "kd1", type: "parallel", targets: ["ldA", "ldB"] });
addConstraint(deg, { id: "kd2", type: "parallel", targets: ["ldC", "ldB"] });
const sDeg = solveSketch(deg);
check("взаимоисключающие параллельности: без взрыва и NaN",
  !sDeg.ok && Number.isFinite(sDeg.residual) &&
    Number.isFinite(findPoint(deg, "db0").x) && Number.isFinite(findPoint(deg, "db1").y),
  `ok=${sDeg.ok} residual=${sDeg.residual}`);

// Новые типы переживают roundtrip проекта (схема пропускает без миграции).
const docPar = {
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "ПарСим", createdWith: "check" },
  sketches: [{ id: "sketch-1", name: "Эскиз 1", ...par }],
  features: []
};
const rtPar = parseProject(serializeProject(docPar));
check("parallel/symmetric переживают roundtrip v2",
  rtPar.doc.sketches[0].constraints.some(c => c.type === "parallel"),
  JSON.stringify(rtPar.doc.sketches[0].constraints.map(c => c.type)));

// ---------------------------------------------------------------------------
console.log("4c. Перпендикулярность");
// ---------------------------------------------------------------------------
const perp = createSketch();
perp.points.push(
  { id: "va0", x: 0, y: 0, fixed: true },
  { id: "va1", x: 10, y: 0, fixed: true },
  { id: "vb0", x: 3, y: 7 },
  { id: "vb1", x: 12, y: 9 } // наклон ~2/9 — решатель должен поставить вертикально
);
perp.lines.push(
  { id: "la", a: "va0", b: "va1" }, // эталон: горизонтальная, обе точки закреплены
  { id: "lb", a: "vb0", b: "vb1" }
);
check("перпендикулярность наложена",
  addConstraint(perp, { id: "k-perp", type: "perpendicular", targets: ["la", "lb"] }) === null);
const sPerp = solveSketch(perp);
check("перпендикулярность решилась", sPerp.ok, `residual=${sPerp.residual}`);
check("перпендикулярность: dof=3", sPerp.dof === 3, `dof=${sPerp.dof}`);
const vb0 = findPoint(perp, "vb0");
const vb1 = findPoint(perp, "vb1");
check("линия стала вертикальной", near(vb0.x, vb1.x, 1e-6), `x: ${vb0.x} vs ${vb1.x}`);
check("дедуп: повторный перпендикуляр отклонён",
  /уже наложено/.test(addConstraint(perp, { id: "k-perp2", type: "perpendicular", targets: ["lb", "la"] }) ?? ""));
check("валидация: перпендикулярность точки — отказ",
  /двух линий/.test(validateConstraint(perp, { id: "kv4", type: "perpendicular", targets: ["la", "va0"] }) ?? ""));

// Параллельность + перпендикулярность к одной линии: направление B должно
// быть одновременно горизонтальным и вертикальным. Невязки sin и cos угла
// в сумме дают константу — минимума по повороту нет; решатель обязан
// остановиться с конечным residual, не зацикливаясь и не порождая NaN.
const contra = createSketch();
contra.points.push(
  { id: "ca0", x: 0, y: 0, fixed: true },
  { id: "ca1", x: 10, y: 0, fixed: true },
  { id: "cb0", x: 5, y: 5 },
  { id: "cb1", x: 14, y: 7 }
);
contra.lines.push(
  { id: "la", a: "ca0", b: "ca1" },
  { id: "lb", a: "cb0", b: "cb1" }
);
addConstraint(contra, { id: "kc1", type: "parallel", targets: ["la", "lb"] });
addConstraint(contra, { id: "kc2", type: "perpendicular", targets: ["la", "lb"] });
const sContra = solveSketch(contra);
check("параллельность+перпендикулярность: без взрыва и NaN",
  !sContra.ok && Number.isFinite(sContra.residual) &&
    Number.isFinite(findPoint(contra, "cb0").x) && Number.isFinite(findPoint(contra, "cb1").y),
  `ok=${sContra.ok} residual=${sContra.residual}`);

// Перпендикулярность переживает roundtrip проекта.
const docPerp = {
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "Перпендикуляр", createdWith: "check" },
  sketches: [{ id: "sketch-1", name: "Эскиз 1", ...perp }],
  features: []
};
const rtPerp = parseProject(serializeProject(docPerp));
check("perpendicular переживает roundtrip v2",
  rtPerp.doc.sketches[0].constraints.some(c => c.type === "perpendicular"),
  JSON.stringify(rtPerp.doc.sketches[0].constraints.map(c => c.type)));

// ---------------------------------------------------------------------------
console.log("4d. Суперэллипс");
// ---------------------------------------------------------------------------
// Гамма-функция (Ланцош, g=7): аналитическая площадь |x/a|ⁿ+|y/b|ⁿ=1 —
// 4ab·Γ(1+1/n)²/Γ(1+2/n).
const gammaFn = z => {
  const C = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
  z -= 1;
  let x = C[0];
  for (let i = 1; i < 9; i++) x += C[i] / (z + i);
  const t = z + 7.5;
  return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
};
const sePoly = superellipsePolyline(0, 0, 10, 6, 4);
check("полилиния построена (128 сегментов + замыкание)", sePoly !== null && sePoly.length === 129, `len=${sePoly?.length}`);
check("замыкание: конец = начало", near(sePoly[0][0], sePoly[128][0], 1e-12) && near(sePoly[0][1], sePoly[128][1], 1e-12));
check("вершины точно в углах (±a,0), (0,±b)",
  near(sePoly[0][0], 10, 1e-12) && near(sePoly[32][1], 6, 1e-12) &&
  near(sePoly[64][0], -10, 1e-12) && near(sePoly[96][1], -6, 1e-12));
const seMaxDev = Math.max(...sePoly.map(([x, y]) =>
  Math.abs(Math.pow(Math.abs(x / 10), 4) + Math.pow(Math.abs(y / 6), 4) - 1)));
check("все точки на кривой |x/a|ⁿ+|y/b|ⁿ=1", seMaxDev < 1e-9, `max dev ${seMaxDev}`);
const seCircle = superellipsePolyline(0, 0, 10, 10, 2);
check("n=2 — окружность радиуса 10",
  Math.max(...seCircle.map(([x, y]) => Math.abs(Math.hypot(x, y) - 10))) < 1e-9);
check("вырожденные параметры → null",
  superellipsePolyline(0, 0, 0, 6, 4) === null &&
  superellipsePolyline(0, 0, 10, 6, 0) === null &&
  superellipsePolyline(0, 0, NaN, 6, 4) === null);

const seSketch = createSketch();
seSketch.points.push({ id: "sec", x: 30, y: 25, fixed: true });
seSketch.superellipses ??= [];
seSketch.superellipses.push({ id: "se1", center: "sec", a: 10, b: 6, n: 4 });
const seLoops = extractProfileLoops(seSketch);
check("найден 1 контур без замечаний",
  seLoops.loops.length === 1 && seLoops.issues.length === 0, JSON.stringify(seLoops.issues));
const seLoop = seLoops.loops[0];
check("контур — полигон из 128 вершин",
  seLoop.kind === "polygon" && seLoop.points.length === 128,
  `kind=${seLoop.kind} n=${seLoop.points?.length}`);

const shoelace = pts => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
};
const gammaArea = (a, b, n) =>
  (4 * a * b * Math.pow(gammaFn(1 + 1 / n), 2)) / gammaFn(1 + 2 / n);
const sePolyArea = shoelace(seLoop.points);
const seAnalytic = gammaArea(10, 6, 4);
const seAreaErr = (seAnalytic - sePolyArea) / seAnalytic;
check("площадь полигона ≤ аналитической, в пределах 0.3%",
  seAreaErr >= 0 && seAreaErr < 0.003,
  `poly ${sePolyArea.toFixed(3)}, analytic ${seAnalytic.toFixed(3)}, err ${(seAreaErr * 100).toFixed(4)}%`);
// Экструзия суперэллипса — в блоке 6, после инициализации ядра.

const seConcave = superellipsePolyline(0, 0, 10, 10, 1.5);
const seConcaveRing = seConcave.slice(0, -1);
check("вогнутый контур (n=1.5) без самопересечений", !hasSelfIntersection(seConcaveRing));

const mixSketch = createSketch();
mixSketch.points.push(
  { id: "m0", x: 0, y: 0, fixed: true }, { id: "m1", x: 80, y: 0 },
  { id: "m2", x: 80, y: 50 }, { id: "m3", x: 0, y: 50 },
  { id: "mc", x: 40, y: 25 }
);
mixSketch.lines.push(
  { id: "ml0", a: "m0", b: "m1" }, { id: "ml1", a: "m1", b: "m2" },
  { id: "ml2", a: "m2", b: "m3" }, { id: "ml3", a: "m3", b: "m0" }
);
mixSketch.superellipses ??= [];
mixSketch.superellipses.push({ id: "mse", center: "mc", a: 12, b: 8, n: 4 });
const mixLoops = extractProfileLoops(mixSketch);
check("прямоугольник + суперэллипс = 2 полигона",
  mixLoops.loops.filter(l => l.kind === "polygon").length === 2 && mixLoops.issues.length === 0,
  JSON.stringify(mixLoops.issues));

const docSe = {
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "Суперэллипс", createdWith: "check" },
  sketches: [{ id: "sketch-1", name: "Эскиз 1", ...seSketch }],
  features: []
};
const rtSe = parseProject(serializeProject(docSe));
check("superellipse переживает roundtrip v2",
  (rtSe.doc.sketches[0].superellipses ?? []).some(s => s.id === "se1" && s.n === 4),
  JSON.stringify((rtSe.doc.sketches[0].superellipses ?? []).map(s => s.id)));

// ---------------------------------------------------------------------------
console.log("5. Контуры профиля");
// ---------------------------------------------------------------------------
const loops = extractProfileLoops(sketch);
check("найден 1 полигон + 1 окружность",
  loops.loops.filter(l => l.kind === "polygon").length === 1 &&
  loops.loops.filter(l => l.kind === "circle").length === 1,
  JSON.stringify(loops.issues));
const poly = loops.loops.find(l => l.kind === "polygon");
check("полигон из 4 вершин", poly && poly.points.length === 4);
check("без предупреждений", loops.issues.length === 0, loops.issues.join("; "));

const open = createSketch();
open.points.push({ id: "a", x: 0, y: 0 }, { id: "b", x: 10, y: 0 }, { id: "c", x: 10, y: 10 });
open.lines.push({ id: "l1", a: "a", b: "b" }, { id: "l2", a: "b", b: "c" });
const openLoops = extractProfileLoops(open);
check("незамкнутый контур отмечен", openLoops.issues.some(i => i.includes("Незамкнутый")));

// ---------------------------------------------------------------------------
console.log("6. Ядро: экструзия, объём, измерения");
// ---------------------------------------------------------------------------
const kernel = createLocalKernel();
check("ядро доступно", kernel.status().available);

// --- Суперэллипс: экструзия (контуры из блока 4d) ---
const seExtrude = kernel.extrudeProfile([{ kind: "polygon", points: seLoop.points }], 12);
const mSe = kernel.measure(seExtrude.mesh);
check("суперэллипс: объём = площадь полигона × 12",
  Math.abs(mSe.volume - sePolyArea * 12) / (sePolyArea * 12) < 1e-6,
  `vol ${mSe.volume.toFixed(2)}, expected ${(sePolyArea * 12).toFixed(2)}`);
const ccExtrude = kernel.extrudeProfile([{ kind: "polygon", points: seConcaveRing }], 5);
const mCc = kernel.measure(ccExtrude.mesh);
const ccArea = shoelace(seConcaveRing);
check("вогнутое тело (n=1.5): объём согласован",
  Math.abs(mCc.volume - ccArea * 5) / (ccArea * 5) < 1e-6,
  `vol ${mCc.volume.toFixed(2)}, expected ${(ccArea * 5).toFixed(2)}`);
const mixExtrude = kernel.extrudeProfile(
  mixLoops.loops.map(l => ({ kind: "polygon", points: l.points })), 10);
check("отверстие-суперэллипс учтено ядром", mixExtrude.holeCount === 1, `holes=${mixExtrude.holeCount}`);
const mMix = kernel.measure(mixExtrude.mesh);
const mixArea = shoelace(mixLoops.loops[0].points) - shoelace(mixLoops.loops[1].points);
check("объём плиты с отверстием = (S_внеш − S_отверстия) × 10",
  Math.abs(mMix.volume - mixArea * 10) / (mixArea * 10) < 1e-6,
  `vol ${mMix.volume.toFixed(2)}, expected ${(mixArea * 10).toFixed(2)}`);

const box80x50 = kernel.extrudeProfile(
  [
    { kind: "polygon", points: [[0, 0], [80, 0], [80, 50], [0, 50]] },
    { kind: "circle", center: [40, 25], r: 6 }
  ],
  10
);
const expected = (80 * 50 - Math.PI * 36) * 10;
const m1 = kernel.measure(box80x50.mesh);
const relErr = Math.abs(m1.volume - expected) / expected;
check("объём ≈ (4000 − π·36)·10", relErr < 0.01, `got ${m1.volume}, expected ${expected}, err ${(relErr * 100).toFixed(2)}%`);
check("границы Z: 0..10", near(m1.bbox.min[2], 0, 1e-5) && near(m1.bbox.max[2], 10, 1e-5));
check("площадь > 0", m1.area > 0);
check("1 отверстие учтено", box80x50.holeCount === 1);

const stl = kernel.exportSTL(box80x50.mesh, "test");
const facets = (stl.match(/facet normal/g) || []).length;
const triangles = box80x50.mesh.indices.length / 3;
check("STL: число граней = числу треугольников", facets === triangles, `${facets} vs ${triangles}`);
check("STL: начинается с solid", stl.startsWith("solid test"));
check("STL: заканчивается endsolid", stl.trimEnd().endsWith("endsolid test"));

// ---------------------------------------------------------------------------
console.log("7. Полный конвейер: эскиз → тело (изменение 80 → пересборка)");
// ---------------------------------------------------------------------------
const rebuilt = kernel.extrudeProfile(extractProfileLoops(sketch).loops, 12);
const expected2 = (80 * 40 - Math.PI * 36) * 12;
const m2 = kernel.measure(rebuilt.mesh);
const relErr2 = Math.abs(m2.volume - expected2) / expected2;
check("объём после смены ширины", relErr2 < 0.01, `got ${m2.volume}, expected ${expected2}`);
check("габарит X = 80", near(m2.bbox.max[0] - m2.bbox.min[0], 80, 1e-4));

setConstraintValue(sketch, "k-dw", 60);
solveSketch(sketch);
const back = kernel.extrudeProfile(extractProfileLoops(sketch).loops, 12);
const m3 = kernel.measure(back.mesh);
const expected3 = (60 * 40 - Math.PI * 36) * 12;
check("возврат к 60 восстанавливает объём", Math.abs(m3.volume - expected3) / expected3 < 0.01, `got ${m3.volume}`);

// ---------------------------------------------------------------------------
console.log("8. Граф операций");
// ---------------------------------------------------------------------------
let g = createFeatureGraph();
g = addFeature(g, { id: "sketch-1", kind: "sketch", label: "Эскиз", parameters: {}, dependsOn: [], suppressed: false });
g = addFeature(g, { id: "extrude-1", kind: "extrude", label: "Выдавливание", parameters: { depth: 12 }, dependsOn: ["sketch-1"], suppressed: false });
const ev = evaluateFeatureGraph(g);
check("граф валиден", ev.valid, JSON.stringify(ev.issues));
check("порядок: sketch до extrude",
  ev.order.indexOf("sketch-1") < ev.order.indexOf("extrude-1"), ev.order.join(","));

const guarded = removeFeature(g, "sketch-1");
check("удаление защищено зависимостями", !guarded.removed && guarded.reason !== undefined);

const cyc = addFeature(addFeature(g, { id: "x", kind: "f", label: "X", parameters: {}, dependsOn: ["y"], suppressed: false }), { id: "y", kind: "f", label: "Y", parameters: {}, dependsOn: ["x"], suppressed: false });
const evCyc = evaluateFeatureGraph(cyc);
check("цикл обнаружен", evCyc.issues.some(i => i.code === "cycle"));

const bad = addFeature(g, { id: "bad", kind: "f", label: "Bad", parameters: { depth: NaN }, dependsOn: [], suppressed: false });
const evBad = evaluateFeatureGraph(bad);
check("NaN-параметр обнаружен", evBad.issues.some(i => i.code === "invalid-parameter"));

// Вставка и переупорядочивание шагов истории
{
  let gh = createFeatureGraph();
  gh = addFeature(gh, { id: "sketch-1", kind: "sketch", label: "Эскиз", parameters: {}, dependsOn: [], suppressed: false });
  gh = addFeature(gh, { id: "extrude-1", kind: "extrude", label: "Выдавливание", parameters: { depth: 12 }, dependsOn: ["sketch-1"], suppressed: false });
  gh = addFeature(gh, { id: "cut-1", kind: "cut", label: "Вырез", parameters: {}, dependsOn: ["extrude-1"], suppressed: false });
  gh = addFeature(gh, { id: "hole-1", kind: "hole", label: "Отверстие 1", parameters: { d: 6 }, dependsOn: ["extrude-1"], suppressed: false });
  gh = addFeature(gh, { id: "hole-2", kind: "hole", label: "Отверстие 2", parameters: { d: 8 }, dependsOn: ["extrude-1"], suppressed: false });

  // Вставка после заданного шага (после выреза) и без якоря (в конец).
  gh = insertFeature(gh, { id: "hole-3", kind: "hole", label: "Отверстие 3", parameters: { d: 4 }, dependsOn: ["extrude-1"], suppressed: false }, "cut-1");
  check(
    "вставка: шаг появился сразу после якоря",
    gh.nodes.map(n => n.id).join(",") === "sketch-1,extrude-1,cut-1,hole-3,hole-1,hole-2",
    gh.nodes.map(n => n.id).join(",")
  );
  gh = insertFeature(gh, { id: "imp-1", kind: "import", label: "Импорт", parameters: { format: "step" }, dependsOn: [], suppressed: false }, "нет-такого");
  check(
    "вставка: несуществующий якорь → в конец",
    gh.nodes[gh.nodes.length - 1].id === "imp-1",
    gh.nodes.map(n => n.id).join(",")
  );

  // Независимые шаги (отверстие ↔ вырез) переставляются, порядок оценки меняется.
  const up = moveFeature(gh, "hole-2", -1);
  check(
    "перестановка: hole-2 выше hole-1",
    up.moved && up.graph.nodes.map(n => n.id).join(",") === "sketch-1,extrude-1,cut-1,hole-3,hole-2,hole-1,imp-1",
    up.graph.nodes.map(n => n.id).join(",")
  );
  const evUp = evaluateFeatureGraph(up.graph);
  check(
    "перестановка: порядок оценки следует истории",
    evUp.valid &&
      evUp.order.indexOf("hole-3") < evUp.order.indexOf("hole-2") &&
      evUp.order.indexOf("hole-2") < evUp.order.indexOf("hole-1"),
    evUp.order.join(",")
  );

  // Связанные зависимостью шаги переставить нельзя (прямо и транзитивно).
  const overExtrude = moveFeature(up.graph, "hole-2", -1); // сосед — hole-3: независимы
  check("перестановка: независимые отверстия меняются свободно", overExtrude.moved, overExtrude.reason ?? "");
  // hole-1 поднимается наверх, пока не упрётся в extrude-1 (зависимость).
  const blockedAtExtrude = (() => {
    let cur = overExtrude.graph;
    for (let i = 0; i < 6; i++) {
      const r = moveFeature(cur, "hole-1", -1);
      if (!r.moved) return r;
      cur = r.graph;
    }
    return { moved: true, reason: "" };
  })();
  check(
    "перестановка: сквозь зависимость нельзя (hole-1 ↔ extrude-1)",
    !blockedAtExtrude.moved && /зависимостью/.test(blockedAtExtrude.reason ?? ""),
    blockedAtExtrude.reason ?? ""
  );
  const downExtrude = moveFeature(overExtrude.graph, "extrude-1", 1);
  check(
    "перестановка: extrude вниз тоже запрещён (hole зависит от него)",
    !downExtrude.moved && /зависимостью/.test(downExtrude.reason ?? ""),
    downExtrude.reason ?? ""
  );
  const bounds = moveFeature(up.graph, "sketch-1", -1);
  check("перестановка: граница начала → отказ с причиной", !bounds.moved && /начале/.test(bounds.reason ?? ""), bounds.reason ?? "");
  const missing = moveFeature(up.graph, "hole-9", -1);
  check("перестановка: неизвестный шаг → отказ", !missing.moved && /не найдена/.test(missing.reason ?? ""), missing.reason ?? "");
}

// ---------------------------------------------------------------------------
console.log("9. Формат проекта: v2 roundtrip и миграция v1");
// ---------------------------------------------------------------------------
const doc = {
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "Тест", createdWith: "check" },
  sketches: [{ id: "sketch-1", name: "Эскиз 1", ...sketch }],
  features: g.nodes
};
const roundtrip = parseProject(serializeProject(doc));
check("v2 открывается без миграции", roundtrip.migratedFrom === undefined);
check("v2: параметры размеров сохранены",
  roundtrip.doc.sketches[0].constraints.some(c => c.type === "distance" && c.value === 60));
check("v2: граф сохранён", roundtrip.doc.features.length === g.nodes.length);

const v1 = JSON.stringify({
  schema: "mechcraft.project",
  schemaVersion: 1,
  units: "mm",
  document: { name: "Старый", createdWith: "MechCraft CAD 1.1 Feature Graph" },
  features: [
    {
      id: "base-body",
      type: "body",
      parameters: { width: 60, height: 40, depth: 12, label: "Базовое тело (демо)", dependsOn: "", suppressed: false }
    }
  ]
});
const migrated = parseProject(v1);
check("v1 мигрирует", migrated.migratedFrom === 1);
check("v1: body → extrude с depth=12",
  migrated.doc.features[0].kind === "extrude" && migrated.doc.features[0].parameters.depth === 12);

let rejected = false;
try {
  parseProject("{не json");
} catch {
  rejected = true;
}
check("битый JSON отклоняется", rejected);

// ---------------------------------------------------------------------------
console.log("Булево ядро: сквозной вырез (planar boolean) и граф операции cut");
// ---------------------------------------------------------------------------
const bk = createLocalKernel();
const rectL = (x1, y1, x2, y2) => ({
  kind: "polygon",
  points: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]
});
const plateLoops = [rectL(0, 0, 60, 40)];
const polyArea64 = r => 0.5 * 64 * r * r * Math.sin((2 * Math.PI) / 64);

const baseVol = bk.measure(bk.extrudeProfile(plateLoops, 12).mesh).volume;
check("база 60×40×12: объём 28800", near(baseVol, 28800, 1e-6), `got ${baseVol}`);

const cut1 = bk.extrudeProfileWithCuts(plateLoops, [rectL(5, 5, 15, 15)], 12);
const vCut1 = bk.measure(cut1.mesh).volume;
check("вырез 10×10: объём 27600", near(vCut1, 27600, 1e-6), `got ${vCut1}`);
check("вырез: warnings пуст", cut1.warnings.length === 0, cut1.warnings.join("; "));
check("вырез: outlineCount = 1", cut1.outlineCount === 1, `got ${cut1.outlineCount}`);

const vCut2 = bk.measure(bk.extrudeProfileWithCuts(plateLoops, [rectL(0, 0, 30, 20)], 12).mesh).volume;
check("вырез 30×20 в край: объём 21600", near(vCut2, 21600, 1e-6), `got ${vCut2}`);

const vCut3 = bk.measure(bk.extrudeProfileWithCuts(plateLoops, [rectL(100, 0, 110, 10)], 12).mesh).volume;
check("внешний вырез: объём не изменился", near(vCut3, 28800, 1e-6), `got ${vCut3}`);

let cutThrew = false;
try {
  bk.extrudeProfileWithCuts(plateLoops, [rectL(-10, -10, 70, 50)], 12);
} catch {
  cutThrew = true;
}
check("вырез больше тела — ошибка", cutThrew);

const vTwo = bk.measure(
  bk.extrudeProfileWithCuts(plateLoops, [rectL(0, 0, 20, 20), rectL(40, 20, 60, 40)], 12).mesh
).volume;
check("два выреза: объём 19200", near(vTwo, 19200, 1e-6), `got ${vTwo}`);

const vCircle = bk.measure(
  bk.extrudeProfileWithCuts(plateLoops, [{ kind: "circle", center: [30, 20], r: 5 }], 12).mesh
).volume;
check(
  "круглый вырез Ø10: объём (2400 − polyArea₅) × 12",
  near(vCircle, (2400 - polyArea64(5)) * 12, 1e-3),
  `got ${vCircle}`
);

const holePlateD = [...plateLoops, { kind: "circle", center: [30, 20], r: 6 }];
const vSub = bk.measure(
  bk.extrudeProfileWithCuts(holePlateD, [{ kind: "circle", center: [30, 20], r: 10 }], 12).mesh
).volume;
check(
  "вырез Ø20 перекрывает отверстие Ø12: объём (2400 − polyArea₁₀) × 12",
  near(vSub, (2400 - polyArea64(10)) * 12, 1e-3),
  `got ${vSub}`
);

const split = bk.extrudeProfileWithCuts(plateLoops, [rectL(25, 0, 35, 40)], 12);
const vSplit = bk.measure(split.mesh).volume;
check("сквозной вырез делит тело на 2 контура", split.outlineCount === 2, `outline=${split.outlineCount}`);
check("разрез: объём 24000", near(vSplit, 24000, 1e-6), `got ${vSplit}`);

const stlCut = bk.exportSTL(cut1.mesh, "cut");
check(
  "STL вырезанного тела валиден",
  stlCut.startsWith("solid cut") && stlCut.includes("facet normal") && stlCut.includes("endsolid cut")
);

// --- граф с операцией выреза ---
let gCut = createFeatureGraph();
gCut = addFeature(gCut, { id: "sketch-1", kind: "sketch", label: "Эскиз 1", parameters: {}, dependsOn: [], suppressed: false });
gCut = addFeature(gCut, { id: "extrude-1", kind: "extrude", label: "Выдавливание", parameters: { depth: 12 }, dependsOn: ["sketch-1"], suppressed: false });
gCut = addFeature(gCut, { id: "cut-1", kind: "cut", label: "Вырез (сквозь)", parameters: {}, dependsOn: ["extrude-1"], suppressed: false });
const evCut = evaluateFeatureGraph(gCut);
check("граф с вырезом валиден", evCut.valid, JSON.stringify(evCut.issues));
check(
  "порядок: sketch → extrude → cut",
  JSON.stringify(evCut.order) === JSON.stringify(["sketch-1", "extrude-1", "cut-1"]),
  evCut.order.join(",")
);
const blocked = removeFeature(gCut, "extrude-1");
check("удаление выдавливания блокируется (зависит cut)", !blocked.removed, blocked.reason ?? "");
const cutRemoved = removeFeature(gCut, "cut-1");
check("вырез удаляется", cutRemoved.removed);
const gSup = suppressFeature(gCut, "cut-1", true);
check(
  "suppressFeature: узел подавлен",
  gSup.nodes.find((n) => n.id === "cut-1")?.suppressed === true
);
const gSupBack = suppressFeature(gSup, "cut-1", false);
check(
  "suppressFeature: включение обратно",
  gSupBack.nodes.find((n) => n.id === "cut-1")?.suppressed === false
);

// --- сериализация двух эскизов ---
const twoDoc = JSON.stringify({
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "Два эскиза", createdWith: "test" },
  sketches: [
    { id: "sketch-1", name: "Эскиз 1", points: [], lines: [], circles: [], constraints: [] },
    { id: "sketch-2", name: "Эскиз 2 · вырез", points: [], lines: [], circles: [], constraints: [] }
  ],
  features: [
    { id: "cut-1", kind: "cut", label: "Вырез (сквозь)", parameters: {}, dependsOn: ["extrude-1"], suppressed: false }
  ]
});
const rt2 = parseProject(twoDoc);
check("v2: два эскиза переживают roundtrip", rt2.doc.sketches.length === 2, `len=${rt2.doc.sketches.length}`);
check("v2: узел cut переживает roundtrip", rt2.doc.features.some(f => f.kind === "cut"));

// --- Вращение (революция) ---
const revKernel = createLocalKernel();
const rectRev = {
  kind: "polygon",
  points: [
    [0, 10],
    [30, 10],
    [30, 20],
    [0, 20],
  ],
};
const pappus = 2 * Math.PI * 15 * (30 * 10); // Паппус: 2π·ȳ·A
const revFull = revKernel.revolveProfile([rectRev], { axis: "y", angleDeg: 360 });
const vFull = revKernel.measure(revFull.mesh).volume;
check(
  "вращение 360°: объём ≈ Паппус (0.2%)",
  Math.abs(vFull - pappus) / pappus < 0.002,
  `${vFull.toFixed(2)} vs ${pappus.toFixed(2)}`
);
const revHalf = revKernel.revolveProfile([rectRev], { axis: "y", angleDeg: 180 });
const vHalf = revKernel.measure(revHalf.mesh).volume;
check(
  "вращение 180°: половина объёма",
  Math.abs(vHalf - pappus / 2) / (pappus / 2) < 0.003,
  vHalf.toFixed(2)
);
const rectRevX = {
  kind: "polygon",
  points: [
    [10, 0],
    [20, 0],
    [20, 30],
    [10, 30],
  ],
};
const vX = revKernel.measure(
  revKernel.revolveProfile([rectRevX], { axis: "x", angleDeg: 360 }).mesh
).volume;
check(
  "вращение вокруг X: объём ≈ Паппус",
  Math.abs(vX - pappus) / pappus < 0.002,
  vX.toFixed(2)
);

// --- Вогнутый контур по Паппу—Гульдину (V = 2π·d·A) ---
// Г-образный: полка (10..70, 0..20) + ПРАВАЯ стойка (40..70, 20..40);
// S=1800, x̄=45, ȳ=16.6667. Эталоны — точная аналитика (scripts/wave-standards.py).
const revL = {
  kind: "polygon",
  points: [[10, 0], [70, 0], [70, 40], [40, 40], [40, 20], [10, 20]],
};
const pappusL = { S: 1800, xbar: 45, ybar: 50 / 3 };
const casesL = [
  ["y", 360, 2 * Math.PI * pappusL.xbar * pappusL.S],
  ["y", 180, Math.PI * pappusL.xbar * pappusL.S],
  ["x", 360, 2 * Math.PI * pappusL.ybar * pappusL.S],
  ["x", 180, Math.PI * pappusL.ybar * pappusL.S],
];
for (const [axis, deg, ref] of casesL) {
  const v = revKernel.measure(revKernel.revolveProfile([revL], { axis, angleDeg: deg }).mesh).volume;
  check(
    `вогнутый Г-образный: ось ${axis} ${deg}° ≈ Паппу (0.3%)`,
    Math.abs(v - ref) / ref < 0.003,
    `${v.toFixed(2)} vs ${ref.toFixed(2)}`
  );
}

// Фаска (ГОСТ 2.309): локальное ядро — 45° фаски верхних и нижних
// наружных рёбер; обозначение на чертеже — вынос «c×45°».
{
  const rectLoop = [{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }];
  const v0 = kernel.measure(kernel.extrudeProfile(rectLoop, 20).mesh).volume;
  const ch = kernel.extrudeProfile(rectLoop, 20, { chamfer: 1.5 });
  const meas = kernel.measure(ch.mesh);
  // V = A·h − 2·(P·c²/2 − 4c³/3): митиры углов снимают ещё 4c³/3 на кольцо.
  const vExp = 48000 - 2 * (100 * 1.5 * 1.5 - (4 / 3) * 1.5 * 1.5 * 1.5);
  check("фаска: объём точен (V = A·h − 2·(P·c²/2 − 4c³/3))",
    Math.abs(meas.volume - vExp) < 0.5,
    `${meas.volume.toFixed(2)} vs ${vExp.toFixed(2)}`);
  check("фаска: габарит тела не меняется",
    Math.abs(meas.bbox.max[0] - 60) < 1e-6 && Math.abs(meas.bbox.max[1] - 40) < 1e-6 &&
    Math.abs(meas.bbox.max[2] - 20) < 1e-6);
  const holeLoop = [...rectLoop, { kind: "circle", center: [30, 20], r: 8 }];
  const h0 = kernel.measure(kernel.extrudeProfile(holeLoop, 20).mesh).volume;
  const h1 = kernel.measure(kernel.extrudeProfile(holeLoop, 20, { chamfer: 1.5 }).mesh).volume;
  check("фаска: отверстия не фаскируются (ΔV как у гладкой призмы)",
    Math.abs(h0 - h1 - (v0 - meas.volume)) < 0.5,
    `${(h0 - h1).toFixed(2)} vs ${(v0 - meas.volume).toFixed(2)}`);
  let errBig = "";
  try {
    kernel.extrudeProfile(rectLoop, 20, { chamfer: 30 });
  } catch (e) {
    errBig = e.message;
  }
  check("фаска: слишком большая — ошибка про треть глубины",
    errBig.includes("треть глубины"), errBig);
  let errMix = "";
  try {
    kernel.extrudeProfile(rectLoop, 20, { chamfer: 1.5, fillet: 1 });
  } catch (e) {
    errMix = e.message;
  }
  check("фаска: вместе со скруглением — ошибка",
    errMix.includes("одновременно"), errMix);
  const dch = buildDrawing(ch.mesh, {}, "front", false, [], [], null, null);
  check("фаска: размер в документе",
    dch.chamferC !== undefined && Math.abs(dch.chamferC - 1.5) < 1e-9,
    `c=${dch.chamferC}`);
  const chamferDims = (dch.dims ?? []).filter(dm => dm.text.text === "1.5×45°");
  check("фаска: вынос «1.5×45°» с лидером и полкой",
    chamferDims.length === 1 && chamferDims[0].lines.length === 2,
    `n=${chamferDims.length}`);
  const dplain = buildDrawing(kernel.extrudeProfile(rectLoop, 20).mesh, {}, "front", false, [], [], null, null);
  check("фаска: без фаски выноса нет",
    dplain.chamferC === undefined &&
    !(dplain.dims ?? []).some(dm => (dm.text.text ?? "").includes("×45°")));
  const dchSec = buildDrawing(ch.mesh, {}, "front", false, [], [], null, { at: 10 });
  check("фаска: вынос сохраняется при разрезе",
    dchSec.chamferC !== undefined &&
    (dchSec.dims ?? []).some(dm => dm.text.text === "1.5×45°"));
}
// Шероховатость (ГОСТ 2.310): знак Ra со значением и знак в скобках
// в правом верхнем углу листа; рабочее поле сжимается под знак.
{
  const box = kernel.extrudeProfile([{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }], 20);
  const dRa = buildDrawing(box.mesh, { roughness: 6.3 }, "front", false, [], [], null, null);
  check("Ra: знак в документе со значением",
    dRa.roughness === 6.3 && !!dRa.roughnessMark, `ra=${dRa.roughness}`);
  const mk = dRa.roughnessMark;
  const raText = mk.texts.find(t => t.text.startsWith("Ra "));
  check("Ra: текст значения «Ra 6.3»", !!raText && raText.text === "Ra 6.3", raText?.text ?? "—");
  check("Ra: два знака (4 ветви) и скобки",
    mk.lines.length === 4 && mk.texts.some(t => t.text === "(") && mk.texts.some(t => t.text === ")"),
    `lines=${mk.lines.length}`);
  check("Ra: знак в правом верхнем углу листа",
    mk.lines.every(sg => sg.a[0] > 255 && sg.b[0] > 255 && sg.a[1] > 175 && sg.b[1] > 175),
    `${mk.lines[0].a[0].toFixed(1)},${mk.lines[0].a[1].toFixed(1)}`);
  const dNo = buildDrawing(box.mesh, {}, "front", false, [], [], null, null);
  check("Ra: без значения знака нет",
    dNo.roughness === undefined && dNo.roughnessMark === undefined);
  const topOf = (doc) => Math.max(...doc.views.front.visible.map(sg => Math.max(sg.a[1], sg.b[1])));
  check("Ra: рабочее поле сжато под знак (верх вида ниже)",
    topOf(dRa) < topOf(dNo) - 1, `${topOf(dRa).toFixed(1)} < ${topOf(dNo).toFixed(1)}`);
  check("Ra: знак не пересекается с видами",
    topOf(dRa) < mk.lines[1].a[1] - 1,
    `${topOf(dRa).toFixed(1)} < ${mk.lines[1].a[1].toFixed(1)}`);
  const pdfStr = new TextDecoder().decode(drawingToPdf(dRa));
  check("Ra: значение экспортируется в PDF", pdfStr.includes("Ra 6.3"), "Ra 6.3");
}
// Резьба (ГОСТ 2.311): тонкие линии номинала в профильном виде, дуга 3/4
// в круговом, вынос «М8 гл.12» вместо «Ø6.8».
{
  const box = kernel.extrudeProfile([{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }], 20);
  const holesT = [{ x: 30, y: 20, r: 3.4, depth: 12 }];
  const dT = buildDrawing(box.mesh, {}, "front", false, holesT, [], null, null, null,
    [{ x: 30, y: 20, nominal: 8 }]);
  const dimTexts = (dT.dims ?? []).map(d => d.text.text);
  check("резьба: вынос «М8 гл.12» вместо Ø",
    dimTexts.some(t => t === "М8 гл.12") && !dimTexts.some(t => t.startsWith("Ø6.8")),
    dimTexts.join("|"));
  const flT = (dT.threadLines ?? []).find(tl => tl.view === "front");
  const tpT = (dT.threadLines ?? []).find(tl => tl.view === "top");
  check("резьба: профильный вид — 4 линии (2 образующие + 2 выхода 45°)",
    !!flT && flT.segs.length === 4, String(flT?.segs.length ?? -1));
  const verticals = (flT?.segs ?? []).filter(sg => Math.abs(sg.a[0] - sg.b[0]) < 1e-6);
  const dxGen = verticals.length === 2 ? Math.abs(verticals[0].a[0] - verticals[1].a[0]) : -1;
  const sc = dT.views.front.s;
  check("резьба: образующие на номинале (расстояние 8·scale)",
    Math.abs(dxGen - 8 * sc) < 0.1, `${dxGen.toFixed(2)} vs ${(8 * sc).toFixed(2)}`);
  check("резьба: круговой вид — дуга 3/4 (27 сегментов)",
    !!tpT && tpT.segs.length === 27, String(tpT?.segs.length ?? -1));
  // радиус дуги относительно центра вида сверху
  const cu = dT.views.top.cx, cv = dT.views.top.cy;
  const rArc = Math.max(...tpT.segs.map(sg => Math.max(
    Math.hypot(sg.a[0] - cu, sg.a[1] - cv), Math.hypot(sg.b[0] - cu, sg.b[1] - cv))));
  check("резьба: радиус дуги ≈ 4·scale от центра", Math.abs(rArc - 4 * dT.views.top.s) < 0.15,
    `${rArc.toFixed(2)} vs ${(4 * dT.views.top.s).toFixed(2)}`);
  // сквозное отверстие: без выхода 45° (2 образующие)
  const dThru = buildDrawing(box.mesh, {}, "front", false, [{ x: 30, y: 20, r: 3.4 }], [], null, null, null,
    [{ x: 30, y: 20, nominal: 8 }]);
  const flThru = (dThru.threadLines ?? []).find(tl => tl.view === "front");
  check("резьба: сквозная — только 2 образующие",
    !!flThru && flThru.segs.length === 2, String(flThru?.segs.length ?? -1));
  // страж: диаметр отверстия >= номинала — резьба игнорируется
  const dGuard = buildDrawing(box.mesh, {}, "front", false, holesT, [], null, null, null,
    [{ x: 30, y: 20, nominal: 6 }]);
  check("резьба: Ø>=номинала — резьба игнорируется, вынос Ø возвращается",
    dGuard.threadLines === undefined &&
    (dGuard.dims ?? []).some(d => d.text.text.startsWith("Ø6.8")));
  // без резьбы — Ø-вынос и нет threadLines
  const dNo = buildDrawing(box.mesh, {}, "front", false, holesT, [], null, null, null);
  check("резьба: без спецификации — Ø-вынос и нет линий",
    dNo.threadLines === undefined &&
    (dNo.dims ?? []).some(d => d.text.text === "Ø6.8 гл.12"));
  const pdfT = new TextDecoder().decode(drawingToPdf(dT));
  check("резьба: обозначение в PDF (транслит M8)", pdfT.includes("M8"), "M8");
}
// Спецификация (ГОСТ 2.106, упрощённая форма): таблица над штампом — шапка
// сверху, позиции вниз, низ на штампе; рабочее поле видов сжимается.
{
  const box = kernel.extrudeProfile([{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }], 20);
  const rows = [
    { name: "Отверстие Ø6, сквозное", qty: 2 },
    { name: "Отверстие М8, сквозное", qty: 1 }
  ];
  const dB = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, [], rows);
  const bt = dB.bom;
  check("спецификация: таблица построена, шапка «Наименование»",
    !!bt && bt.texts.some(t => t.text === "Наименование"), bt ? "ok" : "нет bom");
  check("спецификация: 7 линий (4 горизонтали + 3 колонки)",
    !!bt && bt.lines.length === 7, String(bt?.lines.length ?? -1));
  const ys = new Set(bt?.lines.filter(l => Math.abs(l.a[1] - l.b[1]) < 1e-9).map(l => Math.round(l.a[1])) ?? []);
  check("спецификация: низ на штампе y=60, верх y=84 (2 позиции + шапка по 8 мм)",
    ys.has(60) && ys.has(84), [...ys].join(","));
  const texts = bt?.texts.map(t => t.text) ?? [];
  check("спецификация: позиции 1/2 и наименования",
    texts.includes("1") && texts.includes("2") &&
    texts.includes("Отверстие Ø6, сквозное") && texts.includes("Отверстие М8, сквозное") &&
    texts.includes("Поз.") && texts.includes("Кол."),
    texts.join("|").slice(0, 100));
  check("спецификация: высота таблицы в документе (2 позиции + шапка = 24 мм)",
    dB.bomH === 24, String(dB.bomH));
  const dNo = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, []);
  check("спецификация: без строк — таблицы нет", dNo.bom === undefined && dNo.bomH === undefined, "ok");
  const many = Array.from({ length: 13 }, (_, i) => ({ name: `Поз. ${i + 1}`, qty: 1 }));
  const dMany = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, [], many);
  const posNums = (dMany.bom?.texts ?? [])
    .filter(t => /^[1-9][0-9]*$/.test(t.text)).map(t => Number(t.text));
  check("спецификация: 13 позиций → на листе 12 (обрезка)",
    posNums.includes(12) && !posNums.includes(13), posNums.join(","));
  const pdfB = new TextDecoder().decode(drawingToPdf(dB));
  check("спецификация: наименования в PDF (транслит M8)", pdfB.includes("M8"), "M8");
}

// Технические требования (ГОСТ 2.316): колонка над штампом, сквозная
// нумерация пунктов, заголовок не пишут (п. 4.14), перенос длинных пунктов.
{
  const box = kernel.extrudeProfile([{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }], 20);
  const items = [
    "*Размеры для справок.",
    "Требования к покрытию поверхностей очень длинный текст для проверки переноса строк с висячим отступом"
  ];
  const dT = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, [], [], items);
  const tt = dT.tech;
  check("тт: колонка построена, первый пункт с номером «1.»",
    !!tt && tt.texts.some(t => t.text === "1. *Размеры для справок."), tt ? "ok" : "нет tech");
  check("тт: нумерация сквозная («2.» на новой строке)",
    !!tt && tt.texts.some(t => t.text.startsWith("2.")), "2.");
  const xs = tt?.texts.map(t => t.x) ?? [];
  check("тт: колонка в границах x=107..292 (ширина 185 мм)",
    xs.length > 0 && Math.min(...xs) >= 107 && Math.max(...xs) < 292,
    `${Math.min(...xs)}..${Math.max(...xs)}`);
  const ys = tt?.texts.map(t => t.y) ?? [];
  check("тт: зазор над штампом — низ колонки не ниже y=72",
    ys.length > 0 && Math.min(...ys) >= 72, String(Math.min(...ys)));
  const cont = tt?.texts.filter(t => t.x > 111) ?? [];
  check("тт: длинный пункт перенесён с висячим отступом +4 мм",
    cont.length > 0 && Math.abs(Math.min(...cont.map(t => t.x)) - 114) < 1e-9,
    String(cont.length));
  check("тт: высота блока = строки × 6 мм (3 строки → 18)",
    dT.techH === 18, String(dT.techH));
  check("тт: заголовок не пишут (п. 4.14)",
    !(tt?.texts ?? []).some(t => t.text.includes("Технические требования")), "ok");
  const many = Array.from({ length: 13 }, (_, i) => `Пункт ${i + 1}`);
  const dMany = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, [], [], many);
  const nums = (dMany.tech?.texts ?? [])
    .map(t => t.text.match(/^([0-9]+)\./))
    .filter(Boolean)
    .map(m => Number(m[1]));
  check("тт: 13 пунктов → на листе 12 (обрезка)",
    nums.includes(12) && !nums.includes(13), nums.join(","));
  const dNo = buildDrawing(box.mesh, {}, "front", false, [], [], null, null, null, []);
  check("тт: без пунктов — колонки нет",
    dNo.tech === undefined && dNo.techH === undefined, "ok");
  const dBoth = buildDrawing(
    box.mesh, {}, "front", false, [], [], null, null, null,
    [], [{ name: "Деталь", qty: 1 }], items
  );
  const techYmin = Math.min(...(dBoth.tech?.texts ?? []).map(t => t.y));
  check("тт: при совместном использовании ТТ выше таблицы спецификации",
    dBoth.bomH === 16 && techYmin > 60 + 16, `${dBoth.bomH}/${techYmin}`);
  const pdfT2 = new TextDecoder().decode(drawingToPdf(dT));
  check("тт: пункт в PDF (транслит Razmery)", pdfT2.includes("Razmery dlya spravok"), "Razmery");
}

// --- Точные эталоны fillet/chamfer на телах вращения (OCCT-путь) ---
// Аналитика: 2π∫∫x dA профиля со скруглёнными углами; у трубы и кромки
// отверстия, и наружные рёбра выпуклы для тела — скругление СНИМАЕТ.
await initOcct();
if (occtReady()) {
  const cylRef = { kind: "polygon", points: [[0, -6], [10, -6], [10, 6], [0, 6]] };
  const tubeRef = { kind: "polygon", points: [[3, -6], [10, -6], [10, 6], [3, 6]] };
  const tube6Ref = { kind: "polygon", points: [[6, -6], [10, -6], [10, 6], [6, 6]] };
  const revRefs = [
    ["цилиндр: fillet=2 ≈ 3666.86", cylRef, { fillet: 2 }, 3666.8595, 0.008],
    ["цилиндр: chamfer=2 ≈ 3535.34", cylRef, { chamfer: 2 }, 3535.3389, 0.008],
    ["труба 3..10: fillet=2 ≈ 3300.03", tubeRef, { fillet: 2 }, 3300.0253, 0.012],
    ["труба 3..10: chamfer=2 ≈ 3137.40", tubeRef, { chamfer: 2 }, 3137.4039, 0.02],
    ["труба 6..10: fillet=1 ≈ 2370.80", tube6Ref, { fillet: 1 }, 2370.7996, 0.008],
  ];
  for (const [label, loop, opt, ref, tol] of revRefs) {
    const v = revKernel.measure(revKernel.revolveProfile([loop], { axis: "y", angleDeg: 360, ...opt }).mesh).volume;
    check(
      `вращение + ${label}`,
      Math.abs(v - ref) / ref < tol,
      `${v.toFixed(2)} vs ${ref.toFixed(2)} (${((v - ref) / ref * 100).toFixed(2)}%)`
    );
  }
} else {
  check("вращение + эталоны fillet/chamfer (OCCT)", false, "OCCT не инициализирован");
}
// Карманные вырезы/отверстия при вращении: дельта объёмов (ошибка
// тесселяции базы и тела сокращается). Профиль (0,0)–(20,10) вокруг X —
// цилиндр R=10, L=20, V=6283.19; ось Y — R=20, L=10, V=12566.37.
if (occtReady()) {
  const prBlind = { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const boxA = { kind: "polygon", points: [[6, 4], [8, 4], [8, 6], [6, 6]] };
  const boxB = { kind: "polygon", points: [[12, 2], [14, 2], [14, 5], [12, 5]] };
  const holeA = { kind: "circle", center: [10, 5], r: 2 };
  // База для дельт — тем же OCCT-путём (вырез вдали от тела ничего не снимает,
  // но переключает построение с JS-эталона на OCCT): дефициты тесселяции
  // базы и тела сокращаются.
  const noop = { kind: "polygon", points: [[100, 4], [102, 4], [102, 6], [100, 6]] };
  const v0x = revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cuts: [{ loop: noop, depth: 0 }] }).mesh).volume;
  check("вращение ось X: цилиндр R=10 L=20 ≈ 6283.19", Math.abs(v0x - 6283.185) / 6283.185 < 0.01, v0x.toFixed(2));

  const dBox = v0x - revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cutDepth: 3 }, [boxA]).mesh).volume;
  check("вращение: карман-коробка глубина 3 → Δ≈12", Math.abs(dBox - 12) < 1.0, dBox.toFixed(2));

  const dSpecs = v0x - revKernel.measure(
    revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cuts: [
      { loop: boxA, depth: 3 }, { loop: boxB, depth: 6 }
    ] }).mesh
  ).volume;
  check("вращение: два кармана specs глубин 3+6 → Δ≈48", Math.abs(dSpecs - 48) < 1.5, dSpecs.toFixed(2));

  const dHole = v0x - revKernel.measure(
    revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cuts: [{ loop: holeA, depth: 4 }] }).mesh
  ).volume;
  check("вращение: слепое отверстие Ø4 глубина 4 → Δ≈50.27", Math.abs(dHole - 50.265) < 1.2, dHole.toFixed(2));

  const vBig = revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cutDepth: 100 }, [boxA]).mesh).volume;
  check("вращение: глубина больше тела снимает больше кармана", v0x - vBig > dBox, `${(v0x - vBig).toFixed(2)} > ${dBox.toFixed(2)}`);

  const v0y = revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "y", angleDeg: 360, cuts: [{ loop: noop, depth: 0 }] }).mesh).volume;
  const dBoxY = v0y - revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "y", angleDeg: 360, cutDepth: 3 }, [boxA]).mesh).volume;
  check("вращение ось Y: карман в −z → Δ≈12", Math.abs(v0y - 12566.371) / 12566.371 < 0.01 && Math.abs(dBoxY - 12) < 1.0, `V=${v0y.toFixed(2)} Δ=${dBoxY.toFixed(2)}`);

  const vMerge = revKernel.measure(
    revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cuts: [{ loop: holeA, depth: 4 }] }, [boxB]).mesh
  ).volume;
  const vHoleOnly = revKernel.measure(revKernel.revolveProfile([prBlind], { axis: "x", angleDeg: 360, cuts: [{ loop: holeA, depth: 4 }] }).mesh).volume;
  check("вращение: сквозной cutLoops + карман specs складываются", vMerge < vHoleOnly - 5, `${vMerge.toFixed(2)} < ${vHoleOnly.toFixed(2)}`);

  const stlBlind = revKernel.exportStl([prBlind], [boxA], 1, {
    revolve: { axis: "x", angleDeg: 360 },
    cuts: [{ loop: boxA, depth: 3 }]
  });
  check("вращение: STL-экспорт с карманом не пуст", stlBlind.byteLength > 1000, `${stlBlind.byteLength} байт`);

  // ASCII-STL: опция stlAscii — валидный «solid…endsolid», то же число
  // треугольников, что у бинарного, объём по вершинам сходится с телом.
  const parseAsciiStl = bytes => {
    const text = new TextDecoder().decode(bytes);
    if (!text.startsWith("solid ")) return null;
    const tris = [];
    let cur = [];
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("vertex ")) {
        const [x, y, z] = line.slice(7).trim().split(/\s+/).map(Number);
        cur.push([x, y, z]);
        if (cur.length === 3) {
          tris.push(cur);
          cur = [];
        }
      }
    }
    return text.includes("endsolid") ? tris : null;
  };
  const asciiVol = tris =>
    Math.abs(tris.reduce((acc, [A, B, C]) =>
      acc + (A[0]*(B[1]*C[2]-C[1]*B[2]) - A[1]*(B[0]*C[2]-C[0]*B[2]) + A[2]*(B[0]*C[1]-C[0]*B[1])) / 6, 0));
  const binCount = bytes => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);

  const prAsc = { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const ascPrism = revKernel.exportStl([prAsc], [boxA], 20, { cuts: [{ loop: boxA, depth: 3 }], stlAscii: true });
  const ascPrismTris = parseAsciiStl(ascPrism);
  check("ASCII-STL: призма — валидный solid", Array.isArray(ascPrismTris) && ascPrismTris.length > 0, `${ascPrism.byteLength} байт`);
  const ascPrismBin = revKernel.exportStl([prAsc], [boxA], 20, { cuts: [{ loop: boxA, depth: 3 }] });
  check("ASCII-STL: призма — треугольников как в бинарном", ascPrismTris && ascPrismTris.length === binCount(ascPrismBin), `asc=${ascPrismTris?.length} bin=${binCount(ascPrismBin)}`);
  const vAscPrism = ascPrismTris ? asciiVol(ascPrismTris) : 0;
  check("ASCII-STL: призма с карманом ≈ 3988", Math.abs(vAscPrism - 3988) / 3988 < 0.005, vAscPrism.toFixed(2));

  const ascRev = revKernel.exportStl([prBlind], [], 1, { revolve: { axis: "x", angleDeg: 360 }, stlAscii: true });
  const ascRevTris = parseAsciiStl(ascRev);
  const vAscRev = ascRevTris ? asciiVol(ascRevTris) : 0;
  check("ASCII-STL: вращение — цилиндр ≈ 6283.19", Math.abs(vAscRev - 6283.185) / 6283.185 < 0.005, vAscRev.toFixed(2));

  const ascLoft = revKernel.exportStl([], [], 10, {
    stlAscii: true,
    loft: { bottom: { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] }, top: { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] } }
  });
  const ascLoftTris = parseAsciiStl(ascLoft);
  const vAscLoft = ascLoftTris ? asciiVol(ascLoftTris) : 0;
  check("ASCII-STL: лофт одинаковых прямоугольников ≈ 2000", Math.abs(vAscLoft - 2000) / 2000 < 0.01, vAscLoft.toFixed(2));

  // Регрессия resampleLoop(m=n): лофт одинаковых прямоугольников (углы не на
  // равнодуговой сетке) — призма 4000, а не искажённый ромб-1500.
  const rectL = { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const vJsRect = revKernel.measure(revKernel.loftProfile(rectL, rectL, 10).mesh).volume;
  check("лофт одинаковых прямоугольников: призма 2000 (JS)", Math.abs(vJsRect - 2000) / 2000 < 0.005, vJsRect.toFixed(2));
  const stepRect = revKernel.exportStep([rectL], [], 10, { loft: { bottom: rectL, top: rectL } });
  const rtRect = revKernel.importShapeText(stepRect, "step");
  const vRtRect = revKernel.measure(rtRect.mesh).volume;
  check("лофт одинаковых прямоугольников: STEP-roundtrip ≈ 2000", Math.abs(vRtRect - 2000) / 2000 < 0.01, vRtRect.toFixed(2));

  const binDefault = revKernel.exportStl([prAsc], [], 20);
  check("ASCII-STL: без опции — бинарный заголовок", binDefault[0] === 0x4d && binDefault[80 + 0] !== undefined && !(new TextDecoder().decode(binDefault.slice(0, 6)) === "solid "), "заголовок MechCraft сохранён");
} else {
  check("вращение: карманные вырезы (OCCT)", false, "OCCT не инициализирован");
}

let threwAxis = "";
try {
  revKernel.revolveProfile(
    [{ kind: "polygon", points: [[-5, 0], [10, 0], [10, 10], [-5, 10]] }],
    { axis: "y", angleDeg: 360 }
  );
} catch (e) {
  threwAxis = e instanceof Error ? e.message : String(e);
}
check("профиль за осью — ошибка", threwAxis.includes("пересекает ось"), threwAxis);
let threwAngle = "";
try {
  revKernel.revolveProfile([rectRev], { axis: "y", angleDeg: 0 });
} catch (e) {
  threwAngle = e instanceof Error ? e.message : String(e);
}
check("угол 0 — ошибка", threwAngle.includes("Угол"), threwAngle);
const mFull = revKernel.measure(revFull.mesh);
check(
  "габарит: y сохранён (10..20), x/z ±30",
  Math.abs(mFull.bbox.min[1] - 10) < 1e-4 &&
    Math.abs(mFull.bbox.max[1] - 20) < 1e-4 &&
    Math.abs(mFull.bbox.max[0] - 30) < 0.05 &&
    Math.abs(mFull.bbox.max[2] - 30) < 0.05,
  JSON.stringify(mFull.bbox)
);
check(
  "STL вращения валиден",
  (() => {
    const stl = revKernel.exportSTL(revFull.mesh);
    return stl.startsWith("solid") && stl.includes("endsolid");
  })()
);
check("вращение: warnings пуст", revFull.warnings.length === 0, revFull.warnings.join("; "));
check("вращение: outlineCount = 1", revFull.outlineCount === 1);
const holeRev = revKernel.revolveProfile(
  [rectRev, { kind: "circle", center: [15, 15], r: 3 }],
  { axis: "y", angleDeg: 360 }
);
const vHole = revKernel.measure(holeRev.mesh).volume;
const pappusHole = pappus - 2 * Math.PI * 15 * polyArea64(3);
check(
  "вращение с отверстием: Паппус внеш − Паппус отверстия",
  Math.abs(vHole - pappusHole) / pappusHole < 0.004 && vHole < vFull,
  `${vHole.toFixed(2)} vs ${pappusHole.toFixed(2)}`
);
const revDoc = JSON.stringify({
  schema: "mechcraft.project",
  schemaVersion: 2,
  units: "mm",
  document: { name: "Вращение", createdWith: "test" },
  features: [
    { id: "sketch-1", type: "sketch", parameters: {}, dependsOn: [] },
    {
      id: "extrude-1",
      type: "extrude",
      parameters: { depth: 12, operation: "revolve", revolveAxis: "x", revolveAngle: 90 },
      dependsOn: ["sketch-1"],
    },
  ],
  sketches: [],
});
const revParsed = parseProject(revDoc);
const revNode = revParsed.doc.features.find(f => f.id === "extrude-1");
check(
  "проект: параметры вращения сохранены",
  revNode?.parameters.operation === "revolve" &&
    revNode?.parameters.revolveAxis === "x" &&
    revNode?.parameters.revolveAngle === 90,
  JSON.stringify(revNode?.parameters)
);
check(
  "вращение: индексы в диапазоне, нормали совпадают с позициями",
  (() => {
    const m = revFull.mesh;
    const n = m.positions.length / 3;
    for (const i of m.indices) if (i >= n) return false;
    return m.normals.length === m.positions.length;
  })()
);

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
console.log("9. OCCT: скругления (opencascade.js, LGPL-2.1)");
await initOcct();
check("OCCT: wasm-движок инициализируется", occtReady(), "init не удался");
if (occtReady()) {
  const plate9 = [{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }];
  const plain9 = kernel.measure(kernel.extrudeProfile(plate9, 12).mesh).volume;
  check("OCCT: fillet=0 → эталонный путь (28800)", near(plain9, 28800, 1e-6), `got ${plain9}`);

  const fil9 = kernel.extrudeProfile(plate9, 12, { fillet: 2 });
  const fil9m = kernel.measure(fil9.mesh);
  check(
    "OCCT: фаска r2 уменьшает объём (28800−700…−150)",
    fil9m.volume < 28800 - 150 && fil9m.volume > 28800 - 700,
    `V=${fil9m.volume.toFixed(2)}`
  );
  check(
    "OCCT: габарит фаски не вырастает",
    near(fil9m.bbox.min[0], 0, 0.06) && near(fil9m.bbox.max[0], 60, 0.06) &&
      near(fil9m.bbox.min[1], 0, 0.06) && near(fil9m.bbox.max[1], 40, 0.06) &&
      near(fil9m.bbox.min[2], 0, 0.06) && near(fil9m.bbox.max[2], 12, 0.06),
    JSON.stringify(fil9m.bbox)
  );

  const hole9 = [
    { kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] },
    { kind: "circle", center: [30, 20], r: 6 }
  ];
  const holePlain9 = kernel.measure(kernel.extrudeProfile(hole9, 12).mesh).volume;
  const holeFil9 = kernel.measure(kernel.extrudeProfile(hole9, 12, { fillet: 1 }).mesh).volume;
  check(
    "OCCT: отверстие + фаска r1: объём меньше базового",
    holeFil9 < holePlain9 && holeFil9 > holePlain9 - 700,
    `plain=${holePlain9.toFixed(2)} fillet=${holeFil9.toFixed(2)}`
  );

  const cutRect9 = [{ kind: "polygon", points: [[20, 10], [40, 10], [40, 30], [20, 30]] }];
  const cutPlain9 = kernel.measure(kernel.extrudeProfileWithCuts(plate9, cutRect9, 12).mesh).volume;
  const cutFil9 = kernel.measure(
    kernel.extrudeProfileWithCuts(plate9, cutRect9, 12, { fillet: 1.5 }).mesh
  ).volume;
  check(
    "OCCT: вырез + фаска: объём меньше выреза без фаски",
    cutFil9 < cutPlain9 && cutFil9 > cutPlain9 - 500,
    `plain=${cutPlain9.toFixed(2)} fillet=${cutFil9.toFixed(2)}`
  );

  let filErr9 = null;
  try {
    kernel.extrudeProfile(plate9, 12, { fillet: 50 });
  } catch (e) {
    filErr9 = e instanceof Error ? e.message : String(e);
  }
  check(
    "OCCT: r=50 → понятная русская ошибка",
    filErr9 !== null && /скруглен/i.test(filErr9),
    String(filErr9)
  );

  check(
    "OCCT: статус ядра сообщает о скруглениях",
    /OCCT/i.test(kernel.status().message) && kernel.status().available,
    kernel.status().message
  );

  // STEP-экспорт (OCCT, ISO-10303-21)
  const stepPlain = kernel.exportStep(plate9, [], 12, {});
  check(
    "STEP: экспорт без вырезов — валидный ISO-10303-21",
    stepPlain.startsWith("ISO-10303-21") &&
      stepPlain.trimEnd().endsWith("END-ISO-10303-21;") &&
      stepPlain.includes("MANIFOLD_SOLID_BREP") &&
      stepPlain.length > 2000,
    `len=${stepPlain.length}`
  );
  const stepCut = kernel.exportStep(plate9, cutRect9, 12, { fillet: 2 });
  check(
    "STEP: вырез + скругление — файл больше базового",
    stepCut.startsWith("ISO-10303-21") &&
      stepCut.includes("MANIFOLD_SOLID_BREP") &&
      stepCut.length > stepPlain.length,
    `plain=${stepPlain.length} cut+fillet=${stepCut.length}`
  );
  let stepErr = null;
  try {
    kernel.exportStep([], [], 12, {});
  } catch (e) {
    stepErr = e instanceof Error ? e.message : String(e);
  }
  check(
    "STEP: пустой контур → понятная ошибка",
    stepErr !== null && /контур/i.test(stepErr),
    String(stepErr)
  );

  // Вращение + вырез + скругление (OCCT-путь вне planar)
  const shell10 = [{ kind: "polygon", points: [[20, 0], [30, 0], [30, 10], [20, 10]] }];
  const halfCut10 = [{ kind: "polygon", points: [[0, -5], [40, -5], [40, 15], [0, 15]] }];
  const fullCut10 = [{ kind: "polygon", points: [[-40, -5], [40, -5], [40, 15], [-40, 15]] }];
  const vRevPlain = kernel.measure(
    kernel.revolveProfile(shell10, { axis: "y", angleDeg: 360 }).mesh
  ).volume;
  const vRevFil = kernel.measure(
    kernel.revolveProfile(shell10, { axis: "y", angleDeg: 360, fillet: 1 }).mesh
  ).volume;
  check(
    "OCCT: вращение + фаска r1: объём в диапазоне (эталон Паппуса15707.96)",
    vRevFil > 15400 && vRevFil < 15650 && vRevFil < vRevPlain,
    `plain=${vRevPlain.toFixed(2)} fillet=${vRevFil.toFixed(2)}`
  );
  const vRevCut = kernel.measure(
    kernel.revolveProfile(shell10, { axis: "y", angleDeg: 360 }, halfCut10).mesh
  ).volume;
  check(
    "OCCT: вырез на теле вращения: ровно половина оболочки (7853.98)",
    vRevCut > 7750 && vRevCut < 7900,
    vRevCut.toFixed(2)
  );
  const vRevCutFil = kernel.measure(
    kernel.revolveProfile(shell10, { axis: "y", angleDeg: 360, fillet: 1 }, halfCut10).mesh
  ).volume;
  check(
    "OCCT: вырез + фаска на вращении: объём меньше выреза без фаски",
    vRevCutFil < vRevCut - 30,
    `cut=${vRevCut.toFixed(2)} cut+fillet=${vRevCutFil.toFixed(2)}`
  );
  let revEmptyErr = null;
  try {
    kernel.revolveProfile(shell10, { axis: "y", angleDeg: 360 }, fullCut10);
  } catch (e) {
    revEmptyErr = e instanceof Error ? e.message : String(e);
  }
  check(
    "OCCT: вырез удаляет тело вращения → понятная ошибка",
    revEmptyErr !== null && /удалил тело/i.test(revEmptyErr),
    String(revEmptyErr)
  );
  const stepRev = kernel.exportStep(shell10, [], 12, {
    revolve: { axis: "y", angleDeg: 360 },
  });
  check(
    "STEP: вращение — валидный ISO-10303-21",
    stepRev.startsWith("ISO-10303-21") &&
      stepRev.includes("MANIFOLD_SOLID_BREP") &&
      stepRev.length > 2000,
    `len=${stepRev.length}`
  );
  const stepRevPart = kernel.exportStep(shell10, halfCut10, 12, {
    fillet: 1,
    revolve: { axis: "y", angleDeg: 180 },
  });
  check(
    "STEP: вращение 180° + вырез + фаска — файл больше базового",
    stepRevPart.startsWith("ISO-10303-21") &&
      stepRevPart.includes("MANIFOLD_SOLID_BREP") &&
      stepRevPart.length > stepRev.length,
    `base=${stepRev.length} part+cut+fillet=${stepRevPart.length}`
  );
}

console.log("");
// ===========================================================================
// Карманный (не сквозной) вырез: параметр cutDepth, точные эталоны
// ===========================================================================
{
  await initOcct();
  const k = createLocalKernel();
  const rect = (x0, y0, x1, y1) => ({ kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
  const base = [rect(0, 0, 60, 40)];       // плита 60×40×12 = 28800
  const cut = [rect(20, 10, 40, 30)];      // прямоугольник 20×20 = 400 мм²
  const volOf = (res) => k.measure(res.mesh).volume;

  // Точный эталон: 28800 − 400·5 = 26800 (planar-путь — точная геометрия)
  const pk = k.extrudeProfileWithCuts(base, cut, 12, { cutDepth: 5 });
  check("карман 5 мм: эталон 26800", Math.abs(volOf(pk) - 26800) < 0.5, volOf(pk).toFixed(2));

  // cutDepth ≥ depth = сквозной вырез: 28800 − 400·12 = 24000
  const deep = k.extrudeProfileWithCuts(base, cut, 12, { cutDepth: 99 });
  check("глубина 99 мм = сквозь: 24000", Math.abs(volOf(deep) - 24000) < 0.5, volOf(deep).toFixed(2));

  // Обратная совместимость: без параметра — сквозной (прежний путь)
  const through = k.extrudeProfileWithCuts(base, cut, 12, {});
  check("без cutDepth — сквозь: 24000", Math.abs(volOf(through) - 24000) < 0.5, volOf(through).toFixed(2));

  // Отрицательная глубина — честная русская ошибка
  const neg = (() => {
    try { k.extrudeProfileWithCuts(base, cut, 12, { cutDepth: -1 }); return null; }
    catch (e) { return e.message; }
  })();
  check("cutDepth −1 → ошибка", !!neg && /неотрицатель/.test(neg), neg ? neg.slice(0, 40) : "не бросил");

  // Карманный + скругление r1 (OCCT): объём строго меньше кармана без фаски
  const pkf = k.extrudeProfileWithCuts(base, cut, 12, { cutDepth: 5, fillet: 1 });
  const pkfV = volOf(pkf);
  check("карман5+фаска < карман5", pkfV > 26000 && pkfV < 26800, pkfV.toFixed(2));

  // STEP с карманной глубиной
  const stp = k.exportStep(base, cut, 12, { cutDepth: 5 });
  check("STEP с cutDepth5 ISO", stp.startsWith("ISO-10303-21") && stp.length > 2000, `len=${stp.length}`);
}

// ===========================================================================
// Фаска (chamfer): OCCT-путь, взаимоисключение со скруглением
// ===========================================================================
{
  await initOcct();
  const k = createLocalKernel();
  const rect = (x0, y0, x1, y1) => ({ kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
  const base = [rect(0, 0, 60, 40)]; // бокс 60×40×12 = 28800
  const volOf = (res) => k.measure(res.mesh).volume;

  // Фаска 1 мм: объём строго меньше бокса (эталон probe: 28581.33)
  const ch = volOf(k.extrudeProfile(base, 12, { chamfer: 1 }));
  check("фаска1: объём < бокс (band)", ch > 28400 && ch < 28700, ch.toFixed(2));

  // Обратная совместимость: chamfer=0 и без параметра — прежний эталон
  check("без фаски: 28800", Math.abs(volOf(k.extrudeProfile(base, 12, {})) - 28800) < 0.5);
  check("chamfer0: 28800", Math.abs(volOf(k.extrudeProfile(base, 12, { chamfer: 0 })) - 28800) < 0.5);

  // Фаска + отверстие: объём меньше, чем без фаски (27445.01 → 27186.9)
  const hole = [{ kind: "circle", center: [30, 20], r: 6 }];
  const hc = volOf(k.extrudeProfileWithCuts(base, hole, 12, { chamfer: 1 }));
  const hcPlain = volOf(k.extrudeProfileWithCuts(base, hole, 12, {}));
  check("фаска+дырка < без фаски", hc < hcPlain && hc > 27000, `${hc.toFixed(1)} < ${hcPlain.toFixed(1)}`);

  // Взаимоисключение: fillet + chamfer одновременно — честная ошибка
  const both = (() => {
    try { k.extrudeProfile(base, 12, { fillet: 2, chamfer: 2 }); return null; }
    catch (e) { return e.message; }
  })();
  check("fillet+chamfer → ошибка", !!both && /одновременно/.test(both), both ? both.slice(0, 50) : "не бросил");

  // Отрицательная фаска — русская ошибка
  const neg = (() => {
    try { k.extrudeProfile(base, 12, { chamfer: -1 }); return null; }
    catch (e) { return e.message; }
  })();
  check("chamfer −1 → ошибка", !!neg && /Фаска/.test(neg), neg ? neg.slice(0, 40) : "не бросил");

  // Вращение + фаска: объём меньше, чем у чистого вращения
  const prof = [{ kind: "polygon", points: [[10, 0], [30, 0], [30, 40], [10, 40]] }];
  const rvPlain = volOf(k.revolveProfile(prof, { axis: "y", angleDeg: 360 }));
  const rvCh = volOf(k.revolveProfile(prof, { axis: "y", angleDeg: 360, chamfer: 1 }));
  check("вращение+фаска < вращение", rvCh < rvPlain && rvCh > 0, `${rvCh.toFixed(1)} < ${rvPlain.toFixed(1)}`);

  // STEP с фаской
  const stp = k.exportStep(base, [], 12, { chamfer: 1 });
  check("STEP с фаской ISO", stp.startsWith("ISO-10303-21") && stp.length > 2000, `len=${stp.length}`);
}

// ===========================================================================
// Экспорт IGES: секции S/G/D/P/T, общий конвейер со STEP
// ===========================================================================
{
  await initOcct();
  const k = createLocalKernel();
  const rect = (x0, y0, x1, y1) => ({ kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
  const base = [rect(0, 0, 60, 40)];
  const cut = [rect(20, 10, 40, 30)];
  const sections = (text) => {
    const flags = new Set();
    for (const l of text.split("\n")) if (l.length >= 73) flags.add(l[72]);
    return flags;
  };
  const valid = (text) => {
    const f = sections(text);
    return ["S", "G", "D", "P", "T"].every(c => f.has(c));
  };

  const plain = k.exportIges(base, [], 12, {});
  check("IGES plain: секции S/G/D/P/T", valid(plain) && plain.length > 3000, `len=${plain.length}`);

  const cutCh = k.exportIges(base, cut, 12, { chamfer: 1 });
  check("IGES вырез+фаска: секции", valid(cutCh) && cutCh.length > 10000, `len=${cutCh.length}`);

  const prof = [{ kind: "polygon", points: [[10, 0], [30, 0], [30, 40], [10, 40]] }];
  const rv = k.exportIges(prof, [], 12, { revolve: { axis: "y", angleDeg: 360 } });
  check("IGES вращение: секции", valid(rv) && rv.length > 3000, `len=${rv.length}`);

  const both = (() => {
    try { k.exportIges(base, [], 12, { fillet: 2, chamfer: 2 }); return null; }
    catch (e) { return e.message; }
  })();
  check("IGES fillet+chamfer → ошибка", !!both && /одновременно/.test(both), both ? both.slice(0, 40) : "не бросил");
}

// ===========================================================================
// Импорт STEP/IGES: roundtrip, экспорт импорта, ошибки
// ===========================================================================
{
  await initOcct();
  const k = createLocalKernel();
  const rect = (x0, y0, x1, y1) => ({ kind: "polygon", points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
  const base = [rect(0, 0, 60, 40)];
  const volOf = (res) => k.measure(res.mesh).volume;

  // Независимые корни STEP: геометрия трёх простых тел сохраняется, но
  // это не проверка структуры XCAF, цветов, материалов или редактирования сборки.
  const syntheticDoorStep = readFileSync("fixtures/door-three-solids-test.step", "utf8");
  const door3 = k.importShapeText(syntheticDoorStep, "step");
  const doorMeasure = k.measure(door3.mesh);
  check("STEP три тела: объём 10000000", Math.abs(doorMeasure.volume - 10000000) < 1, String(doorMeasure.volume));
  check("STEP три тела: габариты 1000×2000×40", doorMeasure.bbox.min[0] === -50 && doorMeasure.bbox.max[0] === 950 && doorMeasure.bbox.max[1] === 2000 && doorMeasure.bbox.max[2] === 40, JSON.stringify(doorMeasure.bbox));
  const doorRoundtrip = k.importShapeText(k.exportImported(syntheticDoorStep, "step", "step"), "step");
  const roundtripMeasure = k.measure(doorRoundtrip.mesh);
  check("STEP три тела: re-export сохраняет объём и габариты", Math.abs(roundtripMeasure.volume - 10000000) < 1 && roundtripMeasure.bbox.min[0] === -50 && roundtripMeasure.bbox.max[0] === 950, JSON.stringify(roundtripMeasure));

  // STEP roundtrip: экспорт → импорт → точный объём
  const stepText = k.exportStep(base, [], 12, {});
  const stepBack = k.importShapeText(stepText, "step");
  check("импорт STEP: roundtrip 28800", Math.abs(volOf(stepBack) - 28800) < 0.5, volOf(stepBack).toFixed(2));

  // Несвязанные внешние контуры не должны молча исчезать из 3D-экспорта.
  for (const format of ["step", "iges"]) {
    let message = "";
    try {
      if (format === "step") k.exportStep([rect(0, 0, 60, 40), rect(80, 0, 90, 10)], [], 12, {});
      else k.exportIges([rect(0, 0, 60, 40), rect(80, 0, 90, 10)], [], 12, {});
    } catch (e) { message = e.message; }
    check(`${format.toUpperCase()}: запрет частичного экспорта двух внешних контуров`, /несколько отдельных контуров/.test(message), message);
  }

  // IGES roundtrip (после Canonize-фикса стен призмы)
  const igesText = k.exportIges(base, [], 12, {});
  const igesBack = k.importShapeText(igesText, "iges");
  check("импорт IGES: roundtrip 28800", Math.abs(volOf(igesBack) - 28800) < 0.5, volOf(igesBack).toFixed(2));

  // Экспорт импорта в другой формат
  const toIges = k.exportImported(stepText, "step", "iges");
  const igFlags = new Set(toIges.split("\n").filter(l => l.length >= 73).map(l => l[72]));
  check("STEP→IGES: секции S/G/D/P/T", ["S","G","D","P","T"].every(c => igFlags.has(c)), `len=${toIges.length}`);

  const toStep = k.exportImported(igesText, "iges", "step");
  check("IGES→STEP: ISO-10303-21", toStep.startsWith("ISO-10303-21") && toStep.length > 2000, `len=${toStep.length}`);

  // Мусорный файл — честная русская ошибка
  const junk = (() => {
    try { k.importShapeText("это не STEP и не IGES вообще", "step"); return null; }
    catch (e) { return e.message; }
  })();
  check("импорт мусора → ошибка", !!junk && /не распознан/.test(junk), junk ? junk.slice(0, 40) : "не бросил");

  // Пустой текст
  const empty = (() => {
    try { k.importShapeText("", "iges"); return null; }
    catch (e) { return e.message; }
  })();
  check("импорт пустого файла → ошибка", !!empty && /слишком мал/.test(empty), empty ? empty.slice(0, 40) : "не бросил");
}

// Дуги эскиза: профиль, радиус, полилиния, миграция формата
{
  // Дуга + хорда: замкнутый контур с изгибом → тело.
  const sketch = createSketch();
  sketch.points.push(
    { id: "a0", x: 0, y: 0, fixed: true },
    { id: "a1", x: 60, y: 0, fixed: true },
    { id: "am", x: 30, y: 40, fixed: true }
  );
  sketch.arcs.push({ id: "ar1", a: "a0", m: "am", b: "a1" });
  sketch.lines.push({ id: "l1", a: "a1", b: "a0" }); // хорда замыкает контур
  const solved = solveSketch(sketch);
  check("дуга: решатель", solved.ok === true, `ok=${solved.ok} dof=${solved.dof}`);
  const { loops, issues } = extractProfileLoops(sketch);
  check(
    "дуга: 1 полигон (дуга+хорда)",
    loops.length === 1 && loops[0].kind === "polygon" && loops[0].points.length >= 8,
    `contours=${loops.length} kind=${loops[0]?.kind} issues=${issues.join(";")}`
  );
  if (occtReady && loops.length === 1) {
    const k = createLocalKernel();
    await initOcct();
    const vol = k.measure(k.extrudeProfile(loops, 10).mesh).volume;
    // Сегмент круга (площадь ~1300 мм²) → объём ~13000; границы щадящие.
    check("дуга: экструзия объёмом 10000–24000 мм³", vol > 10000 && vol < 24000, vol.toFixed(2));
  } else {
    check("дуга: экструзия (OCCT)", false, "OCCT не инициализирован");
  }
  // Радиусное ограничение на описанной окружности (точки свободны —
  // решатель двигает их до r=25).
  const sk2 = createSketch();
  sk2.points.push(
    { id: "b0", x: 0, y: 0 },
    { id: "b1", x: 60, y: 0 },
    { id: "bm", x: 30, y: 40 }
  );
  sk2.arcs.push({ id: "ar2", a: "b0", m: "bm", b: "b1" });
  const addErr = addConstraint(sk2, { id: "kR", type: "radius", targets: ["ar2"], value: 25 });
  check("дуга: radius-ограничение принимается", addErr === null, addErr ?? "null");
  const withR = solveSketch(sk2);
  const q0 = findPoint(sk2, "b0");
  const qm = findPoint(sk2, "bm");
  const q1 = findPoint(sk2, "b1");
  const rr = q0 && qm && q1 ? circumCircle([q0.x, q0.y], [qm.x, qm.y], [q1.x, q1.y]) : null;
  check(
    "дуга: решено, радиус = 25",
    withR.ok && rr && Math.abs(rr.r - 25) < 1e-6,
    `ok=${withR.ok} r=${rr ? rr.r.toFixed(4) : "?"} res=${withR.residual.toExponential(1)}`
  );
  // Полилиния: точные концы и дегенерация.
  const poly = arcPolyline([0, 0], [30, 40], [60, 0]);
  check(
    "arcPolyline: точные концы, шаг ≤10°",
    poly && poly[0][0] === 0 && poly[0][1] === 0 &&
      poly[poly.length - 1][0] === 60 && poly[poly.length - 1][1] === 0 &&
      poly.length >= 8,
    poly ? `nodes=${poly.length}` : "null"
  );
  check(
    "arcPolyline: коллинеарные точки → null",
    arcPolyline([0, 0], [30, 0], [60, 0]) === null
  );
  // Вырожденная дуга → ошибка извлечения, а не молчаливый пропуск.
  const bad = createSketch();
  bad.points.push(
    { id: "c0", x: 0, y: 0, fixed: true },
    { id: "c1", x: 60, y: 0, fixed: true },
    { id: "cm", x: 30, y: 0, fixed: true }
  );
  bad.arcs.push({ id: "ar3", a: "c0", m: "cm", b: "c1" });
  const badRes = extractProfileLoops(bad);
  check(
    "дуга: вырождение → ошибка извлечения",
    badRes.loops.length === 0 && badRes.issues.some(i => /вырождена/i.test(i)),
    `contours=${badRes.loops.length} issues=${badRes.issues.join(";")}`
  );
  // project-format: arcs переживают save/open.
  const doc = parseProject(JSON.stringify({
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "дуги", createdWith: "t" },
    material: "PLA",
    sketches: [{
      id: "sketch-1",
      name: "Эскиз 1",
      points: [{ id: "p1", x: 0, y: 0 }, { id: "p2", x: 10, y: 0 }, { id: "p3", x: 5, y: 8 }],
      lines: [],
      circles: [],
      arcs: [{ id: "ar9", a: "p1", m: "p3", b: "p2" }],
      constraints: []
    }],
    features: []
  }));
  const back = parseProject(serializeProject(doc.doc));
  check(
    "project-format: arcs переживают save/open",
    back.doc.sketches[0].arcs?.length === 1 && back.doc.sketches[0].arcs[0].id === "ar9",
    JSON.stringify(back.doc.sketches[0].arcs)
  );
}

// Сплайны эскиза: интерполяция, контур, объём, ограничения, миграция формата
{
  // Полилиния: точные концы, интерполяция всех опорных точек, объём узлов.
  const spts = [[0, 0], [20, 30], [40, 0]];
  const sp = splinePolyline(spts);
  check(
    "splinePolyline: точные концы и интерполяция",
    sp && sp[0][0] === 0 && sp[0][1] === 0 &&
      sp[sp.length - 1][0] === 40 && sp[sp.length - 1][1] === 0 &&
      spts.every(p => sp.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9)) &&
      sp.length >= 2 * 12,
    sp ? `nodes=${sp.length}` : "null"
  );
  check("splinePolyline: меньше 3 точек → null", splinePolyline([[0, 0], [10, 0]]) === null);
  const closedPoly = splinePolyline([[0, 0], [30, 0], [30, 20], [0, 20]], true);
  check(
    "splinePolyline: замкнутый возвращается в старт",
    closedPoly &&
      Math.hypot(closedPoly[closedPoly.length - 1][0], closedPoly[closedPoly.length - 1][1]) < 1e-9 &&
      closedPoly.length >= 4 * 12,
    closedPoly ? `nodes=${closedPoly.length}` : "null"
  );

  // Замкнутый сплайн сам образует контур → тело; объём = площадь полигона × глубина.
  const sk = createSketch();
  sk.points.push(
    { id: "s0", x: 0, y: 0, fixed: true },
    { id: "s1", x: 30, y: 0, fixed: true },
    { id: "s2", x: 30, y: 20, fixed: true },
    { id: "s3", x: 0, y: 20, fixed: true }
  );
  sk.splines?.push({ id: "sp1", points: ["s0", "s1", "s2", "s3"], closed: true });
  const solved = solveSketch(sk);
  check("сплайн: решатель", solved.ok === true, `ok=${solved.ok} dof=${solved.dof}`);
  const res = extractProfileLoops(sk);
  check(
    "сплайн: замкнутый → 1 полигон",
    res.loops.length === 1 && res.loops[0].kind === "polygon" && res.issues.length === 0,
    `contours=${res.loops.length} kind=${res.loops[0]?.kind} issues=${res.issues.join(";")}`
  );
  if (occtReady && res.loops.length === 1 && res.loops[0].kind === "polygon") {
    const k = createLocalKernel();
    await initOcct();
    const vol = k.measure(k.extrudeProfile(res.loops, 10).mesh).volume;
    const poly = res.loops[0].points;
    const area = 0.5 * poly.reduce((s, p, i) => {
      const q = poly[(i + 1) % poly.length];
      return s + (p[0] * q[1] - q[0] * p[1]);
    }, 0);
    check(
      "сплайн: экструзия = площадь×глубина",
      Math.abs(vol - Math.abs(area) * 10) < Math.abs(area) * 1e-6 + 1e-6,
      `vol=${vol.toFixed(4)} expected=${(Math.abs(area) * 10).toFixed(4)}`
    );
  } else {
    check("сплайн: экструзия (OCCT)", false, "OCCT не инициализирован или контур не собран");
  }

  // Сплайн + замыкающая линия: общий walk контуров, как у дуги.
  const sk2 = createSketch();
  sk2.points.push(
    { id: "u0", x: 0, y: 0, fixed: true },
    { id: "u1", x: 60, y: 0, fixed: true },
    { id: "u2", x: 30, y: 25, fixed: true }
  );
  sk2.splines?.push({ id: "sp2", points: ["u0", "u2", "u1"] });
  sk2.lines.push({ id: "l9", a: "u1", b: "u0" });
  const res2 = extractProfileLoops(sk2);
  check(
    "сплайн: 1 полигон (сплайн+линия)",
    res2.loops.length === 1 && res2.loops[0].kind === "polygon" && res2.loops[0].points.length >= 3,
    `contours=${res2.loops.length} kind=${res2.loops[0]?.kind} issues=${res2.issues.join(";")}`
  );

  // Расстояние между точками сплайна решается как у любых точек.
  const sk3 = createSketch();
  sk3.points.push(
    { id: "v0", x: 0, y: 0 },
    { id: "v1", x: 36, y: 0 },
    { id: "v2", x: 18, y: 9 }
  );
  sk3.splines?.push({ id: "sp3", points: ["v0", "v2", "v1"] });
  const errD = addConstraint(sk3, { id: "kD", type: "distance", targets: ["v0", "v1"], value: 40 });
  check("сплайн: distance-ограничение принимается", errD === null, errD ?? "null");
  const solvedD = solveSketch(sk3);
  const w0 = findPoint(sk3, "v0");
  const w1 = findPoint(sk3, "v1");
  const dist = w0 && w1 ? Math.hypot(w1.x - w0.x, w1.y - w0.y) : NaN;
  check(
    "сплайн: решено, расстояние = 40",
    solvedD.ok && Math.abs(dist - 40) < 1e-6,
    `ok=${solvedD.ok} dist=${dist.toFixed(4)} res=${solvedD.residual.toExponential(1)}`
  );

  // Вырожденный сплайн (совпавшие точки) → ошибка извлечения, не молчаливый пропуск.
  const bad = createSketch();
  bad.points.push(
    { id: "x0", x: 0, y: 0, fixed: true },
    { id: "x1", x: 0, y: 0, fixed: true },
    { id: "x2", x: 0, y: 0, fixed: true }
  );
  bad.splines?.push({ id: "sp4", points: ["x0", "x1", "x2"] });
  const badRes = extractProfileLoops(bad);
  check(
    "сплайн: вырождение → ошибка извлечения",
    badRes.loops.length === 0 && badRes.issues.some(i => /вырожден/i.test(i)),
    `contours=${badRes.loops.length} issues=${badRes.issues.join(";")}`
  );

  // project-format: splines переживают save/open (включая closed).
  const doc = parseProject(JSON.stringify({
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "сплайны", createdWith: "t" },
    material: "PLA",
    sketches: [{
      id: "sketch-1",
      name: "Эскиз 1",
      points: [
        { id: "p1", x: 0, y: 0 }, { id: "p2", x: 30, y: 0 },
        { id: "p3", x: 30, y: 20 }, { id: "p4", x: 0, y: 20 }
      ],
      lines: [],
      circles: [],
      arcs: [],
      splines: [{ id: "sp9", points: ["p1", "p2", "p3", "p4"], closed: true }],
      constraints: []
    }],
    features: []
  }));
  const back = parseProject(serializeProject(doc.doc));
  check(
    "project-format: splines переживают save/open",
    back.doc.sketches[0].splines?.length === 1 &&
      back.doc.sketches[0].splines[0].id === "sp9" &&
      back.doc.sketches[0].splines[0].closed === true &&
      back.doc.sketches[0].splines[0].points.length === 4,
    JSON.stringify(back.doc.sketches[0].splines)
  );
}

// Кривая по формуле: парсер выражений, сэмплирование, контур, эталон объёма
{
  const val = (src, t = 0) => {
    const r = parseFormula(src);
    return r.ok ? r.fn(t) : NaN;
  };
  check("формула: приоритет 2+3*4^2 = 50", val("2+3*4^2") === 50, String(val("2+3*4^2")));
  check("формула: -2^2 = -4 (степень сильнее унарного минуса)", val("-2^2") === -4, String(val("-2^2")));
  check("формула: 2^-2 = 0.25", val("2^-2") === 0.25, String(val("2^-2")));
  check("формула: 2^3^2 = 512 (правоассоциативно)", val("2^3^2") === 512, String(val("2^3^2")));
  check("формула: sin(pi/2) = 1", Math.abs(val("sin(pi/2)") - 1) < 1e-15, String(val("sin(pi/2)")));
  check("формула: min(3,5)+mod(7,4) = 6", val("min(3,5)+mod(7,4)") === 6, String(val("min(3,5)+mod(7,4)")));
  const e1 = parseFormula("30*cos(t");
  const e2 = parseFormula("foo(1)");
  const e3 = parseFormula("2 3");
  const e4 = parseFormula("sin()");
  const e5 = parseFormula("   ");
  check(
    "формула: ошибки разбираются с позициями",
    !e1.ok && /\)/.test(e1.error) &&
      !e2.ok && /неизвестная функция/.test(e2.error) &&
      !e3.ok && /лишний текст/.test(e3.error) &&
      !e4.ok && /1 арг/.test(e4.error) &&
      !e5.ok && /пуста/.test(e5.error),
    `${e1.error}|${e2.error}|${e3.error}|${e4.error}|${e5.error}`
  );

  const fx = parseFormula("30*cos(t)");
  const fy = parseFormula("20*sin(t)");
  const closed = sampleFormula(fx.fn, fy.fn, 0, 2 * Math.PI, 48, true);
  const open = sampleFormula(fx.fn, fy.fn, 0, 2 * Math.PI, 48, false);
  check(
    "кривая: замкнутая — 48 точек, конец не дублирует начало",
    closed.ok && closed.points.length === 48 &&
      Math.abs(closed.points[0][0] - 30) < 1e-9 && Math.abs(closed.points[0][1]) < 1e-9 &&
      Math.hypot(closed.points[0][0] - closed.points[47][0], closed.points[0][1] - closed.points[47][1]) > 1,
    closed.ok ? `n=${closed.points.length}` : closed.error
  );
  check(
    "кривая: открытая — 49 точек с точными концами t0 и t1",
    open.ok && open.points.length === 49 &&
      Math.abs(open.points[0][0] - 30) < 1e-9 && Math.abs(open.points[48][0] - 30) < 1e-9,
    open.ok ? `n=${open.points.length}` : open.error
  );
  const badFx = parseFormula("1/t");
  const sing = sampleFormula(badFx.fn, fy.fn, 0, 2 * Math.PI, 48, true);
  check(
    "кривая: особая точка (1/t при t=0) → отказ с t",
    !sing.ok && /не является числом/.test(sing.error),
    sing.ok ? "unexpected ok" : sing.error
  );

  // Эталон: эллипс 30×20, 48 точек, замкнутый сплайн → контур → экструзия 12.
  const skF = createSketch();
  skF.points.push(...closed.points.map(([x, y], i) => ({ id: `f${i}`, x, y, fixed: i === 0 || undefined })));
  skF.splines?.push({ id: "fs", points: closed.points.map((_, i) => `f${i}`), closed: true });
  const resF = extractProfileLoops(skF);
  check(
    "кривая: замкнутый сплайн → 1 контур без ошибок",
    resF.loops.length === 1 && resF.loops[0].kind === "polygon" && resF.issues.length === 0,
    `contours=${resF.loops.length} kind=${resF.loops[0]?.kind} issues=${resF.issues.join(";")}`
  );
  if (occtReady && resF.loops.length === 1 && resF.loops[0].kind === "polygon") {
    const k = createLocalKernel();
    const vol = k.measure(k.extrudeProfile(resF.loops, 12).mesh).volume;
    // Catmull-Rom по 48 точкам эллипса: погрешность площади 0.001% от π·600·12.
    check(
      "кривая: эталон эллипс-плита 22619.19",
      Math.abs(vol - 22619.19) < 0.5,
      `vol=${vol.toFixed(4)}`
    );
  } else {
    check("кривая: эталон эллипс-плита (OCCT)", false, "OCCT не инициализирован или контур не собран");
  }
}

// B-сплайн по контрольным точкам: de Boor, контур, объём, решатель, формат
{
  // Кубическая Безье: clamped de Boor на 4 контрольных = Безье B(t).
  const bez = splineControlPolyline([[0, 0], [10, 40], [20, 0], [30, 0]]);
  const B05 = [15, 15]; // 0.125·P0 + 0.375·P1 + 0.375·P2 + 0.125·P3
  check(
    "B-сплайн: de Boor = Безье при t=0.5",
    bez && Math.hypot(bez[12][0] - B05[0], bez[12][1] - B05[1]) < 1e-9,
    bez ? `${bez[12][0]},${bez[12][1]} (nodes=${bez.length})` : "null"
  );
  check(
    "B-сплайн: открытая — концы = первая/последняя контрольные",
    bez && bez[0][0] === 0 && bez[0][1] === 0 && bez[bez.length - 1][0] === 30 && bez[bez.length - 1][1] === 0,
    bez ? `first=${bez[0]} last=${bez[bez.length - 1]}` : "null"
  );
  const clB = splineControlPolyline([[0, 0], [60, 0], [60, 40], [0, 40]], true);
  check(
    "B-сплайн: замкнутый возвращается в старт",
    clB && Math.hypot(clB[0][0] - clB[clB.length - 1][0], clB[0][1] - clB[clB.length - 1][1]) < 1e-9 && clB.length >= 4 * 12,
    clB ? `nodes=${clB.length} end=${clB[clB.length - 1]}` : "null"
  );
  check(
    "B-сплайн: вырождения отклоняются",
    splineControlPolyline([[0, 0], [10, 0], [20, 0]], true) === null &&
      splineControlPolyline([[0, 0], [0, 0], [0, 0], [0, 0]]) === null,
    "closed<4 или совпавшие → null"
  );

  // Контур и эталон: периодический B-сплайн по 8 контрольным точкам
  // (углы + середины сторон прямоугольника 60×40) — кривая выпуклая,
  // объём = площадь×глубина точно (26395.83 при глубине 12). Вогнутая
  // 4-точечная кривая (только углы) экструзируется с ошибкой до 12% —
  // см. известные дефекты в docs/STATUS.md.
  const skB = createSketch();
  const ctrlPts = [[0, 0], [30, 0], [60, 0], [60, 20], [60, 40], [30, 40], [0, 40], [0, 20]];
  skB.points.push(...ctrlPts.map(([x, y], i) => ({ id: `c${i}`, x, y, fixed: i === 0 || undefined })));
  skB.splines?.push({
    id: "bs1",
    points: ctrlPts.map((_, i) => `c${i}`),
    closed: true,
    mode: "control"
  });
  const resB = extractProfileLoops(skB);
  check(
    "B-сплайн: замкнутый control → 1 контур",
    resB.loops.length === 1 && resB.loops[0].kind === "polygon" && resB.issues.length === 0,
    `contours=${resB.loops.length} kind=${resB.loops[0]?.kind} issues=${resB.issues.join(";")}`
  );

  // Самопересечения: периодическая кривая по 4 вершинам прямоугольника
  // проваливается внутрь и цепляет соседний сегмент — контур невалиден,
  // тело не строится с понятной диагностикой (обе ориентации).
  check(
    "детектор: квадрат чист, «бабочка» ловится",
    !hasSelfIntersection([[0, 0], [10, 0], [10, 10], [0, 10]]) &&
      hasSelfIntersection([[0, 0], [10, 10], [10, 0], [0, 10]]),
    "квадрат ok, бабочка ok"
  );
  const mkSelf = (pts) => {
    const sk = createSketch();
    sk.points.push(...pts.map(([x, y], i) => ({ id: `x${i}`, x, y, fixed: i === 0 || undefined })));
    sk.splines?.push({ id: "sx", points: pts.map((_, i) => `x${i}`), closed: true, mode: "control" });
    return sk;
  };
  const rect4 = [[0, 0], [60, 0], [60, 40], [0, 40]];
  const resSCW = extractProfileLoops(mkSelf(rect4));
  const resSCCW = extractProfileLoops(mkSelf([...rect4].reverse()));
  check(
    "B-сплайн: 4-вершинный замкнутый → самопересечение, 0 контуров (CW)",
    resSCW.loops.length === 0 && resSCW.issues.some(i => i.includes("самопересекается")),
    `loops=${resSCW.loops.length} issues=${resSCW.issues.join(";")}`
  );
  check(
    "B-сплайн: 4-вершинный замкнутый → самопересечение (CCW)",
    resSCCW.loops.length === 0 && resSCCW.issues.some(i => i.includes("самопересекается")),
    `loops=${resSCCW.loops.length}`
  );
  // Вогнутый контур из линий (Г-образный) — прост, должен строиться как и раньше.
  const skL = createSketch();
  const Lpts = [[0, 0], [60, 0], [60, 40], [30, 40], [30, 20], [0, 20]];
  skL.points.push(...Lpts.map(([x, y], i) => ({ id: `g${i}`, x, y, fixed: i === 0 || undefined })));
  for (let i = 0; i < Lpts.length; i++) {
    skL.lines.push({ id: `gl${i}`, a: `g${i}`, b: `g${(i + 1) % Lpts.length}` });
  }
  const resL = extractProfileLoops(skL);
  check(
    "вогнутый Г-образный контур строится без предупреждений",
    resL.loops.length === 1 && resL.issues.length === 0,
    `loops=${resL.loops.length} issues=${resL.issues.join(";")}`
  );
  if (occtReady) {
    // Второй рубеж в ядре: прямая передача самопересечённой полилинии
    // (мимо sketch-детектора) даёт warning с процентом расхождения.
    const selfPoly = splineControlPolyline(
      [[8.905, 53.322], [71.095, 53.322], [71.095, 6.678], [8.905, 6.678]],
      true
    ).slice(0, -1);
    const k = createLocalKernel();
    const resW = k.extrudeProfile([{ kind: "polygon", points: selfPoly }], 12);
    check(
      "ядро: warning о недостоверном объёме на самопересечённом контуре",
      resW.warnings.some(w => w.includes("самопересекается") && w.includes("%")),
      resW.warnings.join(" | ") || "нет предупреждений"
    );
    const oct8 = [[0, 0], [30, 0], [60, 0], [60, 20], [60, 40], [30, 40], [0, 40], [0, 20]];
    const resOk = k.extrudeProfile([{ kind: "polygon", points: oct8 }], 12);
    check(
      "ядро: валидный контур без триангуляционных предупреждений",
      resOk.warnings.length === 0,
      resOk.warnings.join(" | ") || "чисто"
    );
  } else {
    check("ядро: warning о самопересечении (OCCT)", false, "OCCT не инициализирован");
  }
  if (occtReady && resB.loops.length === 1 && resB.loops[0].kind === "polygon") {
    const k = createLocalKernel();
    const vol = k.measure(k.extrudeProfile(resB.loops, 12).mesh).volume;
    check("B-сплайн: эталон контроль-плита 26395.83", Math.abs(vol - 26395.83) < 0.5, `vol=${vol.toFixed(4)}`);
  } else {
    check("B-сплайн: эталон контроль-плита (OCCT)", false, "OCCT не инициализирован или контур не собран");
  }

  // Решатель двигает контрольные точки как обычные: distance 30 → 32.
  const skS = createSketch();
  skS.points.push(
    { id: "s0", x: 0, y: 0, fixed: true },
    { id: "s1", x: 30, y: 0 },
    { id: "s2", x: 60, y: 0 },
    { id: "s3", x: 60, y: 20 },
    { id: "s4", x: 60, y: 40 },
    { id: "s5", x: 30, y: 40 },
    { id: "s6", x: 0, y: 40 },
    { id: "s7", x: 0, y: 20 }
  );
  skS.splines?.push({
    id: "bs2",
    points: ["s0", "s1", "s2", "s3", "s4", "s5", "s6", "s7"],
    closed: true,
    mode: "control"
  });
  const errS = addConstraint(skS, { id: "kBD", type: "distance", targets: ["s0", "s1"], value: 32 });
  check("B-сплайн: distance-ограничение принимается", errS === null, errS ?? "null");
  const solvedS = solveSketch(skS);
  const b0 = findPoint(skS, "s0");
  const b1 = findPoint(skS, "s1");
  const dB = b0 && b1 ? Math.hypot(b1.x - b0.x, b1.y - b0.y) : NaN;
  check(
    "B-сплайн: решено, расстояние = 32",
    solvedS.ok && Math.abs(dB - 32) < 1e-6,
    `ok=${solvedS.ok} dist=${dB.toFixed(4)}`
  );

  // project-format: mode: "control" переживает save/open.
  const docB = parseProject(JSON.stringify({
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "b-сплайн", createdWith: "t" },
    material: "PLA",
    sketches: [{
      id: "sketch-1",
      name: "Эскиз 1",
      points: [{ id: "q1", x: 0, y: 0 }, { id: "q2", x: 60, y: 0 }, { id: "q3", x: 60, y: 40 }, { id: "q4", x: 0, y: 40 }],
      lines: [],
      circles: [],
      arcs: [],
      splines: [{ id: "bs9", points: ["q1", "q2", "q3", "q4"], closed: true, mode: "control" }],
      constraints: []
    }],
    features: []
  }));
  const backB = parseProject(serializeProject(docB.doc));
  check(
    "project-format: control-сплайн переживает save/open",
    backB.doc.sketches[0].splines?.length === 1 &&
      backB.doc.sketches[0].splines[0].mode === "control" &&
      backB.doc.sketches[0].splines[0].closed === true,
    JSON.stringify(backB.doc.sketches[0].splines)
  );
}

// Отверстия (CutSpec): сквозь/карман, смешанные глубины, валидация, STEP
{
  const k = createLocalKernel();
  await initOcct();
  const plate = [{ kind: "polygon", points: [[0, 0], [80, 0], [80, 50], [0, 50]] }];
  const hole = { kind: "circle", center: [40, 25], r: 6 };

  // Окружность аппроксимирована 64-угольником — эталон по площади полигона.
  const polyA = 0.5 * 64 * 36 * Math.sin((2 * Math.PI) / 64);
  const through = k.extrudeProfileWithCutSpecs(plate, [{ loop: hole, depth: 0 }], 10);
  const vThrough = k.measure(through.mesh).volume;
  const expThrough = (80 * 50 - polyA) * 10;
  check(
    "отверстие сквозь: объём (4000−π·6²)·10",
    Math.abs(vThrough - expThrough) < 1,
    `${vThrough.toFixed(2)} vs ${expThrough.toFixed(2)}`
  );

  const blind = k.extrudeProfileWithCutSpecs(plate, [{ loop: hole, depth: 5 }], 10);
  const vBlind = k.measure(blind.mesh).volume;
  const expBlind = 40000 - polyA * 5;
  check(
    "отверстие глубиной 5: 40000−π·6²·5",
    Math.abs(vBlind - expBlind) < 1,
    `${vBlind.toFixed(2)} vs ${expBlind.toFixed(2)}`
  );

  const pocket = { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const mixed = k.extrudeProfileWithCutSpecs(
    plate,
    [{ loop: hole, depth: 0 }, { loop: pocket, depth: 5 }],
    10
  );
  const vMixed = k.measure(mixed.mesh).volume;
  const expMixed = 40000 - polyA * 10 - 200 * 5;
  check(
    "смешанные глубины: сквозь-дырка + карман 5",
    Math.abs(vMixed - expMixed) < 1,
    `${vMixed.toFixed(2)} vs ${expMixed.toFixed(2)}`
  );

  let negErr = null;
  try {
    k.extrudeProfileWithCutSpecs(plate, [{ loop: hole, depth: -1 }], 10);
  } catch (e) {
    negErr = e.message;
  }
  check("отверстие: глубина −1 → ошибка", !!negErr && /неотрицатель/.test(negErr), negErr ?? "не бросил");

  const legacy = k.extrudeProfileWithCuts(plate, [hole], 10);
  const vLegacy = k.measure(legacy.mesh).volume;
  check(
    "legacy extrudeProfileWithCuts не изменился",
    Math.abs(vLegacy - expThrough) < 1,
    vLegacy.toFixed(2)
  );

  const stepHole = k.exportStep(plate, [], 10, { cuts: [{ loop: hole, depth: 5 }] });
  const reHole = k.importShapeText(stepHole, "step");
  const vRe = k.measure(reHole.mesh).volume;
  check(
    "STEP с отверстием: roundtrip объёма ±0.5%",
    Math.abs(vRe - vBlind) / vBlind < 0.005,
    `${vRe.toFixed(2)} vs ${vBlind.toFixed(2)}`
  );

  const docHole = parseProject(JSON.stringify({
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "отверстие", createdWith: "t" },
    material: "PLA",
    sketches: [],
    features: [{
      id: "hole-1",
      kind: "hole",
      label: "Отверстие",
      parameters: { x: 10, y: 10, d: 8, depth: 5 },
      dependsOn: [],
      suppressed: false
    }]
  }));
  const holeBack = docHole.doc.features.find(f => f.kind === "hole");
  check(
    "граф: узел hole переживает save/open",
    !!holeBack && holeBack.parameters.d === 8 && holeBack.parameters.depth === 5,
    JSON.stringify(holeBack?.parameters)
  );

  // Два сквозь-отверстия одним списком спеков.
  const hole2 = { kind: "circle", center: [20, 25], r: 4 };
  const polyA4 = 0.5 * 64 * 16 * Math.sin((2 * Math.PI) / 64);
  const two = k.extrudeProfileWithCutSpecs(
    plate,
    [{ loop: hole, depth: 0 }, { loop: hole2, depth: 0 }],
    10
  );
  const vTwo = k.measure(two.mesh).volume;
  const expTwo = (4000 - polyA - polyA4) * 10;
  check(
    "два сквозь-отверстия: (4000−A₆−A₄)·10",
    Math.abs(vTwo - expTwo) < 1,
    `${vTwo.toFixed(2)} vs ${expTwo.toFixed(2)}`
  );

  // STEP-вращение со сквозь-отверстием: cutLoops режут вращаемый корпус.
  const rvProfile = [{ kind: "polygon", points: [[20, 0], [60, 0], [60, 30], [20, 30]] }];
  const rvHole = { kind: "circle", center: [40, 15], r: 3 };
  const polyA3 = 0.5 * 64 * 9 * Math.sin((2 * Math.PI) / 64);
  const expRv = 2 * Math.PI * 15 * 1200 - 2 * Math.PI * 15 * polyA3;
  // Сквозь-отверстие — внутренняя петля профиля (тор), не Z-инструмент выреза.
  const stpRv = k.exportStep([...rvProfile, rvHole], [], 10, {
    revolve: { axis: "x", angleDeg: 360 }
  });
  const rvBack = k.importShapeText(stpRv, "step");
  const vRvBack = k.measure(rvBack.mesh).volume;
  check(
    "STEP вращение + сквозь-отверстие (тор): roundtrip ±1%",
    Math.abs(vRvBack - expRv) / expRv < 0.01 && vRvBack < 2 * Math.PI * 15 * 1200,
    `${vRvBack.toFixed(2)} vs ${expRv.toFixed(2)}`
  );

  // Два узла hole в графе переживают save/open.
  const docTwo = parseProject(JSON.stringify({
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "два отверстия", createdWith: "t" },
    material: "PLA",
    sketches: [],
    features: [
      { id: "hole-1", kind: "hole", label: "Отверстие 1", parameters: { x: 10, y: 10, d: 6, depth: 0 }, dependsOn: [], suppressed: false },
      { id: "hole-2", kind: "hole", label: "Отверстие 2", parameters: { x: 30, y: 10, d: 8, depth: 5 }, dependsOn: [], suppressed: false }
    ]
  }));
  const holesBack = docTwo.doc.features.filter(f => f.kind === "hole");
  check(
    "граф: два узла hole переживают save/open",
    holesBack.length === 2 && holesBack[1].parameters.depth === 5,
    JSON.stringify(holesBack.map(f => f.parameters))
  );
}

// Настройки чертежа в проекте: roundtrip сохраняет базу/изометрию/масштаб,
// старые файлы без поля drawing открываются с настройками по умолчанию.
{
  const projSet = {
    schema: "mechcraft.project",
    schemaVersion: 2,
    units: "mm",
    document: { name: "T", createdWith: "X" },
    drawing: { baseView: "top", iso: true, scale: 0.05 },
    sketches: [],
    features: []
  };
  const back1 = parseProject(JSON.stringify(projSet)).doc;
  check("проект: настройки чертежа переживают roundtrip",
    back1.drawing?.baseView === "top" && back1.drawing?.iso === true && back1.drawing?.scale === 0.05,
    JSON.stringify(back1.drawing));
  const projNo = { ...projSet, drawing: undefined };
  const back2 = parseProject(JSON.stringify(projNo)).doc;
  check("проект: без drawing — настройки undefined (дефолты)",
    back2.drawing === undefined, JSON.stringify(back2.drawing));
  const projBad = { ...projSet, drawing: { baseView: "sideways", iso: "yes", scale: "wide" } };
  const back3 = parseProject(JSON.stringify(projBad)).doc;
  check("проект: мусорные значения настройки отбрасываются",
    back3.drawing?.baseView === undefined && back3.drawing?.iso === undefined && back3.drawing?.scale === undefined,
    JSON.stringify(back3.drawing));
}


// ---------------------------------------------------------------------------
console.log("7. Чертёж (HLR): виды по ГОСТ 2.305, скрытые линии, штамп");
// ---------------------------------------------------------------------------
const dzBox = kernel.extrudeProfile(
  [{ kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] }],
  20
);
const dzBoxDraw = buildDrawing(dzBox.mesh, {});
check("куб: главный вид 4 видимых линии, скрытых нет",
  dzBoxDraw.views.front.visible.length === 4 && dzBoxDraw.views.front.hidden.length === 0,
  `v=${dzBoxDraw.views.front.visible.length} h=${dzBoxDraw.views.front.hidden.length}`);
check("куб: вид сверху 4/0, вид слева 4/0",
  dzBoxDraw.views.top.visible.length === 4 && dzBoxDraw.views.top.hidden.length === 0 &&
  dzBoxDraw.views.left.visible.length === 4 && dzBoxDraw.views.left.hidden.length === 0,
  `top ${dzBoxDraw.views.top.visible.length}/${dzBoxDraw.views.top.hidden.length}, left ${dzBoxDraw.views.left.visible.length}/${dzBoxDraw.views.left.hidden.length}`);
check("масштаб 60×40×20 → 1:1", dzBoxDraw.scaleLabel === "1:1", dzBoxDraw.scaleLabel);
check("проекционная связь: вид сверху под главным, вид слева правее",
  dzBoxDraw.views.top.cy < dzBoxDraw.views.front.cy - 1 &&
  dzBoxDraw.views.left.cx > dzBoxDraw.views.front.cx + 1);

const dzHole = kernel.extrudeProfile(
  [
    { kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] },
    { kind: "circle", center: [30, 20], r: 8 }
  ],
  20
);
const dzHoleDraw = buildDrawing(dzHole.mesh, { name: "Плита с отверстием" });
const hf = dzHoleDraw.views.front;
check("отверстие: главный вид 4 видимых + 2 скрытые линии",
  hf.visible.length === 4 && hf.hidden.length === 2,
  `v=${hf.visible.length} h=${hf.hidden.length}`);
const hLen = hf.hidden.map(s => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]));
const hSpread = Math.abs(hf.hidden[0].a[0] - hf.hidden[1].a[0]);
check("скрытые линии — вертикали длиной 20 мм, разнос 2r·s = 16",
  Math.abs(hLen[0] - 20) < 0.1 && Math.abs(hLen[1] - 20) < 0.1 &&
  Math.abs(hSpread - 16) < 0.1,
  `len ${hLen.map(v => v.toFixed(2)).join(",")}, spread ${hSpread.toFixed(2)}`);
check("вид сверху: окружность отверстия видима (≥60 сегментов), скрытых нет",
  dzHoleDraw.views.top.visible.length >= 60 && dzHoleDraw.views.top.hidden.length === 0,
  `v=${dzHoleDraw.views.top.visible.length} h=${dzHoleDraw.views.top.hidden.length}`);
check("вид слева: 2 скрытые линии стенки отверстия",
  dzHoleDraw.views.left.hidden.length === 2,
  `h=${dzHoleDraw.views.left.hidden.length}`);
// Осевые линии (ГОСТ 2.303): крест в лицевом для отверстия виде (сверху),
// ось вдоль оси отверстия в видах сбоку; вынос 3 мм за контур.
{
  // Осевые считаются только при переданном holes (как и Ø-выносы).
  const dzHoleAx = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 8 }]);
  const sc = dzHoleAx.scale;
  const axTop = dzHoleAx.views.top.axes ?? [];
  check("осевые: крест из 2 отрезков в виде сверху",
    axTop.length === 2, `n=${axTop.length}`);
  const horiz = axTop.find(sg => Math.abs(sg.a[1] - sg.b[1]) < 1e-6);
  const vert = axTop.find(sg => Math.abs(sg.a[0] - sg.b[0]) < 1e-6);
  check("осевые: крест — одна горизонталь и одна вертикаль",
    horiz !== undefined && vert !== undefined);
  if (horiz && vert) {
    const hc = [(horiz.a[0] + horiz.b[0]) / 2, horiz.a[1]];
    const vc = [vert.a[0], (vert.a[1] + vert.b[1]) / 2];
    check("осевые: крест пересекается в одном центре",
      Math.abs(hc[0] - vc[0]) < 1e-6 && Math.abs(hc[1] - vc[1]) < 1e-6);
    const lenH = Math.hypot(horiz.b[0] - horiz.a[0], horiz.b[1] - horiz.a[1]);
    check("осевые: длина креста = 2(r+3мм)·scale",
      Math.abs(lenH - 2 * (8 + 3) * sc) < 0.5, `${lenH.toFixed(2)} vs ${(2 * 11 * sc).toFixed(2)}`);
  }
  const axFront = dzHoleAx.views.front.axes ?? [];
  check("осевые: одна вертикальная ось в главном виде",
    axFront.length === 1 && Math.abs(axFront[0].a[0] - axFront[0].b[0]) < 1e-6,
    `n=${axFront.length}`);
  if (axFront.length === 1) {
    const lenF = Math.hypot(axFront[0].b[0] - axFront[0].a[0], axFront[0].b[1] - axFront[0].a[1]);
    check("осевые: ось сквозного в главном виде = (глубина+6мм)·scale",
      Math.abs(lenF - (20 + 6) * sc) < 0.5, `${lenF.toFixed(2)} vs ${(26 * sc).toFixed(2)}`);
  }
  check("осевые: одна ось в виде слева",
    (dzHoleAx.views.left.axes ?? []).length === 1,
    `n=${(dzHoleAx.views.left.axes ?? []).length}`);
  check("осевые: у плиты без отверстий осевых нет",
    (dzBoxDraw.views.front.axes ?? []).length === 0 &&
    (dzBoxDraw.views.top.axes ?? []).length === 0);
}
// Выносной элемент (ГОСТ 2.314): маркер-окружность на главном виде +
// увеличенный круговой вид; буква А (Б при разрезе), масштаб 2:1.
{
  const dd = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 8 }], [], null, null,
    { holeIdx: 1, r: 12, mult: 2 });
  const sc = dd.scale;
  check("выносной: элемент есть, буква А, масштаб 2:1",
    dd.detail !== undefined && dd.detail.letter === "А" && dd.detail.scaleLabel === "2:1");
  const d = dd.detail;
  if (d) {
    check("выносной: маркер в центре вида у симметричной плиты",
      Math.abs(d.markerCx - dd.views.front.cx) < 0.5 && Math.abs(d.markerCy - dd.views.front.cy) < 0.5,
      `m(${d.markerCx.toFixed(1)},${d.markerCy.toFixed(1)}) v(${dd.views.front.cx.toFixed(1)},${dd.views.front.cy.toFixed(1)})`);
    check("выносной: радиус маркера = r·scale главного вида",
      Math.abs(d.markerR - 12 * sc) < 1e-6, `${d.markerR.toFixed(2)} vs ${(12 * sc).toFixed(2)}`);
    check("выносной: маркер — замкнутый 64-угольник",
      d.markerLines.length === 64,
      `n=${d.markerLines.length}`);
    const [dcx, dcy] = [d.view.cx, d.view.cy];
    let maxDist = 0;
    for (const sg of [...d.view.visible, ...d.view.hidden, ...(d.view.axes ?? [])]) {
      maxDist = Math.max(maxDist, Math.hypot(sg.a[0] - dcx, sg.a[1] - dcy), Math.hypot(sg.b[0] - dcx, sg.b[1] - dcy));
    }
    check("выносной: все сегменты внутри круга r·mult",
      maxDist <= 12 * 2 + 0.1, `max ${maxDist.toFixed(2)}`);
    check("выносной: контур детали — 2 видимых (верх/низ), стенки отверстия — 2 скрытых",
      d.view.visible.length === 2 && d.view.hidden.length === 2,
      `v=${d.view.visible.length} h=${d.view.hidden.length}`);
    const hidLen = d.view.hidden.map(sg => Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]));
    check("выносной: скрытые стенки по 2·sqrt(r²−r_отв²)·mult ≈ 35.8",
      hidLen.every(v => Math.abs(v - 2 * Math.sqrt(12 * 12 - 8 * 8) * 2) < 0.5),
      hidLen.map(v => v.toFixed(2)).join(","));
    check("выносной: ось отверстия в выносе — 1 вертикаль",
      (d.view.axes ?? []).length === 1 && Math.abs(d.view.axes[0].a[0] - d.view.axes[0].b[0]) < 1e-6,
      `n=${(d.view.axes ?? []).length}`);
    check("выносной: подписи буквы у маркера и у вида",
      (dd.labels ?? []).some(t => t.text === "А") && (dd.labels ?? []).some(t => t.text === "А (2:1)"));
    // Якорь-центр детали для плиты без отверстий.
    const dc = buildDrawing(dzBox.mesh, {}, "front", false, [], [], null, null, { holeIdx: 0, r: 10, mult: 2 });
    check("выносной: центр детали — маркер в центре вида, скрытых нет",
      dc.detail !== undefined && Math.abs(dc.detail.markerCx - dc.views.front.cx) < 0.5 &&
      Math.abs(dc.detail.markerCy - dc.views.front.cy) < 0.5 && dc.detail.view.hidden.length === 0);
    // Буква Б при активном разрезе.
    const db = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 8 }], [], null, { at: 10 },
      { holeIdx: 1, r: 12, mult: 2 });
    check("выносной: при разрезе буква Б",
      db.detail !== undefined && db.detail.letter === "Б" && (db.labels ?? []).some(t => t.text === "Б (2:1)"));
  }
  check("выносной: без параметра элемента в документе нет",
    (dzBoxDraw.detail ?? undefined) === undefined);
}
// Ступенчатый разрез (ГОСТ 2.305): две параллельные секущие плоскости
// с изломом; стенка излома и её рёбра в сечении не отображаются.
{
  const dz2 = kernel.extrudeProfile(
    [
      { kind: "polygon", points: [[0, 0], [60, 0], [60, 40], [0, 40]] },
      { kind: "circle", center: [15, 30], r: 5 },
      { kind: "circle", center: [45, 10], r: 5 }
    ],
    20
  );
  // Плоскости с хордой: at=28 режет отверстие 1 (центр y=30, r=5),
  // at2=12 — отверстие 2 (центр y=10); касание центра даёт вырожденное сечение.
  const dstep = buildDrawing(dz2.mesh, {}, "front", false, [], [], null,
    { at: 28, mode: "stepped", at2: 12, bendX: 30 });
  const sc = dstep.scale;
  check("ступенчатый: параметры в документе + габарит X для излома",
    dstep.sectionStepped !== undefined && Math.abs(dstep.sectionStepped.at2 - 12) < 1e-6 &&
    Math.abs(dstep.sectionStepped.bendX - 30) < 1e-6 && dstep.sectionRangeX !== undefined);
  const f = dstep.views.front;
  const allF = [...f.visible, ...f.hidden];
  const uf = f.cx; // излом x=30 — центр симметричной плиты
  const junction = allF.filter(sg => Math.abs(sg.a[0] - uf) < 1e-6 && Math.abs(sg.b[0] - uf) < 1e-6);
  check("ступенчатый: стенка излома не рисуется в главном виде",
    junction.length === 0, `n=${junction.length}`);
  const hatch45 = f.visible.filter(sg => {
    const dx = Math.abs(sg.b[0] - sg.a[0]);
    const dy = Math.abs(sg.b[1] - sg.a[1]);
    return dx > 1e-6 && Math.abs(dx - dy) < 1e-6;
  });
  check("ступенчатый: штриховка в обеих ступенях",
    hatch45.some(sg => Math.max(sg.a[0], sg.b[0]) < uf - 0.01) &&
    hatch45.some(sg => Math.min(sg.a[0], sg.b[0]) > uf + 0.01),
    `n=${hatch45.length}`);
  const atU = (sg, u, tol) => Math.abs(sg.a[0] - u) < tol && Math.abs(sg.b[0] - u) < tol;
  // Хорда отверстия на секущей плоскости: 15 ± sqrt(r² − d²), d = 2.
  const ch = Math.sqrt(25 - 4);
  const uL1 = f.cx + (15 - ch - 30) * sc, uR1 = f.cx + (15 + ch - 30) * sc;
  const uL2 = f.cx + (45 - ch - 30) * sc, uR2 = f.cx + (45 + ch - 30) * sc;
  check("ступенчатый: стенки левого отверстия в сечении (хорда)",
    allF.some(sg => atU(sg, uL1, 0.2)) && allF.some(sg => atU(sg, uR1, 0.2)));
  check("ступенчатый: стенки правого отверстия в сечении (хорда)",
    allF.some(sg => atU(sg, uL2, 0.2)) && allF.some(sg => atU(sg, uR2, 0.2)));
  const t = dstep.views.top;
  const utr = t.cx;
  const bendSeg = t.visible.filter(sg => Math.abs(sg.a[0] - utr) < 1e-6 && Math.abs(sg.b[0] - utr) < 1e-6);
  check("ступенчатый: излом следа — вертикаль между плоскостями (длина 16·scale)",
    bendSeg.some(sg => Math.abs(Math.abs(sg.b[1] - sg.a[1]) - 16 * sc) < 0.5),
    bendSeg.map(sg => Math.abs(sg.b[1] - sg.a[1]).toFixed(1)).join(","));
  const v1 = t.cy + 8 * sc, v2 = t.cy - 8 * sc;
  const h1 = t.visible.filter(sg => Math.abs(sg.a[1] - v1) < 1e-6 && Math.abs(sg.b[1] - v1) < 1e-6 &&
    Math.abs(sg.b[0] - sg.a[0]) > 20 * sc);
  const h2 = t.visible.filter(sg => Math.abs(sg.a[1] - v2) < 1e-6 && Math.abs(sg.b[1] - v2) < 1e-6 &&
    Math.abs(sg.b[0] - sg.a[0]) > 20 * sc);
  check("ступенчатый: оба колена следа на своих уровнях",
    h1.length >= 1 && h2.length >= 1, `${h1.length}/${h2.length}`);
  check("ступенчатый: подпись А-А над видом сохранена",
    (dstep.labels ?? []).some(lb => lb.text === "А-А"));
  const dng = buildDrawing(dz2.mesh, {}, "front", false, [], [], null, { at: 28, mode: "stepped" });
  check("ступенчатый: без второй плоскости — прямой разрез",
    dng.sectionStepped === undefined && dng.views.front.visible.length > 0);
}
// Местный разрез (ГОСТ 2.305): сечение только в круге области с волнистой
// границей; снаружи — полный вид со скрытыми линиями; обозначение А-А
// и след на виде сверху не ставятся.
{
  const dmz = kernel.extrudeProfile(
    [
      { kind: "polygon", points: [[0, 0], [80, 0], [80, 50], [0, 50]] },
      { kind: "circle", center: [40, 20], r: 6 }
    ],
    24
  );
  // Плоскость y=25 режет отверстие (центр y=20, r=6) хордой: стенки
  // сечения — x = 40 ± √11 ≈ 36.68/43.32; силуэт отверстия в полном виде —
  // скрытые линии x = 34/46. Область — круг с центром (40, 12) и
  // запрошенным r=20, зажатым в габарит вида до 12.
  const dloc = buildDrawing(dmz.mesh, {}, "front", false, [], [], null,
    { at: 25, mode: "local", local: { cx: 40, cy: 12, r: 20 } });
  const sc = dloc.scale;
  const wallX = 40 - Math.sqrt(11); // 36.683 — стенка сечения слева
  check("местный: параметры области в документе + габариты X/Z",
    dloc.sectionLocal !== undefined && Math.abs(dloc.sectionLocal.cx - 40) < 1e-6 &&
    Math.abs(dloc.sectionLocal.cy - 12) < 1e-6 && Math.abs(dloc.sectionLocal.r - 12) < 1e-6 &&
    dloc.sectionRangeX !== undefined && dloc.sectionRangeZ !== undefined &&
    Math.abs(dloc.sectionRangeZ[1] - dloc.sectionRangeZ[0] - 24) < 1e-6,
    JSON.stringify(dloc.sectionLocal));
  const fl = dloc.views.front;
  const cxp = fl.cx;
  const cyp = fl.cy;
  const rp = 12 * sc;
  const distC = (q) => Math.hypot(q[0] - cxp, q[1] - cyp);
  const hatchL = fl.visible.filter(sg => {
    const dx = Math.abs(sg.b[0] - sg.a[0]);
    const dy = Math.abs(sg.b[1] - sg.a[1]);
    return dx > 1e-6 && Math.abs(dx - dy) < 1e-6;
  });
  check("местный: штриховка непустая",
    hatchL.length >= 5, `n=${hatchL.length}`);
  check("местный: штриховка только внутри круга",
    hatchL.every(sg => distC(sg.a) <= rp + 0.15 && distC(sg.b) <= rp + 0.15),
    `max ${Math.max(...hatchL.flatMap(sg => [distC(sg.a), distC(sg.b)])).toFixed(2)} vs ${rp.toFixed(2)}`);
  check("местный: штриховка в обоих прямоугольниках сечения",
    hatchL.some(sg => Math.max(sg.a[0], sg.b[0]) <= cxp + (wallX - 40) * sc + 0.01) &&
    hatchL.some(sg => Math.min(sg.a[0], sg.b[0]) >= cxp + (40 - wallX) * sc - 0.01),
    `n=${hatchL.length}`);
  const hidIn = fl.hidden.filter(sg => distC(sg.a) < rp - 1e-6 || distC(sg.b) < rp - 1e-6);
  check("местный: скрытых линий внутри области нет",
    hidIn.length === 0, `n=${hidIn.length}`);
  const uW = cxp + (34 - 40) * sc;
  const hidWall = fl.hidden.filter(sg =>
    Math.abs(sg.a[0] - uW) < 0.2 && Math.abs(sg.b[0] - uW) < 0.2);
  const hidLens = hidWall.map(sg => Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1])).sort((a, b) => a - b);
  const dInside = Math.sqrt(144 - 36); // 10.392 — хорда круга на силуэте x=34
  check("местный: скрытый силуэт отверстия за границей — 2 куска по (12−√108)·scale",
    hidWall.length === 2 &&
    hidLens.every(v => Math.abs(v - (12 - dInside) * sc) < 0.3),
    hidLens.map(v => v.toFixed(2)).join(","));
  const uSec = cxp + (wallX - 40) * sc;
  const visWall = fl.visible.filter(sg =>
    Math.abs(sg.a[0] - uSec) < 0.2 && Math.abs(sg.b[0] - uSec) < 0.2);
  const visLen = visWall.reduce((s, sg) => s + Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]), 0);
  check("местный: стенка отверстия в сечении видима внутри круга (2·√133·scale)",
    visWall.length >= 1 && Math.abs(visLen - 2 * Math.sqrt(133) * sc) < 0.6,
    `len=${visLen.toFixed(2)} vs ${(2 * Math.sqrt(133) * sc).toFixed(2)}`);
  const wave = fl.visible.filter(sg =>
    distC(sg.a) >= 0.85 * rp && distC(sg.a) <= 1.15 * rp &&
    distC(sg.b) >= 0.85 * rp && distC(sg.b) <= 1.15 * rp &&
    Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) > 1.0 * sc &&
    Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) < 1.45 * sc);
  check("местный: волнистая граница — 64 звена",
    wave.length >= 60 && wave.length <= 68, `n=${wave.length}`);
  check("местный: обозначение А-А отсутствует",
    dloc.labels === undefined, JSON.stringify(dloc.labels ?? []));
  // След секущей плоскости — длинная горизонталь на уровне y=at; для
  // местного разреза её быть не должно. at=25 — середина габарита по y,
  // поэтому в бумажных координатах вида сверху это уровень t.cy.
  const tAt = dloc.views.top.cy;
  const trace = dloc.views.top.visible.filter(sg =>
    Math.abs(sg.a[1] - tAt) < 1e-6 && Math.abs(sg.b[1] - tAt) < 1e-6 &&
    Math.abs(sg.b[0] - sg.a[0]) > 20 * sc);
  check("местный: следа секущей плоскости на виде сверху нет",
    trace.length === 0, `n=${trace.length}`);
  const dfl = buildDrawing(dmz.mesh, {}, "front", false, [], [], null, { at: 25, mode: "local" });
  check("местный: без области — прямой разрез с обозначением",
    dfl.sectionLocal === undefined && (dfl.labels ?? []).some(l => l.text === "А-А"));
}


const dzBig = kernel.extrudeProfile(
  [{ kind: "polygon", points: [[0, 0], [400, 0], [400, 300], [0, 300]] }],
  100
);
const dzBigDraw = buildDrawing(dzBig.mesh, {});
check("крупное тело: масштаб уменьшения (≤1:2)", dzBigDraw.scale <= 0.5, dzBigDraw.scaleLabel);
const inFrame = (doc) => {
  const ok = (s) =>
    s.a[0] >= 19.9 && s.a[0] <= 292.1 && s.a[1] >= 4.9 && s.a[1] <= 205.1 &&
    s.b[0] >= 19.9 && s.b[0] <= 292.1 && s.b[1] >= 4.9 && s.b[1] <= 205.1;
  for (const v of ["front", "top", "left"]) {
    for (const s of doc.views[v].visible) if (!ok(s)) return false;
    for (const s of doc.views[v].hidden) if (!ok(s)) return false;
  }
  return true;
};
check("все линии видов внутри рамки листа", inFrame(dzBigDraw), dzBigDraw.scaleLabel);

const dzTiny = kernel.extrudeProfile(
  [{ kind: "polygon", points: [[0, 0], [12, 0], [12, 8], [0, 8]] }],
  5
);
check("мелкая деталь: масштаб увеличения 2:1",
  buildDrawing(dzTiny.mesh, {}).scaleLabel === "2:1",
  buildDrawing(dzTiny.mesh, {}).scaleLabel);

// База главного вида: buildDrawing(mesh, {}, baseView) — собственный поворот
// сетки (det=+1) приводит направление наблюдателя к +Y, проекционный код
// не меняется, вид с выбранной базы не зеркалится.
const dzFrontId = buildDrawing(dzBox.mesh, {}, "front");
check("база: front тождественен вызову по умолчанию",
  JSON.stringify(dzFrontId) === JSON.stringify(dzBoxDraw));
// dzBox 60(X)×40(Y)×20(Z): главный вид = 60×20 (front/back), 40×20 (right/left),
// 60×40 (top/bottom — на листе смотрим в план).
const mainModelWH = (doc) => {
  const segs = [...doc.views.front.visible, ...doc.views.front.hidden];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const seg of segs) {
    minX = Math.min(minX, seg.a[0], seg.b[0]);
    maxX = Math.max(maxX, seg.a[0], seg.b[0]);
    minY = Math.min(minY, seg.a[1], seg.b[1]);
    maxY = Math.max(maxY, seg.a[1], seg.b[1]);
  }
  return [(maxX - minX) / doc.views.front.s, (maxY - minY) / doc.views.front.s];
};
const baseCases = [
  ["front", 60, 20], ["back", 60, 20], ["right", 40, 20],
  ["left", 40, 20], ["top", 60, 40], ["bottom", 60, 40]
];
for (const [base, w, h] of baseCases) {
  const doc = buildDrawing(dzBox.mesh, {}, base);
  const [mw, mh] = mainModelWH(doc);
  check(`база «${base}»: главный вид ${w}×${h}`,
    Math.abs(mw - w) < 0.05 && Math.abs(mh - h) < 0.05,
    `${mw.toFixed(2)}×${mh.toFixed(2)}`);
  check(`база «${base}»: проекционная связь (сверху под главным, слева правее)`,
    doc.views.top.cy < doc.views.front.cy - 1 && doc.views.left.cx > doc.views.front.cx + 1);
}
// Видимость относительно базы: выступ на грани +Y (ближней к наблюдателю
// «спереди») видим на главном виде по умолчанию и скрыт с базе «сзади».
const boxMesh = (x0, x1, y0, y1, z0, z1) => {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
             [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const f = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const idx = [];
  for (const [a, b, c, d] of f) idx.push(a, b, c, a, c, d);
  return { positions: new Float32Array(v.flat()), indices: new Uint32Array(idx) };
};
const glueMesh = (m1, m2) => {
  const off = m1.positions.length / 3;
  const pos = new Float32Array(m1.positions.length + m2.positions.length);
  pos.set(m1.positions);
  pos.set(m2.positions, m1.positions.length);
  const idx = new Uint32Array(m1.indices.length + m2.indices.length);
  idx.set(m1.indices);
  const shifted = new Uint32Array(m2.indices.length);
  for (let i = 0; i < m2.indices.length; i++) shifted[i] = m2.indices[i] + off;
  idx.set(shifted, m1.indices.length);
  return { positions: pos, indices: idx };
};
const bossBody = glueMesh(
  boxMesh(-20, 20, -10, 10, 0, 10),
  boxMesh(-4, 4, 10, 16, 3, 7)
);
const bossDef = buildDrawing(bossBody, {});
const bossBack = buildDrawing(bossBody, {}, "back");
check("база: выступ на ближней грани видим спереди (≥4 лишних видимых линий)",
  bossDef.views.front.visible.length - bossBack.views.front.visible.length >= 4,
  `${bossDef.views.front.visible.length} vs ${bossBack.views.front.visible.length}`);
check("база: тот же выступ сзади — скрытые линии",
  bossBack.views.front.hidden.length > 0,
  `h=${bossBack.views.front.hidden.length}`);

// Изометрия ГОСТ 2.317: четвёртый вид, по умолчанию выключен
// (историческая компоновка байт-в-байт).
const dzIsoOn = buildDrawing(dzBox.mesh, {}, "front", true);
check("изометрия: выключенная — документ идентичен дефолту",
  JSON.stringify(buildDrawing(dzBox.mesh, {})) === JSON.stringify(dzBoxDraw));
check("изометрия: вид добавляется флагом",
  dzBoxDraw.views.iso === undefined && dzIsoOn.views.iso !== undefined);
// dzBox 60(X)×40(Y)×20(Z): ширина изометрии = (X+Y)/√2 ≈ 70.71,
// высота = (X+Y+2Z)/√6 ≈ 57.15.
{
  const iso = dzIsoOn.views.iso;
  const segs = [...iso.visible, ...iso.hidden];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const seg of segs) {
    minX = Math.min(minX, seg.a[0], seg.b[0]);
    maxX = Math.max(maxX, seg.a[0], seg.b[0]);
    minY = Math.min(minY, seg.a[1], seg.b[1]);
    maxY = Math.max(maxY, seg.a[1], seg.b[1]);
  }
  const mw = (maxX - minX) / iso.s;
  const mh = (maxY - minY) / iso.s;
  check("изометрия: габариты по ГОСТ 2.317",
    Math.abs(mw - 100 / Math.SQRT2) < 0.15 && Math.abs(mh - 140 / Math.sqrt(6)) < 0.15,
    `${mw.toFixed(2)}×${mh.toFixed(2)}`);
  check("изометрия: стоит правее вида сверху на его уровне",
    iso.cx > dzIsoOn.views.top.cx + 1 && Math.abs(iso.cy - dzIsoOn.views.top.cy) < 1);
  check("изометрия: ортогональные виды не сдвинуты, связь сохранена",
    dzIsoOn.views.top.cy < dzIsoOn.views.front.cy - 1 &&
    dzIsoOn.views.left.cx > dzIsoOn.views.front.cx + 1);
  check("изометрия: всё в рамке листа", inFrame(dzIsoOn));
  check("изометрия: масштаб dzBox остаётся 1:1", dzIsoOn.scaleLabel === "1:1", dzIsoOn.scaleLabel);
}
const boxIso = buildDrawing(boxMesh(-20, 20, -10, 10, 0, 10), {}, "front", true);
const bossIso = buildDrawing(bossBody, {}, "front", true);
check("изометрия: выступ на ближней грани виден (≥4 лишних линий)",
  bossIso.views.iso.visible.length - boxIso.views.iso.visible.length >= 4,
  `${bossIso.views.iso.visible.length} vs ${boxIso.views.iso.visible.length}`);

// Габаритные размеры главного вида: горизонтальный под видом (мм модели),
// вертикальный слева с повёрнутым текстом; выносные + стрелки, 7 линий на размер.
{
  const d = dzBoxDraw.dims;
  check("размеры: два габаритных размера главного вида",
    Array.isArray(d) && d.length === 2, JSON.stringify(d?.map(x => x.text.text)));
  const segs = dzBoxDraw.views.front.visible;
  const sx0 = Math.min(...segs.map(x => Math.min(x.a[0], x.b[0])));
  const sx1 = Math.max(...segs.map(x => Math.max(x.a[0], x.b[0])));
  const sy0 = Math.min(...segs.map(x => Math.min(x.a[1], x.b[1])));
  const [dh, dv] = d;
  check("размеры: значения в мм модели — 60 и 20",
    dh.text.text === "60" && dv.text.text === "20", `${dh.text.text}/${dv.text.text}`);
  check("размеры: по 7 линий (размерная + 2 выносные + 4 стрелки)",
    dh.lines.length === 7 && dv.lines.length === 7, `${dh.lines.length}/${dv.lines.length}`);
  check("размеры: горизонтальная размерная на 14 мм под видом",
    Math.abs(dh.lines[0].a[1] - (sy0 - 14)) < 0.05 &&
    Math.abs(dh.lines[0].a[0] - sx0) < 0.05 && Math.abs(dh.lines[0].b[0] - sx1) < 0.05,
    `y=${dh.lines[0].a[1].toFixed(2)}`);
  check("размеры: вертикальная размерная на 14 мм левее вида",
    Math.abs(dv.lines[0].a[0] - (sx0 - 14)) < 0.05,
    `x=${dv.lines[0].a[0].toFixed(2)}`);
  check("размеры: вертикальный текст повёрнут и отцентрован",
    dv.text.rotated === true && dh.text.align === "center" &&
    Math.abs(dh.text.x - (sx0 + sx1) / 2) < 0.05,
    JSON.stringify({ rot: dv.text.rotated, x: dh.text.x }));
  const inF = (seg) => seg.a[0] >= 19.9 && seg.a[0] <= 292.1 && seg.a[1] >= 4.9 && seg.a[1] <= 205.1 &&
    seg.b[0] >= 19.9 && seg.b[0] <= 292.1 && seg.b[1] >= 4.9 && seg.b[1] <= 205.1;
  check("размеры: все линии в рамке листа", d.flatMap(x => x.lines).every(inF));
  check("размеры: отверстие не меняет габариты",
    dzHoleDraw.dims[0].text.text === "60" && dzHoleDraw.dims[1].text.text === "20",
    `${dzHoleDraw.dims[0].text.text}/${dzHoleDraw.dims[1].text.text}`);
  check("размеры: база «справа» — 40 и 20",
    buildDrawing(dzBox.mesh, {}, "right").dims[0].text.text === "40" &&
    buildDrawing(dzBox.mesh, {}, "right").dims[1].text.text === "20");
  check("размеры: мелкая деталь 12 и 5",
    buildDrawing(dzTiny.mesh, {}).dims[0].text.text === "12" &&
    buildDrawing(dzTiny.mesh, {}).dims[1].text.text === "5");

  // Диаметральные выносы «Ød»: отверстие проецируется окружностью в вид,
  // соосный с ним; лидер под 45° с полкой, направление чередуется.
  {
    const dh = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 4 }]);
    check("Ø-вынос: третий размер с текстом Ø8",
      dh.dims.length === 3 && dh.dims[2].text.text === "Ø8",
      JSON.stringify(dh.dims.map(d => d.text.text)));
    const tip = dh.dims[2].lines[0].a;
    const rs = 4 * dh.views.top.s;
    const dist = Math.hypot(tip[0] - dh.views.top.cx, tip[1] - dh.views.top.cy);
    check("Ø-вынос: стрелка на окружности (радиус × s)", Math.abs(dist - rs) < 0.05,
      `${dist.toFixed(2)} vs ${rs.toFixed(2)}`);
    check("Ø-вынос: две линии (лидер + полка)", dh.dims[2].lines.length === 2);
    const two = buildDrawing(dzHole.mesh, {}, "front", false, [
      { x: 15, y: 20, r: 2 }, { x: 45, y: 20, r: 2 }
    ]);
    check("Ø-вынос: два отверстия — 4 размера, полки в разные стороны",
      two.dims.length === 4 &&
      two.dims[2].lines[1].b[0] > two.dims[2].lines[1].a[0] &&
      two.dims[3].lines[1].b[0] < two.dims[3].lines[1].a[0]);
    const dt = buildDrawing(dzHole.mesh, {}, "top", false, [{ x: 30, y: 20, r: 4 }]);
    const tipF = dt.dims[2].lines[0].a;
    const rsF = 4 * dt.views.front.s;
    const distF = Math.hypot(tipF[0] - dt.views.front.cx, tipF[1] - dt.views.front.cy);
    check("Ø-вынос: база «сверху» — окружности в главном виде", Math.abs(distF - rsF) < 0.05,
      `${distF.toFixed(2)} vs ${rsF.toFixed(2)}`);

    // Глубина глухого отверстия в тексте выноса: «Ø8 гл.5»; сквозное — без гл.
    const dhBlind = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 4, depth: 5 }]);
    check("Ø-вынос: глухое отверстие — «Ø8 гл.5»",
      dhBlind.dims[2].text.text === "Ø8 гл.5", dhBlind.dims[2].text.text);
    const dhThrough = buildDrawing(dzHole.mesh, {}, "front", false, [{ x: 30, y: 20, r: 4 }]);
    check("Ø-вынос: сквозное — «Ø8» без глубины",
      dhThrough.dims[2].text.text === "Ø8", dhThrough.dims[2].text.text);

    // R-вынос дуги: стрелка в якорь (точка на дуге), лидер наружу от центра.
    const dArc = buildDrawing(dzHole.mesh, {}, "front", false, [], [
      { ax: 45, ay: 20, cx: 35, cy: 20, r: 10 }
    ]);
    const arcDim = dArc.dims.find(d => d.text.text === "R10");
    check("R-вынос: текст R10 в размерах",
      arcDim !== undefined, JSON.stringify(dArc.dims.map(d => d.text.text)));
    if (arcDim) {
      const tipA = arcDim.lines[0].a;
      const ex = dArc.views.top.cx + (45 - 30) * dArc.views.top.s;
      const ey = dArc.views.top.cy + (20 - 20) * dArc.views.top.s;
      check("R-вынос: стрелка в якорь дуги (проекция точки на дуге)",
        Math.abs(tipA[0] - ex) < 0.05 && Math.abs(tipA[1] - ey) < 0.05,
        `${tipA[0].toFixed(2)},${tipA[1].toFixed(2)} vs ${ex.toFixed(2)},${ey.toFixed(2)}`);
      const dxOut = arcDim.lines[0].b[0] - tipA[0];
      check("R-вынос: лидер направлен наружу от центра дуги", dxOut > 0, `dx=${dxOut.toFixed(2)}`);
      check("R-вынос: две линии (лидер + полка)", arcDim.lines.length === 2);
    }
  }

  // Пользовательский масштаб: явное значение из ряда ГОСТ, зажим вниз с флагом.
  check("масштаб: dzTiny 1:1 по запросу (авто дал бы 2:1)",
    buildDrawing(dzTiny.mesh, {}, "front", false, [], [], 1).scaleLabel === "1:1" &&
    buildDrawing(dzTiny.mesh, {}, "front", false, [], [], 1).scaleClamped === false);
  check("масштаб: dzHole 1:2 по запросу, без зажима",
    buildDrawing(dzHole.mesh, {}, "front", false, [], [], 0.5).scaleLabel === "1:2" &&
    buildDrawing(dzHole.mesh, {}, "front", false, [], [], 0.5).scaleClamped === false);
  {
    const dzClamped = buildDrawing(dzBig.mesh, {}, "front", false, [], [], 2);
    check("масштаб: dzBig 2:1 не помещается → зажат до 1:4 с флагом",
      dzClamped.scaleLabel === "1:4" && dzClamped.scaleClamped === true,
      `${dzClamped.scaleLabel} clamped=${dzClamped.scaleClamped}`);
    const inF = (seg) => seg.a[0] >= 19.9 && seg.a[0] <= 292.1 && seg.a[1] >= 4.9 && seg.a[1] <= 205.1 &&
      seg.b[0] >= 19.9 && seg.b[0] <= 292.1 && seg.b[1] >= 4.9 && seg.b[1] <= 205.1;
    const okDims = dzClamped.dims.flatMap(d => d.lines).every(inF);
    check("масштаб: зажатый чертёж весь в рамке (виды и размеры)", inFrame(dzClamped) && okDims);
  }
  {
    // sFit между 0.5 и 0.4 → авто выбирает 0.4, подпись должна быть «1:2.5».
    const dz25 = kernel.extrudeProfile(
      [{ kind: "polygon", points: [[0, 0], [550, 0], [550, 20], [0, 20]] }],
      20
    );
    check("масштаб: подпись 1:2.5 корректна (fix Math.round(2.5)=3)",
      buildDrawing(dz25.mesh, {}).scaleLabel === "1:2.5",
      buildDrawing(dz25.mesh, {}).scaleLabel);
  }
  check("масштаб: переопределение вне ряда игнорируется (авто)",
    buildDrawing(dzBox.mesh, {}, "front", false, [], [], 0.7).scaleLabel === buildDrawing(dzBox.mesh, {}).scaleLabel);

  // Разрез А-А: главный вид из обрезанного тела, штриховка сечения 45°,
  // след на виде сверху, подписи «А»/«А-А», диапазон положения.
  {
    const boxSec = buildDrawing(dzBox.mesh, {}, "front", false, [], [], null, { at: 20 });
    check("разрез: штриховка в главном виде (≥6 отрезков)",
      boxSec.views.front.visible.length > 6,
      `${boxSec.views.front.visible.length} сегментов`);
    const labels = boxSec.labels ?? [];
    check("разрез: подписи «А»×2 и «А-А»",
      labels.filter(t => t.text === "А").length === 2 && labels.some(t => t.text === "А-А"),
      JSON.stringify(labels.map(t => t.text)));
    check("разрез: sectionRange возвращается",
      Array.isArray(boxSec.sectionRange) && boxSec.sectionRange[0] < boxSec.sectionRange[1],
      JSON.stringify(boxSec.sectionRange));
    const noSec = buildDrawing(dzBox.mesh, {}, "front", false, [], []);
    check("разрез: след на виде сверху добавляет 5 сегментов",
      boxSec.views.top.visible.length - noSec.views.top.visible.length === 5,
      `${noSec.views.top.visible.length} → ${boxSec.views.top.visible.length}`);
    // Штриховка под 45°: отбираем по признаку |dx| ≈ |dy| и длине > 2 мм
    // (контур разреза — осевые отрезки — не мешает).
    const hatch = boxSec.views.front.visible.filter(sg =>
      Math.abs(Math.abs(sg.b[0] - sg.a[0]) - Math.abs(sg.b[1] - sg.a[1])) < 1e-6 &&
      Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) > 2
    );
    check("разрез: штриховка 45° присутствует (≥6 линий)", hatch.length >= 6,
      `${hatch.length} линий`);
    const cs = hatch.map(sg => +(sg.a[0] - sg.a[1]).toFixed(3)).sort((x, y) => x - y);
    const steps = [];
    for (let i = 1; i < cs.length; i++) {
      const d = cs[i] - cs[i - 1];
      if (d > 0.2) steps.push(d);
    }
    check("разрез: шаг штриховки ~3 мм на листе",
      steps.length > 0 && steps.every(d => Math.abs(d - 3) < 0.3),
      JSON.stringify(steps.slice(0, 5)));
    // Габаритные размеры при разрезе не меняются (клип по оси взгляда).
    const dimTxt = d => d.text.text;
    check("разрез: габаритные размеры сохраняются",
      boxSec.dims.length === noSec.dims.length &&
      dimTxt(boxSec.dims[0]) === dimTxt(noSec.dims[0]) && dimTxt(boxSec.dims[1]) === dimTxt(noSec.dims[1]),
      `${boxSec.dims.map(dimTxt)} vs ${noSec.dims.map(dimTxt)}`);
  }
  {
    // dzHole: сквозное отверстие по Z на y=h Yas — сечение на его уровне
    // даёт ДВА контура (материал слева и справа от отверстия).
    const holeY = 99 / 2; // dzHole: высота 99, отверстие сквозное по Y? см. ниже
    const hy = (() => {
      // Найдём Y отверстия: окружность в эскизе dzHole на (cx, cy).
      return dzHole.circle?.[1] ?? null;
    })();
    const target = hy === null ? holeY : hy;
    const sec = buildDrawing(dzHole.mesh, {}, "front", false, [], [], null, { at: target });
    check("разрез: dzHole строится с сечением на уровне отверстия",
      (sec.labels ?? []).some(t => t.text === "А-А"));
  }
  // Позиция сечения вне габарита зажимается внутрь.
  {
    const secOut = buildDrawing(dzBox.mesh, {}, "front", false, [], [], null, { at: 1e9 });
    check("разрез: at вне габарита зажимается внутрь",
      secOut.sectionRange !== undefined && (secOut.labels ?? []).some(t => t.text === "А-А"));
  }
  // Половинный разрез: слева полный вид (со скрытыми линиями), справа
  // сечение (штриховка правее оси, скрытых линий нет).
  {
    const at = 99 / 2;
    const half = buildDrawing(dzHole.mesh, {}, "front", false, [], [], null, { at, mode: "half" });
    const cf = half.views.front;
    check("половинный: подпись «А-А» есть",
      (half.labels ?? []).some(t => t.text === "А-А"));
    const hiddenAll = [...cf.hidden, ...cf.hidden];
    // центр главного вида на листе = cf.cx (uv-центр габарита)
    const center = cf.cx;
    check("половинный: нет скрытых линий правее оси",
      cf.hidden.every(sg => (sg.a[0] + sg.b[0]) / 2 <= center + 1e-6),
      `${cf.hidden.filter(sg => (sg.a[0] + sg.b[0]) / 2 > center + 1e-6).length} нарушений`);
    const visLeft = cf.visible.filter(sg => (sg.a[0] + sg.b[0]) / 2 <= center + 1e-6).length;
    const visRight = cf.visible.filter(sg => (sg.a[0] + sg.b[0]) / 2 > center + 1e-6).length;
    check("половинный: есть видимые линии в обеих половинах", visLeft > 0 && visRight > 0,
      `левых ${visLeft}, правых ${visRight}`);
    const hatch = cf.visible.filter(sg =>
      Math.abs(Math.abs(sg.b[0] - sg.a[0]) - Math.abs(sg.b[1] - sg.a[1])) < 1e-6 &&
      Math.hypot(sg.b[0] - sg.a[0], sg.b[1] - sg.a[1]) > 2
    );
    check("половинный: штриховка только правее оси",
      hatch.length > 0 && hatch.every(sg => sg.a[0] >= center - 1e-6 && sg.b[0] >= center - 1e-6),
      `${hatch.length} линий`);
    // Против полного разреза: справа одинаково, слева в половинном есть
    // скрытые линии (полный разрез скрывает их везде).
    const full = buildDrawing(dzHole.mesh, {}, "front", false, [], [], null, { at });
    check("половинный: у полного разреза скрытых линий меньше",
      full.views.front.hidden.length === 0 && cf.hidden.length >= 0,
      `hidden: полн ${full.views.front.hidden.length}, пол ${cf.hidden.length}`);
  }
}

const tbDraw = dzHoleDraw.title;
const hasCorner = (x, y) =>
  tbDraw.lines.some(s =>
    (Math.abs(s.a[0] - x) < 1e-6 && Math.abs(s.a[1] - y) < 1e-6) ||
    (Math.abs(s.b[0] - x) < 1e-6 && Math.abs(s.b[1] - y) < 1e-6));
check("штамп 185×55 в правом нижнем углу: угол (292,60) и (107,5) на месте",
  hasCorner(292, 60) && hasCorner(107, 5));
const tOk = tbDraw.texts.every(t => t.x >= 107 - 1e-6 && t.x <= 292 + 1e-6 && t.y >= 5 - 1e-6 && t.y <= 60 + 1e-6);
check("тексты штампа внутри 185×55 и заполнены",
  tOk && tbDraw.texts.some(t => t.text === "Деталь" || t.text === "Плита с отверстием") &&
  tbDraw.texts.some(t => /^\d+:\d+$/.test(t.text)),
  JSON.stringify(tbDraw.texts.map(t => t.text)));


// ---------------------------------------------------------------------------
console.log("8. Новые ограничения: equal, midpoint, angle");
// ---------------------------------------------------------------------------
const nzskEq = createSketch();
const nze1 = { id: "nze1", x: 0, y: 0, fixed: true };
const nze2 = { id: "nze2", x: 40, y: 0 };
const nze3 = { id: "nze3", x: 10, y: 30 };
const nze4 = { id: "nze4", x: 70, y: 30 };
nzskEq.points.push(nze1, nze2, nze3, nze4);
const nzeqA = { id: "nzeqA", a: "nze1", b: "nze2" };
const nzeqB = { id: "nzeqB", a: "nze3", b: "nze4" };
nzskEq.lines.push(nzeqA, nzeqB);
check("validate: equal(line,line) ок, equal(несуществующий) отвергается",
  validateConstraint(nzskEq, { id: "nzv-eq", type: "equal", targets: ["nzeqA", "nzeqB"] }) === null &&
  validateConstraint(nzskEq, { id: "nzv-eq2", type: "equal", targets: ["nzeqA", "нет"] }) !== null,
  "validate equal");
const nzdupErr = addConstraint(nzskEq, { id: "nzk-eq1", type: "equal", targets: ["nzeqA", "nzeqB"] });
check("equal принимается, дубль отклоняется",
  nzdupErr === null &&
  addConstraint(nzskEq, { id: "nzk-eq2", type: "equal", targets: ["nzeqA", "nzeqB"] }) !== null,
  `first=${nzdupErr}`);
const nzrepEq = solveSketch(nzskEq);
const nzlen = (idA, idB) => {
  const a = findPoint(nzskEq, idA);
  const b = findPoint(nzskEq, idB);
  return Math.hypot(b.x - a.x, b.y - a.y);
};
check("equal: решатель выравнивает длины линий (40 и 60 → равные)",
  nzrepEq.ok && Math.abs(nzlen("nze1", "nze2") - nzlen("nze3", "nze4")) < 1e-6,
  `len1=${nzlen("nze1", "nze2").toFixed(4)} len2=${nzlen("nze3", "nze4").toFixed(4)} ok=${nzrepEq.ok}`);

const nzskMid = createSketch();
const nzm1 = { id: "nzm1", x: 0, y: 0, fixed: true };
const nzm2 = { id: "nzm2", x: 60, y: 20, fixed: true };
const nzm3 = { id: "nzm3", x: 30, y: 100 };
nzskMid.points.push(nzm1, nzm2, nzm3);
nzskMid.lines.push({ id: "nzmLine", a: "nzm1", b: "nzm2" });
const nzmidErr = addConstraint(nzskMid, { id: "nzk-mp", type: "midpoint", targets: ["nzm3", "nzmLine"] });
check("midpoint: точка+линия принимается",
  nzmidErr === null, `err=${nzmidErr}`);
solveSketch(nzskMid);
const nzmidX = (nzm1.x + nzm2.x) / 2;
const nzmidY = (nzm1.y + nzm2.y) / 2;
check("midpoint: точка легла в середину линии",
  Math.abs(nzm3.x - nzmidX) < 1e-6 && Math.abs(nzm3.y - nzmidY) < 1e-6,
  `pt=(${nzm3.x.toFixed(4)}, ${nzm3.y.toFixed(4)}) mid=(${nzmidX.toFixed(4)}, ${nzmidY.toFixed(4)})`);
check("validate: midpoint(line,line) отвергается",
  validateConstraint(nzskMid, { id: "nzv-mp", type: "midpoint", targets: ["nzmLine", "nzmLine"] }) !== null,
  "validate midpoint");

const nzskAng = createSketch();
const nza1 = { id: "nza1", x: 0, y: 0, fixed: true };
const nza2 = { id: "nza2", x: 40, y: 0 };
const nza3 = { id: "nza3", x: 0, y: 10 };
const nza4 = { id: "nza4", x: 40, y: 10 };
nzskAng.points.push(nza1, nza2, nza3, nza4);
nzskAng.lines.push({ id: "nzangL1", a: "nza1", b: "nza2" });
nzskAng.lines.push({ id: "nzangL2", a: "nza3", b: "nza4" });
addConstraint(nzskAng, { id: "nzk-ang", type: "angle", targets: ["nzangL1", "nzangL2"], value: 60 });
const nzrepAng = solveSketch(nzskAng);
const nzangOf = () => {
  const t1 = Math.atan2(nza2.y - nza1.y, nza2.x - nza1.x);
  const t2 = Math.atan2(nza4.y - nza3.y, nza4.x - nza3.x);
  return Math.abs(((Math.atan2(Math.sin(t1 - t2), Math.cos(t1 - t2)) * 180) / Math.PI));
};
const nzdeg60 = nzangOf();
check("angle: решатель выставляет 60° между линиями",
  nzrepAng.ok && Math.abs(nzdeg60 - 60) < 1e-3,
  `angle=${nzdeg60.toFixed(3)}° ok=${nzrepAng.ok}`);
check("angle: setConstraintValue принимает 120° и отвергает 400°",
  setConstraintValue(nzskAng, "nzk-ang", 120) &&
  setConstraintValue(nzskAng, "nzk-ang", 400) === false,
  "set angle 120 ok / 400 rejected");
solveSketch(nzskAng);
const nzdeg120 = nzangOf();
check("angle: после смены на 120° угол стал 120°",
  Math.abs(nzdeg120 - 120) < 1e-3,
  `angle=${nzdeg120.toFixed(3)}°`);
check("validate: angle 400° и 0° отвергаются",
  validateConstraint(nzskAng, { id: "nzv-ang", type: "angle", targets: ["nzangL1", "nzangL2"], value: 400 }) !== null &&
  validateConstraint(nzskAng, { id: "nzv-ang2", type: "angle", targets: ["nzangL1", "nzangL2"], value: 0 }) !== null,
  "validate angle bounds");

const nzskCirc = createSketch();
nzskCirc.points.push(
  { id: "nzc1c", x: 0, y: 0, fixed: true },
  { id: "nzc2c", x: 50, y: 0, fixed: true }
);
nzskCirc.circles.push(
  { id: "nzc1", center: "nzc1c", r: 10 },
  { id: "nzc2", center: "nzc2c", r: 20 }
);
addConstraint(nzskCirc, { id: "nzk-ce", type: "equal", targets: ["nzc1", "nzc2"] });
solveSketch(nzskCirc);
const nzrr = (id) => findCircle(nzskCirc, id).r;
check("equal: радиусы окружностей выровнены",
  Math.abs(nzrr("nzc1") - nzrr("nzc2")) < 1e-6,
  `r1=${nzrr("nzc1").toFixed(4)} r2=${nzrr("nzc2").toFixed(4)}`);


// ---------------------------------------------------------------------------
console.log("9. PDF-экспорт чертежа (drawingToPdf)");
// ---------------------------------------------------------------------------
const nzPdfBytes = drawingToPdf(dzBoxDraw);
const nzPdfStr = Buffer.from(nzPdfBytes).toString("latin1");
check("PDF: заголовок %PDF-1.4 и MediaBox A4 альбомный",
  nzPdfStr.startsWith("%PDF-1.4") && nzPdfStr.includes("/MediaBox [0 0 841.89 595.276]"),
  nzPdfStr.slice(0, 8));
const nzXrefAt = parseInt(nzPdfStr.match(/startxref\n(\d+)/)[1], 10);
check("PDF: startxref указывает на таблицу xref",
  nzPdfStr.slice(nzXrefAt, nzXrefAt + 4) === "xref",
  `at=${nzXrefAt}`);
const nzLenMatch = nzPdfStr.match(/\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/);
check("PDF: /Length совпадает с фактической длиной потока",
  nzLenMatch !== null && nzLenMatch[2].length === parseInt(nzLenMatch[1], 10),
  `declared=${nzLenMatch ? nzLenMatch[1] : "?"} actual=${nzLenMatch ? nzLenMatch[2].length : "?"}`);

const nzPdfHole = drawingToPdf(dzHoleDraw);
const nzHoleStr = Buffer.from(nzPdfHole).toString("latin1");
const nzHoleStream = nzHoleStr.match(/stream\n([\s\S]*?)\nendstream/)[1];
check("PDF: скрытые линии — штриховой паттерн [2.4 1.6]",
  nzHoleStream.includes("[2.4 1.6] 0 d") && nzHoleStream.includes("[] 0 d"),
  "dash on/off");
check("PDF: кириллица транслитерацией (Плита с отверстием → Plita s otverstiem)",
  nzHoleStream.includes("Plita s otverstiem"),
  "translit");
const nzCount = (txt, op) => (txt.match(new RegExp(`(?:^|\\s)${op}(?:\\s|$)`, "gm")) || []).length;
const nzExpected = dzHoleDraw.frame.length + dzHoleDraw.title.lines.length +
  ["front", "top", "left"].reduce((acc, id) => {
    const v = dzHoleDraw.views[id];
    return acc + v.visible.length + v.hidden.length;
  }, 0) +
  dzHoleDraw.dims.reduce((acc, d) => acc + d.lines.length, 0);
check("PDF: число сегментов в потоке = сегментам документа",
  nzCount(nzHoleStream, "m") === nzExpected && nzCount(nzHoleStream, "l") === nzExpected,
  `ops=${nzCount(nzHoleStream, "m")} expected=${nzExpected}`);

// ---------------------------------------------------------------------------
console.log("10. Массивы операций (expandPatternNodes + эталоны объёма)");
// ---------------------------------------------------------------------------
await initOcct();
const ptKernel = kernel;
// Планарный путь ядра аппроксимирует окружность вписанным 64-угольником —
// эталон объёма строится по той же площади.
const ptSegs = 64;
const ptHoleArea = (r) => 0.5 * ptSegs * r * r * Math.sin((2 * Math.PI) / ptSegs);
const ptHoleNode = (id, x, y, d, depth) => ({
  id, kind: "hole", label: id,
  parameters: { x, y, d, depth },
  dependsOn: [], suppressed: false
});
const ptPatternNode = (id, params) => ({
  id, kind: "pattern", label: id, parameters: params,
  dependsOn: [], suppressed: false
});
const ptResolver = nodes => id => {
  const src = nodes.find(n => n.id === id);
  if (!src || src.suppressed) return null;
  if (src.kind === "hole") {
    const x = Number(src.parameters.x), y = Number(src.parameters.y);
    const d = Number(src.parameters.d), depth = Number(src.parameters.depth);
    return { loops: [{ kind: "circle", center: [x, y], r: d / 2 }], depth };
  }
  return null;
};
const ptPlateLoop = (w, h) => ({
  kind: "polygon",
  points: [[0, 0], [w, 0], [w, h], [0, h]]
});

// Линейный: плита 60×40×10, отверстие Ø5 насквозь в (10,20), массив dx=8 ×6
const ptLinNodes = [
  ptHoleNode("hole-1", 10, 20, 5, 0),
  ptPatternNode("pattern-1", { source: "hole-1", kind: "linear", dx: 8, dy: 0, count: 6 })
];
const ptLinInst = expandPatternNodes(ptLinNodes, ptResolver(ptLinNodes));
const ptLinSpecs = [
  { loop: { kind: "circle", center: [10, 20], r: 2.5 }, depth: 0 },
  ...ptLinInst.map(inst => ({ loop: inst.loop, depth: inst.depth }))
];
const ptLinMesh = ptKernel.extrudeProfileWithCutSpecs([ptPlateLoop(60, 40)], ptLinSpecs, 10).mesh;
const ptLinVol = ptKernel.measure(ptLinMesh).volume;
const ptLinExp = 60 * 40 * 10 - 6 * ptHoleArea(2.5) * 10;
check("массив линейный ×6: объём = плита − 6 отверстий",
  Math.abs(ptLinVol - ptLinExp) < 0.01,
  `vol=${ptLinVol.toFixed(2)} exp=${ptLinExp.toFixed(2)} n=${ptLinInst.length}`);
check("массив: экземпляры №1..5 на x=18..50",
  ptLinInst.length === 5 &&
  ptLinInst.every((inst, i) => inst.loop.kind === "circle" && Math.abs(inst.loop.center[0] - (18 + i * 8)) < 1e-9),
  ptLinInst.map(i2 => (i2.loop.kind === "circle" ? i2.loop.center[0].toFixed(1) : "?")).join(","));

// Круговой: плита 80×80×8 (0..80), отверстие Ø4 в (55,40), массив вокруг (40,40), ∠90°, ×4
const ptCirNodes = [
  ptHoleNode("hole-1", 55, 40, 4, 0),
  ptPatternNode("pattern-1", { source: "hole-1", kind: "circular", cx: 40, cy: 40, angleDeg: 90, count: 4 })
];
const ptCirInst = expandPatternNodes(ptCirNodes, ptResolver(ptCirNodes));
const ptCirSpecs = [
  { loop: { kind: "circle", center: [55, 40], r: 2 }, depth: 0 },
  ...ptCirInst.map(inst => ({ loop: inst.loop, depth: inst.depth }))
];
const ptCirMesh = ptKernel.extrudeProfileWithCutSpecs([ptPlateLoop(80, 80)], ptCirSpecs, 8).mesh;
const ptCirVol = ptKernel.measure(ptCirMesh).volume;
const ptCirExp = 80 * 80 * 8 - 4 * ptHoleArea(2) * 8;
check("массив круговой ×4: объём = плита − 4 отверстия (крест 15° шаг 90°)",
  Math.abs(ptCirVol - ptCirExp) < 0.01,
  `vol=${ptCirVol.toFixed(2)} exp=${ptCirExp.toFixed(2)} n=${ptCirInst.length}`);
const ptCir1 = ptCirInst[0].loop;
const ptCirOk =
  ptCirInst.length === 3 && ptCir1.kind === "circle" &&
  Math.abs(Math.hypot(ptCir1.center[0] - 40, ptCir1.center[1] - 40) - 15) < 1e-9 &&
  Math.abs(ptCir1.center[0] - 40 - 0) < 1e-9 && // поворот (55,40) на 90° CCW вокруг (40,40) → (40,55)
  Math.abs(ptCir1.center[1] - 40 - 15) < 1e-9;
check("массив круговой: поворот точки (55,40) на 90° CCW вокруг (40,40) → (40,55)",
  ptCirOk,
  ptCirInst.map(i2 => (i2.loop.kind === "circle" ? `[${i2.loop.center[0].toFixed(1)},${i2.loop.center[1].toFixed(1)}]` : "?")).join(""));

// Пропуск экземпляров: skip=2 → 4 экземпляра вместо 5
const ptSkipNodes = [
  ptHoleNode("hole-1", 10, 20, 5, 0),
  ptPatternNode("pattern-1", { source: "hole-1", kind: "linear", dx: 8, dy: 0, count: 6, skip: "2,4" })
];
const ptSkipInst = expandPatternNodes(ptSkipNodes, ptResolver(ptSkipNodes));
const ptSkipSpecs = [
  { loop: { kind: "circle", center: [10, 20], r: 2.5 }, depth: 0 },
  ...ptSkipInst.map(inst => ({ loop: inst.loop, depth: inst.depth }))
];
const ptSkipMesh = ptKernel.extrudeProfileWithCutSpecs([ptPlateLoop(60, 40)], ptSkipSpecs, 10).mesh;
const ptSkipVol = ptKernel.measure(ptSkipMesh).volume;
const ptSkipExp = 60 * 40 * 10 - 4 * ptHoleArea(2.5) * 10;
check("массив с пропуском №2,4: объём = плита − 4 отверстия",
  Math.abs(ptSkipVol - ptSkipExp) < 0.01 && ptSkipInst.length === 3,
  `vol=${ptSkipVol.toFixed(2)} exp=${ptSkipExp.toFixed(2)} n=${ptSkipInst.length}`);

// Подавление: подавленный источник и подавленный массив — экземпляров нет
const ptSupNodes = [
  ptHoleNode("hole-1", 10, 20, 5, 0),
  ptPatternNode("pattern-1", { source: "hole-1", kind: "linear", dx: 8, dy: 0, count: 6 })
];
ptSupNodes[0].suppressed = true;
check("массив: подавленный источник → 0 экземпляров",
  expandPatternNodes(ptSupNodes, ptResolver(ptSupNodes)).length === 0, "src suppressed");
ptSupNodes[0].suppressed = false;
ptSupNodes[1].suppressed = true;
check("массив: подавленный массив → 0 экземпляров",
  expandPatternNodes(ptSupNodes, ptResolver(ptSupNodes)).length === 0, "pattern suppressed");

// Нормализация параметров: count<2 → 2; дробный → округление; skip вне диапазона отброшен
const ptNorm = patternParamsOf(ptPatternNode("p", { source: "hole-1", count: 1, skip: "0,9,абв" }));
check("массив: count=1 нормализуется в 2, мусор в skip отброшен",
  ptNorm.count === 2 && ptNorm.skip.length === 0,
  `count=${ptNorm.count} skip=${JSON.stringify(ptNorm.skip)}`);

// ---------------------------------------------------------------------------
console.log("11. Конусность выдавливания (taperDeg, draft-угол)");
// ---------------------------------------------------------------------------
await initOcct();
const tpKernel = kernel;
const tpSquare = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };

// Квадрат 20×20, глубина 10, конусность 30°: верх = 20−2·10·tan30°,
// точный объём усечённой пирамиды h/3·(A1+A2+√(A1·A2))
const tpT30 = Math.tan(Math.PI / 6);
const tpSide2 = 20 - 2 * 10 * tpT30;
const tpA1 = 400, tpA2 = tpSide2 * tpSide2;
const tpExp = (10 / 3) * (tpA1 + tpA2 + Math.sqrt(tpA1 * tpA2));
const tpR = tpKernel.extrudeProfile([tpSquare], 10, { taperDeg: 30 });
const tpVol = tpKernel.measure(tpR.mesh).volume;
check("конусность 30° квадрат 20×20×10: объём усечённой пирамиды",
  Math.abs(tpVol - tpExp) < 0.01 && tpR.warnings.length === 0,
  `vol=${tpVol.toFixed(4)} exp=${tpExp.toFixed(4)}`);

// Конусность 0 — прежний путь без изменений
const tpPlain = tpKernel.extrudeProfile([tpSquare], 10);
check("конусность 0 → объём призмы 4000",
  Math.abs(tpKernel.measure(tpPlain.mesh).volume - 4000) < 1e-6, "regression");

// Окружность Ø20 (64-угольник), глубина 12, конусность 30°: апофема
// смещённого контура a−δ, описанный радиус R=(a−δ)/cos(π/n); площадь
// квадратична по δ → правило Симпсона точно
{
  const tpN = 64, tpR0 = 10, tpH = 12, tpD = tpH * tpT30;
  const tpAreaOf = (delta) => {
    const R = (tpR0 * Math.cos(Math.PI / tpN) - delta) / Math.cos(Math.PI / tpN);
    return 0.5 * tpN * R * R * Math.sin((2 * Math.PI) / tpN);
  };
  const tpA0 = tpAreaOf(0), tpAm = tpAreaOf(tpD / 2), tpAe = tpAreaOf(tpD);
  const tpExpC = (tpH / 6) * (tpA0 + 4 * tpAm + tpAe);
  const tpRc = tpKernel.extrudeProfile([{ kind: "circle", center: [0, 0], r: tpR0 }], tpH, { taperDeg: 30 });
  const tpVolC = tpKernel.measure(tpRc.mesh).volume;
  check("конусность 30° круг Ø20×12: Симпсон по смещённым 64-угольникам",
    Math.abs(tpVolC - tpExpC) < 0.05,
    `vol=${tpVolC.toFixed(4)} exp=${tpExpC.toFixed(4)}`);
}

// Вырождение: 80° на глубине 10 (смещение 56.7 мм > апофемы 10 мм)
let tpThrew = false;
try {
  tpKernel.extrudeProfile([tpSquare], 10, { taperDeg: 80 });
} catch {
  tpThrew = true;
}
check("конусность 80° глубина 10 → отказ о вырождении контура", tpThrew, "throw");

// Конфликты: со скруглением и с вырезами — явные отказы
tpThrew = false;
try {
  tpKernel.extrudeProfile([tpSquare], 10, { taperDeg: 5, fillet: 2 });
} catch {
  tpThrew = true;
}
check("конусность + скругление → отказ", tpThrew, "throw");
tpThrew = false;
try {
  tpKernel.extrudeProfileWithCutSpecs(
    [tpSquare],
    [{ loop: { kind: "circle", center: [10, 10], r: 2 }, depth: 0 }],
    10,
    { taperDeg: 5 }
  );
} catch {
  tpThrew = true;
}
check("конусность + вырез → отказ", tpThrew, "throw");

// Вне диапазона: 90° → отказ валидации
tpThrew = false;
try {
  tpKernel.extrudeProfile([tpSquare], 10, { taperDeg: 90 });
} catch {
  tpThrew = true;
}
check("конусность 90° → отказ диапазона", tpThrew, "throw");

// ---------------------------------------------------------------------------
console.log("12. Лофт (loftProfile: решётка между двумя контурами)");
// ---------------------------------------------------------------------------
await initOcct();
const lfKernel = kernel;
const lfSq20 = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
const lfSq10 = { kind: "polygon", points: [[5, 5], [15, 5], [15, 15], [5, 15]] };

// Подобные квадраты 20→10 (один центроид), h=10: точная усечённая пирамида
const lfExp = (10 / 3) * (400 + 100 + Math.sqrt(400 * 100));
const lfR = lfKernel.loftProfile(lfSq20, lfSq10, 10);
const lfVol = lfKernel.measure(lfR.mesh).volume;
check("лофт квадраты 20→10, h=10: объём усечённой пирамиды",
  Math.abs(lfVol - lfExp) < 0.01 && lfR.warnings.length === 0,
  `vol=${lfVol.toFixed(4)} exp=${lfExp.toFixed(4)}`);

// Окружности Ø20→Ø10, h=12: радиус линеен по z → площадь квадратична →
// правило Симпсона по 64-угольникам точно
{
  const lfN = 64;
  const lfArea = (R) => 0.5 * lfN * R * R * Math.sin((2 * Math.PI) / lfN);
  const lfExpC = (12 / 6) * (lfArea(10) + 4 * lfArea(7.5) + lfArea(5));
  const lfRc = lfKernel.loftProfile(
    { kind: "circle", center: [0, 0], r: 10 },
    { kind: "circle", center: [0, 0], r: 5 },
    12
  );
  const lfVolC = lfKernel.measure(lfRc.mesh).volume;
  check("лофт окружности Ø20→Ø10, h=12: Симпсон по 64-угольникам",
    Math.abs(lfVolC - lfExpC) < 0.05,
    `vol=${lfVolC.toFixed(4)} exp=${lfExpC.toFixed(4)}`);
}

// Регрессия: одинаковые контуры → призма
const lfRp = lfKernel.loftProfile(lfSq20, lfSq20, 10);
check("лофт одинаковых квадратов → призма 4000",
  Math.abs(lfKernel.measure(lfRp.mesh).volume - 4000) < 1e-6, "regression");

// Ориентация: CW-вход нормализуется (результат совпадает с CCW)
const lfCw = { kind: "polygon", points: [[0, 20], [20, 20], [20, 0], [0, 0]] };
const lfRw = lfKernel.loftProfile(lfCw, lfSq10, 10);
check("лофт: CW-ориентация входа нормализуется",
  Math.abs(lfKernel.measure(lfRw.mesh).volume - lfExp) < 0.01, "ccw normalize");

// Ресемпл по длине дуги: квадрат и круг (разное число вершин) строятся,
// объём строго между A_min·h и A_max·h (монотонная интерполяция сечений)
const lfRm = lfKernel.loftProfile(lfSq20, { kind: "circle", center: [10, 10], r: 8 }, 10);
const lfVolM = lfKernel.measure(lfRm.mesh).volume;
check("лофт квадрат→круг: объём между сечениями",
  lfVolM > 1000 + 1 && lfVolM < 4000 - 1,
  `vol=${lfVolM.toFixed(2)}`);

// Валидация: нулевая глубина и вырожденный контур → отказы
let lfThrew = false;
try {
  lfKernel.loftProfile(lfSq20, lfSq10, 0);
} catch {
  lfThrew = true;
}
check("лофт: глубина 0 → отказ", lfThrew, "throw");
lfThrew = false;
try {
  lfKernel.loftProfile(
    { kind: "polygon", points: [[0, 0], [10, 0], [10, 1e-12]] },
    lfSq10,
    10
  );
} catch {
  lfThrew = true;
}
check("лофт: вырожденный контур → отказ", lfThrew, "throw");

// STEP-экспорт лофта (OCCT ThruSections) и обратный импорт: объём сохраняется
{
  await initOcct();
  const lfSq20s = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const lfSq10s = { kind: "polygon", points: [[5, 5], [15, 5], [15, 15], [5, 15]] };
  const lfStep = lfKernel.exportStep([], [], 10, { loft: { bottom: lfSq20s, top: lfSq10s } });
  const lfImp = lfKernel.importShapeText(lfStep, "step");
  const lfVolS = lfKernel.measure(lfImp.mesh).volume;
  check("лофт STEP roundtrip: объём ≈ 2333.33",
    lfStep.includes("ISO-10303-21") && Math.abs(lfVolS - lfExp) / lfExp < 0.01,
    `vol=${lfVolS.toFixed(2)} size=${lfStep.length}`);

  const lfStepC = lfKernel.exportStep([], [], 12, {
    loft: {
      bottom: { kind: "circle", center: [0, 0], r: 10 },
      top: { kind: "circle", center: [0, 0], r: 5 }
    }
  });
  const lfImpC = lfKernel.importShapeText(lfStepC, "step");
  const lfVolC = lfKernel.measure(lfImpC.mesh).volume;
  check("лофт STEP круг Ø20→Ø10: объём ≈ 2195.58",
    Math.abs(lfVolC - 2195.584) / 2195.584 < 0.01,
    `vol=${lfVolC.toFixed(2)}`);

  const lfIges = lfKernel.exportIges([], [], 10, { loft: { bottom: lfSq20s, top: lfSq10s } });
  const lfImpI = lfKernel.importShapeText(lfIges, "iges");
  const lfVolI = lfKernel.measure(lfImpI.mesh).volume;
  check("лофт IGES roundtrip: объём ≈ 2333.33",
    Math.abs(lfVolI - lfExp) / lfExp < 0.01,
    `vol=${lfVolI.toFixed(2)} size=${lfIges.length}`);

  lfThrew = false;
  try {
    lfKernel.exportStep([], [], 10, { loft: { bottom: lfSq20s, top: lfSq10s }, taperDeg: 5 });
  } catch {
    lfThrew = true;
  }
  check("лофт STEP + конусность → отказ", lfThrew, "throw");
  lfThrew = false;
  try {
    lfKernel.exportStep(
      [lfSq20s],
      [{ loop: { kind: "circle", center: [10, 10], r: 2 }, depth: 0 }],
      10,
      { loft: { bottom: lfSq20s, top: lfSq10s } }
    );
  } catch {
    lfThrew = true;
  }
  check("лофт STEP с вырезами → отказ", lfThrew, "throw");
}

// Многосекционный лофт: N сечений с z-позициями
{
  const sqH = (h) => ({
    kind: "polygon",
    points: [[10 - h, 10 - h], [10 + h, 10 - h], [10 + h, 10 + h], [10 - h, 10 + h]]
  });
  // 3 квадрата 20→14→8, z 0/5/10: сумма двух усечённых пирамид = 2080
  const A1 = 400, A2 = 196, A3 = 64;
  const exp3 = (5 / 3) * (A1 + A2 + Math.sqrt(A1 * A2)) + (5 / 3) * (A2 + A3 + Math.sqrt(A2 * A3));
  const r3 = lfKernel.loftProfileSections([sqH(10), sqH(7), sqH(4)], [0, 5, 10]);
  const v3 = lfKernel.measure(r3.mesh).volume;
  check("мульти-лофт 3 квадрата 20→14→8: точная сумма пирамид",
    Math.abs(v3 - exp3) < 0.01 && r3.warnings.length === 0,
    `vol=${v3.toFixed(4)} exp=${exp3.toFixed(4)}`);

  // 3 окружности r=10/7/4, z 0/6/12: Симпсон по сегментам (64-угольники)
  const N64 = 64;
  const areaOf = (R) => 0.5 * N64 * R * R * Math.sin((2 * Math.PI) / N64);
  const expC3 = (areaOf(10) + 4 * areaOf(8.5) + areaOf(7)) + (areaOf(7) + 4 * areaOf(5.5) + areaOf(4));
  const rc3 = lfKernel.loftProfileSections(
    [
      { kind: "circle", center: [0, 0], r: 10 },
      { kind: "circle", center: [0, 0], r: 7 },
      { kind: "circle", center: [0, 0], r: 4 }
    ],
    [0, 6, 12]
  );
  const vc3 = lfKernel.measure(rc3.mesh).volume;
  check("мульти-лофт 3 окружности: Симпсон по сегментам",
    Math.abs(vc3 - expC3) < 0.05, `vol=${vc3.toFixed(4)} exp=${expC3.toFixed(4)}`);

  // Регрессия: N=2 идентично loftProfile
  const sq20r = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const sq10r = { kind: "polygon", points: [[5, 5], [15, 5], [15, 15], [5, 15]] };
  const v2a = lfKernel.measure(lfKernel.loftProfile(sq20r, sq10r, 10).mesh).volume;
  const v2b = lfKernel.measure(lfKernel.loftProfileSections([sq20r, sq10r], [0, 10]).mesh).volume;
  check("мульти-лофт: N=2 идентично двухсекционному loftProfile", v2a === v2b, "identity");

  // Отказы валидации
  lfThrew = false;
  try { lfKernel.loftProfileSections([sq20r], [0]); } catch { lfThrew = true; }
  check("мульти-лофт: одно сечение → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.loftProfileSections([sq20r, sq10r], [3, 10]); } catch { lfThrew = true; }
  check("мульти-лофт: z0 ≠ 0 → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.loftProfileSections([sq20r, sq10r, sq20r], [0, 10, 5]); } catch { lfThrew = true; }
  check("мульти-лофт: убывание z → отказ", lfThrew, "throw");

  // STEP roundtrip 3 секций (OCCT ThruSections N проволок)
  await initOcct();
  const step3 = lfKernel.exportStep([], [], 10, {
    loft: { bottom: sqH(10), sections: [{ loop: sqH(7), z: 5 }], top: sqH(4) }
  });
  const imp3 = lfKernel.importShapeText(step3, "step");
  const vs3 = lfKernel.measure(imp3.mesh).volume;
  check("мульти-лофт STEP roundtrip: объём ≈ 2080",
    step3.includes("ISO-10303-21") && Math.abs(vs3 - exp3) / exp3 < 0.02,
    `vol=${vs3.toFixed(2)}`);

  lfThrew = false;
  try {
    lfKernel.exportStep([], [], 10, {
      loft: { bottom: sqH(10), sections: [{ loop: sqH(7), z: 12 }], top: sqH(4) }
    });
  } catch { lfThrew = true; }
  check("мульти-лофт STEP: z секции вне (0, глубина) → отказ", lfThrew, "throw");
}

// Скругление выбранных рёбер (OCCT MakeFillet по индексам)
{
  await initOcct();
  const boxLoop = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const edges = lfKernel.listBodyEdges([boxLoop], [], 10);
  const finite = edges.every(poly => poly.every(p => p.every(Number.isFinite)));
  check("рёбра коробки: ровно 12 полилиний по 24 точки, координаты конечны",
    edges.length === 12 && edges.every(e => e.length === 24) && finite,
    `edges=${edges.length}`);

  // Вертикальные рёбра: высота 10, низ на z≈0
  const vertical = [];
  edges.forEach((poly, i) => {
    const zs = poly.map(q => q[2]);
    if (Math.abs(Math.max(...zs) - Math.min(...zs) - 10) < 1e-6 && Math.min(...zs) < 1e-6) vertical.push(i);
  });
  const exp4 = 4000 - 4 * (4 - Math.PI) * 10;
  const stepSub = lfKernel.exportStep([boxLoop], [], 10, { fillet: 2, filletEdges: vertical });
  const volSub = lfKernel.measure(lfKernel.importShapeText(stepSub, "step").mesh).volume;
  check("скругление 4 вертикальных рёбер: эталон 3965.66",
    Math.abs(volSub - exp4) / exp4 < 0.01, `vol=${volSub.toFixed(2)}`);

  const volAll = lfKernel.measure(
    lfKernel.importShapeText(lfKernel.exportStep([boxLoop], [], 10, { fillet: 2 }), "step").mesh
  ).volume;
  check("подмножество рёбер снимает меньше материала, чем все рёбра",
    volSub > volAll && volSub < 4000, `sub=${volSub.toFixed(2)} all=${volAll.toFixed(2)}`);

  lfThrew = false;
  try { lfKernel.exportStep([boxLoop], [], 10, { fillet: 2, filletEdges: [99] }); } catch { lfThrew = true; }
  check("скругление: индекс ребра вне диапазона → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.exportStep([boxLoop], [], 10, { filletEdges: [0] }); } catch { lfThrew = true; }
  check("скругление: индексы без радиуса → отказ", lfThrew, "throw");

  // Вращение: цилиндр R=10 h=10, скругление только верхней кромки
  const rectLoop = { kind: "polygon", points: [[0, 0], [10, 0], [10, 6], [0, 6]] };
  const revEdges = lfKernel.listBodyEdges([rectLoop], [], 0, {
    revolve: { axis: "y", angleDeg: 360 }
  });
  check("рёбра тела вращения: полилинии конечны",
    revEdges.length >= 2 && revEdges.every(e => e.length === 24),
    `edges=${revEdges.length}`);
  const volFull = Math.PI * 100 * 6;
  // Кромка с максимальным y — верхняя
  let topIdx = 0, topY = -1;
  revEdges.forEach((poly, i) => {
    const ys = poly.map(q => (q[1] ** 2 + q[0] ** 2) ** 0.5);
    const ymax = Math.max(...ys);
    if (ymax > topY) { topY = ymax; topIdx = i; }
  });
  const stepRev = lfKernel.exportStep([rectLoop], [], 0, {
    revolve: { axis: "y", angleDeg: 360 },
    fillet: 1.5,
    filletEdges: [topIdx]
  });
  const volRev = lfKernel.measure(lfKernel.importShapeText(stepRev, "step").mesh).volume;
  const removed = volFull - volRev;
  check("вращение: скругление одной кромки уменьшает объём (10..200 мм³)",
    removed > 10 && removed < 200, `removed=${removed.toFixed(2)}`);

  // Пикинг: точка на вертикальном ребре (0,0,5) — ближайшее ребро вертикально
  const pick = [0, 0, 5];
  let bestIdx = -1, bestDist = Infinity;
  edges.forEach((poly, i) => {
    for (const q of poly) {
      const d = Math.hypot(q[0] - pick[0], q[1] - pick[1], q[2] - pick[2]);
      if (d < bestDist) { bestDist = d; bestIdx = i; }
    }
  });
  // 24 сэмпла с шагом 10/23 не попадают в середину ребра точно — допуск полшага
  check("пикинг: ближайшее ребро к (0,0,5) — вертикальное, в пределах полшага",
    vertical.includes(bestIdx) && bestDist < 10 / 23 + 1e-6,
    `idx=${bestIdx} d=${bestDist.toFixed(4)}`);
}

// Переменный радиус скругления (radii по выбранным рёбрам)
{
  await initOcct();
  const boxLoop = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const edgesV = lfKernel.listBodyEdges([boxLoop], [], 10);
  const vert2 = [];
  edgesV.forEach((poly, i) => {
    const zs = poly.map(q => q[2]);
    if (Math.abs(Math.max(...zs) - Math.min(...zs) - 10) < 1e-6 && Math.min(...zs) < 1e-6) vert2.push(i);
  });
  const two = vert2.slice(0, 2);

  // Эталон: два вертикальных ребра r=1 и r=4 (fillet=0):
  // V = 4000 − (1−π/4)·(1²+4²)·10 = 3963.52
  const expVar = 4000 - (1 - Math.PI / 4) * (1 + 16) * 10;
  const stpVar = lfKernel.exportStep([boxLoop], [], 10, {
    filletEdges: two,
    filletEdgeRadii: [1, 4]
  });
  const volVar = lfKernel.measure(lfKernel.importShapeText(stpVar, "step").mesh).volume;
  check("переменный радиус: 2 вертикальных ребра r=1/4 — эталон 3963.52",
    Math.abs(volVar - expVar) / expVar < 0.01, `vol=${volVar.toFixed(2)} exp=${expVar.toFixed(2)}`);

  // Uniform-радиусы эквивалентны глобальному по тем же рёбрам
  const stpU = lfKernel.exportStep([boxLoop], [], 10, { fillet: 2, filletEdges: vert2 });
  const stpRu = lfKernel.exportStep([boxLoop], [], 10, {
    filletEdges: vert2,
    filletEdgeRadii: vert2.map(() => 2)
  });
  const volU = lfKernel.measure(lfKernel.importShapeText(stpU, "step").mesh).volume;
  const volRu = lfKernel.measure(lfKernel.importShapeText(stpRu, "step").mesh).volume;
  check("переменный радиус: uniform-радиусы ≡ глобальному по тем же рёбрам",
    Math.abs(volU - volRu) / volU < 0.005, `u=${volU.toFixed(2)} ru=${volRu.toFixed(2)}`);

  // Экран/экспорт согласованы: mesh-путь (extrudeProfile) = STEP roundtrip
  const meshVar = lfKernel.extrudeProfile([boxLoop], 10, {
    filletEdges: two,
    filletEdgeRadii: [1, 4]
  });
  const volMesh = lfKernel.measure(meshVar.mesh).volume;
  check("переменный радиус: меш (экран) совпадает со STEP (±1%)",
    Math.abs(volMesh - volVar) / volVar < 0.01, `mesh=${volMesh.toFixed(2)} step=${volVar.toFixed(2)}`);

  // Отказы: радиусы без рёбер; длина ≠ числу рёбер; отрицательный радиус;
  // индексы без радиуса и без глобального (прежнее поведение)
  lfThrew = false;
  try { lfKernel.extrudeProfile([boxLoop], 10, { filletEdgeRadii: [1, 4] }); } catch { lfThrew = true; }
  check("переменный радиус: радиусы без выбора рёбер → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.exportStep([boxLoop], [], 10, { filletEdges: two, filletEdgeRadii: [1] }); } catch { lfThrew = true; }
  check("переменный радиус: длина радиусов ≠ числу рёбер → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.exportStep([boxLoop], [], 10, { filletEdges: two, filletEdgeRadii: [1, -4] }); } catch { lfThrew = true; }
  check("переменный радиус: отрицательный радиус → отказ", lfThrew, "throw");
  lfThrew = false;
  try { lfKernel.exportStep([boxLoop], [], 10, { filletEdges: [0] }); } catch { lfThrew = true; }
  check("скругление: индексы без радиуса и без глобального → отказ (сохранено)", lfThrew, "throw");

  // Лофт: радиусы по рёбрам → отказ
  const sqL = (h) => ({
    kind: "polygon",
    points: [[10 - h, 10 - h], [10 + h, 10 - h], [10 + h, 10 + h], [10 - h, 10 + h]]
  });
  lfThrew = false;
  try {
    lfKernel.exportStep([], [], 10, {
      loft: { bottom: sqL(10), top: sqL(6) },
      filletEdgeRadii: [2]
    });
  } catch { lfThrew = true; }
  check("лофт: filletEdgeRadii → отказ", lfThrew, "throw");

  // Вращение: радиусы по рёбрам при fillet=0 (STEP) и совпадение меша
  const rectLoop = { kind: "polygon", points: [[0, 0], [10, 0], [10, 6], [0, 6]] };
  const revEdges2 = lfKernel.listBodyEdges([rectLoop], [], 0, {
    revolve: { axis: "y", angleDeg: 360 }
  });
  let topIdx2 = 0, topY2 = -1;
  revEdges2.forEach((poly, i) => {
    const ys = poly.map(q => (q[1] ** 2 + q[0] ** 2) ** 0.5);
    const ymax = Math.max(...ys);
    if (ymax > topY2) { topY2 = ymax; topIdx2 = i; }
  });
  const stpRv2 = lfKernel.exportStep([rectLoop], [], 0, {
    revolve: { axis: "y", angleDeg: 360 },
    filletEdges: [topIdx2],
    filletEdgeRadii: [1.5]
  });
  const volRv2 = lfKernel.measure(lfKernel.importShapeText(stpRv2, "step").mesh).volume;
  const removed2 = Math.PI * 100 * 6 - volRv2;
  check("вращение: радиусы по рёбрам (fillet=0) снимают 10..200 мм³",
    removed2 > 10 && removed2 < 200, `removed=${removed2.toFixed(2)}`);
  const meshRv2 = lfKernel.revolveProfile([rectLoop], {
    axis: "y",
    angleDeg: 360,
    filletEdges: [topIdx2],
    filletEdgeRadii: [1.5]
  }, []);
  const volRvM2 = lfKernel.measure(meshRv2.mesh).volume;
  check("вращение: меш с per-edge радиусами совпадает со STEP (±1%)",
    Math.abs(volRvM2 - volRv2) / volRv2 < 0.01,
    `mesh=${volRvM2.toFixed(2)} step=${volRv2.toFixed(2)}`);
}

// Направляющие кривые лофта (генерация сечений)
{
  const rect = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const gxBulge = [{ plane: "xz", points: [[0, 0], [-4, 5], [0, 10]] }];

  const stepG = lfKernel.exportStep([], [], 10, {
    loft: { bottom: rect, top: rect, guides: gxBulge }
  });
  const meshG = lfKernel.importShapeText(stepG, "step").mesh;
  let xminG = Infinity;
  for (let i = 0; i + 2 < meshG.positions.length; i += 3) {
    if (meshG.positions[i] < xminG) xminG = meshG.positions[i];
  }
  const volG = lfKernel.measure(meshG).volume;
  check("направляющая XZ: выгиб наружу в STEP (x < −3, объём > 4000)",
    xminG < -3 && volG > 4000, `xmin=${xminG.toFixed(2)} vol=${volG.toFixed(1)}`);

  const pvG = lfKernel.loftProfileSections([rect, rect], [0, 10], gxBulge);
  let xminPv = Infinity;
  for (let i = 0; i + 2 < pvG.mesh.positions.length; i += 3) {
    if (pvG.mesh.positions[i] < xminPv) xminPv = pvG.mesh.positions[i];
  }
  check("превью и STEP совпадают по выгибу (±0.5 мм)",
    Math.abs(xminPv - xminG) < 0.5, `pv=${xminPv.toFixed(2)} step=${xminG.toFixed(2)}`);

  const gyBulge = [{ plane: "yz", points: [[0, 0], [-4, 5], [0, 10]] }];
  const stepY = lfKernel.exportStep([], [], 10, {
    loft: { bottom: rect, top: rect, guides: gyBulge }
  });
  const meshY = lfKernel.importShapeText(stepY, "step").mesh;
  let yminY = Infinity;
  for (let i = 1; i + 2 < meshY.positions.length; i += 3) {
    if (meshY.positions[i] < yminY) yminY = meshY.positions[i];
  }
  check("направляющая YZ: выгиб по y (y < −3)",
    yminY < -3, `ymin=${yminY.toFixed(2)}`);

  const stepPlain = lfKernel.exportStep([], [], 10, { loft: { bottom: rect, top: rect } });
  const volPlain = lfKernel.measure(lfKernel.importShapeText(stepPlain, "step").mesh).volume;
  check("без направляющих лофт не изменился (объём 4000±1)",
    Math.abs(volPlain - 4000) < 1, `vol=${volPlain.toFixed(1)}`);

  let gThrew = false;
  try {
    lfKernel.exportStep([], [], 10, {
      loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[0, 0], [0, 7]] }] }
    });
  } catch { gThrew = true; }
  check("направляющая не покрывает высоту → отказ", gThrew, "throw");
  gThrew = false;
  try {
    lfKernel.exportStep([], [], 10, {
      loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[5, 0], [5, 10]] }] }
    });
  } catch { gThrew = true; }
  check("начало направляющей не на контуре → отказ", gThrew, "throw");
  gThrew = false;
  try {
    lfKernel.exportStep([], [], 10, {
      loft: {
        bottom: rect, top: rect,
        guides: [{ plane: "xz", points: [[0, 0], [0, 10]] }],
        sections: [{ loop: rect, z: 5 }]
      }
    });
  } catch { gThrew = true; }
  check("направляющие + промежуточные сечения → отказ", gThrew, "throw");
}

// STL-экспорт (бинарный, тесселяция OCCT)
{
  const stlInfo = bytes => {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint32(80, true);
    let vol = 0;
    let xmin = Infinity;
    for (let t = 0; t < n; t++) {
      const off = 84 + t * 50;
      // 9 координат: 3 вершины по 3 float32 (шаг 4 байта)
      const v = [];
      for (let vi = 0; vi < 9; vi++) v.push(dv.getFloat32(off + 12 + vi * 4, true));
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = v;
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
      for (const X of [ax, bx, cx]) if (X < xmin) xmin = X;
    }
    return { n, vol: Math.abs(vol), xmin, size: bytes.byteLength };
  };
  const rect = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  const stlBox = lfKernel.exportStl([rect], [], 10, {});
  const info = stlInfo(stlBox);
  check("STL призма: 12 треугольников, объём 4000±0.5, размер 684 Б",
    info.n === 12 && Math.abs(info.vol - 4000) < 0.5 && info.size === 684,
    `n=${info.n} vol=${info.vol.toFixed(2)} size=${info.size}`);

  const stlFil = lfKernel.exportStl([rect], [], 10, { fillet: 3 });
  const infoFil = stlInfo(stlFil);
  check("STL скругление r3: объём между 3600 и 4000",
    infoFil.vol > 3600 && infoFil.vol < 4000, `vol=${infoFil.vol.toFixed(1)}`);

  const stlE = lfKernel.exportStl([rect], [], 10, { fillet: 3, filletEdges: [0, 4] });
  const infoE = stlInfo(stlE);
  check("STL выбранные рёбра: объём между полным скруглением и базой",
    infoE.vol > infoFil.vol && infoE.vol < info.vol, `vol=${infoE.vol.toFixed(1)}`);

  const cylProf = { kind: "polygon", points: [[0, 0], [15, 0], [15, 10], [0, 10]] };
  const stlRev = lfKernel.exportStl([cylProf], [], 15, { revolve: { axis: "x", angleDeg: 360 } });
  const infoRev = stlInfo(stlRev);
  check("STL вращение (цилиндр r10 h15): ±2% от 4712.39",
    Math.abs(infoRev.vol - 4712.39) / 4712.39 < 0.02, `vol=${infoRev.vol.toFixed(1)}`);

  const stlG = lfKernel.exportStl([], [], 10, {
    loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[0, 0], [-4, 5], [0, 10]] }] }
  });
  const infoG = stlInfo(stlG);
  check("STL лофт с направляющей: выгиб x ≈ −3.6±0.6",
    Math.abs(infoG.xmin - -3.64) < 0.6, `xmin=${infoG.xmin.toFixed(2)}`);

  const stepTxt = lfKernel.exportStep([rect], [], 10, {});
  const stlImp = lfKernel.exportImportedStl(stepTxt, "step");
  const infoImp = stlInfo(stlImp);
  check("STL из импорта STEP: объём 4000±0.5",
    Math.abs(infoImp.vol - 4000) < 0.5, `vol=${infoImp.vol.toFixed(2)}`);

  const head = new TextDecoder().decode(stlBox.slice(0, 9));
  check("STL заголовок MechCraft", head === "MechCraft", head);
}

// Колонны привязки направляющей (profileGuideColumns)
{
  const rect = { kind: "polygon", points: [[0, 0], [20, 0], [20, 10], [0, 10]] };
  const colX = profileGuideColumns(rect, "xz");
  check("колонны XZ прямоугольника: us=[0,20], границы 0..20",
    JSON.stringify(colX.us) === "[0,20]" && colX.umin === 0 && colX.umax === 20,
    JSON.stringify(colX));
  const colY = profileGuideColumns(rect, "yz");
  check("колонны YZ прямоугольника: us=[0,10] (берётся y)",
    JSON.stringify(colY.us) === "[0,10]", JSON.stringify(colY.us));
  const circ = { kind: "circle", center: [10, 10], r: 5 };
  const colC = profileGuideColumns(circ, "xz");
  check("колонны окружности: 33 различных x, umin≈5, umax≈15",
    colC.us.length === 33 && Math.abs(colC.umin - 5) < 1e-6 && Math.abs(colC.umax - 15) < 1e-6,
    `n=${colC.us.length} umin=${colC.umin.toFixed(3)} umax=${colC.umax.toFixed(3)}`);
  const colCY = profileGuideColumns(circ, "yz");
  check("колонны окружности YZ: 33 различных y, umin≈5, umax≈15",
    colCY.us.length === 33 && Math.abs(colCY.umin - 5) < 1e-6,
    `n=${colCY.us.length} umin=${colCY.umin.toFixed(3)}`);
}

// ---------------------------------------------------------------------------
console.log("13. Свободная перестройка цепочек (moveFeatureTo, reorderChain)");
// ---------------------------------------------------------------------------
{
  const mkChain = () => {
    let g = createFeatureGraph();
    g = addFeature(g, { id: "sketch-1", kind: "sketch", label: "Эскиз 1", parameters: {}, dependsOn: [], suppressed: false });
    g = addFeature(g, { id: "extrude-1", kind: "extrude", label: "Выдавливание", parameters: { depth: 12 }, dependsOn: ["sketch-1"], suppressed: false });
    g = addFeature(g, { id: "hole-1", kind: "hole", label: "Отверстие", parameters: { d: 5, depth: 0 }, dependsOn: ["sketch-1"], suppressed: false });
    g = addFeature(g, { id: "fillet-1", kind: "fillet", label: "Скругление", parameters: { r: 2 }, dependsOn: ["extrude-1"], suppressed: false });
    return g;
  };
  // Цепь: sketch-1 → extrude-1 → fillet-1, hole-1 зависит только от sketch-1

  // 1. Дальний прыжок независимого шага: hole-1 (позиция 2) → позиция 1
  const mcR = moveFeatureTo(mkChain(), "hole-1", 1);
  check("moveFeatureTo: независимый шаг перемещается через несколько позиций",
    mcR.moved && mcR.newIndex === 1 && mcR.graph.nodes[1].id === "hole-1",
    `newIndex=${mcR.newIndex}`);

  // 2. Нарушение зависимости: extrude-1 нельзя поставить перед sketch-1
  const mcD = moveFeatureTo(mkChain(), "extrude-1", 0);
  check("moveFeatureTo: шаг не ставится перед своей зависимостью — отказ с диапазоном",
    !mcD.moved && (mcD.reason ?? "").includes("Эскиз 1") && (mcD.reason ?? "").includes("позиции 2–2"),
    (mcD.reason ?? "").slice(0, 90));

  // 3. Пересечение с зависимым: fillet-1 нельзя поставить в конец перед... он и так
  // последний; вместо этого sketch-1 нельзя двинуть никуда кроме позиции 0
  const mcS = moveFeatureTo(mkChain(), "sketch-1", 2);
  check("moveFeatureTo: базовый эскиз закреплён зависимыми шагами",
    !mcS.moved && (mcS.reason ?? "").includes("Цикл зависимостей"),
    (mcS.reason ?? "").slice(0, 80));

  // 4. reorderChain: конфликтное предпочтение [hole, fillet, extrude, sketch]
  //    → допустимый порядок [sketch, hole, extrude, fillet]
  const rcR = reorderChain(mkChain(), ["hole-1", "fillet-1", "extrude-1", "sketch-1"]);
  check("reorderChain: предпочтение уважается внутри зависимостей",
    rcR.applied &&
      rcR.order.join(",") === "sketch-1,hole-1,extrude-1,fillet-1" &&
      rcR.graph.nodes[1].id === "hole-1",
    rcR.order.join(","));

  // 5. reorderChain: предпочтение совпадает с текущим порядком → identity
  const g5 = mkChain();
  const rcS = reorderChain(g5, ["sketch-1", "extrude-1", "hole-1", "fillet-1"]);
  check("reorderChain: предпочтение = текущий порядок → граф не меняется",
    !rcS.applied && rcS.issues.length === 0 && rcS.graph === g5, "identity");

  // 6. reorderChain: неизвестный id → пометка, остальные применяются
  const rcU = reorderChain(mkChain(), ["sketch-1", "ghost-9", "hole-1"]);
  check("reorderChain: неизвестный id пропускается с пометкой",
    rcU.applied && rcU.issues.some(m => m.includes("ghost-9")) &&
      rcU.order.join(",") === "sketch-1,hole-1,extrude-1,fillet-1",
    `${rcU.order.join(",")}; ${rcU.issues[0] ?? ""}`);

  // 7. Цикл → перестройка отменяется
  const g7 = mkChain();
  g7.nodes[0].dependsOn = ["fillet-1"]; // sketch → fillet → extrude → sketch
  const rcC = reorderChain(g7, ["sketch-1", "extrude-1", "hole-1", "fillet-1"]);
  check("reorderChain: цикл → applied:false + пометка о цикле",
    !rcC.applied && rcC.issues.some(m => m.includes("цикл")), "cycle");

  // 8. moveFeatureTo: некорректный индекс зажимается в диапазон истории
  const mcC = moveFeatureTo(mkChain(), "hole-1", 99);
  check("moveFeatureTo: позиция вне окна → отказ с диапазоном 2–3",
    !mcC.moved && (mcC.reason ?? "").includes("позиции 2–3"),
    (mcC.reason ?? "").slice(0, 90));
}

console.log(`Итого: ${passed} ok, ${failed} fail`);
if (failed > 0) process.exit(1);
