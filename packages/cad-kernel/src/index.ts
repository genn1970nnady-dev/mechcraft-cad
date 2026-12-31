/**
 * @mechcraft/cad-kernel — контракт геометрического ядра и локальная
 * референсная реализация для призматических тел (профиль → выдавливание).
 *
 * Это не замена OCCT: ядро решает узкую задачу «замкнутый контур с
 * отверстиями → призма», даёт измерения и STL. Точное B-rep-ядро
 * подключается позднее через этот же контракт (см. docs/ARCHITECTURE.md).
 */

import earcut from "earcut";
import type { MultiPolygon, Polygon } from "polygon-clipping";
import * as pcModule from "polygon-clipping";

/**
 * polygon-clipping — CJS-пакет: в ESM-окружении Node именованный экспорт
 * может не детектироваться, поэтому берём функцию через default-interop.
 */
const difference: typeof pcModule.difference = (
  pcModule as unknown as { default?: typeof pcModule }
).default?.difference ?? pcModule.difference;
const union: typeof pcModule.union = (
  pcModule as unknown as { default?: typeof pcModule }
).default?.union ?? pcModule.union;

import {
  initOcct,
  occtReady,
  occtBuildSolid,
  occtBuildStep,
  occtBuildIges,
  occtBuildStl,
  occtBuildLoftStep,
  occtBuildLoftIges,
  occtBuildLoftStl,
  occtListEdgePolylines,
  occtBuildRevolveSolid,
  occtBuildRevolveStep,
  occtBuildRevolveIges,
  occtBuildRevolveStl,
  occtImportMeshText,
  occtExportImportedText,
  occtExportImportedStl,
  occtModule,
} from "./occt.js";
export { initOcct, occtReady, occtModule };

export interface KernelStatus {
  available: boolean;
  engine: string;
  message: string;
}

export interface MeshData {
  /** xyz на вершину. */
  positions: Float32Array;
  /** xyz нормали на вершину. */
  normals: Float32Array;
  /** Треугольники (индексы вершин). */
  indices: Uint32Array;
}

export type ProfileLoop =
  | { kind: "polygon"; points: Array<[number, number]> }
  | { kind: "circle"; center: [number, number]; r: number };

export interface ExtrudeResult {
  mesh: MeshData;
  outlineCount: number;
  holeCount: number;
  warnings: string[];
}

export interface BBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface MeshMeasure {
  /** Объём, мм³ (теорема о дивергенции). */
  volume: number;
  /** Площадь поверхности, мм². */
  area: number;
  bbox: BBox;
}

/** Опции построения тела. */
export interface ExtrudeOptions {
  /** Радиус скругления всех рёбер, мм. 0/undefined — без скругления. */
  fillet?: number;
  /** Глубина карманного выреза, мм. 0/undefined — сквозной вырез (0..depth). */
  cutDepth?: number;
  /** Фаска всех рёбер, мм (OCCT). 0/undefined — без фаски; взаимоисключительно с fillet. */
  chamfer?: number;
  /**
   * Угол конусности, градусы (0..80). Каждая боковая грань наклоняется внутрь
   * на этот угол: верхний контур — исходный, смещённый внутрь на
   * depth·tan(θ) (draft-угол). Несовместима с fillet/chamfer и вырезами.
   */
  taperDeg?: number;
  /**
   * Индексы рёбер для скругления (порядок обхода TopExp_Explorer, см.
   * listBodyEdges). undefined/пусто — скругляются все рёбра.
   */
  filletEdges?: number[];
  /**
   * Переменный радиус скругления: радиусы по выбранным рёбрам — массив,
   * параллельный filletEdges (radii[k] — радиус ребра filletEdges[k]).
   * Требует filletEdges; fillet при этом может быть 0. OCCT-путь.
   */
  filletEdgeRadii?: number[];
}

/**
 * Контур выреза или отверстия со своей глубиной: 0 (или ≥ depth) — насквозь,
 * 0 < depth < bodyDepth — карман от верха тела вниз на depth мм.
 */
export interface CutSpec {
  loop: ProfileLoop;
  depth: number;
}

/** Параметры вращения профиля (революция). */
export interface RevolveOptions {
  /** Ось вращения в плоскости эскиза. Профиль должен лежать по одну сторону. */
  axis: "x" | "y";
  /** Угол поворота, градусы (0 < angleDeg ≤ 360). */
  angleDeg: number;
  /** Радиус скругления всех рёбер, мм (OCCT). 0/undefined — без скругления. */
  fillet?: number;
  /** Фаска всех рёбер, мм (OCCT). 0/undefined — без фаски; взаимоисключительно с fillet. */
  chamfer?: number;
  /**
   * Карманные вырезы/отверстия со своими глубинами (приоритет над общим
   * cutDepth). Глубина считается от плоскости эскиза в сторону материала:
   * ось x — в +z, ось y — в −z; 0 — сквозь. Требует OCCT.
   */
  cuts?: CutSpec[];
  /** Общая глубина кармана для всех cutLoops; 0/undefined — сквозь. */
  cutDepth?: number;
  /**
   * Индексы рёбер для скругления (порядок обхода TopExp_Explorer, см.
   * listBodyEdges для вращения). undefined/пусто — скругляются все рёбра.
   */
  filletEdges?: number[];
  /** Радиусы по выбранным рёбрам (параллелен filletEdges); fillet может быть 0. */
  filletEdgeRadii?: number[];
}

export interface ExportStepOptions extends ExtrudeOptions {
  /** Режим вращения: тело строится вращением профиля, а не призмой. */
  revolve?: { axis: "x" | "y"; angleDeg: number };
  /**
   * Режим лофта: экспортируется переход между двумя контурами (OCCT
   * BRepOffsetAPI_ThruSections, ruled). bottom/top — нижний и верхний
   * профили; baseLoops/cutLoops при этом игнорируются.
   */
  loft?: {
    bottom: ProfileLoop;
    top: ProfileLoop;
    /** Промежуточные сечения со своими z (0 < z < глубина). */
    sections?: Array<{ loop: ProfileLoop; z: number }>;
    /**
     * Направляющие кривые (только для пары нижнее+верхнее, без sections):
     * полилинии (u, z) в вертикальной плоскости; ведут вершины сечений,
     * у которых u при z=0 совпадает с началом направляющей (0.25 мм).
     */
    guides?: LoftGuide[];
  };
  /**
   * Вырезы/отверстия со своими глубинами (приоритет над cutLoops+cutDepth):
   * при экспорте каждый контур становится инструментом своей глубины.
   */
  cuts?: CutSpec[];
  /** STL: true — ASCII-текст (крупнее, читается редактором); false/undefined — бинарный. */
  stlAscii?: boolean;
}

export interface CadKernel {
  status(): KernelStatus;
  /**
   * Выдавливает профиль по оси Z: самая большая петля — внешний контур,
   * петли внутри него — отверстия. Петли вне контура игнорируются с предупреждением.
   */
  extrudeProfile(loops: ProfileLoop[], depth: number, options?: ExtrudeOptions): ExtrudeResult;
  /**
   * Лофт: линейный переход (решётка) между двумя замкнутыми контурами —
   * нижний на z=0, верхний на z=depth. Контуры ресемплируются по длине дуги
   * до общего числа точек; ориентация нормализуется (CCW). Отверстия в
   * профилях лофта не поддерживаются.
   */
  loftProfile(bottom: ProfileLoop, top: ProfileLoop, depth: number): ExtrudeResult;
  /**
   * Многосекционный лофт: решётка по N замкнутым контурам с явными
   * z-позициями (zs[0]=0, строго возрастают). Контур i расположен на zs[i];
   * все кольца ресемплируются до общего числа точек, крышки — на первом
   * и последнем сечении.
   */
  loftProfileSections(loops: ProfileLoop[], zs: number[], guides?: LoftGuide[]): ExtrudeResult;
  /**
   * Сквозной вырез (planar boolean): базовый профиль минус контуры выреза.
   * Каждый контур выреза вырезается насквозь (0..depth). Точная операция
   * для призматических тел (2.5D). Позже заменится B-rep-ядром (OCCT).
   */
  extrudeProfileWithCuts(
    base: ProfileLoop[],
    cuts: ProfileLoop[],
    depth: number,
    options?: ExtrudeOptions
  ): ExtrudeResult;
  /**
   * Выдавливание с вырезами и отверстиями разной глубины: каждый CutSpec
   * вырезается со своей глубиной (0 — сквозь). Сечение меняется слоями
   * по границам глубин; путь OCCT (fillet/chamfer) строит инструмент
   * на глубину своей группы.
   */
  extrudeProfileWithCutSpecs(
    base: ProfileLoop[],
    cuts: CutSpec[],
    depth: number,
    options?: ExtrudeOptions
  ): ExtrudeResult;
  /**
   * Вращение профиля вокруг оси X или Y плоскости эскиза: тело вращения.
   * Полное (360°) — замкнутое без крышек; частичное (angleDeg < 360) — с крышками.
   * Объём близок к формуле Паппуса (погрешность — хордовая ошибка сегментации).
   */
  revolveProfile(
    loops: ProfileLoop[],
    options: RevolveOptions,
    cutLoops?: ProfileLoop[]
  ): ExtrudeResult;
  measure(mesh: MeshData): MeshMeasure;
  /** Экспорт в ASCII STL. */
  exportSTL(mesh: MeshData, name?: string): string;
  /**
   * Экспорт тела (выдавливание + вырезы + скругление) в STEP (ISO-10303-21).
   * Требует загруженный OCCT. Вращение этим методом не покрывается.
   */
  exportStep(
    base: ProfileLoop[],
    cuts: ProfileLoop[],
    depth: number,
    options?: ExportStepOptions
  ): string;
  /** Текст IGES (S/G/D/P/T-секции) — те же тело/вырезы/скругление/фаска/вращение. */
  exportIges(
    base: ProfileLoop[],
    cuts: ProfileLoop[],
    depth: number,
    options?: ExportStepOptions
  ): string;
  /**
   * Рёбра тела (для пикинга скругления): полилинии по 24 точки на ребро в
   * порядке обхода TopExp_Explorer. Тело строится без скругления/фаски.
   */
  listBodyEdges(
    base: ProfileLoop[],
    cuts: ProfileLoop[],
    depth: number,
    options?: ExportStepOptions
  ): number[][][];
  /** Текст STEP/IGES → меш (терминальное тело импорта, OCCT). */
  importShapeText(text: string, format: "step" | "iges"): ExtrudeResult;
  /** Импортированное тело → текст STEP/IGES (roundtrip-экспорт). */
  exportImported(text: string, format: "step" | "iges", out: "step" | "iges"): string;
  /**
   * Бинарный STL (мм) из текущего тела: призма/вращение/лофт с теми же
   * опциями, что и STEP-экспорт (вырезы, скругления, фаски, направляющие).
   */
  exportStl(
    baseLoops: ProfileLoop[],
    cutLoops: ProfileLoop[],
    depth: number,
    options?: ExportStepOptions
  ): Uint8Array;
  /** Импортированное тело (STEP/IGES-текст) → бинарный STL. */
  exportImportedStl(text: string, format: "step" | "iges", ascii?: boolean): Uint8Array;
}

