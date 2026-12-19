// Зонд №9 (G0): бинарный STL из меша OCCT-тесселяции → парсинг → объём.
import { createLocalKernel, initOcct } from "../packages/cad-kernel/dist/index.js";
await initOcct();
const k = createLocalKernel();

function meshToStl(mesh, name = "MechCraft CAD 1.2") {
  const header = Buffer.alloc(80);
  header.write(name.slice(0, 39), 0, "ascii");
  const idx = mesh.indices, pos = mesh.positions;
  const nTri = idx.length / 3;
  const buf = Buffer.alloc(84 + nTri * 50);
  header.copy(buf, 0);
  buf.writeUInt32LE(nTri, 80);
  let off = 84;
  for (let t = 0; t < nTri; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    buf.writeFloatLE(nx, off); buf.writeFloatLE(ny, off + 4); buf.writeFloatLE(nz, off + 8);
    buf.writeFloatLE(ax, off + 12); buf.writeFloatLE(ay, off + 16); buf.writeFloatLE(az, off + 20);
    buf.writeFloatLE(bx, off + 24); buf.writeFloatLE(by, off + 28); buf.writeFloatLE(bz, off + 32);
    buf.writeFloatLE(cx, off + 36); buf.writeFloatLE(cy, off + 40); buf.writeFloatLE(cz, off + 44);
    buf.writeUInt16LE(0, off + 48);
    off += 50;
  }
  return buf;
}

function stlVolume(buf) {
  const n = buf.readUInt32LE(80);
  let vol = 0;
  let tris = 0;
  for (let t = 0; t < n; t++) {
    const off = 84 + t * 50;
    const read = i => [buf.readFloatLE(off + 12 + i * 12), buf.readFloatLE(off + 16 + i * 12), buf.readFloatLE(off + 20 + i * 12)];
    const [ax, ay, az] = read(0), [bx, by, bz] = read(1), [cx, cy, cz] = read(2);
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    tris++;
  }
  return { vol: Math.abs(vol), tris };
}

const box = k.exportStep([{ kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] }], [], 10, {});
const meshBox = k.importShapeText(box, "step").mesh;
const stlBox = meshToStl(meshBox);
const vBox = stlVolume(stlBox);
console.log("бокс:", vBox.tris, "тр. | объём", vBox.vol.toFixed(2), "| размер", stlBox.length, "Б");

const fil = k.exportStep([{ kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] }], [], 10, { fillet: 3 });
const meshFil = k.importShapeText(fil, "step").mesh;
const vFil = stlVolume(meshToStl(meshFil));
console.log("скругление r3:", vFil.tris, "тр. | объём", vFil.vol.toFixed(2), "(ожидание < 4000)");

const filEdges = k.exportStep([{ kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] }], [], 10,
  { fillet: 3, filletEdges: [0, 4] });
const meshE = k.importShapeText(filEdges, "step").mesh;
const vE = stlVolume(meshToStl(meshE));
console.log("выбранные рёбра:", vE.tris, "тр. | объём", vE.vol.toFixed(2), "(между базой и полным)");

const stlRev = k.exportStep([{ kind: "polygon", points: [[0, 0], [15, 0], [15, 10], [0, 10]] }], [], 15, { revolve: { axis: "x", angleDeg: 360 } });
const meshRev = k.importShapeText(stlRev, "step").mesh;
const vRev = stlVolume(meshToStl(meshRev));
console.log("вращение:", vRev.tris, "тр. | объём", vRev.vol.toFixed(1), "(π·10²·15 ≈ 4712.4)");

console.log("валидация: 4000 точно =", Math.abs(vBox.vol - 4000) < 0.5,
  "| fillet < базы =", vFil.vol < vBox.vol && vFil.vol > 3600,
  "| edges между =", vE.vol > vFil.vol && vE.vol < vBox.vol,
  "| вращение ±2% =", Math.abs(vRev.vol - 4712.39) / 4712.39 < 0.02);
