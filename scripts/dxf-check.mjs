import assert from 'node:assert/strict';
import { build } from 'esbuild';
const built = await build({ entryPoints: ['apps/web/src/dxf-import.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { parseDxf } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'));
const arcBuilt = await build({ entryPoints: ['apps/web/src/dxf-arc.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { dxfArcAngles } = await import('data:text/javascript;base64,' + Buffer.from(arcBuilt.outputFiles[0].contents).toString('base64'));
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
const arc = parseDxf(dxf('0\nARC\n10\n0\n20\n0\n40\n1\n50\n720\n51\n90\n')).arcs[0];
assert.ok(Math.abs(arc.sweep - Math.PI / 2) < 1e-10);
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
console.log('DXF checks: passed');
