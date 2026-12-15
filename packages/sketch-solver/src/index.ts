/**
 * @mechcraft/sketch-solver — параметрическое ядро эскизов.
 *
 * Модель: точки (переменные x, y), линии (две точки), окружности (центр + радиус).
 * Ограничения: coincident, horizontal, vertical, tangent, distance, radius; фиксация точки.
 * Решатель: численный Levenberg–Marquardt по методу наименьших квадратов
 * (см. также: жёсткие кластеры + LM в SolidCraft — здесь упрощённая схема).
 *
 * Не содержит геометрии твёрдых тел — только 2D-эскиз.
 */

export type PointId = string;
export type EntityId = string;

export interface SketchPoint {
  id: PointId;
  x: number;
  y: number;
  /** Фиксированная точка не участвует в решении как переменная. */
  fixed?: boolean;
}

export interface SketchLine {
  id: EntityId;
  a: PointId;
  b: PointId;
}

export interface SketchCircle {
  id: EntityId;
  center: PointId;
  r: number;
}

/**
 * Дуга через три точки: начало, точка на дуге, конец. Все три — обычные
 * точки решателя (с ними работают coincident/distance); сами дуги переменных
 * не имеют. Радиус = описанная окружность (circumCircle).
 */
export interface SketchArc {
  id: EntityId;
  a: PointId;
  m: PointId;
  b: PointId;
}

/**
 * Сплайн через опорные точки (Catmull–Rom, C1, проходит через каждую точку)
 * или B-сплайн по контрольным точкам (mode: "control" — clamped кубический
 * de Boor; кривая проходит только через первую/последнюю контрольную, форма
 * управляется полигоном; замкнутый обходит полигон и возвращается в первую).
 * Все точки — обычные точки решателя (с ними работают coincident/distance);
 * замкнутый сплайн сам образует контур (первая точка замыкает последнюю).
 */
export interface SketchSpline {
  id: EntityId;
  points: PointId[];
  closed?: boolean;
  /** По умолчанию "fit" (Catmull–Rom); "control" — B-сплайн по контрольным точкам. */
  mode?: "fit" | "control";
}

/**
 * Суперэллипс |x/a|ⁿ + |y/b|ⁿ = 1 с центром в точке решателя: n=2 —
 * эллипс, n=1 — ромб, n→∞ — прямоугольник; n≥2 — выпуклый, 1≤n<2 —
 * вогнутый (контур остаётся простым: радиус однозначен по полярному
 * углу). Полуоси a, b и показатель n — параметры объекта (не переменные
 * решателя); центр — обычная точка: перетаскивается и участвует в
 * ограничениях. В контуры и DXF входит полилинейной аппроксимацией.
 */
export interface SketchSuperellipse {
  id: EntityId;
  center: PointId;
  /** Полуось по X, мм (> 0). */
  a: number;
  /** Полуось по Y, мм (> 0). */
  b: number;
  /** Показатель формы (> 0; практичный диапазон 1…20). */
  n: number;
}

export type ConstraintType =
  | "coincident"
  | "horizontal"
  | "vertical"
  | "tangent"
  | "distance"
  | "radius"
  | "parallel"
  | "symmetric"
  | "perpendicular"
  | "equal"
  | "midpoint"
  | "angle";

export interface SketchConstraint {
  id: EntityId;
  type: ConstraintType;
  /** Зависимые объекты: id точек / линий / окружностей. */
  targets: EntityId[];
  /** Значение размера (distance, radius), мм. */
  value?: number;
}

export interface Sketch {
  points: SketchPoint[];
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines?: SketchSpline[];
  superellipses?: SketchSuperellipse[];
  constraints: SketchConstraint[];
}

export interface ConflictInfo {
  constraintId: string;
  type: ConstraintType;
  residual: number;
}

export interface SolveResult {
  /** Нет конфликтов и решение сошлось. */
  ok: boolean;
  converged: boolean;
  conflicts: ConflictInfo[];
  /** Остаточные степени свободы (n переменных − ранг Якоби). */
  dof: number;
  iterations: number;
  /** Максимальный модуль невязки после решения. */
  residual: number;
}

export interface SolveOptions {
  maxIterations?: number;
  tolerance?: number;
}

const DEFAULT_MAX_ITER = 80;
const DEFAULT_TOL = 1e-9;
/** Невязка выше этого уровня считается конфликтом ограничений. */
export const CONFLICT_TOL = 1e-6;

export function createSketch(): Sketch {
  return { points: [], lines: [], circles: [], arcs: [], splines: [], superellipses: [], constraints: [] };
}

export function cloneSketch(sketch: Sketch): Sketch {
  return {
    points: sketch.points.map(p => ({ ...p })),
    lines: sketch.lines.map(l => ({ ...l })),
    circles: sketch.circles.map(c => ({ ...c })),
    arcs: (sketch.arcs ?? []).map(a => ({ ...a })),
    splines: (sketch.splines ?? []).map(s => ({ ...s, points: [...s.points] })),
    superellipses: (sketch.superellipses ?? []).map(s => ({ ...s })),
    constraints: sketch.constraints.map(c => ({ ...c, targets: [...c.targets] }))
  };
}

export function findPoint(sketch: Sketch, id: PointId): SketchPoint | undefined {
  return sketch.points.find(p => p.id === id);
}

export function findLine(sketch: Sketch, id: EntityId): SketchLine | undefined {
  return sketch.lines.find(l => l.id === id);
}

export function findCircle(sketch: Sketch, id: EntityId): SketchCircle | undefined {
  return sketch.circles.find(c => c.id === id);
}

export function findArc(sketch: Sketch, id: EntityId): SketchArc | undefined {
  return (sketch.arcs ?? []).find(a => a.id === id);
}

export function findSpline(sketch: Sketch, id: EntityId): SketchSpline | undefined {
  return (sketch.splines ?? []).find(s => s.id === id);
}

export function findSuperellipse(sketch: Sketch, id: EntityId): SketchSuperellipse | undefined {
  return (sketch.superellipses ?? []).find(s => s.id === id);
}