const CIRCLE_SEGMENTS = 64;

/** Инструменты выреза для OCCT: объединение контуров, каждый полигон — свой инструмент. */
function buildCutTools(cutLoops: ProfileLoop[]): Array<Array<Array<[number, number]>>> {
  let toolGeom: MultiPolygon = [];
  for (const cut of cutLoops) {
    const poly = loopToPolygon(cut);
    if (!poly) continue;
    toolGeom = toolGeom.length === 0 ? [poly] : union(toolGeom, [poly]);
  }
  return toolGeom.map(poly =>
    poly.map(ring => ring.map(p => [p[0], p[1]] as [number, number]))
  );
}

/** Нормальная глубина выреза: 0 — сквозь, иначе карман; невалидная → ошибка. */
function normalizeCutDepth(cd: number, depth: number): number {
  if (!Number.isFinite(cd) || cd < 0) {
    throw new Error("Глубина выреза/отверстия: неотрицательное число (0 — сквозь)");
  }
  return cd <= 0 || cd >= depth ? 0 : cd;
}

/**
 * Группировка контуров по нормальной глубине: инструменты OCCT (объединение
 * внутри группы) и параллельный массив глубин для cutDepths.
 */
function cutToolGroups(
  cuts: CutSpec[],
  depth: number
): { tools: Array<Array<Array<[number, number]>>>; depths: number[] } {
  const byDepth = new Map<number, ProfileLoop[]>();
  for (const c of cuts) {
    const cd = normalizeCutDepth(Number(c.depth), depth);
    const bucket = byDepth.get(cd);
    if (bucket) bucket.push(c.loop);
    else byDepth.set(cd, [c.loop]);
  }
  const tools: Array<Array<Array<[number, number]>>> = [];
  const depths: number[] = [];
  for (const [cd, loops] of byDepth) {
    for (const poly of buildCutTools(loops)) {
      tools.push(poly);
      depths.push(cd);
    }
  }
  return { tools, depths };
}

function signedArea(poly: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function ensureWinding(poly: Array<[number, number]>, ccw: boolean): Array<[number, number]> {
  const area = signedArea(poly);
  const isCcw = area > 0;
  return isCcw === ccw ? poly : [...poly].reverse();
}

function circleToPolygon(center: [number, number], r: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
    const a = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    pts.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)]);
  }
  return pts; // CCW
}

function pointInPolygon(p: [number, number], poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > p[1] !== yj > p[1] &&
      p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi + 1e-30) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

interface PreparedLoop {
  polygon: Array<[number, number]>;
  area: number;
  isHole: boolean;
}

function prepareLoops(loops: ProfileLoop[], warnings: string[]): PreparedLoop[] {
  const polys = loops
    .filter(loop => {
      if (loop.kind === "circle") return loop.r > 1e-9;
      return loop.points.length >= 3 && Math.abs(signedArea(loop.points)) > 1e-12;
    })
    .map(loop =>
      loop.kind === "circle"
        ? circleToPolygon(loop.center, loop.r)
        : loop.points.map(p => [...p] as [number, number])
    );

  if (polys.length === 0) return [];

  // Внешний контур — петля с максимальной площадью.
  let outlineIndex = 0;
  let maxArea = -Infinity;
  polys.forEach((poly, i) => {
    const a = Math.abs(signedArea(poly));
    if (a > maxArea) {
      maxArea = a;
      outlineIndex = i;
    }
  });

  const prepared: PreparedLoop[] = [];
  polys.forEach((poly, i) => {
    if (i === outlineIndex) {
      prepared.push({ polygon: ensureWinding(poly, true), area: Math.abs(signedArea(poly)), isHole: false });
      return;
    }
    const inside = pointInPolygon(poly[0], polys[outlineIndex]);
    if (inside) {
      prepared.push({ polygon: ensureWinding(poly, false), area: Math.abs(signedArea(poly)), isHole: true });
    } else {
      warnings.push("Внешний контур пропущен: обнаружена вторая непересекающаяся фигура");
    }
  });
  return prepared;
}

function assertDepth(depth: number): void {
  if (!Number.isFinite(depth) || depth <= 0) {
    throw new Error("Глубина выдавливания должна быть положительным числом");
  }
}

/** Регион (полигон с отверстиями) в канонических ветрах: exterior CCW, holes CW. */
interface Region {
  exterior: Array<[number, number]>;
  holes: Array<Array<[number, number]>>;
}

function preparedToRegion(prepared: PreparedLoop[]): Region {
  const outline = prepared.find(l => !l.isHole);
  if (!outline) throw new Error("Нет внешнего контура");
  return { exterior: outline.polygon, holes: prepared.filter(l => l.isHole).map(l => l.polygon) };
}

function preparedToPolygon(prepared: PreparedLoop[]): Polygon {
  const region = preparedToRegion(prepared);
  return [region.exterior, ...region.holes];
}

/** Контур выреза → полигон (CCW); вырожденные контуры отбрасываются. */
function loopToPolygon(loop: ProfileLoop): Polygon | null {
  let poly: Array<[number, number]>;
  if (loop.kind === "circle") {
    if (loop.r <= 1e-9) return null;
    poly = circleToPolygon(loop.center, loop.r);
  } else {
    if (loop.points.length < 3) return null;
    poly = loop.points.map(p => [...p] as [number, number]);
  }
  if (Math.abs(signedArea(poly)) <= 1e-12) return null;
  return [ensureWinding(poly, true)];
}

/** Результат boolean → регионы (Polygon и MultiPolygon на рантайме). */
function toRegions(geom: MultiPolygon, warnings: string[]): Region[] {
  const arr = geom as unknown as unknown[];
  const probe = (arr?.[0] as unknown as Array<unknown> | undefined)?.[0] as unknown;
  const polygons: Polygon[] =
    typeof probe === "number" ? [geom as unknown as Polygon] : (arr as Polygon[]);
  const regions: Region[] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || polygon.length === 0) continue;
    const exterior = ensureWinding(polygon[0], true);
    if (Math.abs(signedArea(exterior)) <= 1e-12) continue;
    const holes = polygon
      .slice(1)
      .map(h => ensureWinding(h, false))
      .filter(h => Math.abs(signedArea(h)) > 1e-12);
    regions.push({ exterior, holes });
  }
  if (regions.length === 0 && polygons.length > 0) {
    warnings.push("Вырез не оставил материала");
  }
  return regions;
}

/**
 * Общий построитель призмы из регионов: крышки (earcut по региону)
 * + боковые стенки. Для одного региона даёт байт-в-байт прежний результат.
 */
// --- Конусность (draft-угол): смещение контура внутрь на depth·tan(θ) ---

/** Центроид кольца (шуслейс; при вырожденной площади — среднее вершин). */
function polygonCentroid(ring: Array<[number, number]>): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  a *= 0.5;
  if (Math.abs(a) < 1e-12) {
    const n = ring.length || 1;
    return [
      ring.reduce((acc, q) => acc + q[0], 0) / n,
      ring.reduce((acc, q) => acc + q[1], 0) / n
    ];
  }
  return [cx / (6 * a), cy / (6 * a)];
}

/** Нормаль ребра, направленная к центроиду кольца (любая ориентация). */
function edgeInwardNormal(
  a: [number, number],
  b: [number, number],
  c: [number, number]
): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return [0, 0];
  let nx = -dy / len;
  let ny = dx / len;
  if ((c[0] - a[0]) * nx + (c[1] - a[1]) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  return [nx, ny];
}

/**
 * Минимальный «апофем»: наименьшее расстояние от центроида до линий рёбер
 * (положительно, если центроид внутри всех полуплоскостей — выпуклый случай).
 */
function ringMinApothem(ring: Array<[number, number]>, c: [number, number]): number {
  let m = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const [nx, ny] = edgeInwardNormal(a, b, c);
    m = Math.min(m, (c[0] - a[0]) * nx + (c[1] - a[1]) * ny);
  }
  return m;
}

/**
 * Смещает кольцо к его центроиду на delta (отрицательный — наружу, дырки
 * растут). Вершина i результата — пересечение смещённых рёбер (i-1, i),
 * порядок и число вершин сохраняются.
 */
