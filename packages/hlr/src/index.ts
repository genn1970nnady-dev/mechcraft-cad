/**
 * HLR (Hidden Line Removal) для инженерных чертежей MechCraft CAD.
 *
 * Вход — триангулированное тело ядра (MeshData). Конвейер:
 * 1) extractFeatureEdges — рёбра признаков по сшитым вершинам: граничные,
 *    с диэдральным углом выше порога и гладкие (для силуэтов кривых
 *    поверхностей — отбираются по виду);
 * 2) проекции ГОСТ 2.305 (первый угол): главный вид (XZ), вид сверху под
 *    ним (XY), вид слева справа от главного (−Y→u, Z→v);
 * 3) скрытие линий выборкой: точки вдоль ребра проверяются на перекрытие
 *    треугольниками (барицентрическая принадлежность + глубина «к
 *    наблюдателю»), ребро режется на видимые/невидимые участки;
 * 4) buildDrawing — компоновка формата A4 (297×210) с рамкой (20/5/5/5),
 *    масштабом из ряда ГОСТ и упрощённой основной надписью 185×55
 *    (форма 1) в правом нижнем углу.
 *
 * Единицы: модель — мм, чертёж — мм на листе (координаты y вверх).
 */

export interface Seg2 {
  a: [number, number];
  b: [number, number];
}

export type Vec3 = [number, number, number];

export type ViewId = "front" | "top" | "left";

/**
 * База главного вида: с какой стороны мира находится наблюдатель главного
 * вида (спереди — по умолчанию, ось +Y к наблюдателю). Остальные два вида
 * (сверху под главным, слева справа) строятся относительно базы, как того
 * требует проекционная связь ГОСТ 2.305.
 */
export type BaseViewId = "front" | "back" | "left" | "right" | "top" | "bottom";

/**
 * Собственные повороты (det=+1), приводящие направление наблюдателя базы к
 * +Y: проекционный код остаётся неизменным, вид с выбранной базы не
 * зеркалится. front — тождество (историческое поведение).
 */
const BASE_ROTATIONS: Record<BaseViewId, (q: Vec3) => Vec3> = {
  front: q => [q[0], q[1], q[2]],
  back: q => [-q[0], -q[1], q[2]],
  right: q => [-q[1], q[0], q[2]],
  left: q => [q[1], -q[0], q[2]],
  top: q => [q[0], q[2], -q[1]],
  bottom: q => [q[0], -q[2], q[1]]
};

/**
 * Клип меша полупространством y ≤ at (разрез: половина между зрителем и
 * плоскостью убирается). Пересекающие треугольники режутся по Sutherland–
 * Hodgman; контур разреза становится граничными рёбрами и рисуется сам.
 */
function clipMeshY(m: HlrMesh, at: number): HlrMesh {
  const p = m.positions;
  const outPos: number[] = Array.from(p);
  const outIdx: number[] = [];
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const i0 = m.indices[t];
    const i1 = m.indices[t + 1];
    const i2 = m.indices[t + 2];
    const ys = [p[i0 * 3 + 1], p[i1 * 3 + 1], p[i2 * 3 + 1]];
    if (ys[0] <= at + 1e-9 && ys[1] <= at + 1e-9 && ys[2] <= at + 1e-9) {
      outIdx.push(i0, i1, i2);
      continue;
    }
    if (ys[0] > at + 1e-9 && ys[1] > at + 1e-9 && ys[2] > at + 1e-9) continue;
    const poly: Array<[number, number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const ia = [i0, i1, i2][k];
      const ib = [i0, i1, i2][(k + 1) % 3];
      const pa: [number, number, number] = [p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]];
      const pb: [number, number, number] = [p[ib * 3], p[ib * 3 + 1], p[ib * 3 + 2]];
      const ina = pa[1] <= at + 1e-9;
      const inb = pb[1] <= at + 1e-9;
      if (ina) poly.push(pa);
      if (ina !== inb) {
        const tt = (at - pa[1]) / (pb[1] - pa[1]);
        poly.push([pa[0] + tt * (pb[0] - pa[0]), at, pa[2] + tt * (pb[2] - pa[2])]);
      }
    }
    if (poly.length >= 3) {
      const ids = poly.map(q => {
        outPos.push(q[0], q[1], q[2]);
        return outPos.length / 3 - 1;
      });
      for (let k = 1; k + 1 < ids.length; k++) outIdx.push(ids[0], ids[k], ids[k + 1]);
    }
  }
  return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };
}

/**
 * Клип меша полупространством x ≤ at (keepLess) или x > at.
 * Для ступенчатого разреза: левая/правая половины тела до излома.
 */
function clipMeshX(m: HlrMesh, at: number, keepLess: boolean): HlrMesh {
  const p = m.positions;
  const outPos: number[] = Array.from(p);
  const outIdx: number[] = [];
  const inside = (x: number): boolean => (keepLess ? x <= at + 1e-9 : x > at + 1e-9);
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const i0 = m.indices[t];
    const i1 = m.indices[t + 1];
    const i2 = m.indices[t + 2];
    const xs = [p[i0 * 3], p[i1 * 3], p[i2 * 3]];
    if (inside(xs[0]) && inside(xs[1]) && inside(xs[2])) {
      outIdx.push(i0, i1, i2);
      continue;
    }
    if (!inside(xs[0]) && !inside(xs[1]) && !inside(xs[2])) continue;
    const poly: Array<[number, number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const ia = [i0, i1, i2][k];
      const ib = [i0, i1, i2][(k + 1) % 3];
      const pa: [number, number, number] = [p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]];
      const pb: [number, number, number] = [p[ib * 3], p[ib * 3 + 1], p[ib * 3 + 2]];
      const ina = inside(pa[0]);
      const inb = inside(pb[0]);
      if (ina) poly.push(pa);
      if (ina !== inb) {
        const tt = (at - pa[0]) / (pb[0] - pa[0]);
        poly.push([at, pa[1] + tt * (pb[1] - pa[1]), pa[2] + tt * (pb[2] - pa[2])]);
      }
    }
    if (poly.length >= 3) {
      const ids = poly.map(q => {
        outPos.push(q[0], q[1], q[2]);
        return outPos.length / 3 - 1;
      });
      for (let k = 1; k + 1 < ids.length; k++) outIdx.push(ids[0], ids[k], ids[k + 1]);
    }
  }
  return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };
}

/** Объединение мешов без булевых операций (конкатенация вершин/индексов). */
function mergeMeshes(a: HlrMesh, b: HlrMesh): HlrMesh {
  const off = a.positions.length / 3;
  const pos = new Float32Array(a.positions.length + b.positions.length);
  pos.set(a.positions, 0);
  pos.set(b.positions, a.positions.length);
  const idx = new Uint32Array(a.indices.length + b.indices.length);
  idx.set(a.indices, 0);
  for (let i = 0; i < b.indices.length; i++) idx[a.indices.length + i] = b.indices[i] + off;
  return { positions: pos, indices: idx };
}

/** Клип полигона сечения [x, z] полупространством x ≤ at / x > at. */
function clipPolyX(
  poly: Array<[number, number]>,
  at: number,
  keepLess: boolean
): Array<[number, number]> {
  const inside = (x: number): boolean => (keepLess ? x <= at + 1e-9 : x > at + 1e-9);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i];
    const B = poly[(i + 1) % poly.length];
    const ina = inside(A[0]);
    const inb = inside(B[0]);
    if (inb) {
      if (!ina) {
        const tt = (at - A[0]) / (B[0] - A[0]);
        out.push([at, A[1] + tt * (B[1] - A[1])]);
      }
      out.push(B);
    } else if (ina) {
      const tt = (at - A[0]) / (B[0] - A[0]);
      out.push([at, A[1] + tt * (B[1] - A[1])]);
    }
  }
  return out;
}

/**
 * Клип полигона [x, z] кругом (через выпуклый 64-угольник,
 * Sutherland–Hodgman): область местного разреза.
 */
function clipPolyCircle(
  poly: Array<[number, number]>,
  cx: number,
  cy: number,
  r: number
): Array<[number, number]> {
  const clip: Array<[number, number]> = [];
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    clip.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  let out = poly;
  for (let i = 0; i < clip.length; i++) {
    const A = clip[i];
    const B = clip[(i + 1) % clip.length];
    const ex = B[0] - A[0];
    const ey = B[1] - A[1];
    const side = (q: [number, number]): number => ex * (q[1] - A[1]) - ey * (q[0] - A[0]);
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const P = inp[k];
      const Q = inp[(k + 1) % inp.length];
      const sp = side(P);
      const sq = side(Q);
      if (sp >= 0) out.push(P);
      if ((sp >= 0) !== (sq >= 0)) {
        const t = sp / (sp - sq);
        out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]);
      }
    }
  }
  return out;
}

/**
 * Разрезка отрезка кругом области местного разреза: части классифицируются
 * по середине куска (внутри/снаружи круга). Отрезки без пересечений
 * классифицируются целиком.
 */
function splitSegByCircle(
  sg: Seg2,
  cx: number,
  cy: number,
  r: number
): Array<{ inside: boolean; seg: Seg2 }> {
  const insideP = (x: number, y: number): boolean =>
    Math.hypot(x - cx, y - cy) <= r + 1e-9;
  const dx = sg.b[0] - sg.a[0];
  const dy = sg.b[1] - sg.a[1];
  const fx = sg.a[0] - cx;
  const fy = sg.a[1] - cy;
  const A = dx * dx + dy * dy;
  if (A < 1e-12) return [{ inside: insideP(sg.a[0], sg.a[1]), seg: sg }];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - r * r;
  const ts: number[] = [0, 1];
  const disc = B * B - 4 * A * C;
  if (disc >= 0) {
    const sq = Math.sqrt(disc);
    for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
      if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
    }
  }
  ts.sort((p, q) => p - q);
  const out: Array<{ inside: boolean; seg: Seg2 }> = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    const t0 = ts[i];
    const t1 = ts[i + 1];
    if (t1 - t0 < 1e-9) continue;
    const tm = (t0 + t1) / 2;
    out.push({
      inside: insideP(sg.a[0] + tm * dx, sg.a[1] + tm * dy),
      seg: {
        a: [sg.a[0] + t0 * dx, sg.a[1] + t0 * dy],
        b: [sg.a[0] + t1 * dx, sg.a[1] + t1 * dy]
      }
    });
  }
  return out;
}

/**
 * Местный разрез: совмещение вида и разреза в круге области. Снаружи круга
 * остаётся полный вид (видимые и скрытые), внутри — проекция срезанного
 * тела (видимые) без скрытых линий; пересекающие границу отрезки делятся.
 */
function localCombine(
  full: { visible: Seg2[]; hidden: Seg2[] },
  sec: { visible: Seg2[]; hidden: Seg2[] },
  cx: number,
  cy: number,
  r: number
): { visible: Seg2[]; hidden: Seg2[] } {
  const visible: Seg2[] = [];
  const hidden: Seg2[] = [];
  for (const sg of sec.visible) {
    for (const p of splitSegByCircle(sg, cx, cy, r)) if (p.inside) visible.push(p.seg);
  }
  for (const sg of full.visible) {
    for (const p of splitSegByCircle(sg, cx, cy, r)) if (!p.inside) visible.push(p.seg);
  }
  for (const sg of full.hidden) {
    for (const p of splitSegByCircle(sg, cx, cy, r)) if (!p.inside) hidden.push(p.seg);
  }
  return { visible, hidden };
}