/** Описанная окружность через три точки; null — коллинеарные/вырожденные. */
export function circumCircle(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number]
): { cx: number; cy: number; r: number } | null {
  const [x0, y0] = p0;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const d = 2 * (x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1));
  if (Math.abs(d) < 1e-12) return null;
  const s0 = x0 * x0 + y0 * y0;
  const s1 = x1 * x1 + y1 * y1;
  const s2 = x2 * x2 + y2 * y2;
  const cx = (s0 * (y1 - y2) + s1 * (y2 - y0) + s2 * (y0 - y1)) / d;
  const cy = (s0 * (x2 - x1) + s1 * (x0 - x2) + s2 * (x1 - x0)) / d;
  const r = Math.hypot(x0 - cx, y0 - cy);
  if (!(r > 1e-12) || !Number.isFinite(r)) return null;
  return { cx, cy, r };
}

/**
 * Полилиния дуги a→b через m (с шагом ≤10°). Первый/последний узел —
 * точные координаты концов (стык с линиями без дрейфа тригонометрии).
 */
export function arcPolyline(
  a: [number, number],
  m: [number, number],
  b: [number, number]
): Array<[number, number]> | null {
  const c = circumCircle(a, m, b);
  if (!c) return null;
  const ang = (p: [number, number]): number => Math.atan2(p[1] - c.cy, p[0] - c.cx);
  const a0 = ang(a);
  const am = ang(m);
  const a1 = ang(b);
  const TAU = Math.PI * 2;
  const norm = (t: number): number => ((t % TAU) + TAU) % TAU;
  // Направление: идём из a0 в a1 так, чтобы m попадал внутрь дуги.
  const ccw = norm(am - a0) <= norm(a1 - a0) + 1e-12;
  const sweep = ccw ? norm(a1 - a0) : -norm(a0 - a1);
  const K = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= K; i++) {
    const t = a0 + (sweep * i) / K;
    pts.push([c.cx + c.r * Math.cos(t), c.cy + c.r * Math.sin(t)]);
  }
  pts[0] = [a[0], a[1]];
  pts[K] = [b[0], b[1]];
  return pts;
}

/**
 * Полилиния сплайна через опорные точки (равномерный Catmull–Rom, C1;
 * проходит точно через каждую точку — узлы совпадают с точками линий,
 * поэтому сборка контура общая с линиями/дугами). Крайние сегменты
 * используют дублирование концов; closed=true замыкает кривую (последняя
 * точка соединяется с первой). Возвращает null, если различных точек
 * меньше трёх. Первый/последний узел — точные координаты концов.
 */
export function splinePolyline(
  pts: Array<[number, number]>,
  closed = false,
  subdivisions = 24
): Array<[number, number]> | null {
  const MIN_DIST = 1e-9;
  const distinct: Array<[number, number]> = [];
  for (const p of pts) {
    const last = distinct[distinct.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > MIN_DIST) distinct.push(p);
  }
  // Для замкнутого: дубликат «конец == начало» не считается различными.
  if (closed && distinct.length > 1) {
    const first = distinct[0];
    const last = distinct[distinct.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= MIN_DIST) distinct.pop();
  }
  const n = distinct.length;
  if (n < 3) return null;

  const at = (i: number): [number, number] =>
    closed
      ? distinct[((i % n) + n) % n]
      : distinct[Math.max(0, Math.min(n - 1, i))];

  const out: Array<[number, number]> = [];
  const segments = closed ? n : n - 1;
  for (let i = 0; i < segments; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let k = 0; k < subdivisions; k++) {
      const t = k / subdivisions;
      const t2 = t * t;
      const t3 = t2 * t;
      // Равномерный Catmull–Rom: интерполирует p1→p2, касательная из соседей.
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
      ]);
    }
  }
  // Точный последний узел: конец кривой (или замыкание к первой точке).
  out.push(closed ? [distinct[0][0], distinct[0][1]] : [distinct[n - 1][0], distinct[n - 1][1]]);
  return out;
}

/** Точка на B-сплайне: de Boor в span k (knots[k] ≤ t < knots[k+1], k ≥ degree). */
export function deBoorXY(
  ctrl: Array<[number, number]>,
  knots: number[],
  degree: number,
  k: number,
  t: number
): [number, number] {
  const d = ctrl.slice(k - degree, k + 1);
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const den = knots[i + degree - r + 1] - knots[i];
      const alpha = den > 1e-12 ? (t - knots[i]) / den : 1;
      d[j] = [(1 - alpha) * d[j - 1][0] + alpha * d[j][0], (1 - alpha) * d[j - 1][1] + alpha * d[j][1]];
    }
  }
  return d[degree];
}

/** Clamped равномерный узловой вектор (нормирован на [0,1]) для m точек. */
export function clampedKnots(m: number, degree: number): number[] {
  const knots: number[] = [];
  for (let i = 0; i < degree + 1; i++) knots.push(0);
  const inner = m - degree - 1;
  for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1));
  for (let i = 0; i < degree + 1; i++) knots.push(1);
  return knots;
}

/**
 * Полилиния суперэллипса |x/a|ⁿ + |y/b|ⁿ = 1: равномерный шаг по полярному
 * углу θ, радиус r(θ) = (|cosθ/a|ⁿ + |sinθ/b|ⁿ)^(−1/n) — каждая точка лежит
 * на кривой точно, вершины ровно в углах (±a,0), (0,±b) (segments кратен 4),
 * контур звездообразен относительно центра → самопересечений нет ни при
 * каком n. Последняя точка совпадает с первой (явное замыкание, как у дуг).
 * null — a, b, n не конечны/неположительны или segments < 8.
 */
export function superellipsePolyline(
  cx: number,
  cy: number,
  a: number,
  b: number,
  n: number,
  segments = 128
): Array<[number, number]> | null {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(n)) return null;
  if (a <= 0 || b <= 0 || n <= 0 || segments < 8) return null;
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const c = Math.abs(Math.cos(t));
    const s = Math.abs(Math.sin(t));
    const den = Math.pow(c / a, n) + Math.pow(s / b, n);
    const r = Math.pow(den, -1 / n);
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return out;
}