/** Тело призмы с 45° фасками верхних и нижних наружных рёбер (локальное ядро). */
function buildChamferedPrism(
  regions: Region[],
  depth: number,
  warnings: string[],
  chamfer: number
): ExtrudeResult {
  if (regions.length === 0) {
    throw new Error("Нет замкнутого контура для выдавливания");
  }
  for (const region of regions) {
    const ap = ringMinApothem(region.exterior, polygonCentroid(region.exterior));
    if (ap > 0 && chamfer > ap * 0.98) {
      throw new Error(
        `Фаска ${chamfer} мм вырождает контур (апофема ${ap.toFixed(2)} мм) — уменьшите фаску`
      );
    }
  }

  // Вершины: нижняя/верхняя крышки — внешние кольца, смещённые внутрь на
  // фаску, плюс исходные отверстия (отверстия не фаскируются); полные
  // внешние кольца на z=chamfer и z=depth−chamfer; лофты между ними.
  const flat2d: number[] = [];
  const capIndices: number[] = [];
  let vertexBase = 0;
  for (const region of regions) {
    const extIn = offsetRingToward(region.exterior, chamfer);
    for (let i = 0; i < extIn.length; i++) {
      const j = (i + 1) % extIn.length;
      if (Math.hypot(extIn[j][0] - extIn[i][0], extIn[j][1] - extIn[i][1]) < 1e-6) {
        throw new Error("Фаска вырождает ребро контура — уменьшите фаску");
      }
    }
    const rings = [extIn, ...region.holes];
    const vertices: number[] = [];
    const holeStarts: number[] = [];
    let offset = 0;
    rings.forEach((ring, i) => {
      if (i > 0) holeStarts.push(offset);
      for (const [x, y] of ring) {
        vertices.push(x, y);
        flat2d.push(x, y);
      }
      offset += ring.length;
    });
    const local = earcut(vertices, holeStarts, 2);
    for (let t = 0; t + 2 < local.length; t += 3) {
      capIndices.push(vertexBase + local[t], vertexBase + local[t + 1], vertexBase + local[t + 2]);
    }
    vertexBase += vertices.length / 2;
  }
  if (capIndices.length === 0) {
    throw new Error("Контур не удалось триангулировать");
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // --- Крышки: vertexCount на z=0 и z=depth ---
  for (let i = 0; i < vertexBase; i++) {
    positions.push(flat2d[i * 2], flat2d[i * 2 + 1], 0);
    normals.push(0, 0, -1);
  }
  const topOffset = vertexBase;
  for (let i = 0; i < vertexBase; i++) {
    positions.push(flat2d[i * 2], flat2d[i * 2 + 1], depth);
    normals.push(0, 0, 1);
  }
  for (let t = 0; t + 2 < capIndices.length; t += 3) {
    const a = capIndices[t], b = capIndices[t + 1], cc = capIndices[t + 2];
    indices.push(a, cc, b);
    indices.push(topOffset + a, topOffset + b, topOffset + cc);
  }

  // --- Стенки: лофты фасок + вертикальный пояс + полные стенки отверстий ---
  const pushQuad = (
    quad: Array<[number, number, number]>,
    n: [number, number, number]
  ): void => {
    const base = positions.length / 3;
    for (const q of quad) {
      positions.push(q[0], q[1], q[2]);
      normals.push(n[0], n[1], n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const faceNormal = (
    e1: [number, number, number],
    e2: [number, number, number]
  ): [number, number, number] => {
    const cx = e1[1] * e2[2] - e1[2] * e2[1];
    const cy = e1[2] * e2[0] - e1[0] * e2[2];
    const cz = e1[0] * e2[1] - e1[1] * e2[0];
    const len = Math.hypot(cx, cy, cz);
    return len > 1e-12 ? [cx / len, cy / len, cz / len] : [0, 0, 1];
  };
  const zC = chamfer;
  const zT = depth - chamfer;
  for (const region of regions) {
    const extIn = offsetRingToward(region.exterior, chamfer);
    const full = region.exterior;
    const n = full.length;
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      // Нижний лофт: inset(z=0) → full(z=chamfer), нормаль наружу-вниз.
      const e1b: [number, number, number] = [
        full[i2][0] - extIn[i2][0], full[i2][1] - extIn[i2][1], zC
      ];
      const nb = faceNormal(
        [full[i2][0] - full[i][0], full[i2][1] - full[i][1], 0],
        e1b
      );
      pushQuad(
        [
          [extIn[i][0], extIn[i][1], 0],
          [extIn[i2][0], extIn[i2][1], 0],
          [full[i2][0], full[i2][1], zC],
          [full[i][0], full[i][1], zC]
        ],
        nb
      );
      // Вертикальный пояс: full(z=chamfer) → full(z=depth−chamfer).
      const dx = full[i2][0] - full[i][0];
      const dy = full[i2][1] - full[i][1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-12) {
        pushQuad(
          [
            [full[i][0], full[i][1], zC],
            [full[i2][0], full[i2][1], zC],
            [full[i2][0], full[i2][1], zT],
            [full[i][0], full[i][1], zT]
          ],
          [dy / len, -dx / len, 0]
        );
      }
      // Верхний лофт: full(z=depth−chamfer) → inset(z=depth), нормаль наружу-вверх.
      const nt = faceNormal(
        [full[i2][0] - full[i][0], full[i2][1] - full[i][1], 0],
        [extIn[i][0] - full[i][0], extIn[i][1] - full[i][1], chamfer]
      );
      pushQuad(
        [
          [full[i][0], full[i][1], zT],
          [full[i2][0], full[i2][1], zT],
          [extIn[i2][0], extIn[i2][1], depth],
          [extIn[i][0], extIn[i][1], depth]
        ],
        nt
      );
    }
    for (const h of region.holes) {
      for (let i = 0; i < h.length; i++) {
        const i2 = (i + 1) % h.length;
        const dx = h[i2][0] - h[i][0];
        const dy = h[i2][1] - h[i][1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-12) continue;
        pushQuad(
          [
            [h[i][0], h[i][1], 0],
            [h[i2][0], h[i2][1], 0],
            [h[i2][0], h[i2][1], depth],
            [h[i][0], h[i][1], depth]
          ],
          [dy / len, -dx / len, 0]
        );
      }
    }
  }

  return {
    mesh: {
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      indices: Uint32Array.from(indices)
    },
    outlineCount: regions.length,
    holeCount: regions.reduce((acc, r) => acc + r.holes.length, 0),
    warnings
  };
}

function offsetRingToward(
  ring: Array<[number, number]>,
  delta: number
): Array<[number, number]> {
  const c = polygonCentroid(ring);
  const n = ring.length;
  const lines: Array<{ px: number; py: number; dx: number; dy: number }> = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const [nx, ny] = edgeInwardNormal(a, b, c);
    lines.push({ px: a[0] + nx * delta, py: a[1] + ny * delta, dx: b[0] - a[0], dy: b[1] - a[1] });
  }
  const out: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) {
    const l1 = lines[(i - 1 + n) % n];
    const l2 = lines[i];
    const denom = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(denom) < 1e-12) {
      // параллельные смежные рёбра — вершина на смещённом ребре
      out.push([l2.px, l2.py]);
      continue;
    }
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / denom;
    out.push([l1.px + t * l1.dx, l1.py + t * l1.dy]);
  }
  return out;
}

/** Сдвиг меша по Z (для верхней половины карманного выреза). */
function shiftMeshZ(mesh: MeshData, dz: number): MeshData {
  if (dz === 0) return mesh;
  const positions = new Float32Array(mesh.positions);
  for (let i = 2; i < positions.length; i += 3) positions[i] += dz;
  return { positions, normals: mesh.normals, indices: mesh.indices };
}

/** Конкатенация двух замкнутых мешей (два яруса карманного выреза). */
function concatMeshes(a: MeshData, b: MeshData): MeshData {
  const base = a.positions.length / 3;
  const positions = new Float32Array(a.positions.length + b.positions.length);
  positions.set(a.positions);
  positions.set(b.positions, a.positions.length);
  const normals = new Float32Array(a.normals.length + b.normals.length);
  normals.set(a.normals);
  normals.set(b.normals, a.normals.length);
  const indices = new Uint32Array(a.indices.length + b.indices.length);
  indices.set(a.indices);
  for (let i = 0; i < b.indices.length; i++) {
    indices[a.indices.length + i] = b.indices[i] + base;
  }
  return { positions, normals, indices };
}

// --- Лофт: решётка между двумя контурами ---

/** Полигонизация контура для лофта: окружность → 64-угольник, полигон → как есть. */
function loopToRing(loop: ProfileLoop): Array<[number, number]> {
  return loop.kind === "circle" ? circleToPolygon(loop.center, loop.r) : loop.points;
}

/**
 * Колонны привязки направляющей лофта: u-координаты вершин сечения после
 * полигонизации loopToRing — ровно те значения, с которыми loftGuidesToSections
 * сверяет старт направляющей (допуск LOFT_GUIDE_TOL = 0.25 мм). Для окружности
 * это вершины 64-угольника: привязка работает у каждой из них.
 */
export function profileGuideColumns(
  loop: ProfileLoop,
  plane: "xz" | "yz"
): { us: number[]; umin: number; umax: number } {
  const seen = new Set<string>();
  let umin = Infinity;
  let umax = -Infinity;
  for (const [x, y] of loopToRing(loop)) {
    const u = plane === "xz" ? x : y;
    if (!Number.isFinite(u)) continue;
    seen.add(u.toFixed(6));
    if (u < umin) umin = u;
    if (u > umax) umax = u;
  }
  if (seen.size === 0) return { us: [], umin: 0, umax: 0 };
  return { us: Array.from(seen, Number).sort((a, b) => a - b), umin, umax };
}