/**
 * Замкнутые контуры сечения плоскостью y = at: отрезки пересечения
 * треугольников с плоскостью, сшитые в полилинии. Точки — [x, z] (uv
 * главного вида без пересчёта: u = x, v = z).
 */
function planePolygonsY(m: HlrMesh, at: number): Array<Array<[number, number]>> {
  const p = m.positions;
  const segs: Array<[number, number, number, number]> = [];
  for (let t = 0; t + 2 < m.indices.length; t += 3) {
    const tri = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const ys = tri.map(k => p[k * 3 + 1]);
    const mn = Math.min(ys[0], ys[1], ys[2]);
    const mx = Math.max(ys[0], ys[1], ys[2]);
    if (!(mn < at - 1e-9 && mx > at + 1e-9)) continue;
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 3; k++) {
      const ia = tri[k];
      const ib = tri[(k + 1) % 3];
      const ya = p[ia * 3 + 1];
      const yb = p[ib * 3 + 1];
      if ((ya < at) !== (yb < at)) {
        const tt = (at - ya) / (yb - ya);
        pts.push([
          p[ia * 3] + tt * (p[ib * 3] - p[ia * 3]),
          p[ia * 3 + 2] + tt * (p[ib * 3 + 2] - p[ia * 3 + 2])
        ]);
      }
    }
    if (pts.length === 2 && Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) > 1e-7) {
      segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]]);
    }
  }
  const qk = (v: number): number => Math.round(v * 1e5);
  const key = (x: number, z: number): string => `${qk(x)}_${qk(z)}`;
  const same = (a: [number, number], b: [number, number]): boolean =>
    key(a[0], a[1]) === key(b[0], b[1]);
  const used = new Uint8Array(segs.length);
  const loops: Array<Array<[number, number]>> = [];
  for (let s0 = 0; s0 < segs.length; s0++) {
    if (used[s0]) continue;
    used[s0] = 1;
    const loop: Array<[number, number]> = [[segs[s0][0], segs[s0][1]], [segs[s0][2], segs[s0][3]]];
    let guard = segs.length + 2;
    while (guard-- > 0) {
      const tail = loop[loop.length - 1];
      if (same(tail, loop[0])) break;
      let found = false;
      for (let idx = 0; idx < segs.length; idx++) {
        if (used[idx]) continue;
        const sg = segs[idx];
        if (key(sg[0], sg[1]) === key(tail[0], tail[1])) {
          loop.push([sg[2], sg[3]]);
          used[idx] = 1;
          found = true;
          break;
        }
        if (key(sg[2], sg[3]) === key(tail[0], tail[1])) {
          loop.push([sg[0], sg[1]]);
          used[idx] = 1;
          found = true;
          break;
        }
      }
      if (!found) break;
    }
    if (loop.length >= 4 && same(loop[loop.length - 1], loop[0])) loops.push(loop);
  }
  return loops;
}

/**
 * Штриховка 45° (ГОСТ 2.306): отрезки семейства x − y = c внутри контуров,
 * сквозная чётно-нечётная пара по отсортированным пересечениям. Шаг — в
 * единицах uv (мм модели), подаётся как 3/scale для 3 мм на листе.
 */
function hatchSegments45(
  loops: Array<Array<[number, number]>>,
  spacing: number
): Seg2[] {
  if (loops.length === 0 || !(spacing > 0)) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const L of loops) {
    for (const q of L) {
      minX = Math.min(minX, q[0]);
      maxX = Math.max(maxX, q[0]);
      minY = Math.min(minY, q[1]);
      maxY = Math.max(maxY, q[1]);
    }
  }
  if (!Number.isFinite(minX)) return [];
  const out: Seg2[] = [];
  const c0 = Math.ceil((minX - maxY) / spacing - 1e-9) * spacing;
  for (let c = c0; c <= maxX - minY + 1e-9; c += spacing) {
    const pts: Array<[number, number]> = [];
    for (const L of loops) {
      for (let k = 0; k < L.length; k++) {
        const a = L[k];
        const b = L[(k + 1) % L.length];
        const d = b[0] - a[0] - (b[1] - a[1]);
        if (Math.abs(d) < 1e-12) continue;
        const tt = (c - (a[0] - a[1])) / d;
        if (tt < -1e-9 || tt > 1 + 1e-9) continue;
        pts.push([a[0] + tt * (b[0] - a[0]), a[1] + tt * (b[1] - a[1])]);
      }
    }
    pts.sort((q1, q2) => q1[0] + q1[1] - (q2[0] + q2[1]));
    const uniq: Array<[number, number]> = [];
    for (const q of pts) {
      if (uniq.length > 0 && Math.abs(q[0] + q[1] - (uniq[uniq.length - 1][0] + uniq[uniq.length - 1][1])) < 1e-7) {
        continue;
      }
      uniq.push(q);
    }
    for (let k = 0; k + 1 < uniq.length; k += 2) {
      const a = uniq[k];
      const b = uniq[k + 1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6) out.push({ a, b });
    }
  }
  return out;
}

/** Сетка, повёрнутая под выбранную базу (копия, вход не мутируется). */
function rotateMeshForBase(mesh: HlrMesh, base: BaseViewId): HlrMesh {
  if (base === "front") return mesh;
  const rot = BASE_ROTATIONS[base];
  const src = mesh.positions;
  const out = new Float32Array(src.length);
  for (let i = 0; i + 2 < src.length; i += 3) {
    const [x, y, z] = rot([src[i], src[i + 1], src[i + 2]]);
    out[i] = x;
    out[i + 1] = y;
    out[i + 2] = z;
  }
  return { positions: out, indices: mesh.indices };
}

/** Минимальный вход: позиции и индексы треугольников (MeshData совместим). */
export interface HlrMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface FeatureEdge {
  a: Vec3;
  b: Vec3;
  /** Нормали смежных треугольников; null — нет (граница). */
  n1: Vec3 | null;
  n2: Vec3 | null;
  /** true — гладкое ребро (участвует только как силуэт в конкретном виде). */
  smooth: boolean;
}

export interface TextItem {
  x: number;
  y: number;
  size: number;
  text: string;
  align?: "center" | "left" | "right";
  /** true — текст повёрнут на 90° (вертикальные размеры, ГОСТ 2.311). */
  rotated?: boolean;
}

/** Габаритный размер: линии (размерная + выносные + стрелки) и число (мм модели). */
export interface DimItem {
  lines: Seg2[];
  text: TextItem;
}

/** Отверстие для диаметрального выноса: центр в эскизных XY, радиус и глубина (мм модели). */
export interface HoleDim {
  x: number;
  y: number;
  r: number;
  /** Глубина глухого отверстия/кармана; 0 или undefined — сквозное. */
  depth?: number;
}

export interface ThreadSpec {
  /** Положение отверстия в мм модели (до поворота базы) — совпадает с HoleDim. */
  x: number;
  y: number;
  /** Номинал метрической резьбы, мм (4/5/6/8/10/12/16/20) — тонкие линии ГОСТ 2.311. */
  nominal: number;
  /** Шаг резьбы, мм; 0/undefined — крупный шаг (в обозначении не пишется). */
  pitch?: number;
  /** Глубина резьбы, мм; 0/undefined — на всю глубину отверстия (сквозная). */
  depth?: number;
}

/** Строка спецификации (упрощённая форма ГОСТ 2.106): наименование, кол-во, примечание. */
export interface BomRow {
  name: string;
  qty: number;
  note?: string;
}

/** Пункт технических требований (ГОСТ 2.316): строка текста; нумерация сквозная автоматически. */
export type TechReqItem = string;

/** Радиусный вынос дуги контура: якорь на дуге, центр и радиус, мм модели. */
export interface ArcDim {
  ax: number;
  ay: number;
  cx: number;
  cy: number;
  r: number;
}

export interface DrawingView {
  visible: Seg2[];
  hidden: Seg2[];
  /** Осевые линии (ГОСТ 2.303): штрихпунктирные, координаты листа. */
  axes?: Seg2[];
  /** Центр вида на листе, мм; uv-центр вида. */
  cx: number;
  cy: number;
  s: number;
}

export interface TitleBlockInfo {
  /** Параметр шероховатости Ra, мкм (ГОСТ 2.310): знак в правом верхнем углу. */
  roughness?: number;
  designation?: string;
  name?: string;
  material?: string;
  massG?: number;
  author?: string;
  date?: string;
}

export interface DrawingDoc {
  sheetW: number;
  sheetH: number;
  scale: number;
  scaleLabel: string;
  frame: Seg2[];
  title: { lines: Seg2[]; texts: TextItem[] };
  views: Record<ViewId, DrawingView> & { iso?: DrawingView };
  /** Габаритные размеры главного вида (ширина и высота в мм модели). */
  dims: DimItem[];
  /** Обнаруженная фаска на главном виде, мм (0/undefined — нет). */
  chamferC?: number;
  /** true — запрошенный масштаб не поместился и уменьшен по ряду ГОСТ. */
  scaleClamped?: boolean;
  /** Значение Ra, мкм (0/undefined — знак не рисуется). */
  roughness?: number;
  /** Знак шероховатости (ГОСТ 2.310): линии знаков и тексты на листе. */
  roughnessMark?: { lines: Seg2[]; texts: TextItem[] };
  /** Тонкие линии резьбы (ГОСТ 2.311): образующие номинала и дуга 3/4 по видам. */
  threadLines?: Array<{ view: ViewId; segs: Seg2[] }>;
  /** Спецификация: таблица над штампом (линии и тексты на листе). */
  bom?: { lines: Seg2[]; texts: TextItem[] };
  /** Высота таблицы спецификации, мм (0/undefined — выключена). */
  bomH?: number;
  /** Технические требования (ГОСТ 2.316): текстовая колонка над штампом. */
  tech?: { texts: TextItem[] };
  /** Высота блока ТТ (строки × межстрочный шаг), мм (0/undefined — выключено). */
  techH?: number;
  /** Буквенные обозначения разреза: «А» у стрелок следа и «А-А» над видом. */
  labels?: TextItem[];
  /** Диапазон положения секущей плоскости по оси взгляда (мм модели). */
  sectionRange?: [number, number];
  /** Ступенчатый разрез: вторая плоскость и абсцисса излома (мм модели). */
  sectionStepped?: { at2: number; bendX: number };
  /** Габарит тела по x (мм модели) — для ползунка излома. */
  sectionRangeX?: [number, number];
  /** Габарит тела по z (мм модели) — для центра области местного разреза. */
  sectionRangeZ?: [number, number];
  /**
   * Местный разрез (ГОСТ 2.305): центр круга области в uv главного вида
   * (x, z мм модели) и радиус; при отсутствии — разрез не местный.
   */
  sectionLocal?: { cx: number; cy: number; r: number };
  /** Выносной элемент (ГОСТ 2.314): маркер на главном виде + увеличенный вид. */
  detail?: {
    letter: string;
    scaleLabel: string;
    view: DrawingView;
    markerCx: number;
    markerCy: number;
    markerR: number;
    markerLines: Seg2[];
  };
  /** Всего рёбер признаков в модели. */
  edgeCount: number;
}