/**
 * Проверяет замкнутый полигон на самопересечения (O(n²) с bbox-отсеканием:
 * полилинии сплайнов ≤ ~1000 узлов проходят за миллисекунды; свыше 6000
 * узлов проверка пропускается — тела таких контуров не строятся в эскизе).
 * Сегменты с общей вершиной (соседние, включая замыкание) и касания в узле
 * не считаются; настоящий транзитный перекрёст — пересечение.
 */
export function hasSelfIntersection(points: Array<[number, number]>): boolean {
  const n = points.length;
  if (n < 4 || n > 6000) return false;
  const bboxes: Array<[number, number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    bboxes.push([
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1])
    ]);
  }
  const EPS = 1e-9;
  const strictCross = (i: number, j: number): boolean => {
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[j];
    const p4 = points[(j + 1) % n];
    const d = (p2[0] - p1[0]) * (p4[1] - p3[1]) - (p2[1] - p1[1]) * (p4[0] - p3[0]);
    if (Math.abs(d) < 1e-12) return false;
    const t = ((p3[0] - p1[0]) * (p4[1] - p3[1]) - (p3[1] - p1[1]) * (p4[0] - p3[0])) / d;
    const u = ((p3[0] - p1[0]) * (p2[1] - p1[1]) - (p3[1] - p1[1]) * (p2[0] - p1[0])) / d;
    return t > EPS && t < 1 - EPS && u > EPS && u < 1 - EPS;
  };
  for (let i = 0; i < n; i++) {
    const bi = bboxes[i];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // соседние по замыканию
      const bj = bboxes[j];
      if (bi[0] > bj[2] || bj[0] > bi[2] || bi[1] > bj[3] || bj[1] > bi[3]) continue;
      if (strictCross(i, j)) return true;
    }
  }
  return false;
}

/**
 * Полилиния B-сплайна по контрольным точкам (degree ≤ 3, шаг 24 узла на
 * спан — как у Catmull–Rom). Открытая кривая — clamped: проходит через
 * первую и последнюю контрольные точки. Замкнутая — периодическая
 * (равномерные unclamped узлы, контролы + первые degree в конце): гладкий
 * обход полигона, старт/конец в первой точке. Соседние совпадающие точки
 * схлопываются.
 */
export function splineControlPolyline(
  pts: Array<[number, number]>,
  closed = false,
  subdivisions = 24
): Array<[number, number]> | null {
  const MIN_DIST = 1e-9;
  const distinct: Array<[number, number]> = [];
  for (const p of pts) {
    const last = distinct[distinct.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > MIN_DIST) distinct.push(p);
  }
  const m = distinct.length;
  if (m < 2) return null;
  const degree = Math.min(3, m - 1);
  if (closed) {
    if (m < 4) return null;
    const poly: Array<[number, number]> = [...distinct, distinct[0], distinct[1], distinct[2]];
    const knots = periodicKnots(poly.length, degree);
    return samplePeriodic(poly, knots, degree, m * subdivisions, distinct[0]);
  }
  const knots = clampedKnots(m, degree);
  return sampleClamped(distinct, knots, degree, (m - degree) * subdivisions, distinct[m - 1]);
}

/**
 * Равномерный unclamped узловой вектор [0..n+p] (длина n+p+1): домен
 * кривой [p, n] делится на n−p спанов, по одному на контрольную точку.
 */
function periodicKnots(n: number, degree: number): number[] {
  return Array.from({ length: n + degree + 1 }, (_, i) => i);
}

/** Сэмплы периодического B-сплайна по домену [knots[degree], knots[n]]. */
function samplePeriodic(
  ctrl: Array<[number, number]>,
  knots: number[],
  degree: number,
  steps: number,
  end: [number, number]
): Array<[number, number]> {
  const out: Array<[number, number]> = [ctrl[0]];
  const n = ctrl.length;
  const t0 = knots[degree];
  const t1 = knots[n];
  let prev = ctrl[0];
  for (let s = 1; s < steps; s++) {
    const t = t0 + ((t1 - t0) * s) / steps;
    let k = degree;
    for (let i = degree; i < n; i++) {
      if (knots[i] <= t && t < knots[i + 1]) {
        k = i;
        break;
      }
    }
    const p = deBoorXY(ctrl, knots, degree, k, t);
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-12) {
      out.push(p);
      prev = p;
    }
  }
  // Периодичность: кривая при t1 возвращается в старт (численный дрейф ≤1e-12
  // отсекается); конец контура — точная стартовая точка.
  out.push(end);
  return out;
}

/** Сэмплы clamped B-сплайна: steps равномерных значений по домену [0,1]. */
function sampleClamped(
  ctrl: Array<[number, number]>,
  knots: number[],
  degree: number,
  steps: number,
  end: [number, number]
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const n = ctrl.length;
  let prev = ctrl[0];
  out.push(prev);
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    let k = degree;
    for (let i = degree; i < n; i++) {
      if (knots[i] <= t && t < knots[i + 1]) {
        k = i;
        break;
      }
    }
    if (t >= 1) k = n - 1;
    const p = deBoorXY(ctrl, knots, degree, k, Math.min(t, 1));
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-12) {
      out.push(p);
      prev = p;
    }
  }
  // Точный конец: открытая — последняя контрольная точка, замкнутая — старт.
  out.push(end);
  return out;
}

export function findConstraint(sketch: Sketch, id: EntityId): SketchConstraint | undefined {
  return sketch.constraints.find(c => c.id === id);
}