/** Ресемпл замкнутого кольца до m точек с равным шагом по длине дуги. */
function resampleLoop(ring: Array<[number, number]>, m: number): Array<[number, number]> {
  const n = ring.length;
  // Тождество при m=n: равнодуговое перераспределение теряло углы контура,
  // не попавшие на сетку k·per/n (прямоугольник 20×10 превращался в ромб
  // площадью 150 вместо 200 — лофт/экспорт искажали тело на четверть объёма).
  if (m === n) return ring;
  const segLens: number[] = [];
  let per = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLens.push(len);
    per += len;
  }
  const out: Array<[number, number]> = [];
  for (let k = 0; k < m; k++) {
    const target = (k * per) / m;
    let acc = 0;
    let i = 0;
    while (i < n - 1 && acc + segLens[i] < target) {
      acc += segLens[i];
      i++;
    }
    const t = segLens[i] > 1e-12 ? (target - acc) / segLens[i] : 0;
    const a = ring[i];
    const b = ring[(i + 1) % n];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function buildPrism(
  regions: Region[],
  depth: number,
  warnings: string[],
  taperDeg = 0,
  chamfer = 0
): ExtrudeResult {
  if (regions.length === 0) {
    throw new Error("Нет замкнутого контура для выдавливания");
  }
  if (chamfer > 0) {
    if (taperDeg > 0) {
      throw new Error("Конусность несовместима со скруглением/фаской");
    }
    if (chamfer > depth / 3) {
      throw new Error(
        `Фаска ${chamfer} мм превышает треть глубины ${(depth / 3).toFixed(2)} мм`
      );
    }
    return buildChamferedPrism(regions, depth, warnings, chamfer);
  }

  // --- Конусность: смещение верхнего контура внутрь на depth·tan(θ) ---
  const taperDelta = taperDeg > 0 ? depth * Math.tan((taperDeg * Math.PI) / 180) : 0;
  let topFlat2d: number[] | null = null;
  if (taperDelta > 0) {
    topFlat2d = [];
    for (const region of regions) {
      const c = polygonCentroid(region.exterior);
      const apothem = ringMinApothem(region.exterior, c);
      if (apothem > 0 && taperDelta > apothem * 0.98) {
        throw new Error(
          `Конусность ${taperDeg}° на глубине ${depth} мм вырождает контур (апофема ${apothem.toFixed(2)} мм)`
        );
      }
      for (const h of region.holes) {
        const hc = polygonCentroid(h);
        const hap = ringMinApothem(h, hc);
        if (hap > 0 && taperDelta > hap * 0.98) {
          throw new Error(
            `Конусность ${taperDeg}° на глубине ${depth} мм вырождает отверстие (апофема ${hap.toFixed(2)} мм)`
          );
        }
      }
      const ext = offsetRingToward(region.exterior, taperDelta);
      for (const [x, y] of ext) topFlat2d.push(x, y);
      for (const h of region.holes) {
        const grown = offsetRingToward(h, -taperDelta);
        for (const [x, y] of grown) topFlat2d.push(x, y);
      }
    }
  }

  // --- Крышки: по региону свой earcut, глобальные индексы ---
  const flat2d: number[] = [];
  const capIndices: number[] = [];
  let vertexBase = 0;
  for (const region of regions) {
    const rings = [region.exterior, ...region.holes];
    const vertices: number[] = [];
    const holeStarts: number[] = [];
    let offset = 0;
    rings.forEach((ring, i) => {
      if (i > 0) holeStarts.push(offset);
      for (const [x, y] of ring) {
        vertices.push(x, y);
        flat2d.push(x, y);
      }
      offset += ring.length;
    });
    const local = earcut(vertices, holeStarts, 2);
    // Сверка: площадь триангуляции должна совпасть с геометрической площадью
    // региона (шоулейс внешнего минус дырки). Расхождение — признак
    // самопересекающегося контура (earcut не гарантирует покрытие), объём
    // такого тела недостоверен — предупреждаем, тело всё равно строим.
    const triArea = (() => {
      let s = 0;
      for (let t = 0; t + 2 < local.length; t += 3) {
        const ax = vertices[local[t] * 2], ay = vertices[local[t] * 2 + 1];
        const bx = vertices[local[t + 1] * 2], by = vertices[local[t + 1] * 2 + 1];
        const cx = vertices[local[t + 2] * 2], cy = vertices[local[t + 2] * 2 + 1];
        s += Math.abs(0.5 * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)));
      }
      return s;
    })();
    const geomArea =
      Math.abs(signedArea(region.exterior)) -
      region.holes.reduce((acc, h) => acc + Math.abs(signedArea(h)), 0);
    if (geomArea > 1e-9 && Math.abs(triArea - geomArea) > geomArea * 0.002) {
      const pct = (Math.abs(triArea - geomArea) / geomArea * 100).toFixed(1);
      warnings.push(
        `Контур триангулирован с расхождением ${pct}% — вероятно, он самопересекается; объём недостоверен`
      );
    }
    // Нормализуем ориентацию: верхняя крышка — CCW (нормаль +Z).
    let ccw = true;
    for (let t = 0; t + 2 < local.length; t += 3) {
      const ax = vertices[local[t] * 2], ay = vertices[local[t] * 2 + 1];
      const bx = vertices[local[t + 1] * 2], by = vertices[local[t + 1] * 2 + 1];
      const cx = vertices[local[t + 2] * 2], cy = vertices[local[t + 2] * 2 + 1];
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(cross) > 1e-14) {
        ccw = cross > 0;
        break;
      }
    }
    for (let t = 0; t + 2 < local.length; t += 3) {
      const a = local[t], b = local[t + 1], c = local[t + 2];
      if (ccw) capIndices.push(vertexBase + a, vertexBase + b, vertexBase + c);
      else capIndices.push(vertexBase + a, vertexBase + c, vertexBase + b);
    }
    vertexBase += vertices.length / 2;
  }
  const vertexCount = vertexBase;
  if (capIndices.length === 0) {
    throw new Error("Контур не удалось триангулировать");
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // --- Крышки: vertexCount вершин на z=0, vertexCount на z=depth ---
  for (let i = 0; i < vertexCount; i++) {
    positions.push(flat2d[i * 2], flat2d[i * 2 + 1], 0);
    normals.push(0, 0, -1);
  }
  const topOffset = vertexCount;
  const capTop = topFlat2d ?? flat2d;
  for (let i = 0; i < vertexCount; i++) {
    positions.push(capTop[i * 2], capTop[i * 2 + 1], depth);
    normals.push(0, 0, 1);
  }
  // нижняя крышка — CW сверху (нормаль -Z), верхняя — CCW
  for (let t = 0; t + 2 < capIndices.length; t += 3) {
    const a = capIndices[t], b = capIndices[t + 1], c = capIndices[t + 2];
    indices.push(a, c, b);
    indices.push(topOffset + a, topOffset + b, topOffset + c);
  }

  // --- Боковые стенки: плоские грани, 4 уникальные вершины на ребро ---
  let holeCount = 0;
  let topRingBase = 0;
  for (const region of regions) {
    holeCount += region.holes.length;
    for (const poly of [region.exterior, ...region.holes]) {
      for (let i = 0; i < poly.length; i++) {
        const i2 = (i + 1) % poly.length;
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[i2];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 1e-12) continue;
        let nx = dy / len;
        let ny = -dx / len;
        let nz = 0;
        let tx1 = x1, ty1 = y1, tx2 = x2, ty2 = y2;
        if (topFlat2d) {
          tx1 = topFlat2d[(topRingBase + i) * 2];
          ty1 = topFlat2d[(topRingBase + i) * 2 + 1];
          tx2 = topFlat2d[(topRingBase + i2) * 2];
          ty2 = topFlat2d[(topRingBase + i2) * 2 + 1];
          // нормаль скошенной грани: cross(нижнее ребро, боковое ребро)
          const e1x = dx, e1y = dy, e1z = 0;
          const e2x = tx1 - x1, e2y = ty1 - y1, e2z = depth;
          const cx2 = e1y * e2z - e1z * e2y;
          const cy2 = e1z * e2x - e1x * e2z;
          const cz2 = e1x * e2y - e1y * e2x;
          const nlen = Math.hypot(cx2, cy2, cz2);
          if (nlen > 1e-12) {
            nx = cx2 / nlen;
            ny = cy2 / nlen;
            nz = cz2 / nlen;
          }
        }
        const base = positions.length / 3;
        positions.push(x1, y1, 0, x2, y2, 0, tx2, ty2, depth, tx1, ty1, depth);
        for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      topRingBase += poly.length;
    }
  }

  return {
    mesh: {
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      indices: Uint32Array.from(indices)
    },
    outlineCount: regions.length,
    holeCount,
    warnings
  };
}

