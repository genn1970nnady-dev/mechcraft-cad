// Зонд №8 (F1): лофт с направляющими через новый kernel API.
import { createLocalKernel, initOcct } from "../packages/cad-kernel/dist/index.js";
await initOcct();
const k = createLocalKernel();
const rect = { kind: "polygon", points: [[0, 0], [20, 0], [20, 20], [0, 20]] };

// 1. Экспорт STEP с направляющей
const step = k.exportStep([], [], 10, {
  loft: {
    bottom: rect,
    top: rect,
    guides: [{ plane: "xz", points: [[0, 0], [-4, 5], [0, 10]] }]
  }
});
const mesh = k.importShapeText(step, "step").mesh;
const flat = mesh.positions;
const xs = [], zs = [];
for (let i = 0; i + 2 < flat.length; i += 3) { xs.push(flat[i]); zs.push(flat[i + 2]); }
console.log("STEP: x", Math.min(...xs).toFixed(2), "..", Math.max(...xs).toFixed(2),
  "| volume", k.measure(mesh).volume.toFixed(1), "(база 4000)");

// 2. Планарное превью с направляющей
const pv = k.loftProfileSections([rect, rect], [0, 10], [
  { plane: "xz", points: [[0, 0], [-4, 5], [0, 10]] }
]);
const pxs = [];
for (let i = 0; i + 2 < pv.mesh.positions.length; i += 3) pxs.push(pv.mesh.positions[i]);
console.log("Превью: x", Math.min(...pxs).toFixed(2), "..", Math.max(...pxs).toFixed(2));

// 3. Валидации
const t = (name, fn) => { try { fn(); console.log("  ✗", name, "НЕ бросил"); } catch (e) { console.log("  ✓", name, "→", e.message.slice(0, 90)); } };
t("направляющая не покрывает высоту", () =>
  k.exportStep([], [], 10, { loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[0, 0], [0, 7]] }] } }));
t("начало не на контуре", () =>
  k.exportStep([], [], 10, { loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[5, 0], [5, 10]] }] } }));
t("направляющие + промежуточные сечения", () =>
  k.exportStep([], [], 10, {
    loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[0, 0], [0, 10]] }],
      sections: [{ loop: rect, z: 5 }] }
  }));
t("одна точка", () =>
  k.exportStep([], [], 10, { loft: { bottom: rect, top: rect, guides: [{ plane: "xz", points: [[0, 0]] }] } }));
t("превью: направляющая не на контуре", () =>
  k.loftProfileSections([rect, rect], [0, 10], [{ plane: "yz", points: [[3, 0], [3, 10]] }]));