/** Проверяет, что ссылки ограничения существуют и размер задан корректно. */
export function validateConstraint(
  sketch: Sketch,
  constraint: SketchConstraint
): string | null {
  if (constraint.targets.length === 0) return "Ограничение не содержит объектов";
  const pointIds = new Set(sketch.points.map(p => p.id));
  const lineIds = new Set(sketch.lines.map(l => l.id));
  const circleIds = new Set(sketch.circles.map(c => c.id));
  const arcIds = new Set((sketch.arcs ?? []).map(a => a.id));
  const has = (id: string) =>
    pointIds.has(id) || lineIds.has(id) || circleIds.has(id) || arcIds.has(id);

  for (const t of constraint.targets) {
    if (!has(t)) return `Объект ${t} не найден`;
  }
  switch (constraint.type) {
    case "coincident":
      if (constraint.targets.length !== 2) return "Совпадение требует двух точек";
      if (!constraint.targets.every(t => pointIds.has(t)))
        return "Совпадение применяется только к точкам";
      break;
    case "horizontal":
    case "vertical":
      if (!constraint.targets.every(t => lineIds.has(t)))
        return "Горизонталь/вертикаль применяются к линиям";
      break;
    case "tangent":
      if (constraint.targets.length !== 2)
        return "Касание требует линию и окружность";
      if (!(lineIds.has(constraint.targets[0]) && circleIds.has(constraint.targets[1])) &&
          !(circleIds.has(constraint.targets[0]) && lineIds.has(constraint.targets[1])))
        return "Касание требует линию и окружность";
      break;
    case "parallel":
      if (constraint.targets.length !== 2 || !constraint.targets.every(t => lineIds.has(t)))
        return "Параллельность требует двух линий";
      break;
    case "perpendicular":
      if (constraint.targets.length !== 2 || !constraint.targets.every(t => lineIds.has(t)))
        return "Перпендикулярность требует двух линий";
      break;
    case "symmetric": {
      if (constraint.targets.length !== 3) return "Симметрия требует две точки и линию-ось";
      const ptCount = constraint.targets.filter(t => pointIds.has(t)).length;
      const lnCount = constraint.targets.filter(t => lineIds.has(t)).length;
      if (ptCount !== 2 || lnCount !== 1) return "Симметрия требует две точки и линию-ось";
      break;
    }
    case "equal": {
      if (constraint.targets.length !== 2) return "Равенство требует двух объектов";
      const [t1, t2] = constraint.targets;
      const bothLines = lineIds.has(t1) && lineIds.has(t2);
      const bothCircles = circleIds.has(t1) && circleIds.has(t2);
      if (!bothLines && !bothCircles)
        return "Равенство требует две линии или две окружности";
      break;
    }
    case "midpoint":
      if (constraint.targets.length !== 2) return "Середина требует точку и линию";
      if (
        !(pointIds.has(constraint.targets[0]) && lineIds.has(constraint.targets[1])) &&
        !(lineIds.has(constraint.targets[0]) && pointIds.has(constraint.targets[1]))
      )
        return "Середина требует точку и линию";
      break;
    case "angle":
      if (constraint.targets.length !== 2 || !constraint.targets.every(t => lineIds.has(t)))
        return "Угол требует двух линий";
      if (
        constraint.value === undefined ||
        !Number.isFinite(constraint.value) ||
        constraint.value <= 0 ||
        constraint.value >= 360
      )
        return "Угол должен быть в диапазоне (0°, 360°)";
      break;
    case "distance":
      if (constraint.targets.length !== 2 || !constraint.targets.every(t => pointIds.has(t)))
        return "Расстояние требует двух точек";
      if (constraint.value === undefined || !Number.isFinite(constraint.value) || constraint.value <= 0)
        return "Расстояние должно быть положительным числом";
      break;
    case "radius":
      if (
        constraint.targets.length !== 1 ||
        !(circleIds.has(constraint.targets[0]) || arcIds.has(constraint.targets[0]))
      )
        return "Радиус применяется к окружности или дуге";
      if (constraint.value === undefined || !Number.isFinite(constraint.value) || constraint.value <= 0)
        return "Радиус должен быть положительным числом";
      break;
  }
  return null;
}

export function addConstraint(
  sketch: Sketch,
  constraint: SketchConstraint
): string | null {
  const error = validateConstraint(sketch, constraint);
  if (error) return error;
  if (findConstraint(sketch, constraint.id)) return `Ограничение ${constraint.id} уже существует`;
  if (
    constraint.type === "horizontal" ||
    constraint.type === "vertical" ||
    constraint.type === "coincident" ||
    constraint.type === "tangent" ||
    constraint.type === "parallel" ||
    constraint.type === "symmetric" ||
    constraint.type === "perpendicular" ||
    constraint.type === "equal" ||
    constraint.type === "midpoint"
  ) {
    const duplicate = sketch.constraints.some(
      c => c.type === constraint.type &&
        c.targets.length === constraint.targets.length &&
        c.targets.every(t => constraint.targets.includes(t)) &&
        constraint.targets.every(t => c.targets.includes(t))
    );
    if (duplicate) return "Такое ограничение уже наложено";
  }
  sketch.constraints.push(constraint);
  return null;
}

export function removeConstraint(sketch: Sketch, id: EntityId): boolean {
  const index = sketch.constraints.findIndex(c => c.id === id);
  if (index < 0) return false;
  sketch.constraints.splice(index, 1);
  return true;
}

export function setConstraintValue(sketch: Sketch, id: EntityId, value: number): boolean {
  const c = findConstraint(sketch, id);
  if (!c) return false;
  if (c.type === "angle") {
    if (!Number.isFinite(value) || value <= 0 || value >= 360) return false;
    c.value = value;
    return true;
  }
  if (c.type !== "distance" && c.type !== "radius") return false;
  if (!Number.isFinite(value) || value <= 0) return false;
  c.value = value;
  return true;
}

export function setPointFixed(sketch: Sketch, id: PointId, fixed: boolean): boolean {
  const p = findPoint(sketch, id);
  if (!p) return false;
  p.fixed = fixed;
  return true;
}

// ---------------------------------------------------------------------------
// Решатель
// ---------------------------------------------------------------------------

interface EquationSlice {
  constraint: SketchConstraint;
  offset: number;
  count: number;
}

interface CompiledSystem {
  /** Индексы переменных: для точки [xIndex, yIndex] или null, если фиксирована; для окружности — индекс r. */
  pointVars: Map<PointId, [number, number] | null>;
  circleVars: Map<EntityId, number>;
  x: Float64Array;
  n: number;
}

function compile(sketch: Sketch): CompiledSystem {
  const pointVars = new Map<PointId, [number, number] | null>();
  const circleVars = new Map<EntityId, number>();
  const x: number[] = [];
  for (const p of sketch.points) {
    if (p.fixed) {
      pointVars.set(p.id, null);
    } else {
      const idx = x.length;
      x.push(p.x, p.y);
      pointVars.set(p.id, [idx, idx + 1]);
    }
  }
  for (const c of sketch.circles) {
    const idx = x.length;
    x.push(c.r);
    circleVars.set(c.id, idx);
  }
  return { pointVars, circleVars, x: Float64Array.from(x), n: x.length };
}