export const SHEET_W = 297;
export const SHEET_H = 210;
/** Рамка: поле слева 20 мм (под подшивку), остальные 5 мм. */
export const FRAME = { left: 20, right: 5, top: 5, bottom: 5 };
/** Основная надпись 185×55 в правом нижнем углу рамки (упрощённая форма 1). */
export const TITLE_W = 185;
export const TITLE_H = 55;

const EPS = 1e-9;
/** Порог диэдрального угла признакового ребра (косинус 20°). */
const DIHEDRAL_COS = Math.cos((20 * Math.PI) / 180);

const quant = (v: number): number => Math.round(v * 1e5);

function faceNormal(
  p: Float32Array,
  i0: number,
  i1: number,
  i2: number
): Vec3 | null {
  const ax = p[i1 * 3] - p[i0 * 3];
  const ay = p[i1 * 3 + 1] - p[i0 * 3 + 1];
  const az = p[i1 * 3 + 2] - p[i0 * 3 + 2];
  const bx = p[i2 * 3] - p[i0 * 3];
  const by = p[i2 * 3 + 1] - p[i0 * 3 + 1];
  const bz = p[i2 * 3 + 2] - p[i0 * 3 + 2];
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (!(len > EPS)) return null;
  return [nx / len, ny / len, nz / len];
}

/**
 * Рёбра признаков: сшивка вершин по координатам (тесселяция дублирует
 * вершины), граничные и «острые» (диэдральный угол > порога) рёбра.
 * Гладкие рёбра тоже возвращаются — по виду они дают силуэты кривых
 * поверхностей (цилиндр отверстия, тела вращения).
 */
export function extractFeatureEdges(
  mesh: HlrMesh,
  dihedralCos = DIHEDRAL_COS
): FeatureEdge[] {
  const p = mesh.positions;
  const rep = new Map<string, number>();
  const repCoord: Vec3[] = [];
  const map = new Uint32Array(p.length / 3);
  for (let i = 0; i < p.length / 3; i++) {
    const key = `${quant(p[i * 3])},${quant(p[i * 3 + 1])},${quant(p[i * 3 + 2])}`;
    let r = rep.get(key);
    if (r === undefined) {
      r = repCoord.length;
      rep.set(key, r);
      repCoord.push([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
    }
    map[i] = r;
  }
  interface EdgeRec {
    tris: Vec3[];
  }
  const edges = new Map<string, EdgeRec>();
  const addEdge = (ra: number, rb: number, n: Vec3): void => {
    if (ra === rb) return;
    const key = ra < rb ? `${ra}_${rb}` : `${rb}_${ra}`;
    let e = edges.get(key);
    if (!e) {
      e = { tris: [] };
      edges.set(key, e);
    }
    e.tris.push(n);
  };
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const i0 = mesh.indices[t];
    const i1 = mesh.indices[t + 1];
    const i2 = mesh.indices[t + 2];
    const n = faceNormal(p, i0, i1, i2);
    if (!n) continue;
    const ra = map[i0];
    const rb = map[i1];
    const rc = map[i2];
    addEdge(ra, rb, n);
    addEdge(rb, rc, n);
    addEdge(rc, ra, n);
  }
  const out: FeatureEdge[] = [];
  for (const [key, e] of edges) {
    const [sa, sb] = key.split("_");
    const ia = Number(sa);
    const ib = Number(sb);
    const a = repCoord[ia];
    const b = repCoord[ib];
    if (e.tris.length === 1) {
      out.push({ a, b, n1: e.tris[0], n2: null, smooth: false });
    } else if (e.tris.length === 2) {
      const dot =
        e.tris[0][0] * e.tris[1][0] +
        e.tris[0][1] * e.tris[1][1] +
        e.tris[0][2] * e.tris[1][2];
      out.push({ a, b, n1: e.tris[0], n2: e.tris[1], smooth: dot >= dihedralCos });
    } else {
      // Неинкапулированная сетка (три и более треугольников на ребро) —
      // считаем признаковым всегда.
      out.push({ a, b, n1: e.tris[0], n2: e.tris[1] ?? null, smooth: false });
    }
  }
  return out;
}

/**
 * Виды проекций: три ортогональных по ГОСТ 2.305 + прямоугольная изометрия
 * по ГОСТ 2.317 (наблюдатель в октанте (+1,+1,+1): ось X — вниз-влево под
 * 150°, ось Y — вниз-вправо под 30°, ось Z — вертикаль).
 */
export type ProjView = ViewId | "iso";

/** Экранное право r, верх u и «к наблюдателю» w каждого вида. */
const VIEW_AXES: Record<ProjView, { r: Vec3; u: Vec3; w: Vec3 }> = {
  front: { r: [1, 0, 0], u: [0, 0, 1], w: [0, 1, 0] },
  top: { r: [1, 0, 0], u: [0, 1, 0], w: [0, 0, 1] },
  left: { r: [0, -1, 0], u: [0, 0, 1], w: [-1, 0, 0] },
  iso: {
    r: [-1 / Math.SQRT2, 1 / Math.SQRT2, 0],
    u: [-1 / Math.sqrt(6), -1 / Math.sqrt(6), 2 / Math.sqrt(6)],
    w: [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)]
  }
};

const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Проекция точки вида: главный (XZ), сверху (XY), слева (−Y, Z) — первый угол. */
function uv(view: ProjView, q: Vec3): [number, number] {
  const a = VIEW_AXES[view];
  return [dot3(a.r, q), dot3(a.u, q)];
}

/** Компонента «к наблюдателю»: чем больше, тем ближе к зрителю вида. */
function towardViewer(view: ProjView, q: Vec3): number {
  return dot3(VIEW_AXES[view].w, q);
}

/** Компонента нормали «к наблюдателю» того же направления. */
function normalComponent(view: ProjView, n: Vec3): number {
  return dot3(VIEW_AXES[view].w, n);
}

/** Рёбра данного вида: негладкие — всегда; гладкие — только силуэтные. */
function edgesForView(view: ProjView, edges: FeatureEdge[]): FeatureEdge[] {
  const out: FeatureEdge[] = [];
  for (const e of edges) {
    if (!e.smooth) {
      out.push(e);
      continue;
    }
    if (!e.n1 || !e.n2) continue;
    const s1 = normalComponent(view, e.n1);
    const s2 = normalComponent(view, e.n2);
    if (Math.sign(s1) !== Math.sign(s2) && Math.abs(s1) > EPS && Math.abs(s2) > EPS)
      out.push(e);
  }
  return out;
}

function distToSeg2(
  px: number,
  py: number,
  s: Seg2
): number {
  const dx = s.b[0] - s.a[0];
  const dy = s.b[1] - s.a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return Math.hypot(px - s.a[0], py - s.a[1]);
  let t = ((px - s.a[0]) * dx + (py - s.a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (s.a[0] + t * dx), py - (s.a[1] + t * dy));
}

/**
 * Разрезает рёбра вида на видимые и скрытые участки (выборка точек вдоль
 * ребра, перекрытие треугольниками по глубине). Нулевые в проекции участки
 * отбрасываются; скрытые, совпадающие с видимыми (штамповка дубликатов
 * рёбер симметрии), удаляются на уровне buildDrawing.
 */
function hiddenLineSegments(
  mesh: HlrMesh,
  view: ProjView,
  edges: FeatureEdge[],
  diag: number,
  samples = 9
): { visible: Seg2[]; hidden: Seg2[] } {
  const p = mesh.positions;
  const eps = 1e-6 * Math.max(diag, 1);
  // Проекция всех треугольников один раз.
  interface Tri2 {
    x: [number, number, number];
    y: [number, number, number];
    d: [number, number, number];
  }
  const tris: Tri2[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let t = 0; t + 2 < mesh.indices.length; t += 3) {
    const q: Vec3[] = [0, 1, 2].map(k => {
      const i = mesh.indices[t + k];
      return [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]] as Vec3;
    });
    const u0 = uv(view, q[0]);
    const u1 = uv(view, q[1]);
    const u2 = uv(view, q[2]);
    const area =
      (u1[0] - u0[0]) * (u2[1] - u0[1]) - (u1[1] - u0[1]) * (u2[0] - u0[0]);
    if (Math.abs(area) < 1e-12) continue; // ребро к зрителю — не перекрывает
    for (const qk of q) {
      const u = uv(view, qk);
      minX = Math.min(minX, u[0]);
      maxX = Math.max(maxX, u[0]);
      minY = Math.min(minY, u[1]);
      maxY = Math.max(maxY, u[1]);
    }
    tris.push({
      x: [u0[0], u1[0], u2[0]],
      y: [u0[1], u1[1], u2[1]],
      d: [towardViewer(view, q[0]), towardViewer(view, q[1]), towardViewer(view, q[2])]
    });
  }
  const visible: Seg2[] = [];
  const hidden: Seg2[] = [];
  if (tris.length === 0) {
    for (const e of edges) {
      const a = uv(view, e.a);
      const b = uv(view, e.b);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) visible.push({ a, b });
    }
    return { visible, hidden };
  }
  const ops = tris.length * edges.length * samples;
  const K = ops > 2.5e7 ? 5 : samples;
  if (tris.length * edges.length * K > 2.5e7) {
    // Плотные импортированные сетки: скрытие не считаем, все рёбра видимы.
    for (const e of edges) {
      const a = uv(view, e.a);
      const b = uv(view, e.b);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) visible.push({ a, b });
    }
    return { visible, hidden };
  }
  const occluded = (ux: number, uy: number, dSample: number): boolean => {
    if (ux < minX - eps || ux > maxX + eps || uy < minY - eps || uy > maxY + eps)
      return false;
    for (const tri of tris) {
      const d = (tri.x[1] - tri.x[0]) * (tri.y[2] - tri.y[0]) - (tri.y[1] - tri.y[0]) * (tri.x[2] - tri.x[0]);
      if (Math.abs(d) < 1e-12) continue;
      const b1 = ((ux - tri.x[0]) * (tri.y[2] - tri.y[0]) - (uy - tri.y[0]) * (tri.x[2] - tri.x[0])) / d;
      const b2 = ((tri.x[1] - tri.x[0]) * (uy - tri.y[0]) - (tri.y[1] - tri.y[0]) * (ux - tri.x[0])) / d;
      if (b1 < -1e-9 || b2 < -1e-9 || b1 + b2 > 1 + 1e-9) continue;
      const b0 = 1 - b1 - b2;
      const dTri = b0 * tri.d[0] + b1 * tri.d[1] + b2 * tri.d[2];
      if (dTri > dSample + eps) return true;
    }
    return false;
  };
  for (const e of edges) {
    const a3 = e.a;
    const b3 = e.b;
    const ua = uv(view, a3);
    const ub = uv(view, b3);
    const da = towardViewer(view, a3);
    const db = towardViewer(view, b3);
    const states: boolean[] = [];
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < K; k++) {
      const t = k / (K - 1);
      const ux = ua[0] + (ub[0] - ua[0]) * t;
      const uy = ua[1] + (ub[1] - ua[1]) * t;
      pts.push([ux, uy]);
      states.push(!occluded(ux, uy, da + (db - da) * t));
    }
    // Соседние участки одного состояния склеиваются в один сегмент.
    let runStart = 0;
    const flush = (end: number): void => {
      const seg: Seg2 = { a: pts[runStart], b: pts[end] };
      if (Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) >= 1e-9) {
        if (states[runStart]) visible.push(seg);
        else hidden.push(seg);
      }
    };
    for (let k = 1; k < K; k++) {
      if (states[k] !== states[runStart]) {
        flush(k);
        runStart = k;
      }
    }
    flush(K - 1);
  }
  return { visible, hidden };
}