/** Общий конвейер экспорта (STEP или IGES): валидация + тело → текст. */
function runExport(
  baseLoops: ProfileLoop[],
  cutLoops: ProfileLoop[],
  depth: number,
  options: ExportStepOptions | undefined,
  kind: "step" | "iges" | "edges" | "stl"
): string | number[][][] | Uint8Array {
      if (Number(options?.taperDeg ?? 0) > 0) {
        throw new Error(
          `${kind.toUpperCase()}-экспорт при конусности не поддерживается — экспортируйте без сужения`
        );
      }
      if (!occtReady()) {
        throw new Error(
          kind === "iges"
            ? "IGES-экспорт требует OCCT-движок — OCCT не загружен"
            : kind === "stl"
              ? "STL-экспорт требует OCCT-движок — OCCT не загружен"
              : "STEP-экспорт требует OCCT-движок — OCCT не загружен"
        );
      }
      const loftSpec = options?.loft;
      if (loftSpec) {
        if (cutLoops.length > 0) {
          throw new Error(`${kind.toUpperCase()}-экспорт лофта с вырезами не поддерживается`);
        }
        if (Array.isArray(options?.filletEdges) && options.filletEdges.length > 0) {
          throw new Error("Выбор рёбер для лофта не поддерживается — скругляется всё тело или без скругления");
        }
        if (Array.isArray(options?.filletEdgeRadii) && options.filletEdgeRadii.length > 0) {
          throw new Error("Радиусы по рёбрам для лофта не поддерживаются — скругляется всё тело или без скругления");
        }
        if (Array.isArray(loftSpec.guides) && loftSpec.guides.length > 0) {
          if ((loftSpec.sections ?? []).length > 0) {
            throw new Error("Направляющие с промежуточными сечениями не поддерживаются — только нижнее и верхнее");
          }
        }
        // Те же преобразования, что в loftProfile: CCW + ресемпл до общего M
        const toCcw = (ring: Array<[number, number]>): Array<[number, number]> =>
          signedArea(ring) < 0 ? ring.slice().reverse() : ring;
        const rawA = toCcw(loopToRing(loftSpec.bottom));
        const rawB = toCcw(loopToRing(loftSpec.top));
        if (Math.abs(signedArea(rawA)) < 1e-9 || Math.abs(signedArea(rawB)) < 1e-9) {
          throw new Error("Лофт: оба профиля должны быть замкнутыми ненулевыми контурами");
        }
        // Все секции — до общего числа точек (соответствие вершин по длине дуги)
        const midRaw = (loftSpec.sections ?? []).map(sec => ({
          raw: toCcw(loopToRing(sec.loop)),
          z: Number(sec.z)
        }));
        const allRaw = [rawA, ...midRaw.map(x => x.raw), rawB];
        for (let i = 0; i < midRaw.length; i++) {
          const z = midRaw[i].z;
          if (!Number.isFinite(z) || z <= 0 || z >= depth) {
            throw new Error("Лофт: z промежуточных сечений должен быть между 0 и глубиной");
          }
        }
        let m = 0;
        for (const r of allRaw) m = Math.max(m, r.length);
        const rings = allRaw.map(r => resampleLoop(r, m));
        const zs = [0, ...midRaw.map(x => x.z), depth];
        const sections = rings.map((ring, i) => ({ ring: ring as Array<[number, number]>, z: zs[i] }));
        if (Array.isArray(loftSpec.guides) && loftSpec.guides.length > 0) {
          const gen = loftGuidesToSections(loftSpec.bottom, loftSpec.top, depth, loftSpec.guides);
          sections.splice(
            1,
            0,
            ...gen.map(g => ({ ring: g.ring as Array<[number, number]>, z: g.z }))
          );
        }
        if (kind === "edges") {
          return occtListEdgePolylines({ kind: "loft", sections }, null);
        }
        if (kind === "stl") return occtBuildLoftStl(sections, options?.stlAscii === true);
        return kind === "step"
          ? occtBuildLoftStep(sections)
          : occtBuildLoftIges(sections);
      }
      const warnings: string[] = [];
      const prepared = prepareLoops(baseLoops, warnings);
      if (warnings.some(w => w.includes("Внешний контур пропущен"))) {
        throw new Error("Экспорт невозможен: несколько отдельных контуров; разделите детали на проекты");
      }
      if (prepared.length === 0) {
        throw new Error("Нет замкнутого контура для экспорта");
      }
      const fillet = Number(options?.fillet ?? 0);
      if (fillet !== 0 && (!Number.isFinite(fillet) || fillet <= 0 || fillet > 1e4)) {
        throw new Error("Радиус скругления: от 0.1 до 10000 мм");
      }
      const chamfer = Number(options?.chamfer ?? 0);
      if (chamfer !== 0 && (!Number.isFinite(chamfer) || chamfer <= 0 || chamfer > 1e4)) {
        throw new Error("Фаска: от 0.1 до 10000 мм");
      }
      if (fillet !== 0 && chamfer !== 0) {
        throw new Error("Скругление и фаска одновременно не поддерживаются — оставьте одно значение");
      }
      const selExp = filletSelection(fillet, options?.filletEdges, options?.filletEdgeRadii);
      const filletEdges = selExp?.edges ?? null;
      const filletEdgeRadii = selExp?.radii ?? null;
      const cutDepth = Number(options?.cutDepth ?? 0);
      if (!Number.isFinite(cutDepth) || cutDepth < 0) {
        throw new Error("Глубина выреза: неотрицательное число (0 — сквозь)");
      }
      const region = preparedToRegion(prepared);
      const rawRings = [region.exterior, ...region.holes];
      const tools = buildCutTools(cutLoops);
      const rv = options?.revolve;
      // Карманы вращения: сквозные инструменты из cutLoops (глубина 0) +
      // карманные из options.cuts со своими глубинами. Без cuts единая
      // legacy-глубина cutDepth для всех cutLoops.
      let revDepths: number[] | undefined;
      if (rv && options?.cuts && options.cuts.length > 0) {
        const grouped = cutToolGroups(options.cuts, Number.POSITIVE_INFINITY);
        revDepths = tools.map(() => 0).concat(grouped.depths);
        tools.push(...grouped.tools);
      } else if (rv && cutDepth > 0 && tools.length > 0) {
        revDepths = tools.map(() => cutDepth);
      }
      if (rv) {
        if (!Number.isFinite(rv.angleDeg) || rv.angleDeg <= 0 || rv.angleDeg > 360) {
          throw new Error("Угол вращения: от 0.1° до 360°");
        }
        let maxR = 0;
        for (const ring of rawRings) {
          for (const [x, y] of ring) {
            const r = rv.axis === "y" ? x : y;
            if (r < -1e-9) {
              throw new Error(
                rv.axis === "y"
                  ? "Профиль пересекает ось вращения Y (x < 0) — разместите контур по одну сторону от оси"
                  : "Профиль пересекает ось вращения X (y < 0) — разместите контур по одну сторону от оси"
              );
            }
            if (r > maxR) maxR = r;
          }
        }
        if (maxR < 1e-9) throw new Error("Профиль вырожден: нулевой радиус вращения");
        if (kind === "edges") {
          return occtListEdgePolylines(
            { kind: "revolve", rings: rawRings, axis: rv.axis, angleDeg: rv.angleDeg, cutDepths: revDepths },
            tools.length > 0 ? tools : null
          );
        }
        if (kind === "stl") {
          return occtBuildRevolveStl(
            rawRings,
            rv.axis,
            rv.angleDeg,
            tools.length > 0 ? tools : null,
            fillet,
            chamfer,
            filletEdges,
            revDepths,
            options?.stlAscii === true,
            filletEdgeRadii
          );
        }
        return kind === "step"
          ? occtBuildRevolveStep(
              rawRings,
              rv.axis,
              rv.angleDeg,
              tools.length > 0 ? tools : null,
              fillet,
              chamfer,
              filletEdges,
              revDepths,
              filletEdgeRadii
            )
          : occtBuildRevolveIges(
              rawRings,
              rv.axis,
              rv.angleDeg,
              tools.length > 0 ? tools : null,
              fillet,
              chamfer,
              filletEdges,
              revDepths,
              filletEdgeRadii
            );
      }
      assertDepth(depth);
      let expTools = tools;
      let expDepths: number[] | undefined;
      if (options?.cuts && options.cuts.length > 0) {
        const grouped = cutToolGroups(options.cuts, depth);
        expTools = grouped.tools;
        expDepths = grouped.depths;
      }
      if (kind === "edges") {
        return occtListEdgePolylines(
          { kind: "prism", rings: rawRings, depth },
          expTools.length > 0 ? expTools : null
        );
      }
      if (kind === "stl") {
        return occtBuildStl(
          rawRings,
          depth,
          expTools.length > 0 ? expTools : null,
          fillet,
          cutDepth,
          chamfer,
          expDepths,
          filletEdges,
          options?.stlAscii === true,
          filletEdgeRadii
        );
      }
      return kind === "step"
        ? occtBuildStep(
            rawRings,
            depth,
            expTools.length > 0 ? expTools : null,
            fillet,
            cutDepth,
            chamfer,
            expDepths,
            filletEdges,
            filletEdgeRadii
          )
        : occtBuildIges(
            rawRings,
            depth,
            expTools.length > 0 ? expTools : null,
            fillet,
            cutDepth,
            chamfer,
            expDepths,
            filletEdges,
            filletEdgeRadii
          );
}

/**
 * Валидация переменного радиуса скругления (по рёбрам): radii — массив,
 * параллельный edges; fillet при этом может быть 0. Возвращает нормализованную
 * пару { edges, radii } или null, если рёбра не выбраны (радиусы без выбора —
 * ошибка). Global fillet при наличии радиусов игнорируется (радиусы рёбер —
 * приоритет; поле UI служит радиусом следующего клика).
 */
function filletSelection(
  fillet: number,
  edges: number[] | undefined,
  radii: number[] | undefined
): { edges: number[]; radii: number[] | null } | null {
  const hasEdges = Array.isArray(edges) && edges.length > 0;
  const hasRadii = Array.isArray(radii) && radii.length > 0;
  if (hasRadii && !hasEdges) {
    throw new Error("Радиусы по рёбрам заданы без выбора рёбер — сначала выберите рёбра");
  }
  if (!hasEdges) return null;
  for (const idx of edges as number[]) {
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error("Индексы рёбер: целые неотрицательные числа");
    }
  }
  if (fillet === 0 && !hasRadii) {
    throw new Error("Выбор рёбер работает только со скруглением — задайте радиус скругления");
  }
  if (hasRadii) {
    const rs = radii as number[];
    if (rs.length !== (edges as number[]).length) {
      throw new Error(
        `Число радиусов (${rs.length}) должно совпадать с числом выбранных рёбер (${(edges as number[]).length})`
      );
    }
    for (let k = 0; k < rs.length; k++) {
      const r = rs[k];
      if (!Number.isFinite(r) || r <= 0 || r > 1e4) {
        throw new Error(`Радиус ребра ${(edges as number[])[k]}: от 0.1 до 10000 мм`);
      }
    }
    return { edges: edges as number[], radii: rs };
  }
  return { edges: edges as number[], radii: null };
}

/**
 * Общая реализация выдавливания с вырезами/отверстиями произвольных глубин.
 * Planar: сечение меняется слоями по границам глубин (нижние слои — полное
 * сечение, верхние — с вырезами своих глубин); OCCT (fillet/chamfer):
 * инструмент на глубину своей группы через cutDepths.
 */