function readState(system: CompiledSystem, sketch: Sketch): void {
  for (const p of sketch.points) {
    const v = system.pointVars.get(p.id);
    if (v) {
      p.x = system.x[v[0]];
      p.y = system.x[v[1]];
    }
  }
  for (const c of sketch.circles) {
    const v = system.circleVars.get(c.id);
    if (v !== undefined) c.r = system.x[v];
  }
}

function writeState(system: CompiledSystem, sketch: Sketch): void {
  for (const p of sketch.points) {
    const v = system.pointVars.get(p.id);
    if (v) {
      system.x[v[0]] = p.x;
      system.x[v[1]] = p.y;
    }
  }
  for (const c of sketch.circles) {
    const v = system.circleVars.get(c.id);
    if (v !== undefined) system.x[v] = c.r;
  }
}

function pointXY(system: CompiledSystem, sketch: Sketch, id: PointId): [number, number] {
  const v = system.pointVars.get(id);
  if (v) return [system.x[v[0]], system.x[v[1]]];
  const p = findPoint(sketch, id);
  if (!p) throw new Error(`Точка ${id} не найдена`);
  return [p.x, p.y];
}

function lineEndpoints(
  system: CompiledSystem,
  sketch: Sketch,
  lineId: EntityId
): { a: [number, number]; b: [number, number]; aFixed: [number, number] | null; bFixed: [number, number] | null } {
  const line = findLine(sketch, lineId);
  if (!line) throw new Error(`Линия ${lineId} не найдена`);
  const pa = findPoint(sketch, line.a);
  const pb = findPoint(sketch, line.b);
  if (!pa || !pb) throw new Error(`Точки линии ${lineId} не найдены`);
  const va = system.pointVars.get(line.a);
  const vb = system.pointVars.get(line.b);
  return {
    a: va ? [system.x[va[0]], system.x[va[1]]] : [pa.x, pa.y],
    b: vb ? [system.x[vb[0]], system.x[vb[1]]] : [pb.x, pb.y],
    aFixed: va ? null : [pa.x, pa.y],
    bFixed: vb ? null : [pb.x, pb.y]
  };
}

function circleState(
  system: CompiledSystem,
  sketch: Sketch,
  circleId: EntityId
): { c: [number, number]; r: number } {
  const circle = findCircle(sketch, circleId);
  if (!circle) throw new Error(`Окружность ${circleId} не найдена`);
  const c = pointXY(system, sketch, circle.center);
  const rv = system.circleVars.get(circleId);
  return { c, r: rv !== undefined ? system.x[rv] : circle.r };
}