/** Скрытые участки, совпадающие с видимыми (общие рёбра), убираем. */
function dropCoveredHidden(v: Seg2[], h: Seg2[]): Seg2[] {
  return h.filter(seg => {
    const mx = (seg.a[0] + seg.b[0]) / 2;
    const my = (seg.a[1] + seg.b[1]) / 2;
    return !v.some(s => distToSeg2(mx, my, s) < 1e-6);
  });
}

const SCALE_ROW = [2, 1, 0.5, 0.4, 0.25, 0.2, 0.1, 0.05, 0.04, 0.025, 0.02, 0.01];

// Технические требования (ГОСТ 2.316): текстовая колонка над штампом.
const TECH_COL_W = 185;   // ширина колонки, мм (п. 4.10 — не более 185)
const TECH_SIZE = 3.5;    // высота шрифта, мм (ГОСТ 2.304)
const TECH_LINE_H = 6;    // межстрочный шаг, мм
const TECH_GAP = 12;      // зазор между ТТ и штампом/таблицей, мм
const TECH_MAX_LINES = 16; // максимум строк на листе (с переносами)
const TECH_MAX_ITEMS = 12; // максимум пунктов (как у спецификации)

function scaleLabel(s: number): string {
  if (s >= 1 - 1e-9) return `${Math.round(s)}:1`;
  // 100/s через округление: 1/0.4 = 2.4999… в double, надо «1:2.5», не «1:2».
  const inv = Math.round(100 / s) / 100;
  return `1:${Number.isInteger(inv) ? inv : inv.toFixed(1)}`;
}

/**
 * Компоновка чертежа A4: главный вид + вид сверху под ним + вид слева
 * справа (проекционная связь), масштаб из ряда ГОСТ, рамка и основная
 * надпись. Сегменты видов возвращаются уже в координатах листа (мм).
 */
/** Размерное число: до одного знака после точки, без хвостовых нулей. */
const dimValue = (v: number): string => {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

/** Габарит облака точек вдоль направления n. */
const eMinAxis = (pos: ArrayLike<number>, n: [number, number, number]): number => {
  let m = Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    m = Math.min(m, n[0] * pos[i] + n[1] * pos[i + 1] + n[2] * pos[i + 2]);
  }
  return m;
};
const eMaxAxis = (pos: ArrayLike<number>, n: [number, number, number]): number => {
  let m = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    m = Math.max(m, n[0] * pos[i] + n[1] * pos[i + 1] + n[2] * pos[i + 2]);
  }
  return m;
};

/** Отрезок, обрезанный окружностью (центр c, радиус R); null — снаружи. */
const clipSegCircle = (seg: Seg2, c: [number, number], R: number): Seg2 | null => {
  const dx = seg.b[0] - seg.a[0];
  const dy = seg.b[1] - seg.a[1];
  const fx = seg.a[0] - c[0];
  const fy = seg.a[1] - c[1];
  const A = dx * dx + dy * dy;
  if (A < 1e-12) return Math.hypot(fx, fy) <= R ? seg : null;
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - R * R;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return null;
  const sq = Math.sqrt(disc);
  const lo = Math.max(0, (-B - sq) / (2 * A));
  const hi = Math.min(1, (-B + sq) / (2 * A));
  if (hi <= lo + 1e-12) return null;
  return {
    a: [seg.a[0] + lo * dx, seg.a[1] + lo * dy],
    b: [seg.a[0] + hi * dx, seg.a[1] + hi * dy]
  };
};