function buildWithCutSpecs(
  baseLoops: ProfileLoop[],
  cuts: CutSpec[],
  depth: number,
  options?: ExtrudeOptions
): ExtrudeResult {
  const warnings: string[] = [];
  if (Number(options?.taperDeg ?? 0) > 0) {
    throw new Error("Конусность не поддерживается вместе с вырезами/отверстиями — снимите одно из двух");
  }
  assertDepth(depth);
  const prepared = prepareLoops(baseLoops, warnings);
  if (prepared.length === 0) {
    throw new Error("Нет замкнутого контура для выдавливания");
  }
  // Валидация глубин всех контуров — до прочих проверок (сообщение как у cutDepth).
  const eff = cuts.map(c => normalizeCutDepth(Number(c.depth), depth));
  const fillet = Number(options?.fillet ?? 0);
  const chamfer = Number(options?.chamfer ?? 0);
  if (chamfer !== 0 && (!Number.isFinite(chamfer) || chamfer <= 0 || chamfer > 1e4)) {
    throw new Error("Фаска: от 0.1 до 10000 мм");
  }
  if (fillet !== 0 && chamfer !== 0) {
    throw new Error("Скругление и фаска одновременно не поддерживаются — оставьте одно значение");
  }
  const sel = filletSelection(
    fillet,
    options?.filletEdges,
    options?.filletEdgeRadii
  );
  if (fillet !== 0 || chamfer !== 0 || sel !== null) {
    if (fillet !== 0 && (!Number.isFinite(fillet) || fillet <= 0 || fillet > 1e4)) {
      throw new Error("Радиус скругления: от 0.1 до 10000 мм");
    }
    if (!occtReady()) {
      throw new Error("Скругление/фаска требуют OCCT-движок — OCCT не загружен");
    }
    const region = preparedToRegion(prepared);
    const { tools, depths } = cutToolGroups(cuts, depth);
    const mesh = occtBuildSolid(
      [region.exterior, ...region.holes],
      depth,
      tools.length > 0 ? tools : null,
      sel?.radii ? 0 : fillet,
      0,
      chamfer,
      depths.length > 0 ? depths : undefined,
      sel?.edges ?? null,
      sel?.radii ?? null
    );
    return { mesh, outlineCount: 1, holeCount: region.holes.length, warnings };
  }

  const cutPolys = cuts.map(c => loopToPolygon(c.loop));
  const bounds = new Set<number>([0, depth]);
  for (const cd of eff) {
    if (cd > 0) bounds.add(depth - cd);
  }
  const zs = Array.from(bounds).sort((a, b) => a - b);
  let mesh: MeshData | null = null;
  let outlineCount = 0;
  let holeCount = 0;
  for (let li = 0; li + 1 < zs.length; li++) {
    const z0 = zs[li];
    const h = zs[li + 1] - z0;
    if (h <= 1e-9) continue;
    let geom: MultiPolygon = [preparedToPolygon(prepared)];
    let active = 0;
    for (let ci = 0; ci < cuts.length; ci++) {
      const poly = cutPolys[ci];
      if (!poly) continue;
      const cutBottom = eff[ci] === 0 ? 0 : depth - eff[ci];
      if (cutBottom <= z0 + 1e-9) {
        geom = difference(geom, poly);
        active++;
      }
    }
    const regions = active === 0 ? [preparedToRegion(prepared)] : toRegions(geom, warnings);
    if (regions.length === 0) {
      throw new Error("Вырез полностью удалил тело — измените контур выреза");
    }
    const layer = buildPrism(regions, h, warnings);
    const shifted = z0 > 0 ? shiftMeshZ(layer.mesh, z0) : layer.mesh;
    mesh = mesh ? concatMeshes(mesh, shifted) : shifted;
    outlineCount += layer.outlineCount;
    holeCount += layer.holeCount;
  }
  if (!mesh) {
    throw new Error("Нет замкнутого контура для выдавливания");
  }
  return { mesh, outlineCount, holeCount, warnings };
}

/**
 * Направляющая кривая лофта: полилиния (u, z) в вертикальной плоскости.
 * plane "xz" — u ведёт мировую координату x; "yz" — координату y.
 * Направляющая ведёт вершины сечений, у которых u при z=0 совпадает
 * с u первой точки направляющей (предел 0.25 мм).
 */
export interface LoftGuide {
  plane: "xz" | "yz";
  points: Array<[number, number]>;
}

/** Число промежуточных уровней, генерируемых направляющими. */
const LOFT_GUIDE_LEVELS = 10;
/** Допуск привязки направляющей к вершинам сечения, мм. */
const LOFT_GUIDE_TOL = 0.25;

/** u направляющей на высоте z (кусочно-линейная, с зажимом на концах). */
function guideUAt(points: Array<[number, number]>, z: number): number {
  const srt = [...points].sort((a, b) => a[1] - b[1]);
  if (z <= srt[0][1]) return srt[0][0];
  if (z >= srt[srt.length - 1][1]) return srt[srt.length - 1][0];
  for (let i = 0; i < srt.length - 1; i++) {
    const [u1, z1] = srt[i];
    const [u2, z2] = srt[i + 1];
    if (z >= z1 && z <= z2) return u1 + ((u2 - u1) * (z - z1)) / (z2 - z1 || 1e-9);
  }
  return srt[srt.length - 1][0];
}

/**
 * Сечения лофта с направляющими: только нижнее (z=0) и верхнее (z=depth);
 * промежуточные уровни генерируются линейной интерполяцией сечений, у
 * привязанных вершин координата u заменяется на u направляющей. Порядок
 * вершин — соответствие по длине дуги (тот же resampleLoop, что в лофте).
 */
function loftGuidesToSections(
  bottomLoop: ProfileLoop,
  topLoop: ProfileLoop,
  depth: number,
  guides: LoftGuide[]
): Array<{ ring: Array<[number, number]>; z: number }> {
  if (!(Number.isFinite(depth) && depth > 0)) {
    throw new Error("Направляющие: глубина лофта должна быть больше нуля");
  }
  if (guides.length === 0) return [];
  const toCcw = (ring: Array<[number, number]>): Array<[number, number]> =>
    signedArea(ring) < 0 ? ring.slice().reverse() : ring;
  const rawA = toCcw(loopToRing(bottomLoop));
  const rawB = toCcw(loopToRing(topLoop));
  let m = Math.max(rawA.length, rawB.length);
  for (const g of guides) m = Math.max(m, g.points.length);
  const a = resampleLoop(rawA, m);
  const b = resampleLoop(rawB, m);
  const binds: Array<{ plane: "xz" | "yz"; idx: number[] }> = [];
  for (const g of guides) {
    const pts = g.points;
    if (!Array.isArray(pts) || pts.length < 2) {
      throw new Error("Направляющая: минимум две точки");
    }
    if (g.plane !== "xz" && g.plane !== "yz") {
      throw new Error("Направляющая: плоскость — «xz» или «yz»");
    }
    for (const [u, z] of pts) {
      if (!Number.isFinite(u) || !Number.isFinite(z)) {
        throw new Error("Направляющая: координаты точек должны быть числами");
      }
    }
    const srt = [...pts].sort((p, q) => p[1] - q[1]);
    if (Math.abs(srt[0][1]) > LOFT_GUIDE_TOL || Math.abs(srt[srt.length - 1][1] - depth) > LOFT_GUIDE_TOL) {
      throw new Error(
        `Направляющая (${g.plane.toUpperCase()}): должна покрывать высоту от 0 до глубины (${depth} мм) — проведите от z=0 до z=depth`
      );
    }
    const u0 = srt[0][0];
    const idx: number[] = [];
    a.forEach(([x, y], i) => {
      const u = g.plane === "xz" ? x : y;
      if (Math.abs(u - u0) <= LOFT_GUIDE_TOL) idx.push(i);
    });
    if (idx.length === 0) {
      throw new Error(
        `Направляющая (${g.plane.toUpperCase()}): начало u=${u0} не совпадает ни с одной вершиной нижнего сечения (предел ${LOFT_GUIDE_TOL} мм) — начните направляющую на контуре сечения`
      );
    }
    binds.push({ plane: g.plane, idx });
  }
  const out: Array<{ ring: Array<[number, number]>; z: number }> = [];
  for (let k = 1; k <= LOFT_GUIDE_LEVELS; k++) {
    const z = (depth * k) / (LOFT_GUIDE_LEVELS + 1);
    const t = z / depth;
    const ring = a.map(([x1, y1], i) => {
      const [x2, y2] = b[i];
      let x = x1 + (x2 - x1) * t;
      let y = y1 + (y2 - y1) * t;
      for (const { plane, idx } of binds) {
        if (idx.includes(i)) {
          const g = guides.find(gg => gg.plane === plane)!;
          if (plane === "xz") x = guideUAt(g.points, z);
          else y = guideUAt(g.points, z);
        }
      }
      return [x, y] as [number, number];
    });
    out.push({ ring, z });
  }
  return out;
}

/**
 * Общий путь лофта: N секций с z-позициями. Все контуры полигонизуются
 * (окружность → 64-угольник), нормализуются в CCW и ресемплируются до
 * общего числа точек по длине дуги; крышки на первом/последнем сечении,
 * боковая решётка — квады между соседними кольцами (нормали из cross).
 * С направляющими: пара нижнее+верхнее + сгенерированные уровни.
 */