/** Невязки системы для текущего вектора переменных. */
function residuals(
  system: CompiledSystem,
  sketch: Sketch,
  slices: EquationSlice[]
): Float64Array {
  const total = slices.reduce((sum, s) => sum + s.count, 0);
  const r = new Float64Array(total);
  for (const slice of slices) {
    const c = slice.constraint;
    let o = slice.offset;
    switch (c.type) {
      case "coincident": {
        const p1 = pointXY(system, sketch, c.targets[0]);
        const p2 = pointXY(system, sketch, c.targets[1]);
        r[o++] = p1[0] - p2[0];
        r[o++] = p1[1] - p2[1];
        break;
      }
      case "horizontal": {
        const { a, b } = lineEndpoints(system, sketch, c.targets[0]);
        r[o++] = a[1] - b[1];
        break;
      }
      case "vertical": {
        const { a, b } = lineEndpoints(system, sketch, c.targets[0]);
        r[o++] = a[0] - b[0];
        break;
      }
      case "distance": {
        const p1 = pointXY(system, sketch, c.targets[0]);
        const p2 = pointXY(system, sketch, c.targets[1]);
        const d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
        r[o++] = d - (c.value ?? 0);
        break;
      }
      case "radius": {
        const arc = findArc(sketch, c.targets[0]);
        if (arc) {
          const p0 = pointXY(system, sketch, arc.a);
          const p1 = pointXY(system, sketch, arc.m);
          const p2 = pointXY(system, sketch, arc.b);
          const circ = circumCircle(p0, p1, p2);
          r[o++] = (circ ? circ.r : 0) - (c.value ?? 0);
        } else {
          const st = circleState(system, sketch, c.targets[0]);
          r[o++] = st.r - (c.value ?? 0);
        }
        break;
      }
      case "tangent": {
        const [lineId, circleId] =
          system.circleVars.has(c.targets[0]) && !system.circleVars.has(c.targets[1])
            ? ([c.targets[1], c.targets[0]] as [EntityId, EntityId])
            : ([c.targets[0], c.targets[1]] as [EntityId, EntityId]);
        const { a, b } = lineEndpoints(system, sketch, lineId);
        const st = circleState(system, sketch, circleId);
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len2 = dx * dx + dy * dy + 1e-24;
        const cross = (st.c[0] - a[0]) * dy - (st.c[1] - a[1]) * dx;
        r[o++] = (cross * cross) / len2 - st.r * st.r;
        break;
      }
      case "parallel": {
        const l1 = lineEndpoints(system, sketch, c.targets[0]);
        const l2 = lineEndpoints(system, sketch, c.targets[1]);
        const d1x = l1.b[0] - l1.a[0];
        const d1y = l1.b[1] - l1.a[1];
        const d2x = l2.b[0] - l2.a[0];
        const d2y = l2.b[1] - l2.a[1];
        // Синус угла между направлениями: безразмерная невязка, сходимость
        // не зависит от длин линий.
        r[o++] =
          (d1x * d2y - d1y * d2x) /
          (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) + 1e-24);
        break;
      }
      case "perpendicular": {
        // Косинус угла между направлениями: 0 при перпендикуляре; та же
        // безразмерная форма, что и у параллельности.
        const l1 = lineEndpoints(system, sketch, c.targets[0]);
        const l2 = lineEndpoints(system, sketch, c.targets[1]);
        const d1x = l1.b[0] - l1.a[0];
        const d1y = l1.b[1] - l1.a[1];
        const d2x = l2.b[0] - l2.a[0];
        const d2y = l2.b[1] - l2.a[1];
        r[o++] =
          (d1x * d2x + d1y * d2y) /
          (Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y) + 1e-24);
        break;
      }
      case "equal": {
        const [t1, t2] = c.targets;
        const arc1 = findArc(sketch, t1);
        if (!arc1 && !findArc(sketch, t2)) {
          if (system.circleVars.has(t1)) {
            const c1 = circleState(system, sketch, t1);
            const c2 = circleState(system, sketch, t2);
            r[o++] = c1.r - c2.r;
          } else {
            const l1 = lineEndpoints(system, sketch, t1);
            const l2 = lineEndpoints(system, sketch, t2);
            const len1 = Math.hypot(l1.b[0] - l1.a[0], l1.b[1] - l1.a[1]);
            const len2 = Math.hypot(l2.b[0] - l2.a[0], l2.b[1] - l2.a[1]);
            r[o++] = len1 - len2;
          }
        } else {
          // Дуги в равенстве не участвуют (validate их отклоняет) —
          // нейтральная невязка, чтобы не сорвать решатель.
          r[o++] = 0;
        }
        break;
      }
      case "midpoint": {
        const lineId = c.targets.find(t => findLine(sketch, t))!;
        const pid = c.targets.find(t => t !== lineId)!;
        const pt = pointXY(system, sketch, pid);
        const { a, b } = lineEndpoints(system, sketch, lineId);
        r[o++] = pt[0] - (a[0] + b[0]) / 2;
        r[o++] = pt[1] - (a[1] + b[1]) / 2;
        break;
      }
      case "angle": {
        // Разность направлений минус заданный угол, завёрнутая в (−π, π]:
        // atan2(sin, cos) — гладкая невязка без скачков на ±180°.
        const l1 = lineEndpoints(system, sketch, c.targets[0]);
        const l2 = lineEndpoints(system, sketch, c.targets[1]);
        const th1 = Math.atan2(l1.b[1] - l1.a[1], l1.b[0] - l1.a[0]);
        const th2 = Math.atan2(l2.b[1] - l2.a[1], l2.b[0] - l2.a[0]);
        const target = ((c.value ?? 0) * Math.PI) / 180;
        const diff = th1 - th2 - target;
        r[o++] = Math.atan2(Math.sin(diff), Math.cos(diff));
        break;
      }
      case "symmetric": {
        // targets: две точки и линия-ось (порядок точек произвольный).
        const lineId = c.targets.find(t => findLine(sketch, t))!;
        const [pid1, pid2] = c.targets.filter(t => t !== lineId);
        const p1 = pointXY(system, sketch, pid1);
        const p2 = pointXY(system, sketch, pid2);
        const { a, b } = lineEndpoints(system, sketch, lineId);
        const tx = b[0] - a[0];
        const ty = b[1] - a[1];
        const len = Math.hypot(tx, ty) + 1e-24;
        const ux = tx / len;
        const uy = ty / len;
        const nx = -uy;
        const ny = ux;
        // Середина отрезка лежит на оси.
        r[o++] = ((p1[0] + p2[0]) / 2 - a[0]) * nx + ((p1[1] + p2[1]) / 2 - a[1]) * ny;
        // Отрезок перпендикулярен оси: проекция p1−p2 на ось = 0.
        r[o++] = (p1[0] - p2[0]) * ux + (p1[1] - p2[1]) * uy;
        break;
      }
    }
  }
  return r;
}

function buildSlices(sketch: Sketch): EquationSlice[] {
  const slices: EquationSlice[] = [];
  let offset = 0;
  for (const c of sketch.constraints) {
    const count =
      c.type === "coincident" || c.type === "symmetric" || c.type === "midpoint" ? 2 : 1;
    slices.push({ constraint: c, offset, count });
    offset += count;
  }
  return slices;
}

function jacobian(
  system: CompiledSystem,
  sketch: Sketch,
  slices: EquationSlice[],
  r0: Float64Array
): Float64Array {
  const m = r0.length;
  const n = system.n;
  const J = new Float64Array(m * n);
  if (n === 0) return J;
  const base = Float64Array.from(system.x);
  for (let j = 0; j < n; j++) {
    const h = 1e-6 * (1 + Math.abs(base[j]));
    system.x[j] = base[j] + h;
    const rp = residuals(system, sketch, slices);
    system.x[j] = base[j] - h;
    const rm = residuals(system, sketch, slices);
    system.x[j] = base[j];
    for (let i = 0; i < m; i++) J[i * n + j] = (rp[i] - rm[i]) / (2 * h);
  }
  return J;
}

/** Решение (A + λI)δ = b методом Гаусса с выбором ведущего элемента. */
function solveLinear(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const M = Float64Array.from(A);
  const rhs = Float64Array.from(b);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(M[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row * n + col]);
      if (v > best) {
        best = v;
        pivot = row;
      }
    }
    if (best < 1e-14) continue;
    if (pivot !== col) {
      for (let k = 0; k < n; k++) {
        const t = M[col * n + k];
        M[col * n + k] = M[pivot * n + k];
        M[pivot * n + k] = t;
      }
      const t = rhs[col];
      rhs[col] = rhs[pivot];
      rhs[pivot] = t;
    }
    const diag = M[col * n + col];
    for (let row = col + 1; row < n; row++) {
      const factor = M[row * n + col] / diag;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) M[row * n + k] -= factor * M[col * n + k];
      rhs[row] -= factor * rhs[col];
    }
  }
  const delta = new Float64Array(n);
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row];
    for (let k = row + 1; k < n; k++) sum -= M[row * n + k] * delta[k];
    const diag = M[row * n + row];
    delta[row] = Math.abs(diag) < 1e-14 ? 0 : sum / diag;
  }
  return delta;
}

