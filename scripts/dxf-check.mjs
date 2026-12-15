import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
const built = await build({ entryPoints: ['apps/web/src/dxf-import.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { parseDxf } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'));
const arcBuilt = await build({ entryPoints: ['apps/web/src/dxf-arc.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { dxfArcAngles } = await import('data:text/javascript;base64,' + Buffer.from(arcBuilt.outputFiles[0].contents).toString('base64'));
const indexBuilt = await build({ entryPoints: ['apps/web/src/dxf-point-index.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { DxfPointIndex } = await import('data:text/javascript;base64,' + Buffer.from(indexBuilt.outputFiles[0].contents).toString('base64'));
// Сопоставление пространственного индекса с прежним первым совпадением, включая границы ячеек.
const index = new DxfPointIndex(), reference = [];
let seed = 314159;
const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
for (let i = 0; i < 5000; i++) {
  const x = Math.round((random() - 0.5) * 100) / 1000 + (random() - 0.5) * 0.0002;
  const y = Math.round((random() - 0.5) * 100) / 1000 + (random() - 0.5) * 0.0002;
  let found = reference.find(p => Math.hypot(p.x - x, p.y - y) < 0.001);
  const got = index.getOrCreate(x, y, () => { const p = { x, y, id: `p${reference.length}` }; reference.push(p); return p.id; });
  assert.equal(got, (found ?? reference.at(-1)).id);
}
const edgeIndex = new DxfPointIndex();
assert.equal(edgeIndex.getOrCreate(-0.0001, 0, () => 'first'), 'first');
assert.equal(edgeIndex.getOrCreate(0.0001, 0, () => 'second'), 'first');
assert.equal(edgeIndex.getOrCreate(0.0009, 0, () => 'third'), 'third'); // строго меньше допуска
assert.throws(() => edgeIndex.getOrCreate(NaN, 0, () => 'bad'), /неконечные/);
const hugeIndex = new DxfPointIndex();
assert.equal(hugeIndex.getOrCreate(1e16, 0, () => 'huge'), 'huge');
assert.equal(hugeIndex.getOrCreate(1e16, 0, () => 'bad'), 'huge');
const many = new DxfPointIndex();
for (let i = 0; i < 60000; i++) assert.equal(many.getOrCreate(i, i % 17, () => String(i)), String(i));

// Авторский синтетический 2D-образец дверной панели: не сборка и не чертёж изделия.
const doorPanel = parseDxf(readFileSync('fixtures/door-panel-900x2000-test.dxf', 'utf8'));
assert.equal(doorPanel.units, 'мм');
assert.equal(doorPanel.lines.length, 8);
assert.equal(doorPanel.circles.length, 1);
assert.deepEqual(doorPanel.circles[0], { cx: 450, cy: 1500, r: 8 });
assert.equal(doorPanel.skipped.length, 0);
assert.equal(doorPanel.warnings.length, 0);

const rad = degrees => degrees * Math.PI / 180;
for (const [start, mid, end, expectedStart, expectedEnd] of [
  [0, 180, 270, 0, 270],       // большая дуга CCW
  [0, 270, 90, 90, 0],         // большая дуга CW
  [350, 0, 10, 350, 10],       // переход через 0°
  [10, 0, 350, 350, 10],       // обратный переход через 0°
  [0, 45, 90, 0, 90],
  [90, 45, 0, 0, 90],
]) {
  assert.deepEqual(dxfArcAngles(rad(start), rad(mid), rad(end)), {start: rad(expectedStart), end: rad(expectedEnd)});
}
const dxf = body => `0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;
const poly = dxf('0\nLWPOLYLINE\n70\n0\n10\n0\n20\n0\n10\n10\n20\n0\n42\n1\n10\n20\n20\n0\n');
const p = parseDxf(poly);
assert.deepEqual(p.lines[0], { x1: 0, y1: 0, x2: 10, y2: 0 }, 'bulge относится к своей вершине, а не к первой');
assert.ok(p.lines.length > 2);
assert.ok(Math.abs(p.lines.at(-1).x2 - 20) < 1e-8);
const closed = parseDxf(dxf('0\nLWPOLYLINE\n70\n1\n10\n0\n20\n0\n10\n1\n20\n0\n10\n1\n20\n1\n'));
assert.equal(closed.lines.length, 3);
assert.deepEqual(closed.lines[2], { x1: 1, y1: 1, x2: 0, y2: 0 });
const legacy = parseDxf(dxf('0\nPOLYLINE\n70\n1\n0\nVERTEX\n10\n0\n20\n0\n0\nVERTEX\n10\n10\n20\n0\n42\n1\n0\nVERTEX\n10\n10\n20\n10\n0\nSEQEND\n'));
assert.ok(legacy.lines.length > 3);
assert.deepEqual(legacy.lines[0], {x1: 0, y1: 0, x2: 10, y2: 0});
assert.ok(!legacy.skipped.length);
assert.ok(parseDxf(dxf('0\nPOLYLINE\n70\n8\n0\nVERTEX\n10\n1\n20\n1\n0\nSEQEND\n')).skipped.some(s => s.startsWith('POLYLINE')));
assert.ok(parseDxf(dxf('0\nPOLYLINE\n70\n0\n0\nVERTEX\n10\n1\n20\n1\n')).skipped.some(s => s.startsWith('POLYLINE')));
// 3D/OCS-объекты нельзя молча проецировать в рабочую плоскость.
for (const [type, body] of [
  ['LINE', '10\n0\n20\n0\n30\n1\n11\n10\n21\n0\n31\n0\n'],
  ['LINE', '10\n0\n20\n0\n11\n10\n21\n0\n31\n2\n'],
  ['CIRCLE', '10\n0\n20\n0\n30\n4\n40\n10\n'],
  ['ARC', '10\n0\n20\n0\n40\n10\n50\n0\n51\n90\n210\n0\n220\n0\n230\n-1\n'],
  ['LWPOLYLINE', '38\n3\n10\n0\n20\n0\n10\n10\n20\n0\n'],
  ['SPLINE', '71\n1\n210\n0\n220\n1\n230\n0\n10\n0\n20\n0\n10\n1\n20\n1\n40\n0\n40\n0\n40\n1\n40\n1\n']
]) {
  const unsupported = parseDxf(dxf(`0\n${type}\n${body}`));
  assert.ok(unsupported.skipped.includes(`${type}(3D/OCS)`), `${type}: отказ 3D/OCS`);
  assert.equal(unsupported.lines.length + unsupported.circles.length + unsupported.arcs.length + unsupported.splines.length, 0);
}
const oldOcs = parseDxf(dxf('0\nPOLYLINE\n70\n0\n210\n0\n220\n0\n230\n-1\n0\nVERTEX\n10\n0\n20\n0\n0\nVERTEX\n10\n1\n20\n0\n0\nSEQEND\n'));
assert.ok(oldOcs.skipped.some(x => x.startsWith('POLYLINE')));
assert.equal(oldOcs.lines.length, 0);
const planarOcs = parseDxf(dxf('0\nCIRCLE\n10\n0\n20\n0\n30\n0\n40\n2\n210\n0\n220\n0\n230\n1\n'));
assert.equal(planarOcs.circles.length, 1);
const mixed = parseDxf(dxf('0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n0\nCIRCLE\n10\n0\n20\n0\n30\n3\n40\n2\n'));
assert.equal(mixed.lines.length, 1);
assert.ok(mixed.skipped.includes('CIRCLE(3D/OCS)'));
const malformedFit = parseDxf(dxf('0\nSPLINE\n11\n0\n21\n0\n11\n5\n11\n10\n21\n0\n11\n20\n21\n0\n'));
assert.ok(malformedFit.skipped.includes('SPLINE(данные)'));
assert.equal(malformedFit.splines.length, 0);
const arc = parseDxf(dxf('0\nARC\n10\n0\n20\n0\n40\n1\n50\n720\n51\n90\n')).arcs[0];
assert.ok(Math.abs(arc.sweep - Math.PI / 2) < 1e-10);
// Равные углы ARC интерпретируются как полный оборот и не теряются в SketchArc.
for (const [a0, a1] of [[0, 0], [45, 405], [-360, 360]]) {
  const full = parseDxf(dxf(`0\nARC\n10\n3\n20\n4\n40\n5\n50\n${a0}\n51\n${a1}\n`));
  assert.deepEqual(full.circles, [{cx: 3, cy: 4, r: 5}]);
  assert.equal(full.arcs.length, 0);
  assert.ok(full.warnings.some(w => w.includes('принят за окружность')));
}
const hugeAngles = parseDxf(dxf('0\nARC\n10\n0\n20\n0\n40\n1\n50\n1e308\n51\n-1e308\n'));
assert.ok([...hugeAngles.arcs.map(a => a.start), ...hugeAngles.arcs.map(a => a.sweep)].every(Number.isFinite));
assert.equal(hugeAngles.arcs.length + hugeAngles.circles.length, 1);
// Широкие полилинии нельзя подменять осевыми линиями.
for (const code of [40, 41, 43]) {
  const wide = parseDxf(dxf(`0\nLWPOLYLINE\n${code}\n2\n10\n0\n20\n0\n10\n10\n20\n0\n`));
  assert.ok(wide.skipped.includes('LWPOLYLINE(ширина)'));
  assert.equal(wide.lines.length, 0);
}
const widthZero = parseDxf(dxf('0\nLWPOLYLINE\n43\n0\n10\n0\n20\n0\n40\n0\n41\n0\n10\n10\n20\n0\n'));
assert.equal(widthZero.lines.length, 1);
for (const [header, vertex] of [['40\n2\n', ''], ['', '41\n1\n']]) {
  const wide = parseDxf(dxf(`0\nPOLYLINE\n70\n0\n${header}0\nVERTEX\n10\n0\n20\n0\n${vertex}0\nVERTEX\n10\n1\n20\n0\n0\nSEQEND\n`));
  assert.ok(wide.skipped.some(x => x.startsWith('POLYLINE')));
  assert.equal(wide.lines.length, 0);
}
const verts = Array.from({length: 10000}, (_, i) => `10\n${i}\n20\n0\n42\n1\n`).join('');
assert.throws(() => parseDxf(dxf(`0\nLWPOLYLINE\n70\n0\n${verts}`)), /слишком сложный/);
const withUnits = (unit, body) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n${unit}\n0\nENDSEC\n${dxf(body)}`;
const inch = parseDxf(withUnits(1, '0\nLINE\n10\n1\n20\n2\n11\n3\n21\n4\n0\nCIRCLE\n10\n1\n20\n1\n40\n0.5\n0\nARC\n10\n0\n20\n0\n40\n2\n50\n0\n51\n90\n'));
assert.equal(inch.units, 'дюймы');
assert.ok(Math.abs(inch.lines[0].x2 - 76.2) < 1e-10);
assert.equal(inch.circles[0].r, 12.7);
assert.equal(inch.arcs[0].r, 50.8);
assert.ok(Math.abs(inch.arcs[0].sweep - Math.PI / 2) < 1e-12);
const cmPoly = parseDxf(withUnits(5, '0\nLWPOLYLINE\n10\n0\n20\n0\n42\n1\n10\n2\n20\n0\n'));
assert.ok(Math.abs(cmPoly.lines.at(-1).x2 - 20) < 1e-8);
assert.ok(cmPoly.lines.length > 2);
assert.equal(parseDxf(withUnits(0, '0\nCIRCLE\n10\n0\n20\n0\n40\n1\n')).units, null);
assert.throws(() => parseDxf(withUnits(99, '0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n')), /неизвестные единицы/);
assert.throws(() => parseDxf(`0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n0\nENDSEC\n${dxf('0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n')}`), /отсутствует значение/);

// ELLIPSE: полная кривая, поворот оси, неполный участок и перевод единиц.
const ellipseBody = '0\nELLIPSE\n10\n0\n20\n0\n11\n20\n21\n0\n40\n0.5\n41\n0\n42\n6.283185307179586\n';
const ellipse = parseDxf(dxf(ellipseBody));
assert.ok(ellipse.lines.length >= 72 && ellipse.warnings.some(x => x.includes('ELLIPSE')));
assert.deepEqual(ellipse.lines[0], {x1:20, y1:0, x2:ellipse.lines[0].x2, y2:ellipse.lines[0].y2});
assert.deepEqual([ellipse.lines.at(-1).x2, ellipse.lines.at(-1).y2], [20, 0]);
const area = Math.abs(ellipse.lines.reduce((sum, l) => sum + l.x1 * l.y2 - l.y1 * l.x2, 0) / 2);
assert.ok(Math.abs(area - Math.PI * 20 * 10) < 1);
const ellipseInch = parseDxf(withUnits(1, ellipseBody));
assert.ok(Math.abs(ellipseInch.lines[0].x1 - 508) < 1e-9);
assert.ok(Math.abs(Math.max(...ellipseInch.lines.map(l => l.y1)) - 254) < 0.1);
const quarter = parseDxf(dxf('0\nELLIPSE\n10\n2\n20\n3\n11\n0\n21\n10\n40\n0.5\n41\n0\n42\n1.5707963267948966\n'));
assert.ok(Math.hypot(quarter.lines[0].x1 - 2, quarter.lines[0].y1 - 13) < 1e-9);
assert.ok(Math.hypot(quarter.lines.at(-1).x2 + 3, quarter.lines.at(-1).y2 - 3) < 1e-9);
assert.ok(parseDxf(dxf('0\nELLIPSE\n10\n0\n20\n0\n11\n10\n21\n0\n40\n2\n')).skipped.includes('ELLIPSE(данные)'));
assert.ok(parseDxf(dxf('0\nELLIPSE\n10\n0\n20\n0\n11\n10\n21\n0\n31\n1\n40\n0.5\n')).skipped.includes('ELLIPSE(3D/OCS)'));
assert.throws(() => parseDxf(dxf('0\nELLIPSE\n10\n0\n20\n0\n11\n1e12\n21\n0\n40\n0.5\n')), /слишком сложный/);
// Узлы B-сплайна безразмерны и не масштабируются вместе с координатами.
const splineInches = parseDxf(withUnits(1, '0\nSPLINE\n71\n1\n10\n0\n20\n0\n10\n1\n20\n0\n40\n1e307\n40\n1e307\n40\n2e307\n40\n2e307\n'));
assert.equal(splineInches.lines.length, 1);
assert.ok(Math.abs(splineInches.lines[0].x2 - 25.4) < 1e-9);

// SPLINE: fit-точки → нативная сущность; закрытый флаг; единицы.
const splineFit = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n3\n72\n0\n73\n0\n74\n3\n' +
  '11\n0\n21\n0\n31\n0\n11\n20\n21\n30\n31\n0\n11\n40\n21\n0\n31\n0\n'
));
assert.equal(splineFit.splines.length, 1, 'fit-точки → нативный сплайн');
assert.equal(splineFit.splines[0].points.length, 3);
assert.equal(splineFit.splines[0].closed, false);
const splineClosed = parseDxf(dxf(
  '0\nSPLINE\n70\n9\n71\n3\n74\n3\n' +
  '11\n0\n21\n0\n31\n0\n11\n15\n21\n25\n31\n0\n11\n30\n21\n0\n31\n0\n'
));
assert.equal(splineClosed.splines[0].closed, true, 'флаг 70=9 → closed');
const splineUnits = parseDxf(withUnits(5, '0\nSPLINE\n70\n8\n71\n3\n74\n2\n11\n1\n21\n2\n31\n0\n11\n3\n21\n4\n31\n0\n'));
assert.ok(Math.abs(splineUnits.lines[0].x2 - 30) < 1e-10, 'fit-точки масштабируются единицами (см→мм)');
assert.deepEqual(splineUnits.lines[0], { x1: 10, y1: 20, x2: 30, y2: 40 }, 'две fit-точки → отрезок в мм');
assert.equal(splineUnits.splines.length, 0);

// При наличии контрольных и fit-точек источник кривой — контрольные + узлы.
const both = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n2\n' +
  '10\n0\n20\n0\n10\n10\n20\n10\n10\n20\n20\n0\n' +
  '40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n' +
  '11\n0\n21\n0\n11\n10\n21\n100\n11\n20\n21\n0\n'
));
assert.equal(both.splines.length, 0, 'fit не подменяет настоящую B-кривую');
assert.ok(both.lines.some(l => Math.abs(l.x2 - 10) < 1e-8 && Math.abs(l.y2 - 5) < 1e-8));
assert.ok(both.lines.every(l => l.y1 <= 5.000001 && l.y2 <= 5.000001));
const badCtrlWithFit = parseDxf(dxf('0\nSPLINE\n71\n2\n10\n0\n20\n0\n10\n1\n20\n1\n11\n0\n21\n0\n11\n1\n21\n1\n11\n2\n21\n0\n'));
assert.ok(badCtrlWithFit.skipped.includes('SPLINE(данные)'));
assert.equal(badCtrlWithFit.splines.length, 0, 'битую исходную кривую нельзя тихо заменить fit');
assert.ok(splineFit.warnings.some(w => w.includes('форма может отличаться')));
assert.ok(splineUnits.warnings.some(w => w.includes('заменена отрезком')));
const rationalMissing = parseDxf(dxf('0\nSPLINE\n70\n4\n71\n1\n10\n0\n20\n0\n10\n1\n20\n0\n40\n0\n40\n0\n40\n1\n40\n1\n'));
assert.ok(rationalMissing.skipped.includes('SPLINE(рациональная)'), 'рациональная без весов не импортируется');
assert.equal(rationalMissing.lines.length, 0);
const closedTwo = parseDxf(dxf('0\nSPLINE\n70\n1\n11\n0\n21\n0\n11\n1\n21\n1\n'));
assert.ok(closedTwo.skipped.includes('SPLINE(точек)'));
assert.equal(closedTwo.lines.length, 0);

// SPLINE: только контрольные точки → точный de Boor (кубический Безье на
// зажатом векторе [0,0,0,0,1,1,1,1]); B(0.5) = (P0+3P1+3P2+P3)/8.
const ctrlSpline = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n3\n72\n8\n73\n4\n74\n0\n' +
  '10\n0\n20\n0\n30\n0\n10\n10\n20\n0\n30\n0\n10\n20\n20\n10\n30\n0\n10\n30\n20\n10\n30\n0\n' +
  '40\n0\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n40\n1\n'
));
assert.equal(ctrlSpline.splines.length, 0, 'без fit-точек сплайн-сущности нет');
assert.ok(ctrlSpline.lines.length >= 12, `de Boor → отрезки (${ctrlSpline.lines.length})`);
assert.ok(Math.hypot(ctrlSpline.lines[0].x1 - 0, ctrlSpline.lines[0].y1 - 0) < 1e-9, 'начало = P0');
const last = ctrlSpline.lines.at(-1);
assert.ok(Math.hypot(last.x2 - 30, last.y2 - 10) < 1e-9, 'конец = P3');
assert.ok(
  ctrlSpline.lines.some(l =>
    Math.hypot((l.x1 + l.x2) / 2 - 15, (l.y1 + l.y2) / 2 - 5) < 1e-6 ||
    Math.hypot(l.x1 - 15, l.y1 - 5) < 1e-6 || Math.hypot(l.x2 - 15, l.y2 - 5) < 1e-6
  ),
  'B(0.5) = (15, 5) для Безье P0(0,0) P1(10,0) P2(20,10) P3(30,10)'
);
// Незажатые узлы: истинное начало/конец кривой не обязаны быть контрольными точками.
const uniform = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n2\n' +
  '10\n0\n20\n0\n10\n10\n20\n0\n10\n20\n20\n0\n10\n30\n20\n0\n' +
  '40\n0\n40\n1\n40\n2\n40\n3\n40\n4\n40\n5\n40\n6\n'
));
assert.ok(Math.abs(uniform.lines[0].x1 - 5) < 1e-9, 'незажатый: начало = 5, а не P0');
assert.ok(Math.abs(uniform.lines.at(-1).x2 - 25) < 1e-9, 'незажатый: конец = 25');
const closedBad = parseDxf(dxf(
  '0\nSPLINE\n70\n9\n71\n2\n' +
  '10\n0\n20\n0\n10\n10\n20\n0\n10\n20\n20\n0\n10\n30\n20\n0\n' +
  '40\n0\n40\n1\n40\n2\n40\n3\n40\n4\n40\n5\n40\n6\n'
));
assert.ok(closedBad.warnings.some(w => w.includes('концы не совпадают')), 'неверный closed не создаёт фальшивую хорду');
assert.equal(closedBad.lines.at(-1).x2, 25);
// Очень короткий узловой интервал должен присутствовать в аппроксимации.
const narrow = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n1\n' +
  '10\n0\n20\n0\n10\n10\n20\n0\n10\n10\n20\n10\n10\n20\n20\n10\n' +
  '40\n0\n40\n0\n40\n0.000001\n40\n0.999999\n40\n1\n40\n1\n'
));
assert.deepEqual(narrow.lines, [
  { x1: 0, y1: 0, x2: 10, y2: 0 },
  { x1: 10, y1: 0, x2: 10, y2: 10 },
  { x1: 10, y1: 10, x2: 20, y2: 10 }
]);
// Масштаб параметра не должен влиять на кривую даже при очень малых узлах.
const tinyKnots = parseDxf(dxf(
  '0\nSPLINE\n71\n2\n' +
  '10\n0\n20\n0\n10\n10\n20\n10\n10\n20\n20\n0\n' +
  '40\n0\n40\n0\n40\n0\n40\n1e-15\n40\n1e-15\n40\n1e-15\n'
));
assert.ok(tinyKnots.lines.some(l => Math.abs(l.x2 - 10) < 1e-8 && Math.abs(l.y2 - 5) < 1e-8), 'малые узлы: вершина B(0.5)');
// Кратность degree+1 задаёт разрыв, между частями не возникает лишней линии.
const discontinuous = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n1\n' +
  '10\n0\n20\n0\n10\n1\n20\n0\n10\n10\n20\n0\n10\n11\n20\n0\n' +
  '40\n0\n40\n0\n40\n0.5\n40\n0.5\n40\n1\n40\n1\n'
));
assert.equal(discontinuous.lines.length, 2);
assert.deepEqual(discontinuous.lines.map(l => [l.x1,l.x2]), [[0,1],[10,11]]);
const descendingKnots = parseDxf(dxf('0\nSPLINE\n71\n1\n10\n0\n20\n0\n10\n1\n20\n1\n40\n0\n40\n1\n40\n0\n40\n1\n'));
assert.ok(descendingKnots.skipped.includes('SPLINE(данные)'));
assert.equal(descendingKnots.lines.length, 0);

