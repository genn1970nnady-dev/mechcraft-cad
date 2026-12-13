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

export interface CadKernel {
  status(): KernelStatus;
  /**
   * Выдавливает профиль по оси Z: самая большая петля — внешний контур,
   * петли внутри него — отверстия. Петли вне контура игнорируются с предупреждением.
   */
  extrudeProfile(loops: ProfileLoop[], depth: number): ExtrudeResult;
  /**
   * Сквозной вырез (planar boolean): базовый профиль минус контуры выреза.
   * Каждый контур выреза вырезается насквозь (0..depth). Точная операция
   * для призматических тел (2.5D). Позже заменится B-rep-ядром (OCCT).
   */
  extrudeProfileWithCuts(base: ProfileLoop[], cuts: ProfileLoop[], depth: number): ExtrudeResult;
  measure(mesh: MeshData): MeshMeasure;
  /** Экспорт в ASCII STL. */
  exportSTL(mesh: MeshData, name?: string): string;
}

const CIRCLE_SEGMENTS = 64;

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
function buildPrism(regions: Region[], depth: number, warnings: string[]): ExtrudeResult {
  if (regions.length === 0) {
    throw new Error("Нет замкнутого контура для выдавливания");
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
  for (let i = 0; i < vertexCount; i++) {
    positions.push(flat2d[i * 2], flat2d[i * 2 + 1], depth);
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
  for (const region of regions) {
    holeCount += region.holes.length;
    for (const poly of [region.exterior, ...region.holes]) {
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const len = Math.hypot(dx, dy);
        if (len < 1e-12) continue;
        const nx = dy / len;
        const ny = -dx / len;
        const base = positions.length / 3;
        positions.push(x1, y1, 0, x2, y2, 0, x2, y2, depth, x1, y1, depth);
        for (let k = 0; k < 4; k++) normals.push(nx, ny, 0);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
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
    holeCount,
    warnings
  };
}

export function createLocalKernel(): CadKernel {
  return {
    status(): KernelStatus {
      return {
        available: true,
        engine: "local-js-prism-v1",
        message: "Локальное ядро активно: профиль → призма (OCCT не подключён)"
      };
    },

    extrudeProfile(loops: ProfileLoop[], depth: number): ExtrudeResult {
      const warnings: string[] = [];
      assertDepth(depth);
      const prepared = prepareLoops(loops, warnings);
      if (prepared.length === 0) {
        throw new Error("Нет замкнутого контура для выдавливания");
      }
      return buildPrism([preparedToRegion(prepared)], depth, warnings);
    },

    extrudeProfileWithCuts(baseLoops: ProfileLoop[], cutLoops: ProfileLoop[], depth: number): ExtrudeResult {
      const warnings: string[] = [];
      assertDepth(depth);
      const prepared = prepareLoops(baseLoops, warnings);
      if (prepared.length === 0) {
        throw new Error("Нет замкнутого контура для выдавливания");
      }
      let geom: MultiPolygon = [preparedToPolygon(prepared)];
      let cutCount = 0;
      for (const cut of cutLoops) {
        const poly = loopToPolygon(cut);
        if (!poly) continue;
        cutCount++;
        geom = difference(geom, poly);
      }
      if (cutCount === 0) {
        return buildPrism([preparedToRegion(prepared)], depth, warnings);
      }
      const regions = toRegions(geom, warnings);
      if (regions.length === 0) {
        throw new Error("Вырез полностью удалил тело — измените контур выреза");
      }
      return buildPrism(regions, depth, warnings);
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