/** Ранг матрицы (по JᵀJ — ранг совпадает с рангом J). */
function jacobianRank(J: Float64Array, m: number, n: number): number {
  if (n === 0 || m === 0) return 0;
  const JtJ = new Float64Array(n * n);
  for (let i = 0; i < m; i++) {
    for (let a = 0; a < n; a++) {
      const ja = J[i * n + a];
      if (ja === 0) continue;
      for (let b = a; b < n; b++) JtJ[a * n + b] += ja * J[i * n + b];
    }
  }
  for (let a = 0; a < n; a++)
    for (let b = 0; b < a; b++) JtJ[a * n + b] = JtJ[b * n + a];
  let maxAbs = 0;
  for (let i = 0; i < n * n; i++) maxAbs = Math.max(maxAbs, Math.abs(JtJ[i]));
  if (maxAbs === 0) return 0;
  const tol = maxAbs * 1e-9;
  const M = Float64Array.from(JtJ);
  let rank = 0;
  let row = 0;
  for (let col = 0; col < n && row < n; col++) {
    let pivot = row;
    let best = Math.abs(M[row * n + col]);
    for (let r = row + 1; r < n; r++) {
      const v = Math.abs(M[r * n + col]);
      if (v > best) {
        best = v;
        pivot = r;
      }
    }
    if (best <= tol) continue;
    if (pivot !== row) {
      for (let k = 0; k < n; k++) {
        const t = M[row * n + k];
        M[row * n + k] = M[pivot * n + k];
        M[pivot * n + k] = t;
      }
    }
    const diag = M[row * n + col];
    for (let r = row + 1; r < n; r++) {
      const factor = M[r * n + col] / diag;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) M[r * n + k] -= factor * M[row * n + k];
    }
    rank++;
    row++;
  }
  return rank;
}

/**
 * Решает эскиз на месте (обновляет координаты точек и радиусы).
 * Система взвешенных невязок минимизируется методом Levenberg–Marquardt.
 */
export function solveSketch(sketch: Sketch, options: SolveOptions = {}): SolveResult {
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITER;
  const tolerance = options.tolerance ?? DEFAULT_TOL;

  const system = compile(sketch);
  writeState(system, sketch);
  const slices = buildSlices(sketch);
  const m = slices.reduce((sum, s) => sum + s.count, 0);
  const n = system.n;

  if (m === 0 || n === 0) {
    readState(system, sketch);
    return {
      ok: true,
      converged: true,
      conflicts: [],
      dof: n,
      iterations: 0,
      residual: 0
    };
  }

  let r = residuals(system, sketch, slices);
  let lambda = 1e-3;
  let iterations = 0;
  let converged = false;

  const maxNorm = (arr: Float64Array): number => {
    let max = 0;
    for (let i = 0; i < arr.length; i++) max = Math.max(max, Math.abs(arr[i]));
    return max;
  };

  let currentNorm = maxNorm(r);
  if (currentNorm < tolerance) converged = true;

  while (!converged && iterations < maxIterations) {
    iterations++;
    const J = jacobian(system, sketch, slices, r);
    // JᵀJ и Jᵀr
    const JtJ = new Float64Array(n * n);
    const Jtr = new Float64Array(n);
    for (let i = 0; i < m; i++) {
      for (let a = 0; a < n; a++) {
        const ja = J[i * n + a];
        if (ja === 0) continue;
        Jtr[a] += ja * r[i];
        for (let b = 0; b < n; b++) JtJ[a * n + b] += ja * J[i * n + b];
      }
    }
    let accepted = false;
    for (let attempt = 0; attempt < 12 && !accepted; attempt++) {
      const A = Float64Array.from(JtJ);
      // Дампинг: Marquardt (λ·diag) для «живых» направлений и абсолютный λ
      // для вырожденных (диаг мельче 1e-6 от численного Якоби: у радиуса
      // дуги gy ≈ 0) — иначе деление на ~1e-13 даёт взрыв шага и лок-ап
      // на огромном λ.
      for (let d = 0; d < n; d++) {
        const dJ = JtJ[d * n + d];
        A[d * n + d] += lambda * (dJ > 1e-6 ? dJ : 1);
      }
      const delta = solveLinear(A, Jtr, n);
      if (!delta) {
        lambda *= 5;
        continue;
      }
      const prev = Float64Array.from(system.x);
      const prevNorm = currentNorm;
      for (let j = 0; j < n; j++) system.x[j] -= delta[j]; // спуск: x - (JᵀJ+λI)⁻¹ Jᵀr
      const candidate = residuals(system, sketch, slices);
      const candidateNorm = maxNorm(candidate);
      if (candidateNorm < prevNorm) {
        r = candidate;
        currentNorm = candidateNorm;
        lambda = Math.max(lambda / 3, 1e-9);
        accepted = true;
        if (currentNorm < tolerance) converged = true;
      } else {
        system.x.set(prev);
        lambda = Math.min(lambda * 5, 1e12);
      }
    }
    if (!accepted) break; // λ раздулся — дальше не двигаемся
  }

  readState(system, sketch);

  // Конфликты: ограничения, чья невязка не сошла к нулю.
  const conflicts: ConflictInfo[] = [];
  if (currentNorm > CONFLICT_TOL) {
    for (const slice of slices) {
      let worst = 0;
      for (let i = 0; i < slice.count; i++)
        worst = Math.max(worst, Math.abs(r[slice.offset + i]));
      if (worst > CONFLICT_TOL)
        conflicts.push({
          constraintId: slice.constraint.id,
          type: slice.constraint.type,
          residual: worst
        });
    }
  }

  const rank = jacobianRank(jacobian(system, sketch, slices, r), m, n);
  const dof = Math.max(0, n - rank);

  return {
    ok: converged && conflicts.length === 0,
    converged,
    conflicts,
    dof,
    iterations,
    residual: currentNorm
  };
}

// ---------------------------------------------------------------------------
// Извлечение замкнутых контуров профиля (для выдавливания)
// ---------------------------------------------------------------------------

export type ProfileLoop =
  | { kind: "polygon"; points: Array<[number, number]> }
  | { kind: "circle"; center: [number, number]; r: number };

export interface LoopExtractionResult {
  loops: ProfileLoop[];
  /** Незамкнутые цепочки и прочие замечания. */
  issues: string[];
}