// SPLINE: рациональная (weights ≠ 1) — честный пропуск, не молчаливая аппроксимация.
const rational = parseDxf(dxf(
  '0\nSPLINE\n70\n12\n71\n3\n72\n8\n73\n4\n74\n0\n' +
  '10\n0\n20\n0\n10\n10\n20\n0\n10\n20\n20\n10\n10\n30\n20\n10\n' +
  '40\n0\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n40\n1\n41\n1\n41\n1\n41\n2\n41\n1\n'
));
assert.equal(rational.splines.length, 0);
assert.equal(rational.lines.length, 0);
assert.ok(rational.skipped.includes('SPLINE(рациональная)'));
// SPLINE: битые данные (узлов меньше, чем нужно) → пропуск с предупреждением.
const broken = parseDxf(dxf('0\nSPLINE\n70\n8\n71\n3\n72\n0\n73\n4\n74\n0\n10\n0\n20\n0\n10\n1\n20\n0\n10\n2\n20\n0\n10\n3\n20\n0\n'));
assert.equal(broken.splines.length, 0);
assert.ok(broken.skipped.includes('SPLINE(данные)'));
// SPLINE: степень 1 (полилиния из контрольных точек) → точные отрезки.
const deg1 = parseDxf(dxf(
  '0\nSPLINE\n70\n8\n71\n1\n72\n5\n73\n3\n74\n0\n' +
  '10\n0\n20\n0\n10\n10\n20\n0\n10\n10\n20\n10\n40\n0\n40\n0\n40\n0.5\n40\n1\n40\n1\n'
));
assert.deepEqual(deg1.lines, [
  { x1: 0, y1: 0, x2: 10, y2: 0 },
  { x1: 10, y1: 0, x2: 10, y2: 10 }
], 'степень 1 → прямые отрезки');
// Большие bulge-дуги не должны молча превышать допуск из-за минимального шага.
const hugeBulge = parseDxf(dxf('0\nLWPOLYLINE\n90\n2\n10\n-1000000\n20\n0\n42\n1\n10\n1000000\n20\n0\n'));
assert.ok(hugeBulge.lines.length > 3000);
for (const l of hugeBulge.lines) {
  const midRadius = Math.hypot((l.x1 + l.x2) / 2, (l.y1 + l.y2) / 2);
  assert.ok(1000000 - midRadius <= 0.100001, 'отклонение хорды bulge ≤ 0,1 мм');
}
assert.throws(() => parseDxf(dxf('0\nLWPOLYLINE\n90\n2\n10\n-1000000000000\n20\n0\n42\n1\n10\n1000000000000\n20\n0\n')), /слишком сложный/);
// Явно пустые числовые поля не должны превращаться в координату 0.
for (const [body, skipped] of [
  ['0\nLWPOLYLINE\n70\n\n10\n0\n20\n0\n10\n1\n20\n1\n', 'LWPOLYLINE(флаги)'],
  ['0\nSPLINE\n71\n\n11\n0\n21\n0\n11\n1\n21\n1\n', 'SPLINE(данные)'],
  ['0\nLINE\n10\n\n20\n1\n11\n2\n21\n3\n', 'LINE(координаты)'],
  ['0\nCIRCLE\n10\n\n20\n1\n40\n2\n', 'CIRCLE(радиус)'],
  ['0\nLWPOLYLINE\n10\n\n20\n0\n10\n1\n20\n1\n', 'LWPOLYLINE(вершины)'],
  ['0\nLWPOLYLINE\n10\n0\n20\n0\n42\n\n10\n1\n20\n1\n', 'LWPOLYLINE(вершины)'],
  ['0\nSPLINE\n71\n1\n10\n\n20\n0\n10\n1\n20\n1\n40\n0\n40\n0\n40\n1\n40\n1\n', 'SPLINE(данные)'],
]) {
  const malformed = parseDxf(dxf(body));
  assert.ok(malformed.skipped.includes(skipped), skipped);
  assert.equal(malformed.lines.length + malformed.circles.length + malformed.arcs.length + malformed.splines.length, 0);
}
// Повреждённый или усечённый ENTITIES не должен выдаваться за полный эскиз.
const truncatedBody = '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n';
assert.throws(() => parseDxf(truncatedBody), /ENTITIES не завершена/);
assert.throws(() => parseDxf(truncatedBody + '0\nEOF\n'), /ENTITIES не завершена/);
assert.throws(() => parseDxf(truncatedBody + '0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'), /ENTITIES не завершена/);
assert.equal(parseDxf(dxf('0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n')).lines.length, 1);
// Нативный fit-SPLINE не должен обходить общий лимит сложности импорта.
const giantFit = '0\nSPLINE\n' + Array.from({length: 60001}, (_, i) => `11\n${i}\n21\n0\n`).join('');
assert.throws(() => parseDxf(dxf(giantFit)), /слишком сложный/);
// Не смешивать геометрию пространства листа и явно скрытые сущности с моделью.
for (const [code, value] of [[60, '1'], [67, '1'], [60, ''], [67, '2']]) {
  const bad = parseDxf(dxf(`0\nLINE\n${code}\n${value}\n10\n0\n20\n0\n11\n1\n21\n1\n`));
  assert.equal(bad.lines.length, 0);
  assert.ok(bad.skipped.some(x => x.includes('скрыта или пространство листа')));
}
const visibleModel = parseDxf(dxf('0\nLINE\n60\n0\n67\n0\n10\n0\n20\n0\n11\n1\n21\n1\n'));
assert.equal(visibleModel.lines.length, 1);
for (const extra of ['0\nPOLYLINE\n67\n1\n', '0\nPOLYLINE\n']) {
  const hiddenVertex = extra.includes('67\n1') ? '' : '60\n1\n';
  const legacyHidden = parseDxf(dxf(extra + `0\nVERTEX\n${hiddenVertex}10\n0\n20\n0\n0\nVERTEX\n10\n1\n20\n1\n0\nSEQEND\n`));
  assert.equal(legacyHidden.lines.length, 0);
  assert.ok(legacyHidden.skipped.some(x => x.startsWith('POLYLINE')));
}
console.log('DXF checks: passed');