export function buildDrawing(
  mesh: HlrMesh,
  info: TitleBlockInfo = {},
  baseView: BaseViewId = "front",
  iso = false,
  holes: HoleDim[] = [],
  arcs: ArcDim[] = [],
  scaleOverride: number | null = null,
  section: {
    at: number;
    mode?: "full" | "half" | "stepped" | "local";
    at2?: number;
    bendX?: number;
    /** Местный разрез: центр круга области в uv главного вида и радиус (мм модели). */
    local?: { cx: number; cy: number; r: number };
  } | null = null,
  detail: { holeIdx: number; r: number; mult: number } | null = null,
  threads: ThreadSpec[] = [],
  bom: BomRow[] = [],
  tech: TechReqItem[] = []
): DrawingDoc {
  // Единый поворот под базу: и рёбра, и сетка окклюзии из одного
  // пространства (раньше сетка окклюзии бралась неповернутой — при
  // базе ≠ front скрытые линии считались по чужой геометрии).
  const rot = rotateMeshForBase(mesh, baseView);
  const edges = extractFeatureEdges(rot);
  let diag = 1;
  {
    const p = mesh.positions;
    for (let i = 0; i + 2 < p.length; i += 3)
      diag = Math.max(diag, Math.hypot(p[i], p[i + 1], p[i + 2]));
    diag *= 2;
  }
  const raw: Record<ProjView, { visible: Seg2[]; hidden: Seg2[] }> = {
    front: { visible: [], hidden: [] },
    top: { visible: [], hidden: [] },
    left: { visible: [], hidden: [] },
    iso: { visible: [], hidden: [] }
  };
  // Разрез: секущая плоскость ⊥ оси взгляда главного вида; убирается
  // половина между зрителем и плоскостью (y ≤ at в повёрнутом теле).
  let meshFront = rot;
  let edgesFront = edges;
  let sectionLoops: Array<Array<[number, number]>> = [];
  let sectionAt = NaN;
  let sectionYRange: [number, number] | null = null;
  let sectionXRange: [number, number] | null = null;
  let sectionZRange: [number, number] | null = null;
  /** Ступенчатый разрез: вторая плоскость и абсцисса излома. */
  let sectionStepped: { at2: number; bendX: number } | null = null;
  /** Местный разрез: круг области в uv главного вида. */
  let sectionLocal: { cx: number; cy: number; r: number } | null = null;
  if (section && Number.isFinite(section.at)) {
    let ry0 = Infinity;
    let ry1 = -Infinity;
    let rx0 = Infinity;
    let rx1 = -Infinity;
    let rz0 = Infinity;
    let rz1 = -Infinity;
    {
      const rp = rot.positions;
      for (let i = 0; i + 2 < rp.length; i += 3) {
        ry0 = Math.min(ry0, rp[i + 1]);
        ry1 = Math.max(ry1, rp[i + 1]);
        rx0 = Math.min(rx0, rp[i]);
        rx1 = Math.max(rx1, rp[i]);
        rz0 = Math.min(rz0, rp[i + 2]);
        rz1 = Math.max(rz1, rp[i + 2]);
      }
    }
    sectionYRange = [ry0, ry1];
    sectionXRange = [rx0, rx1];
    sectionZRange = [rz0, rz1];
    const span = Math.max(ry1 - ry0, 1e-6);
    sectionAt = Math.min(Math.max(section.at, ry0 + span * 1e-3), ry1 - span * 1e-3);
    const steppedOk =
      section.mode === "stepped" &&
      Number.isFinite(section.at2) &&
      Number.isFinite(section.bendX) &&
      Math.abs(section.at2! - section.at) > span * 1e-3;
    if (steppedOk) {
      // Ступенчатый разрез (ГОСТ 2.305): две параллельные плоскости
      // y = at / y = at2 с изломом по x = bendX; стенка излома и её рёбра
      // в сечении не отображаются.
      const at2 = Math.min(Math.max(section.at2!, ry0 + span * 1e-3), ry1 - span * 1e-3);
      const rspanX = Math.max(rx1 - rx0, 1e-6);
      const xB = Math.min(Math.max(section.bendX!, rx0 + rspanX * 1e-3), rx1 - rspanX * 1e-3);
      sectionStepped = { at2, bendX: xB };
      const m1 = clipMeshX(clipMeshY(rot, sectionAt), xB, true);
      const m2 = clipMeshX(clipMeshY(rot, at2), xB, false);
      meshFront = mergeMeshes(m1, m2);
      edgesFront = extractFeatureEdges(meshFront).filter(
        e => !(Math.abs(e.a[0] - xB) < 1e-6 && Math.abs(e.b[0] - xB) < 1e-6)
      );
      sectionLoops = [
        ...planePolygonsY(rot, sectionAt).map(pl => clipPolyX(pl, xB, true)),
        ...planePolygonsY(rot, at2).map(pl => clipPolyX(pl, xB, false))
      ].filter(pl => pl.length >= 3);
    } else {
      meshFront = clipMeshY(rot, sectionAt);
      edgesFront = extractFeatureEdges(meshFront);
      sectionLoops = planePolygonsY(rot, sectionAt);
      // Местный разрез (ГОСТ 2.305): сечение только в круге области с
      // волнистой границей; буквенное обозначение не ставится.
      if (section.mode === "local" && section.local) {
        const L = section.local;
        if (
          Number.isFinite(L.cx) &&
          Number.isFinite(L.cy) &&
          Number.isFinite(L.r) &&
          L.r > span * 1e-3
        ) {
          const cx = Math.min(Math.max(L.cx, rx0), rx1);
          const cy = Math.min(Math.max(L.cy, rz0), rz1);
          const r = Math.min(L.r, cx - rx0, rx1 - cx, cy - rz0, rz1 - cy);
          if (r > span * 1e-3) sectionLocal = { cx, cy, r };
        }
      }
    }
  }
  for (const view of (iso ? ["front", "top", "left", "iso"] : ["front", "top", "left"]) as ProjView[]) {
    const useSection =
      view === "front" && Number.isFinite(sectionAt) && sectionLocal === null;
    const ve = edgesForView(view, useSection ? edgesFront : edges);
    raw[view] = hiddenLineSegments(useSection ? meshFront : rot, view, ve, diag);
  }
  // Местный разрез: внутри круга области — проекция срезанного тела без
  // скрытых линий, снаружи — полный вид; пересекающие границу отрезки
  // делятся на части (splitSegByCircle).
  if (sectionLocal) {
    const secFront = hiddenLineSegments(
      meshFront,
      "front",
      edgesForView("front", edgesFront),
      diag
    );
    raw.front = localCombine(
      raw.front,
      secFront,
      sectionLocal.cx,
      sectionLocal.cy,
      sectionLocal.r
    );
  }
  // Фаска (ГОСТ 2.309): короткие 45°-сегменты главного вида — силуэты
  // скошенных граней (митровые рёбра фасок); размер c = длина/√2.
  // Снимок делается до штриховки разреза, чтобы отсеять её отрезки.
  let chamferDim: { c: number; uv: [number, number] } | null = null;
  {
    let best: Seg2 | null = null;
    let bestLen = 0;
    for (const sg of raw.front.visible) {
      const dx = sg.b[0] - sg.a[0];
      const dy = sg.b[1] - sg.a[1];
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (adx < 0.1 || Math.abs(adx - ady) > Math.max(adx, ady) * 0.05) continue;
      const c = Math.hypot(dx, dy) / Math.SQRT2;
      if (c < 0.3 || c > 12) continue;
      // Самый длинный (силуэт скошенной грани = c·√2; клип разреза даёт
      // более короткие диагональные осколки), при равенстве — верхний правый.
      if (
        !best ||
        bestLen < Math.hypot(dx, dy) - 1e-9 ||
        (Math.abs(bestLen - Math.hypot(dx, dy)) < 1e-9 &&
          ((sg.a[1] + sg.b[1]) > (best.a[1] + best.b[1]) ||
            (Math.abs(sg.a[1] + sg.b[1] - best.a[1] - best.b[1]) < 1e-9 &&
              sg.a[0] + sg.b[0] > best.a[0] + best.b[0])))
      ) {
        best = sg;
        bestLen = Math.hypot(dx, dy);
      }
    }
    if (best) {
      chamferDim = {
        c: Math.round((bestLen / Math.SQRT2) * 10) / 10,
        uv: [(best.a[0] + best.b[0]) / 2, (best.a[1] + best.b[1]) / 2]
      };
    }
  }
  // Половинный разрез (совмещение половины вида с половиной разреза):
  // левая половина — полный вид со скрытыми линиями, правая — сечение
  // без скрытых линий (внутренность раскрыта вырезом). Граница — uv-центр
  // главного вида; контур сечения и штриховка остаются только справа.
  let halfCenterU: number | null = null;
  if (section?.mode === "half" && Number.isFinite(sectionAt)) {
    const fw = raw.front;
    let u0 = Infinity;
    let u1 = -Infinity;
    for (const sg of [...fw.visible, ...fw.hidden]) {
      u0 = Math.min(u0, sg.a[0], sg.b[0]);
      u1 = Math.max(u1, sg.a[0], sg.b[0]);
    }
    halfCenterU = (u0 + u1) / 2;
    const cu = halfCenterU;
    const keepLeft = (sg: Seg2): boolean =>
      (sg.a[0] + sg.b[0]) / 2 <= cu + 1e-9;
    const keepRight = (sg: Seg2): boolean =>
      (sg.a[0] + sg.b[0]) / 2 > cu + 1e-9;
    const fullFront = hiddenLineSegments(rot, "front", edgesForView("front", edges), diag);
    raw.front = {
      visible: [...fullFront.visible.filter(keepLeft), ...fw.visible.filter(keepRight)],
      hidden: fullFront.hidden.filter(keepLeft)
    };
  }
  // Габариты видов в uv (мм модели).
  const bboxOf = (segs: Seg2[]): { w: number; h: number; cu: number; cv: number } => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of segs) {
      minX = Math.min(minX, s.a[0], s.b[0]);
      maxX = Math.max(maxX, s.a[0], s.b[0]);
      minY = Math.min(minY, s.a[1], s.b[1]);
      maxY = Math.max(maxY, s.a[1], s.b[1]);
    }
    if (!Number.isFinite(minX)) return { w: 0, h: 0, cu: 0, cv: 0 };
    return { w: maxX - minX, h: maxY - minY, cu: (minX + maxX) / 2, cv: (minY + maxY) / 2 };
  };
  const bf = bboxOf([...raw.front.visible, ...raw.front.hidden]);
  const bt = bboxOf([...raw.top.visible, ...raw.top.hidden]);
  const bl = bboxOf([...raw.left.visible, ...raw.left.hidden]);
  const bi = iso ? bboxOf([...raw.iso.visible, ...raw.iso.hidden]) : null;
  const GX = 25;
  const GY = 22;
  // Без изометрии — историческая компоновка; с изометрией она встаёт в
  // свободную зону правее вида сверху и подмешивает габариты кластера.
  // Поля под габаритные размеры: 14 мм от контура + 3 мм заход выносной.
  const DIM_MARGIN = 17;
  const totalW =
    (bi ? Math.max(bf.w + GX + bl.w, bt.w + GX + bi.w) : bf.w + GX + bl.w) + DIM_MARGIN;
  const totalH =
    (bi ? bf.h + GY + Math.max(bt.h, bi.h) : bf.h + GY + bt.h) + DIM_MARGIN;
  // Спецификация: до 12 позиций, строки по 8 мм, шапка вверху таблицы.
  // Рабочее поле видов сжимается на высоту таблицы над штампом.
  const bomRowsEff = bom.slice(0, 12);
  const bomH = bomRowsEff.length > 0 ? 8 * (bomRowsEff.length + 1) : 0;
  // Технические требования (ГОСТ 2.316): текстовая часть над основной
  // надписью (п. 4.10), колонка ≤185 мм; каждый пункт с новой строки,
  // сквозная нумерация (п. 4.13), заголовок «Технические требования»
  // не пишут (п. 4.14). Длинные пункты переносятся с висячим отступом.
  const techItemsEff = tech.map(s => s.trim()).filter(Boolean).slice(0, TECH_MAX_ITEMS);
  const techEstW = (s: string): number => s.length * TECH_SIZE * 0.62;
  const techLines: Array<{ text: string; cont: boolean }> = [];
  let techNum = 0;
  for (const item of techItemsEff) {
    techNum++;
    const numLabel = `${techNum}.`;
    const words = item.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const firstW = TECH_COL_W - 3 - techEstW(`${numLabel} `);
    const restW = TECH_COL_W - 3 - 4;
    let cur = "";
    let lineIdx = 0;
    const pushTech = (txt: string): void => {
      techLines.push(lineIdx === 0 ? { text: `${numLabel} ${txt}`, cont: false } : { text: txt, cont: true });
      lineIdx++;
    };
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      const avail = lineIdx === 0 ? firstW : restW;
      if (!cur || techEstW(cand) <= avail) cur = cand;
      else {
        pushTech(cur);
        cur = w;
      }
    }
    if (cur) pushTech(cur);
  }
  const techLinesEff = techLines.slice(0, TECH_MAX_LINES);
  const techH = techLinesEff.length > 0 ? techLinesEff.length * TECH_LINE_H : 0;
  // Рабочее поле: рамка минус штамп, таблица спецификации и ТТ (y вверх).
  const areaX0 = FRAME.left + 5;
  const areaX1 = SHEET_W - FRAME.right - 5;
  const areaY0 = TITLE_H + 11 + bomH + (techH > 0 ? TECH_GAP + techH : 0);
  const areaY1 = SHEET_H - FRAME.top - 5;
  // Знак шероховатости (ГОСТ 2.310) занимает верхний правый угол листа —
  // резервируем 17 мм высоты рабочего поля под него.
  const ra = info.roughness && info.roughness > 0 ? info.roughness : 0;
  const areaTop = ra > 0 ? areaY1 - 17 : areaY1;
  const fitW = areaX1 - areaX0;
  const fitH = areaTop - areaY0;
  const sFit = totalW > 0 && totalH > 0 ? Math.min(fitW / totalW, fitH / totalH) : 1;
  let scale = SCALE_ROW[0];
  let scaleClamped = false;
  if (scaleOverride !== null && SCALE_ROW.includes(scaleOverride)) {
    // Явный масштаб пользователя; если не помещается — вниз по ряду ГОСТ.
    scale = scaleOverride;
    const fits = (v: number): boolean =>
      totalW * v <= fitW + 1e-9 && totalH * v <= fitH + 1e-9;
    if (!fits(scale)) {
      for (const s of SCALE_ROW) {
        if (s < scale && fits(s)) {
          scale = s;
          break;
        }
      }
      scaleClamped = true;
    }
  } else {
    for (const s of SCALE_ROW) {
      if (s <= sFit + 1e-9) {
        scale = s;
        break;
      }
    }
    if (sFit < SCALE_ROW[SCALE_ROW.length - 1]) scale = SCALE_ROW[SCALE_ROW.length - 1];
  }
  const usedW = totalW * scale;
  const clusterX0 = areaX0 + (fitW - usedW) / 2;
  const clusterTop = areaTop;
  const cf = {
    cx: clusterX0 + (bf.w * scale) / 2,
    cy: clusterTop - (bf.h * scale) / 2
  };
  const ct = { cx: cf.cx, cy: cf.cy - (bf.h * scale) / 2 - GY - (bt.h * scale) / 2 };
  const cl = {
    cx: cf.cx + (bf.w * scale) / 2 + GX + (bl.w * scale) / 2,
    cy: cf.cy
  };
  // Габаритные размеры главного вида (ГОСТ 2.305): горизонтальный под видом,
  // вертикальный слева с повёрнутым текстом; числа — в мм модели.
  const dims: DimItem[] = [];
  if (bf.w > 0 && bf.h > 0) {
    const x0 = cf.cx - (bf.w * scale) / 2;
    const x1 = cf.cx + (bf.w * scale) / 2;
    const y0 = cf.cy - (bf.h * scale) / 2;
    const y1 = cf.cy + (bf.h * scale) / 2;
    const DIM_OFF = 14;
    const AR = 4;
    const AW = 0.7;
    {
      const dy = y0 - DIM_OFF;
      dims.push({
        lines: [
          { a: [x0, dy], b: [x1, dy] },
          { a: [x0, y0 - 2], b: [x0, dy - 3] },
          { a: [x1, y0 - 2], b: [x1, dy - 3] },
          { a: [x0, dy], b: [x0 + AR, dy + AW] },
          { a: [x0, dy], b: [x0 + AR, dy - AW] },
          { a: [x1, dy], b: [x1 - AR, dy + AW] },
          { a: [x1, dy], b: [x1 - AR, dy - AW] }
        ],
        text: { x: cf.cx, y: dy + 3, size: 5, text: dimValue(bf.w), align: "center" }
      });
    }
    {
      const dx = x0 - DIM_OFF;
      dims.push({
        lines: [
          { a: [dx, y0], b: [dx, y1] },
          { a: [x0 - 2, y0], b: [dx - 3, y0] },
          { a: [x0 - 2, y1], b: [dx - 3, y1] },
          { a: [dx, y0], b: [dx + AW, y0 + AR] },
          { a: [dx, y0], b: [dx - AW, y0 + AR] },
          { a: [dx, y1], b: [dx + AW, y1 - AR] },
          { a: [dx, y1], b: [dx - AW, y1 - AR] }
        ],
        text: { x: dx - 3, y: cf.cy, size: 5, text: dimValue(bf.h), align: "center", rotated: true }
      });
    }
  }
  // Диаметральные выносы «Ød»: отверстие проецируется окружностью в тот вид,
  // чья ось «к наблюдателю» совпадает с осью отверстия (после поворота базы).
  if (holes.length > 0 || arcs.length > 0) {
    const rot = BASE_ROTATIONS[baseView];
    const faceOn: Record<ViewId, Array<{ hx: number; hy: number; r: number; depth?: number; th?: ThreadSpec }>> = {
      front: [], top: [], left: []
    };
    for (const h of holes) {
      if (!(h.r > 0)) continue;
      const c = rot([h.x, h.y, 0]);
      const n = rot([0, 0, 1]);
      const th = threads.find(
        t => Math.abs(t.x - h.x) < 1e-6 && Math.abs(t.y - h.y) < 1e-6 && h.r * 2 < t.nominal
      );
      for (const view of ["front", "top", "left"] as ViewId[]) {
        if (Math.abs(dot3(VIEW_AXES[view].w, n)) > 0.999) {
          const [u, v] = uv(view, c);
          faceOn[view].push({ hx: u, hy: v, r: h.r, depth: h.depth, ...(th ? { th } : {}) });
          break;
        }
      }
    }
    const pushCallout = (
      bb: { cu: number; cv: number },
      cx: number,
      cy: number,
      hx: number,
      hy: number,
      tipx: number,
      tipy: number,
      outx: number,
      outy: number,
      text: string
    ): void => {
      const sx = cx + (hx - bb.cu) * scale;
      const sy = cy + (hy - bb.cv) * scale;
      const tipx2 = sx + (tipx - hx) * scale;
      const tipy2 = sy + (tipy - hy) * scale;
      const kx = tipx2 + outx * 8;
      const ky = tipy2 + outy * 8;
      const sdir = outx >= 0 ? 1 : -1;
      dims.push({
        lines: [
          { a: [tipx2, tipy2], b: [kx, ky] },
          { a: [kx, ky], b: [kx + sdir * 16, ky] }
        ],
        text: {
          x: kx + sdir * 1,
          y: ky + 2,
          size: 5,
          text,
          align: sdir === 1 ? "left" : "right"
        }
      });
    };
    // Обозначение выноса: резьба (ГОСТ 2.311) — «М8», «М8×1», «М8 гл.12» —
    // иначе диаметр отверстия; наконечник — на окружности номинала.
    const calloutText = (h: { r: number; depth?: number; th?: ThreadSpec }): string => {
      if (h.th) {
        const coarse: Record<number, number> = { 4: 0.7, 5: 0.8, 6: 1, 8: 1.25, 10: 1.5, 12: 1.75, 16: 2, 20: 2.5 };
        const p =
          h.th.pitch && Math.abs(h.th.pitch - (coarse[h.th.nominal] ?? 0)) > 1e-9
            ? `×${dimValue(h.th.pitch)}`
            : "";
        const d =
          h.th.depth && h.th.depth > 0
            ? ` гл.${dimValue(h.th.depth)}`
            : h.depth && h.depth > 0
              ? ` гл.${dimValue(h.depth)}`
              : "";
        return `М${dimValue(h.th.nominal)}${p}${d}`;
      }
      return `Ø${dimValue(2 * h.r)}${h.depth && h.depth > 0 ? ` гл.${dimValue(h.depth)}` : ""}`;
    };
    const calloutR = (h: { r: number; th?: ThreadSpec }): number => (h.th ? h.th.nominal / 2 : h.r);
    faceOn.front.forEach((h, i) => {
      const dir = i % 2 === 0 ? 1 : -1;
      const R = calloutR(h);
      pushCallout(
        bf, cf.cx, cf.cy, h.hx, h.hy,
        h.hx + dir * R * Math.SQRT1_2, h.hy + R * Math.SQRT1_2,
        dir * Math.SQRT1_2, Math.SQRT1_2,
        calloutText(h)
      );
    });
    faceOn.top.forEach((h, i) => {
      const dir = i % 2 === 0 ? 1 : -1;
      const R = calloutR(h);
      pushCallout(
        bt, ct.cx, ct.cy, h.hx, h.hy,
        h.hx + dir * R * Math.SQRT1_2, h.hy + R * Math.SQRT1_2,
        dir * Math.SQRT1_2, Math.SQRT1_2,
        calloutText(h)
      );
    });
    faceOn.left.forEach((h, i) => {
      const dir = i % 2 === 0 ? 1 : -1;
      const R = calloutR(h);
      pushCallout(
        bl, cl.cx, cl.cy, h.hx, h.hy,
        h.hx + dir * R * Math.SQRT1_2, h.hy + R * Math.SQRT1_2,
        dir * Math.SQRT1_2, Math.SQRT1_2,
        calloutText(h)
      );
    });
    // R-выносы дуг: стрелка — в сам якорь (точка на дуге), лидер наружу
    // по радиальному направлению.
    for (const a of arcs) {
      if (!(a.r > 0)) continue;
      const c = rot([a.ax, a.ay, 0]);
      const n = rot([0, 0, 1]);
      for (const view of ["front", "top", "left"] as ViewId[]) {
        if (Math.abs(dot3(VIEW_AXES[view].w, n)) > 0.999) {
          const [u, v] = uv(view, c);
          const bbv = view === "front" ? bf : view === "top" ? bt : bl;
          const cvx = view === "front" ? cf.cx : view === "top" ? ct.cx : cl.cx;
          const cvy = view === "front" ? cf.cy : view === "top" ? ct.cy : cl.cy;
          // Наружное направление дуги: от центра дуги к якорю (центр дуги
          // лежит в XY-плоскости до поворота; после поворота проекция центра
          // смещается тем же преобразованием).
          const cc = rot([a.cx, a.cy, 0]);
          const [uc, vc] = uv(view, cc);
          let dx = u - uc;
          let dy = v - vc;
          const dl = Math.hypot(dx, dy) || 1;
          dx /= dl;
          dy /= dl;
          pushCallout(bbv, cvx, cvy, u, v, u, v, dx, dy, `R${dimValue(a.r)}`);
          break;
        }
      }
    }
  }
  // Вынос фаски «c×45°»: лидер от середины 45°-силуэта наружу-вверх.
  if (chamferDim) {
    const ax = cf.cx + (chamferDim.uv[0] - bf.cu) * scale;
    const ay = cf.cy + (chamferDim.uv[1] - bf.cv) * scale;
    const lx = ax + 8 * Math.SQRT1_2;
    const ly = ay + 8 * Math.SQRT1_2;
    dims.push({
      lines: [
        { a: [ax, ay], b: [lx, ly] },
        { a: [lx, ly], b: [lx + 16, ly] }
      ],
      text: {
        x: lx + 1,
        y: ly + 2,
        size: 5,
        text: `${dimValue(chamferDim.c)}×45°`,
        align: "left"
      }
    });
  }
  // Штриховка сечения (45°, шаг 3 мм на листе) в главный вид.
  const labels: TextItem[] = [];
  if (Number.isFinite(sectionAt) && sectionLocal) {
    // Местный разрез: штриховка только внутри круга области (клип контуров
    // сечения кругом), затем волнистая граница области; обозначение А-А
    // и след на виде сверху по ГОСТ не ставятся.
    const circLoops = sectionLoops
      .map(pl => clipPolyCircle(pl, sectionLocal.cx, sectionLocal.cy, sectionLocal.r))
      .filter(pl => pl.length >= 3);
    raw.front.visible.push(...hatchSegments45(circLoops, 3 / scale));
    const lcx = sectionLocal.cx;
    const lcy = sectionLocal.cy;
    const lr = sectionLocal.r;
    const waveR = (t: number): number =>
      lr * (1 + 0.05 * Math.sin(5 * t + 1.7) + 0.035 * Math.sin(9 * t + 0.6));
    for (let i = 0; i < 64; i++) {
      const a0 = (i / 64) * Math.PI * 2;
      const a1 = ((i + 1) / 64) * Math.PI * 2;
      raw.front.visible.push({
        a: [lcx + waveR(a0) * Math.cos(a0), lcy + waveR(a0) * Math.sin(a0)],
        b: [lcx + waveR(a1) * Math.cos(a1), lcy + waveR(a1) * Math.sin(a1)]
      });
    }
  } else if (Number.isFinite(sectionAt)) {
    let hatch = hatchSegments45(sectionLoops, 3 / scale);
    if (halfCenterU !== null) {
      // Половинный разрез: штриховка только правее оси симметрии.
      const clipped: Seg2[] = [];
      for (const sg of hatch) {
        const [ax, bx] = [sg.a[0], sg.b[0]];
        const c = halfCenterU + 1e-9;
        if (ax <= c && bx <= c) continue;
        if (ax > c && bx > c) {
          clipped.push(sg);
          continue;
        }
        // Отрезок пересекает ось: держим правую часть.
        const [l, r] = ax <= bx ? [sg.a, sg.b] : [sg.b, sg.a];
        const tt = (c - l[0]) / (r[0] - l[0]);
        clipped.push({ a: [c, l[1] + tt * (r[1] - l[1])], b: r });
      }
      hatch = clipped;
    }
    raw.front.visible.push(...hatch);
    // След секущей плоскости на виде сверху: линия (для ступенчатого —
    // ломаная с изломом), стрелки вниз (направление взгляда), буквы «А»;
    // над главным видом — «А-А».
    const t0 = bt.cu - bt.w / 2;
    const t1 = bt.cu + bt.w / 2;
    const arrowL = 5 / scale;
    const arrowW = 1.5 / scale;
    const traceEnds: Array<[number, number]> = sectionStepped
      ? [
          [t0, sectionAt],
          [t1, sectionStepped.at2]
        ]
      : [
          [t0, sectionAt],
          [t1, sectionAt]
        ];
    if (sectionStepped) {
      const [x1u, x2u] = traceEnds;
      raw.top.visible.push(
        { a: [x1u[0], x1u[1]], b: [sectionStepped.bendX, x1u[1]] },
        { a: [sectionStepped.bendX, x1u[1]], b: [sectionStepped.bendX, x2u[1]] },
        { a: [sectionStepped.bendX, x2u[1]], b: [x2u[0], x2u[1]] }
      );
    } else {
      raw.top.visible.push({ a: [t0, sectionAt], b: [t1, sectionAt] });
    }
    for (const [ex, ey] of traceEnds) {
      raw.top.visible.push({ a: [ex, ey], b: [ex - arrowW, ey - arrowL] });
      raw.top.visible.push({ a: [ex, ey], b: [ex + arrowW, ey - arrowL] });
    }
    labels.push(
      {
        x: ct.cx + (traceEnds[0][0] - bt.cu) * scale - 3,
        y: ct.cy + (traceEnds[0][1] - bt.cv) * scale + 1,
        size: 7,
        text: "А",
        align: "right"
      },
      {
        x: ct.cx + (traceEnds[1][0] - bt.cu) * scale + 3,
        y: ct.cy + (traceEnds[1][1] - bt.cv) * scale + 1,
        size: 7,
        text: "А",
        align: "left"
      },
      {
        x: cf.cx,
        y: cf.cy + (bf.h * scale) / 2 + 4,
        size: 7,
        text: "А-А",
        align: "center"
      }
    );
  }
  const place = (
    segs: Seg2[],
    bb: { cu: number; cv: number },
    cx: number,
    cy: number
  ): Seg2[] =>
    segs.map(s => ({
      a: [cx + (s.a[0] - bb.cu) * scale, cy + (s.a[1] - bb.cv) * scale] as [number, number],
      b: [cx + (s.b[0] - bb.cu) * scale, cy + (s.b[1] - bb.cv) * scale] as [number, number]
    }));
  // Осевые линии отверстий (ГОСТ 2.303): в лицевом виде — крест через
  // центр окружности (вынос 3 мм за контур), в видах сбоку — ось вдоль
  // оси отверстия (для сквозных — габарит тела, для глухих — глубина).
  const axesRaw: Record<ViewId, Seg2[]> = { front: [], top: [], left: [] };
  if (holes.length > 0) {
    const rotFn = BASE_ROTATIONS[baseView];
    const ext = 3 / scale;
    const n0 = rotFn([0, 0, 1]);
    const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1;
    const nh: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
    let eMin = Infinity;
    let eMax = -Infinity;
    {
      const rp = rot.positions;
      for (let i = 0; i + 2 < rp.length; i += 3) {
        const d = nh[0] * rp[i] + nh[1] * rp[i + 1] + nh[2] * rp[i + 2];
        eMin = Math.min(eMin, d);
        eMax = Math.max(eMax, d);
      }
    }
    for (const h of holes) {
      if (!(h.r > 0)) continue;
      const c = rotFn([h.x, h.y, 0]);
      const blind = h.depth !== undefined && h.depth > 0;
      const t0 = (blind ? 0 : eMin) - ext;
      const t1 = (blind ? h.depth! : eMax) + ext;
      for (const view of ["front", "top", "left"] as ViewId[]) {
        const [u, v] = uv(view, c);
        if (Math.abs(dot3(VIEW_AXES[view].w, nh)) > 0.999) {
          const rr = h.r + ext;
          axesRaw[view].push({ a: [u - rr, v], b: [u + rr, v] });
          axesRaw[view].push({ a: [u, v - rr], b: [u, v + rr] });
        } else {
          const pa: Vec3 = [c[0] + nh[0] * t0, c[1] + nh[1] * t0, c[2] + nh[2] * t0];
          const pb: Vec3 = [c[0] + nh[0] * t1, c[1] + nh[1] * t1, c[2] + nh[2] * t1];
          const a2 = uv(view, pa);
          const b2 = uv(view, pb);
          if (Math.hypot(b2[0] - a2[0], b2[1] - a2[1]) > 1e-9) {
            axesRaw[view].push({ a: a2, b: b2 });
          }
        }
      }
    }
  }
  // Тонкие линии резьбы (ГОСТ 2.311): в круговом виде — дуга 3/4 окружности
  // номинала (разрыв 90° справа), в профильных — образующие номинала D от
  // входа до конца резьбы + выход под 45° к стенке отверстия (глухая резьба).
  // Резьба привязана к отверстию по (x, y) и требует диаметр отверстия < номинала.
  const threadRaw: Record<"front" | "top" | "left", Seg2[]> = { front: [], top: [], left: [] };
  if (threads.length > 0 && holes.length > 0) {
    const rotFnT = BASE_ROTATIONS[baseView];
    const n0 = rotFnT([0, 0, 1]);
    const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1;
    const nh: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
    const cross3 = (a: Vec3, b: Vec3): Vec3 =>
      [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    for (const t of threads) {
      const h = holes.find(hh => Math.abs(hh.x - t.x) < 1e-6 && Math.abs(hh.y - t.y) < 1e-6);
      if (!h || !(h.r > 0) || h.r * 2 >= t.nominal) continue;
      const D2 = t.nominal / 2;
      const c0 = rotFnT([t.x, t.y, 0]);
      const blind = h.depth !== undefined && h.depth > 0;
      const tEnd =
        blind && t.depth && t.depth > 0
          ? Math.min(t.depth, h.depth!)
          : blind
            ? h.depth!
            : eMaxAxis(rot.positions, nh);
      for (const view of ["front", "top", "left"] as ViewId[]) {
        const va = VIEW_AXES[view];
        if (Math.abs(dot3(va.w, nh)) > 0.999) {
          // Круговой вид: тонкая дуга 3/4 номинала.
          const [hu, hv] = uv(view, c0);
          const N = 27;
          for (let i = 0; i < N; i++) {
            const a1 = (45 + (270 * i) / N) * (Math.PI / 180);
            const a2 = (45 + (270 * (i + 1)) / N) * (Math.PI / 180);
            threadRaw[view].push({
              a: [hu + D2 * Math.cos(a1), hv + D2 * Math.sin(a1)],
              b: [hu + D2 * Math.cos(a2), hv + D2 * Math.sin(a2)]
            });
          }
          continue;
        }
        // Профильный вид: образующие цилиндра номинала ± D/2 ⊥ оси.
        const mv = cross3(nh, va.w);
        const ml = Math.hypot(mv[0], mv[1], mv[2]) || 1;
        const mm: Vec3 = [mv[0] / ml, mv[1] / ml, mv[2] / ml];
        for (const sgn of [1, -1]) {
          const off = (rad: number, tpos: number): Vec3 => [
            c0[0] + sgn * rad * mm[0] + nh[0] * tpos,
            c0[1] + sgn * rad * mm[1] + nh[1] * tpos,
            c0[2] + sgn * rad * mm[2] + nh[2] * tpos
          ];
          const p0 = uv(view, off(D2, 0));
          const p1 = uv(view, off(D2, tEnd));
          threadRaw[view].push({ a: p0, b: p1 });
          if (blind) {
            threadRaw[view].push({ a: p1, b: uv(view, off(h.r, tEnd + (D2 - h.r))) });
          }
        }
      }
    }
  }
  const views: Record<ViewId, DrawingView> & { iso?: DrawingView } = {
    front: {
      visible: place(raw.front.visible, bf, cf.cx, cf.cy),
      hidden: dropCoveredHidden(place(raw.front.visible, bf, cf.cx, cf.cy), place(raw.front.hidden, bf, cf.cx, cf.cy)),
      ...(axesRaw.front.length > 0 ? { axes: place(axesRaw.front, bf, cf.cx, cf.cy) } : {}),
      cx: cf.cx,
      cy: cf.cy,
      s: scale
    },
    top: {
      visible: place(raw.top.visible, bt, ct.cx, ct.cy),
      hidden: dropCoveredHidden(place(raw.top.visible, bt, ct.cx, ct.cy), place(raw.top.hidden, bt, ct.cx, ct.cy)),
      ...(axesRaw.top.length > 0 ? { axes: place(axesRaw.top, bt, ct.cx, ct.cy) } : {}),
      cx: ct.cx,
      cy: ct.cy,
      s: scale
    },
    left: {
      visible: place(raw.left.visible, bl, cl.cx, cl.cy),
      hidden: dropCoveredHidden(place(raw.left.visible, bl, cl.cx, cl.cy), place(raw.left.hidden, bl, cl.cx, cl.cy)),
      ...(axesRaw.left.length > 0 ? { axes: place(axesRaw.left, bl, cl.cx, cl.cy) } : {}),
      cx: cl.cx,
      cy: cl.cy,
      s: scale
    }
  };
  if (bi) {
    const ci = {
      cx: ct.cx + (bt.w * scale) / 2 + GX + (bi.w * scale) / 2,
      cy: ct.cy
    };
    views.iso = {
      visible: place(raw.iso.visible, bi, ci.cx, ci.cy),
      hidden: dropCoveredHidden(place(raw.iso.visible, bi, ci.cx, ci.cy), place(raw.iso.hidden, bi, ci.cx, ci.cy)),
      cx: ci.cx,
      cy: ci.cy,
      s: scale
    };
  }
  // Рамка.
  const fx0 = FRAME.left;
  const fy0 = FRAME.bottom;
  const fx1 = SHEET_W - FRAME.right;
  const fy1 = SHEET_H - FRAME.top;
  const frame: Seg2[] = [
    { a: [fx0, fy0], b: [fx1, fy0] },
    { a: [fx1, fy0], b: [fx1, fy1] },
    { a: [fx1, fy1], b: [fx0, fy1] },
    { a: [fx0, fy1], b: [fx0, fy0] }
  ];

  // Знак шероховатости (ГОСТ 2.310 п. 1.2): в правом верхнем углу листа —
  // знак со значением Ra и знак в скобках (одинаково для всех поверхностей).
  // Ветви знака под 60°: малая h=5, большая 2h; в скобках — половинного размера.
  const roughnessMark: { lines: Seg2[]; texts: TextItem[] } | undefined = (() => {
    if (!(ra > 0)) return undefined;
    const tan60 = Math.tan((60 * Math.PI) / 180);
    const h = 5;
    const run = h / tan60;
    const rightH = 2 * h;
    const x0 = fx1 - 26;
    const yBase = fy1 - 20;
    const lines: Seg2[] = [
      { a: [x0, yBase + h], b: [x0 + run, yBase] },
      { a: [x0 + run, yBase], b: [x0 + run + rightH / tan60, yBase + rightH] }
    ];
    const sx = x0 + run + rightH / tan60 + 2.5;
    const rh = h / 2;
    const rr = rightH / 2;
    const srun = run / 2;
    lines.push(
      { a: [sx, yBase + rh], b: [sx + srun, yBase] },
      { a: [sx + srun, yBase], b: [sx + srun + rr / tan60, yBase + rr] }
    );
    const texts: TextItem[] = [
      { x: x0, y: yBase + rightH + 3.5, size: 5, text: `Ra ${dimValue(ra)}` },
      { x: sx - 1.6, y: yBase + 0.6, size: 5, text: "(" },
      { x: sx + srun + rr / tan60 + 1.2, y: yBase + 0.6, size: 5, text: ")" }
    ];
    return { lines, texts };
  })();
  // Основная надпись 185×55: правый нижний угол рамки.
  const tx0 = fx1 - TITLE_W;
  const ty0 = fy0;
  const ty1 = fy0 + TITLE_H;
  const tl: Seg2[] = [
    ...frame,
    { a: [tx0, ty0], b: [tx0, ty1] },
    { a: [tx0, ty0], b: [fx1, ty0] },
    { a: [fx1, ty0], b: [fx1, ty1] },
    { a: [tx0, ty1], b: [fx1, ty1] },
    // Левая часть (65 мм): графы разработчиков.
    { a: [tx0 + 65, ty0], b: [tx0 + 65, ty1] },
    { a: [tx0, ty1 - 15], b: [tx0 + 65, ty1 - 15] },
    { a: [tx0, ty1 - 25], b: [tx0 + 65, ty1 - 25] },
    { a: [tx0, ty1 - 35], b: [tx0 + 65, ty1 - 35] },
    { a: [tx0, ty1 - 45], b: [tx0 + 65, ty1 - 45] },
    { a: [tx0 + 14, ty1 - 15], b: [tx0 + 14, ty1] },
    { a: [tx0 + 32, ty1 - 15], b: [tx0 + 32, ty1] },
    // Правая часть: обозначение / наименование / параметры.
    { a: [tx0 + 65, ty1 - 15], b: [fx1, ty1 - 15] },
    { a: [tx0 + 65, ty0 + 10], b: [fx1, ty0 + 10] },
    { a: [tx0 + 135, ty0], b: [tx0 + 135, ty0 + 10] },
    { a: [tx0 + 160, ty0], b: [tx0 + 160, ty0 + 10] }
  ];
  const texts: TextItem[] = [];
  const rowLabels: Array<[number, string]> = [
    [ty1 - 5, "Разраб."],
    [ty1 - 15, "Пров."],
    [ty1 - 25, "Н.контр."],
    [ty1 - 35, "Утв."]
  ];
  for (const [y, label] of rowLabels)
    texts.push({ x: tx0 + 1, y: y - 0.8, size: 2, text: label });
  texts.push({ x: tx0 + 15, y: ty1 - 5.8, size: 2.2, text: info.author ?? "—" });
  texts.push({ x: tx0 + 15, y: ty1 - 15.8, size: 2.2, text: info.date ?? "" });
  texts.push({ x: tx0 + 34, y: ty1 - 3.5, size: 2, text: "Лист 1" });
  texts.push({ x: tx0 + 34, y: ty1 - 13.5, size: 2, text: "Листов 1" });
  texts.push({
    x: tx0 + 65 + 60,
    y: ty1 - 5,
    size: 4,
    text: info.designation ?? "МЧ.000000",
    align: "center"
  });
  texts.push({
    x: tx0 + 65 + 60,
    y: ty0 + 22,
    size: 3.5,
    text: info.name ?? "Деталь",
    align: "center"
  });
  texts.push({ x: tx0 + 66, y: ty0 + 3.2, size: 2.2, text: info.material ?? "" });
  texts.push({
    x: tx0 + 135 + 12.5,
    y: ty0 + 3.2,
    size: 2.2,
    text: scaleLabel(scale),
    align: "center"
  });
  texts.push({
    x: tx0 + 160 + 12.5,
    y: ty0 + 3.2,
    size: 2.2,
    text: info.massG !== undefined ? `${info.massG.toFixed(1)} г` : "",
    align: "center"
  });
  // Выносной элемент (ГОСТ 2.314): маркер-окружность на главном виде,
  // увеличенный круговой вид (масштаб mult:1) в свободном углу листа.
  let dtl: NonNullable<DrawingDoc["detail"]> | null = null;
  if (detail && detail.r > 0 && detail.mult > 0) {
    const rotFn = BASE_ROTATIONS[baseView];
    // Якорь: центр отверстия на его оси или центр габарита детали.
    let au: number;
    let av: number;
    const hole = detail.holeIdx >= 1 ? holes[detail.holeIdx - 1] : undefined;
    if (hole && hole.r > 0) {
      const c = rotFn([hole.x, hole.y, 0]);
      const n0 = rotFn([0, 0, 1]);
      const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1;
      const nh: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
      let eMin = Infinity;
      let eMax = -Infinity;
      const rp = rot.positions;
      for (let i = 0; i + 2 < rp.length; i += 3) {
        const d = nh[0] * rp[i] + nh[1] * rp[i + 1] + nh[2] * rp[i + 2];
        eMin = Math.min(eMin, d);
        eMax = Math.max(eMax, d);
      }
      const blind = hole.depth !== undefined && hole.depth > 0;
      const tMid = ((blind ? 0 : eMin) + (blind ? hole.depth! : eMax)) / 2;
      [au, av] = uv("front", [c[0] + nh[0] * tMid, c[1] + nh[1] * tMid, c[2] + nh[2] * tMid]);
    } else {
      let mn = [Infinity, Infinity, Infinity];
      let mx = [-Infinity, -Infinity, -Infinity];
      const rp = rot.positions;
      for (let i = 0; i + 2 < rp.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          mn[k] = Math.min(mn[k], rp[i + k]);
          mx[k] = Math.max(mx[k], rp[i + k]);
        }
      }
      [au, av] = uv("front", [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2]);
    }
    const letter = Number.isFinite(sectionAt) ? "Б" : "А";
    const scaleLabel = `${detail.mult}:1`;
    const rPaper = detail.r * detail.mult;
    // Свободный угол: без изометрии — правый верхний, с ней — правый нижний.
    const dcx = areaX1 - rPaper - 6;
    const dcy = bi ? areaY0 + rPaper + 6 : areaY1 - rPaper - 6;
    const dPlace = (sg: Seg2): Seg2 => ({
      a: [dcx + (sg.a[0] - au) * detail.mult, dcy + (sg.a[1] - av) * detail.mult],
      b: [dcx + (sg.b[0] - au) * detail.mult, dcy + (sg.b[1] - av) * detail.mult]
    });
    const dVis: Seg2[] = [];
    const dHid: Seg2[] = [];
    const dRaw = hiddenLineSegments(rot, "front", edgesForView("front", edges), diag);
    for (const sg of dRaw.visible) {
      const k = clipSegCircle(sg, [au, av], detail.r);
      if (k) dVis.push(dPlace(k));
    }
    for (const sg of dRaw.hidden) {
      const k = clipSegCircle(sg, [au, av], detail.r);
      if (k) dHid.push(dPlace(k));
    }
    // Скрытые линии, совпадающие с видимым контуром (кромки входа/выхода
    // отверстия), убираются так же, как у основных видов.
    const dHidClean = dropCoveredHidden(dVis, dHid);
    dHid.length = 0;
    dHid.push(...dHidClean);
    // Осевые линий отверстий внутри выноса (вынос 3 мм за контур).
    const dAxes: Seg2[] = [];
    const extD = 3 / detail.mult;
    if (holes.length > 0) {
      const n0 = rotFn([0, 0, 1]);
      const nl = Math.hypot(n0[0], n0[1], n0[2]) || 1;
      const nh: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
      for (const h of holes) {
        if (!(h.r > 0)) continue;
        const c = rotFn([h.x, h.y, 0]);
        const [hu, hv] = uv("front", c);
        if (Math.hypot(hu - au, hv - av) > detail.r) continue;
        const blind = h.depth !== undefined && h.depth > 0;
        const t0 = (blind ? 0 : eMinAxis(rot.positions, nh)) - extD;
        const t1 = (blind ? h.depth! : eMaxAxis(rot.positions, nh)) + extD;
        const pa: Vec3 = [c[0] + nh[0] * t0, c[1] + nh[1] * t0, c[2] + nh[2] * t0];
        const pb: Vec3 = [c[0] + nh[0] * t1, c[1] + nh[1] * t1, c[2] + nh[2] * t1];
        const [a2u, a2v] = uv("front", pa);
        const [b2u, b2v] = uv("front", pb);
        if (Math.abs(dot3(VIEW_AXES["front"].w, nh)) > 0.999) {
          const rr = h.r + extD;
          for (const sg of [
            { a: [hu - rr, hv], b: [hu + rr, hv] } as Seg2,
            { a: [hu, hv - rr], b: [hu, hv + rr] } as Seg2
          ]) {
            const k = clipSegCircle(sg, [au, av], detail.r);
            if (k) dAxes.push(dPlace(k));
          }
        } else {
          const k = clipSegCircle({ a: [a2u, a2v], b: [b2u, b2v] }, [au, av], detail.r);
          if (k) dAxes.push(dPlace(k));
        }
      }
    }
    // Маркер-окружность на главном виде: 64-звенная замкнутая ломаная.
    const mCx = cf.cx + (au - bf.cu) * scale;
    const mCy = cf.cy + (av - bf.cv) * scale;
    const mR = detail.r * scale;
    const markerLines: Seg2[] = [];
    for (let i = 0; i < 64; i++) {
      const a0 = (i / 64) * Math.PI * 2;
      const a1 = ((i + 1) / 64) * Math.PI * 2;
      markerLines.push({
        a: [mCx + mR * Math.cos(a0), mCy + mR * Math.sin(a0)],
        b: [mCx + mR * Math.cos(a1), mCy + mR * Math.sin(a1)]
      });
    }
    labels.push({ x: mCx, y: mCy - mR - 3, size: 5, text: letter, align: "center" });
    labels.push({ x: dcx, y: dcy - rPaper - 5, size: 5, text: `${letter} (${scaleLabel})`, align: "center" });
    dtl = {
      letter,
      scaleLabel,
      view: {
        visible: dVis,
        hidden: dHid,
        ...(dAxes.length > 0 ? { axes: dAxes } : {}),
        cx: dcx,
        cy: dcy,
        s: detail.mult
      },
      markerCx: mCx,
      markerCy: mCy,
      markerR: mR,
      markerLines
    };
  }
  return {
    sheetW: SHEET_W,
    sheetH: SHEET_H,
    scale,
    scaleLabel: scaleLabel(scale),
    scaleClamped,
    ...(labels.length > 0 ? { labels } : {}),
    ...(Number.isFinite(sectionAt)
      ? {
          sectionRange: (sectionYRange ?? [0, 0]) as [number, number],
          ...(sectionStepped
            ? { sectionStepped: { at2: sectionStepped.at2, bendX: sectionStepped.bendX } }
            : {}),
          ...(sectionLocal ? { sectionLocal: { ...sectionLocal } } : {}),
          sectionRangeX: (sectionXRange ?? [0, 0]) as [number, number],
          sectionRangeZ: (sectionZRange ?? [0, 0]) as [number, number]
        }
      : {}),
    ...(dtl ? { detail: dtl } : {}),
    frame,
    title: { lines: tl, texts },
    views,
    dims,
    ...(chamferDim ? { chamferC: chamferDim.c } : {}),
    ...(roughnessMark ? { roughnessMark, roughness: ra } : {}),
    ...(bomH > 0
      ? {
          bomH,
          bom: (() => {
            const cols = [
              { x0: tx0, w: 10, label: "Поз." },
              { x0: tx0 + 10, w: 140, label: "Наименование" },
              { x0: tx0 + 150, w: 15, label: "Кол." },
              { x0: tx0 + 165, w: 20, label: "Примечание" }
            ];
            const nRows = bomRowsEff.length + 1;
            const bLines: Seg2[] = [];
            const bTexts: TextItem[] = [];
            for (let i = 0; i <= nRows; i++) {
              const y = ty1 + 8 * i;
              bLines.push({ a: [tx0, y], b: [fx1, y] });
            }
            for (const c of cols.slice(1)) bLines.push({ a: [c.x0, ty1], b: [c.x0, ty1 + 8 * nRows] });
            // Шапка — верхняя строка таблицы, позиции читаются вниз к штампу.
            const yHead = ty1 + 8 * bomRowsEff.length;
            bTexts.push({ x: cols[0].x0 + 5, y: yHead + 2.6, size: 3, text: cols[0].label, align: "center" });
            bTexts.push({ x: cols[1].x0 + 70, y: yHead + 2.6, size: 3, text: cols[1].label, align: "center" });
            bTexts.push({ x: cols[2].x0 + 7.5, y: yHead + 2.6, size: 3, text: cols[2].label, align: "center" });
            bTexts.push({ x: cols[3].x0 + 10, y: yHead + 2.6, size: 3, text: cols[3].label, align: "center" });
            bomRowsEff.forEach((r, i) => {
              const yB = ty1 + 8 * (bomRowsEff.length - 1 - i);
              bTexts.push({ x: cols[0].x0 + 5, y: yB + 2.6, size: 3.5, text: String(i + 1), align: "center" });
              bTexts.push({ x: cols[1].x0 + 1.5, y: yB + 2.6, size: 3.5, text: r.name });
              bTexts.push({ x: cols[2].x0 + 7.5, y: yB + 2.6, size: 3.5, text: String(Math.max(1, Math.round(r.qty))), align: "center" });
              if (r.note) bTexts.push({ x: cols[3].x0 + 1.5, y: yB + 2.6, size: 3, text: r.note });
            });
            return { lines: bLines, texts: bTexts };
          })()
        }
      : {}),
    ...(techH > 0
      ? {
          techH,
          tech: (() => {
            // Колонка ТТ над штампом (над таблицей спецификации при её наличии):
            // зазор TECH_GAP, строки читаются сверху вниз, продолжения — с отступом.
            const x0 = tx0 + 3;
            const yBottom = ty1 + bomH + TECH_GAP;
            const yTop = yBottom + techH;
            const tTexts: TextItem[] = techLinesEff.map((l, i) => ({
              x: l.cont ? x0 + 4 : x0,
              y: yTop - (i + 1) * TECH_LINE_H + 3,
              size: TECH_SIZE,
              text: l.text,
              align: "left" as const
            }));
            return { texts: tTexts };
          })()
        }
      : {}),
    ...((() => {
      const placed: Array<{ view: ViewId; segs: Seg2[] }> = [];
      if (threadRaw.front.length > 0)
        placed.push({ view: "front", segs: place(threadRaw.front, bf, cf.cx, cf.cy) });
      if (threadRaw.top.length > 0)
        placed.push({ view: "top", segs: place(threadRaw.top, bt, ct.cx, ct.cy) });
      if (threadRaw.left.length > 0)
        placed.push({ view: "left", segs: place(threadRaw.left, bl, cl.cx, cl.cy) });
      return placed.length > 0 ? { threadLines: placed } : {};
    })()),
    edgeCount: edges.length
  };
}

export { drawingToPdf } from "./pdf.js";