const ENDPOINT_EPS = 1e-6;

/**
 * Собирает линии в замкнутые полигоны (совпадение концов — по координатам,
 * чтобы учитывать решённые ограничения совпадения) и добавляет окружности.
 */
export function extractProfileLoops(sketch: Sketch): LoopExtractionResult {
  const issues: string[] = [];
  const loops: ProfileLoop[] = [];

  for (const circle of sketch.circles) {
    const center = findPoint(sketch, circle.center);
    if (!center || circle.r <= ENDPOINT_EPS) continue;
    loops.push({ kind: "circle", center: [center.x, center.y], r: circle.r });
  }

  interface Segment {
    a: [number, number];
    b: [number, number];
    used: boolean;
  }
  const segments: Segment[] = [];
  for (const line of sketch.lines) {
    const pa = findPoint(sketch, line.a);
    const pb = findPoint(sketch, line.b);
    if (!pa || !pb) continue;
    if (Math.hypot(pa.x - pb.x, pa.y - pb.y) < ENDPOINT_EPS) continue; // вырожденная
    segments.push({ a: [pa.x, pa.y], b: [pb.x, pb.y], used: false });
  }
  // Дуги входят в контуры полилинейной аппроксиацией (шаг ≤10°): концы
  // дуги — те же координаты, что у стыкующихся линий, поэтому walk общий.
  for (const arc of sketch.arcs ?? []) {
    const pa = findPoint(sketch, arc.a);
    const pm = findPoint(sketch, arc.m);
    const pb = findPoint(sketch, arc.b);
    if (!pa || !pm || !pb) continue;
    const poly = arcPolyline([pa.x, pa.y], [pm.x, pm.y], [pb.x, pb.y]);
    if (!poly) {
      issues.push("Дуга вырождена (точки на одной прямой)");
      continue;
    }
    for (let i = 0; i + 1 < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[i + 1];
      if (Math.hypot(x2 - x1, y2 - y1) < ENDPOINT_EPS) continue;
      segments.push({ a: [x1, y1], b: [x2, y2], used: false });
    }
  }
  // Сплайны — той же полилинейной аппроксимацией (Catmull–Rom через точки);
  // концы узлов — координаты самих точек, стык с линиями без дрейфа.
  for (const spline of sketch.splines ?? []) {
    const coords: Array<[number, number]> = [];
    let missing = false;
    for (const pid of spline.points) {
      const p = findPoint(sketch, pid);
      if (!p) {
        missing = true;
        break;
      }
      coords.push([p.x, p.y]);
    }
    if (missing) {
      issues.push("Сплайн ссылается на несуществующую точку");
      continue;
    }
    const poly =
      spline.mode === "control"
        ? splineControlPolyline(coords, spline.closed === true)
        : splinePolyline(coords, spline.closed === true);
    if (!poly) {
      issues.push(
        spline.mode === "control"
          ? "Сплайн вырожден (нужно минимум 4 различных контрольных точки)"
          : "Сплайн вырожден (меньше 3 различных точек)"
      );
      continue;
    }
    for (let i = 0; i + 1 < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[i + 1];
      if (Math.hypot(x2 - x1, y2 - y1) < ENDPOINT_EPS) continue;
      segments.push({ a: [x1, y1], b: [x2, y2], used: false });
    }
  }
  // Суперэллипсы — замкнутая полилиния по полярному углу; самостоятельный
  // контур (граница не проходит через точки решателя, стыков с линиями нет).
  for (const se of sketch.superellipses ?? []) {
    const center = findPoint(sketch, se.center);
    if (!center) {
      issues.push("Суперэллипс ссылается на несуществующую точку центра");
      continue;
    }
    const poly = superellipsePolyline(center.x, center.y, se.a, se.b, se.n);
    if (!poly) {
      issues.push("Суперэллипс вырожден (a, b, n должны быть положительными)");
      continue;
    }
    for (let i = 0; i + 1 < poly.length; i++) {
      const [x1, y1] = poly[i];
      const [x2, y2] = poly[i + 1];
      if (Math.hypot(x2 - x1, y2 - y1) < ENDPOINT_EPS) continue;
      segments.push({ a: [x1, y1], b: [x2, y2], used: false });
    }
  }

  const near = (p: [number, number], q: [number, number]): boolean =>
    Math.hypot(p[0] - q[0], p[1] - q[1]) < ENDPOINT_EPS;

  for (let s = 0; s < segments.length; s++) {
    if (segments[s].used) continue;
    const start = segments[s].a;
    let cur = segments[s].b;
    segments[s].used = true;
    const points: Array<[number, number]> = [start, cur];
    let closed = false;

    for (;;) {
      if (near(cur, start)) {
        closed = true;
        break;
      }
      let nextIndex = -1;
      let nextPoint: [number, number] | null = null;
      for (let j = 0; j < segments.length; j++) {
        const seg = segments[j];
        if (seg.used) continue;
        if (near(seg.a, cur)) {
          nextIndex = j;
          nextPoint = seg.b;
          break;
        }
        if (near(seg.b, cur)) {
          nextIndex = j;
          nextPoint = seg.a;
          break;
        }
      }
      if (nextIndex < 0 || !nextPoint) break;
      segments[nextIndex].used = true;
      points.push(nextPoint);
      cur = nextPoint;
    }

    if (closed) {
      // убрать последнюю точку, совпадающую с первой
      if (points.length > 1 && near(points[points.length - 1], points[0])) points.pop();
      if (points.length < 3) {
        issues.push("Контур вырожден (меньше 3 точек)");
      } else if (hasSelfIntersection(points)) {
        // Самопересечение чаще всего у периодического B-сплайна по редким
        // контрольным точкам (например, по 4 вершинам прямоугольника):
        // кривая проваливается внутрь и цепляет соседний сегмент. Триангуляция
        // и объём такого контура недостоверны — не строим, сообщаем.
        issues.push("Контур самопересекается — тело не строится (добавьте промежуточные контрольные точки B-сплайна)");
      } else {
        loops.push({ kind: "polygon", points });
      }
    } else {
      issues.push("Незамкнутый контур: соедините концы линий");
    }
  }

  return { loops, issues };
}