export function loftSections(loops: ProfileLoop[], zs: number[], guides?: LoftGuide[]): ExtrudeResult {
  const warnings: string[] = [];
  if (loops.length !== zs.length || loops.length < 2) {
    throw new Error("Лофт: нужно минимум два сечения с z-позициями для каждого");
  }
  if (!(Number.isFinite(zs[0]) && Math.abs(zs[0]) < 1e-9)) {
    throw new Error("Лофт: первое сечение должно стоять на z=0");
  }
  for (let i = 1; i < zs.length; i++) {
    if (!Number.isFinite(zs[i]) || zs[i] <= zs[i - 1] + 1e-9) {
      throw new Error("Лофт: z-позиции сечений должны строго возрастать");
    }
  }
  const toCcw = (ring: Array<[number, number]>): Array<[number, number]> =>
    signedArea(ring) < 0 ? ring.slice().reverse() : ring;
  const raw = loops.map(l => toCcw(loopToRing(l)));
  for (let i = 0; i < raw.length; i++) {
    if (Math.abs(signedArea(raw[i])) < 1e-9) {
      throw new Error(`Лофт: сечение ${i + 1} — не замкнутый ненулевой контур`);
    }
  }
  // Направляющие: только пара нижнее+верхнее (z=0..depth), промежуточные
  // уровни генерируются из направляющих и встраиваются в общий список.
  let effLoops = loops;
  let effZs = zs;
  if (guides && guides.length > 0) {
    if (loops.length !== 2) {
      throw new Error("Направляющие поддерживаются только для пары сечений (нижнее z=0, верхнее z=глубина)");
    }
    const depth = zs[zs.length - 1];
    const gen = loftGuidesToSections(loops[0], loops[1], depth, guides);
    effLoops = [loops[0], ...gen.map(g => ({ kind: "polygon" as const, points: g.ring })), loops[1]];
    effZs = [zs[0], ...gen.map(g => g.z), zs[zs.length - 1]];
  }
  zs = effZs;
  loops = effLoops;
  // Ресемпл всех колец до общего числа точек — соответствие по длине дуги
  const rawEff = effLoops.map(l => toCcw(loopToRing(l)));
  let m = 0;
  for (const r of rawEff) m = Math.max(m, r.length);
  const rings = rawEff.map(r => resampleLoop(r, m));

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // --- Крышки: earcut по первому (−Z) и последнему (+Z) кольцам ---
  const capOf = (ring: Array<[number, number]>, z: number, dir: 1 | -1): void => {
    const flat: number[] = [];
    for (const [x, y] of ring) flat.push(x, y);
    const local = earcut(flat, [], 2);
    let triArea = 0;
    for (let t = 0; t + 2 < local.length; t += 3) {
      const ax = flat[local[t] * 2], ay = flat[local[t] * 2 + 1];
      const bx = flat[local[t + 1] * 2], by = flat[local[t + 1] * 2 + 1];
      const cx = flat[local[t + 2] * 2], cy = flat[local[t + 2] * 2 + 1];
      triArea += Math.abs(0.5 * ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)));
    }
    const geomArea = Math.abs(signedArea(ring));
    if (geomArea > 1e-9 && Math.abs(triArea - geomArea) > geomArea * 0.002) {
      warnings.push(
        "Контур лофта триангулирован с расхождением — вероятно, самопересекается; объём недостоверен"
      );
    }
    const base = positions.length / 3;
    for (const [x, y] of ring) {
      positions.push(x, y, z);
      normals.push(0, 0, dir);
    }
    for (let t = 0; t + 2 < local.length; t += 3) {
      const a = base + local[t];
      const b = base + local[t + 1];
      const c = base + local[t + 2];
      if (dir === 1) indices.push(a, b, c);
      else indices.push(a, c, b);
    }
  };
  capOf(rings[0], zs[0], -1);
  capOf(rings[rings.length - 1], zs[zs.length - 1], 1);

  // --- Боковая решётка: квады между соседними кольцами ---
  for (let sec = 0; sec + 1 < rings.length; sec++) {
    const lo = rings[sec];
    const hi = rings[sec + 1];
    const zLo = zs[sec];
    const dz = zs[sec + 1] - zs[sec];
    for (let i = 0; i < m; i++) {
      const i2 = (i + 1) % m;
      const [ax1, ay1] = lo[i];
      const [ax2, ay2] = lo[i2];
      const [bx1, by1] = hi[i];
      const [bx2, by2] = hi[i2];
      const e1x = ax2 - ax1, e1y = ay2 - ay1, e1z = 0;
      const e2x = bx1 - ax1, e2y = by1 - ay1, e2z = dz;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nlen = Math.hypot(nx, ny, nz);
      if (nlen > 1e-12) {
        nx /= nlen;
        ny /= nlen;
        nz /= nlen;
      } else {
        nx = 1;
        ny = 0;
        nz = 0;
      }
      const base = positions.length / 3;
      positions.push(ax1, ay1, zLo, ax2, ay2, zLo, bx2, by2, zLo + dz, bx1, by1, zLo + dz);
      for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  return {
    mesh: {
      positions: Float32Array.from(positions),
      normals: Float32Array.from(normals),
      indices: Uint32Array.from(indices)
    },
    outlineCount: 1,
    holeCount: 0,
    warnings
  };
}

export function createLocalKernel(): CadKernel {
  return {
    status(): KernelStatus {
      return {
        available: true,
        engine: occtReady() ? "occt-wasm-v1 + local-js-prism-v1" : "local-js-prism-v1",
        message: occtReady()
          ? "Локальное ядро активно: OCCT подключён (скругления,3D-операции)"
          : "Локальное ядро активно: профиль → призма (OCCT не подключён)"
      };
    },

    extrudeProfile(loops: ProfileLoop[], depth: number, options?: ExtrudeOptions): ExtrudeResult {
      const warnings: string[] = [];
      assertDepth(depth);
      const prepared = prepareLoops(loops, warnings);
      if (prepared.length === 0) {
        throw new Error("Нет замкнутого контура для выдавливания");
      }
      const fillet = Number(options?.fillet ?? 0);
      const chamfer = Number(options?.chamfer ?? 0);
      const taperDeg = Number(options?.taperDeg ?? 0);
      if (!Number.isFinite(taperDeg) || taperDeg < 0 || taperDeg > 80) {
        throw new Error("Конусность: от 0 до 80° (0 — вертикальные стенки)");
      }
      if (taperDeg > 0 && (fillet !== 0 || chamfer !== 0)) {
        throw new Error("Конусность несовместима со скруглением/фаской");
      }
      if (chamfer !== 0 && (!Number.isFinite(chamfer) || chamfer <= 0 || chamfer > 1e4)) {
        throw new Error("Фаска: от 0.1 до 10000 мм");
      }
      if (fillet !== 0 && chamfer !== 0) {
        throw new Error("Скругление и фаска одновременно не поддерживаются — оставьте одно значение");
      }
      const selSimple = filletSelection(fillet, options?.filletEdges, options?.filletEdgeRadii);
      if (fillet !== 0 || chamfer !== 0 || selSimple !== null) {
        if (fillet !== 0 && (!Number.isFinite(fillet) || fillet <= 0 || fillet > 1e4)) {
          throw new Error("Радиус скругления: от 0.1 до 10000 мм");
        }
        if (occtReady()) {
          const region = preparedToRegion(prepared);
          const mesh = occtBuildSolid(
            [region.exterior, ...region.holes],
            depth,
            null,
            selSimple?.radii ? 0 : fillet,
            0,
            chamfer,
            undefined,
            selSimple?.edges ?? null,
            selSimple?.radii ?? null
          );
          return { mesh, outlineCount: 1, holeCount: region.holes.length, warnings };
        }
        if (fillet !== 0 || selSimple !== null) {
          throw new Error("Скругление требует OCCT-движок — OCCT не загружен");
        }
        // Фаска без OCCT: локальное ядро — 45° фаски верхних и нижних
        // наружных рёбер (отверстия и вертикальные рёбра не фаскируются).
        return buildPrism([preparedToRegion(prepared)], depth, warnings, taperDeg, chamfer);
      }
      return buildPrism([preparedToRegion(prepared)], depth, warnings, taperDeg);
    },

    loftProfile(bottom: ProfileLoop, top: ProfileLoop, depth: number): ExtrudeResult {
      return loftSections([bottom, top], [0, depth]);
    },

    loftProfileSections(loops: ProfileLoop[], zs: number[], guides?: LoftGuide[]): ExtrudeResult {
      return loftSections(loops, zs, guides);
    },

    extrudeProfileWithCuts(
      baseLoops: ProfileLoop[],
      cutLoops: ProfileLoop[],
      depth: number,
      options?: ExtrudeOptions
    ): ExtrudeResult {
      const cutDepth = Number(options?.cutDepth ?? 0);
      if (!Number.isFinite(cutDepth) || cutDepth < 0) {
        throw new Error("Глубина выреза: неотрицательное число (0 — сквозь)");
      }
      return buildWithCutSpecs(
        baseLoops,
        cutLoops.map(loop => ({ loop, depth: cutDepth })),
        depth,
        options
      );
    },

    extrudeProfileWithCutSpecs(
      baseLoops: ProfileLoop[],
      cuts: CutSpec[],
      depth: number,
      options?: ExtrudeOptions
    ): ExtrudeResult {
      return buildWithCutSpecs(baseLoops, cuts, depth, options);
    },

    exportStep(
      baseLoops: ProfileLoop[],
      cutLoops: ProfileLoop[],
      depth: number,
      options?: ExportStepOptions
    ): string {
      return runExport(baseLoops, cutLoops, depth, options, "step") as string;
    },

    exportIges(
      baseLoops: ProfileLoop[],
      cutLoops: ProfileLoop[],
      depth: number,
      options?: ExportStepOptions
    ): string {
      return runExport(baseLoops, cutLoops, depth, options, "iges") as string;
    },

    exportStl(
      baseLoops: ProfileLoop[],
      cutLoops: ProfileLoop[],
      depth: number,
      options?: ExportStepOptions
    ): Uint8Array {
      return runExport(baseLoops, cutLoops, depth, options, "stl") as Uint8Array;
    },

    exportImportedStl(text: string, format: "step" | "iges", ascii?: boolean): Uint8Array {
      if (!occtReady()) {
        throw new Error("STL-экспорт требует OCCT-движок — OCCT не загружен");
      }
      return occtExportImportedStl(text, format === "iges" ? "iges" : "step", ascii === true);
    },

    listBodyEdges(
      baseLoops: ProfileLoop[],
      cutLoops: ProfileLoop[],
      depth: number,
      options?: ExportStepOptions
    ): number[][][] {
      return runExport(baseLoops, cutLoops, depth, options, "edges") as number[][][];
    },

    importShapeText(text: string, format: "step" | "iges"): ExtrudeResult {
      if (!occtReady()) {
        throw new Error("Импорт требует OCCT-движок — OCCT не загружен");
      }
      const warnings: string[] = [];
      const mesh = occtImportMeshText(text, format === "iges" ? "iges" : "step");
      return { mesh, outlineCount: 1, holeCount: 0, warnings };
    },

    exportImported(text: string, format: "step" | "iges", out: "step" | "iges"): string {
      if (!occtReady()) {
        throw new Error("Экспорт импортированного тела требует OCCT-движок — OCCT не загружен");
      }
      return occtExportImportedText(
        text,
        format === "iges" ? "iges" : "step",
        out === "iges" ? "iges" : "step"
      );
    },

    revolveProfile(
      loops: ProfileLoop[],
      options: RevolveOptions,
      cutLoops: ProfileLoop[] = []
    ): ExtrudeResult {
      const warnings: string[] = [];
      const angle = options.angleDeg;
      if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
        throw new Error("Угол вращения: от 0.1° до 360°");
      }
      const axis: "x" | "y" = options.axis === "x" ? "x" : "y";
      const prepared = prepareLoops(loops, warnings);
      if (prepared.length === 0) {
        throw new Error("Нет замкнутого контура для вращения");
      }
      const region = preparedToRegion(prepared);
      const rawRings: Array<Array<[number, number]>> = [
        region.exterior,
        ...region.holes,
      ];

      // Профиль целиком по одну сторону от оси; нормализуем ориентацию колец:
      // внешний контур — CCW, отверстия — CW (для корректных нормалей оболочки).
      let maxR = 0;
      const rings = rawRings.map((ring, ri) => {
        const want = ri === 0 ? 1 : -1;
        const oriented =
          signedArea(ring) * want >= 0 ? ring : ([...ring].reverse() as Array<[number, number]>);
        for (const [x, y] of oriented) {
          const r = axis === "y" ? x : y;
          if (r < -1e-9) {
            throw new Error(
              axis === "y"
                ? "Профиль пересекает ось вращения Y (x < 0) — разместите контур по одну сторону от оси"
                : "Профиль пересекает ось вращения X (y < 0) — разместите контур по одну сторону от оси"
            );
          }
          if (r > maxR) maxR = r;
        }
        return oriented;
      });
      if (maxR < 1e-9) {
        throw new Error("Профиль вырожден: нулевой радиус вращения");
      }

      // Скругление и/или вырез → OCCT-путь (вращение + boolean + fillet);
      // fillet=0 без вырезов — прежний эталонный JS-путь без регрессий.
      const fillet = Number(options.fillet ?? 0);
      if (fillet !== 0 && (!Number.isFinite(fillet) || fillet <= 0 || fillet > 1e4)) {
        throw new Error("Радиус скругления: от 0.1 до 10000 мм");
      }
      const chamfer = Number(options.chamfer ?? 0);
      if (chamfer !== 0 && (!Number.isFinite(chamfer) || chamfer <= 0 || chamfer > 1e4)) {
        throw new Error("Фаска: от 0.1 до 10000 мм");
      }
      if (fillet !== 0 && chamfer !== 0) {
        throw new Error("Скругление и фаска одновременно не поддерживаются — оставьте одно значение");
      }
      const selRev = filletSelection(fillet, options.filletEdges, options.filletEdgeRadii);
      const tools = buildCutTools(cutLoops);
      // Карманы вращения: сквозные cutLoops (глубина 0) + карманные specs.
      // При отсутствии specs — единая legacy-глубина cutDepth для cutLoops.
      let cutDepths: number[] | undefined;
      const cutDepthOpt = Number(options.cutDepth ?? 0);
      if (!Number.isFinite(cutDepthOpt) || cutDepthOpt < 0) {
        throw new Error("Глубина выреза: неотрицательное число (0 — сквозь)");
      }
      if (options.cuts && options.cuts.length > 0) {
        const grouped = cutToolGroups(options.cuts, Number.POSITIVE_INFINITY);
        cutDepths = tools.map(() => 0).concat(grouped.depths);
        tools.push(...grouped.tools);
      } else if (cutDepthOpt > 0 && tools.length > 0) {
        cutDepths = tools.map(() => cutDepthOpt);
      }
      if (fillet > 0 || chamfer > 0 || selRev !== null || tools.length > 0) {
        if (!occtReady()) {
          throw new Error(
            fillet > 0 || chamfer > 0 || selRev !== null
              ? "Скругление/фаска требуют OCCT-движок — OCCT не загружен"
              : "Вырез для вращения требует OCCT-движок — OCCT не загружен"
          );
        }
        const mesh = occtBuildRevolveSolid(
          rings,
          axis,
          angle,
          tools.length > 0 ? tools : null,
          selRev?.radii ? 0 : fillet,
          chamfer,
          cutDepths,
          selRev?.edges ?? null,
          selRev?.radii ?? null
        );
        return { mesh, outlineCount: 1, holeCount: region.holes.length, warnings };
      }

      const full = Math.abs(angle - 360) < 1e-9;
      // Плотность кольцевых шагов — по хорде 0.01 мм (та же точность, что
      // отклонение тесселяции OCCT): объём JS-меша сходится с OCCT-мешем и
      // переключение путей (появление выреза/скругления) не сдвигает объём.
      const chordSteps =
        maxR > 0.01
          ? Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - 0.01 / maxR)))
          : 96;
      const steps = Math.max(
        8,
        Math.round((chordSteps * angle) / 360),
        Math.round((96 * angle) / 360)
      );
      const delta = ((angle * Math.PI) / 180) / steps;
      const rad = (angle * Math.PI) / 180;
      const rotate = (x: number, y: number, theta: number): [number, number, number] =>
        axis === "y"
          ? [x * Math.cos(theta), y, x * Math.sin(theta)]
          : [x, y * Math.cos(theta), y * Math.sin(theta)];

      // --- Вершины: для каждого шага — все кольца профиля ---
      const ringOffsets: number[] = [];
      let acc = 0;
      for (const ring of rings) {
        ringOffsets.push(acc);
        acc += ring.length;
      }
      const vertsPerStep = acc;
      const ringCount = full ? steps : steps + 1;
      const positions: number[] = [];
      for (let k = 0; k < ringCount; k++) {
        const theta = k * delta;
        for (const ring of rings) {
          for (const [x, y] of ring) {
            const [px, py, pz] = rotate(x, y, theta);
            positions.push(px, py, pz);
          }
        }
      }
      const idxAt = (k: number, ri: number, i: number): number =>
        k * vertsPerStep + ringOffsets[ri] + i;

      // --- Боковая поверхность: ребро × шаг → два треугольника ---
      const indices: number[] = [];
      for (let ri = 0; ri < rings.length; ri++) {
        const n = rings[ri].length;
        for (let i = 0; i < n; i++) {
          const i2 = (i + 1) % n;
          for (let k = 0; k < steps; k++) {
            const k2 = full ? (k + 1) % steps : k + 1;
            const a = idxAt(k, ri, i);
            const b = idxAt(k, ri, i2);
            const c = idxAt(k2, ri, i2);
            const d = idxAt(k2, ri, i);
            indices.push(a, b, c, a, c, d);
          }
        }
      }

      // --- Крышки только для частичного вращения (360° — замкнутое тело) ---
      if (!full) {
        const flat: number[] = [];
        const holeStarts: number[] = [];
        let off = 0;
        [region.exterior, ...region.holes].forEach((ring, i) => {
          if (i > 0) holeStarts.push(off);
          for (const [x, y] of ring) {
            flat.push(x, y);
            off += 1;
          }
        });
        const local = earcut(flat, holeStarts, 2);
        if (local.length === 0) {
          throw new Error("Контур не удалось триангулировать для крышки");
        }
        // Начальная крышка: нормаль (0, 0, −1) → разворачиваем CCW.
        const startBase = positions.length / 3;
        for (let i = 0; i < flat.length; i += 2) {
          positions.push(flat[i], flat[i + 1], 0);
        }
        // Концевая крышка: вершины повёрнуты на угол, нормаль = поворот (0,0,1).
        const endBase = positions.length / 3;
        for (let i = 0; i < flat.length; i += 2) {
          const [px, py, pz] = rotate(flat[i], flat[i + 1], rad);
          positions.push(px, py, pz);
        }
        for (let t = 0; t + 2 < local.length; t += 3) {
          const a = local[t];
          const b = local[t + 1];
          const c = local[t + 2];
          indices.push(startBase + a, startBase + c, startBase + b);
          indices.push(endBase + a, endBase + b, endBase + c);
        }
      }

      // --- Глобальная ориентация: если объём отрицательный — разворот ---
      let vol6 = 0;
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const ia = indices[t] * 3;
        const ib = indices[t + 1] * 3;
        const ic = indices[t + 2] * 3;
        const ax = positions[ia];
        const ay = positions[ia + 1];
        const az = positions[ia + 2];
        const bx = positions[ib];
        const by = positions[ib + 1];
        const bz = positions[ib + 2];
        const cx = positions[ic];
        const cy = positions[ic + 1];
        const cz = positions[ic + 2];
        vol6 +=
          ax * (by * cz - bz * cy) -
          ay * (bx * cz - bz * cx) +
          az * (bx * cy - by * cx);
      }
      if (vol6 < 0) {
        for (let t = 0; t + 2 < indices.length; t += 3) {
          const tmp = indices[t + 1];
          indices[t + 1] = indices[t + 2];
          indices[t + 2] = tmp;
        }
      }

      // --- Нормали: накопление по граням, затем нормализация ---
      const normals = new Float32Array(positions.length);
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const ia = indices[t] * 3;
        const ib = indices[t + 1] * 3;
        const ic = indices[t + 2] * 3;
        const e1x = positions[ib] - positions[ia];
        const e1y = positions[ib + 1] - positions[ia + 1];
        const e1z = positions[ib + 2] - positions[ia + 2];
        const e2x = positions[ic] - positions[ia];
        const e2y = positions[ic + 1] - positions[ia + 1];
        const e2z = positions[ic + 2] - positions[ia + 2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        for (const base of [ia, ib, ic]) {
          normals[base] += nx;
          normals[base + 1] += ny;
          normals[base + 2] += nz;
        }
      }
      for (let i = 0; i < normals.length; i += 3) {
        const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
        if (len > 1e-12) {
          normals[i] /= len;
          normals[i + 1] /= len;
          normals[i + 2] /= len;
        } else {
          normals[i + 2] = 1;
        }
      }

      return {
        mesh: {
          positions: new Float32Array(positions),
          normals,
          indices: new Uint32Array(indices),
        },
        outlineCount: 1,
        holeCount: region.holes.length,
        warnings,
      };
    },

    measure(mesh: MeshData): MeshMeasure {
      const { positions, indices } = mesh;
      let volume = 0;
      let area = 0;
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < positions.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          const v = positions[i + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
        const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
        const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
        const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
        volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        area += Math.hypot(nx, ny, nz) / 2;
      }
      if (!Number.isFinite(min[0])) {
        min[0] = min[1] = min[2] = 0;
        max[0] = max[1] = max[2] = 0;
      }
      return { volume: Math.abs(volume), area, bbox: { min, max } };
    },

    exportSTL(mesh: MeshData, name = "mechcraft"): string {
      const { positions, indices } = mesh;
      const lines: string[] = [`solid ${name}`];
      const push = (n: number) => n.toFixed(6);
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
        const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
        const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
        const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        nx /= len; ny /= len; nz /= len;
        lines.push(
          `facet normal ${push(nx)} ${push(ny)} ${push(nz)}`,
          "  outer loop",
          `    vertex ${push(ax)} ${push(ay)} ${push(az)}`,
          `    vertex ${push(bx)} ${push(by)} ${push(bz)}`,
          `    vertex ${push(cx)} ${push(cy)} ${push(cz)}`,
          "  endloop",
          "endfacet"
        );
      }
      lines.push(`endsolid ${name}`);
      return lines.join("\n");
    }
  };
}
