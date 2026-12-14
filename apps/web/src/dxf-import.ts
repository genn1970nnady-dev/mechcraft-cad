/**
 * Импорт DXF (ASCII, R12-совместимый) → сущности эскиза.
 *
 * Поддержаны: LINE, CIRCLE, ARC (нативная дуга эскиза), LWPOLYLINE и 2D POLYLINE
 * (включая bulge — сегменты дуги).
 * Единицы трактуются как мм — симметрично экспорту (exportDxf).
 */

export interface DxfLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DxfCircle {
  cx: number;
  cy: number;
  r: number;
}

/** Дуга ARC: центр, радиус, старт и развёртка в радианах (против часовой). */
export interface DxfArc {
  cx: number;
  cy: number;
  r: number;
  start: number;
  sweep: number;
}

export interface DxfParseResult {
  lines: DxfLine[];
  circles: DxfCircle[];
  arcs: DxfArc[];
  /** Типы сущностей, которые не поддержаны (для статуса). */
  skipped: string[];
  /** Число прочитанных сущностей ENTITIES. */
  entities: number;
}

const MAX_ENTITIES = 20000;
const MAX_SEGMENTS = 60000;

/** Разбиение дуги на отрезки: шаг по углу ≤5°, хорда не больше ~0.1 мм. */
function arcToSegments(
  cx: number,
  cy: number,
  r: number,
  startRad: number,
  sweepRad: number,
  out: DxfLine[],
  budget: { left: number }
): void {
  const absR = Math.abs(r);
  const tolStep = absR > 0 ? 2 * Math.acos(Math.max(-1, Math.min(1, 1 - 0.1 / absR))) : 0.1;
  const step = Math.max(Math.min(tolStep, Math.PI / 36), 1e-3);
  const n = Math.max(1, Math.ceil(Math.abs(sweepRad) / step));
  if (n > budget.left) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
  budget.left -= n;
  let px = cx + r * Math.cos(startRad);
  let py = cy + r * Math.sin(startRad);
  for (let i = 1; i <= n; i++) {
    const a = startRad + (sweepRad * i) / n;
    const qx = cx + r * Math.cos(a);
    const qy = cy + r * Math.sin(a);
    out.push({ x1: px, y1: py, x2: qx, y2: qy });
    px = qx;
    py = qy;
  }
}

/** Сегмент по bulge-параметру вершины (tan(угла/4)), положительный — против часовой. */
function bulgeSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bulge: number,
  out: DxfLine[],
  budget: { left: number }
): void {
  if (Math.abs(bulge) < 1e-12) {
    if (budget.left < 1) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
    budget.left--;
    out.push({ x1, y1, x2, y2 });
    return;
  }
  const theta = 4 * Math.atan(bulge);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const c = Math.hypot(dx, dy);
  if (c < 1e-12) return;
  const h = c / 2 / Math.tan(theta / 2);
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const nx = -dy / c;
  const ny = dx / c;
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const r = Math.hypot(x1 - cx, y1 - cy);
  const start = Math.atan2(y1 - cy, x1 - cx);
  arcToSegments(cx, cy, r, start, theta, out, budget);
}

interface RawEntity {
  type: string;
  codes: Map<number, string[]>;
  pairs: Array<[number, string]>;
}

function flushEntity(
  ent: RawEntity | null,
  result: DxfParseResult,
  segmentBudget: { left: number }
): void {
  if (!ent) return;
  result.entities++;
  const first = (code: number): number => {
    const v = ent.codes.get(code)?.[0];
    return v === undefined ? NaN : Number(v);
  };

  if (ent.type === "LINE") {
    const line: DxfLine = { x1: first(10), y1: first(20), x2: first(11), y2: first(21) };
    if ([line.x1, line.y1, line.x2, line.y2].every(Number.isFinite)) {
      result.lines.push(line);
      segmentBudget.left--;
      if (segmentBudget.left < 0) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
    } else {
      result.skipped.push("LINE(координаты)");
    }
  } else if (ent.type === "CIRCLE") {
    const circle: DxfCircle = { cx: first(10), cy: first(20), r: first(40) };
    if ([circle.cx, circle.cy, circle.r].every(Number.isFinite) && circle.r > 0) {
      result.circles.push(circle);
    } else {
      result.skipped.push("CIRCLE(радиус)");
    }
  } else if (ent.type === "ARC") {
    const cx = first(10);
    const cy = first(20);
    const r = first(40);
    const a0 = first(50);
    const a1 = first(51);
    if ([cx, cy, r, a0, a1].every(Number.isFinite) && r > 0) {
      const start = (a0 * Math.PI) / 180;
      let sweep = (((a1 - a0) % 360 + 360) % 360) * Math.PI / 180;
      if (sweep <= 1e-12) sweep = Math.PI * 2;
      // Нативная дуга эскиза (не сегменты) — концы стыкуются с линиями
      // по координатам при сборке контура.
      result.arcs.push({ cx, cy, r, start, sweep });
    } else {
      result.skipped.push("ARC(данные)");
    }
  } else if (ent.type === "LWPOLYLINE") {
    const vertices: Array<{ x: number; y: number; bulge: number }> = [];
    for (const [code, value] of ent.pairs) {
      if (code === 10) vertices.push({ x: Number(value), y: NaN, bulge: 0 });
      else if (code === 20 && vertices.length) vertices[vertices.length - 1].y = Number(value);
      else if (code === 42 && vertices.length) vertices[vertices.length - 1].bulge = Number(value);
    }
    const flags = first(70);
    const closed = Number.isFinite(flags) && (Math.round(flags) & 1) === 1;
    if (vertices.length >= 2 && vertices.every(v => [v.x, v.y, v.bulge].every(Number.isFinite))) {
      const count = closed ? vertices.length : vertices.length - 1;
      for (let i = 0; i < count; i++) {
        const a = vertices[i], b = vertices[(i + 1) % vertices.length];
        bulgeSegment(a.x, a.y, b.x, b.y, a.bulge, result.lines, segmentBudget);
      }
    } else {
      result.skipped.push("LWPOLYLINE(вершины)");
    }
  } else if (ent.type !== "SEQEND" && ent.type !== "VERTEX") {
    // Вершины старой POLYLINE не обрабатываются; сам тип явно показываем в предупреждении.
    if (!result.skipped.includes(ent.type)) result.skipped.push(ent.type);
  }
}

/** Разбирает ASCII-DXF и возвращает линии/окружности для эскиза. Бросает Error по-русски. */
export function parseDxf(text: string): DxfParseResult {
  const result: DxfParseResult = { lines: [], circles: [], arcs: [], skipped: [], entities: 0 };
  const rows = text.split(/\r\n|\r|\n/);
  if (rows.length < 4) throw new Error("Не удалось прочитать DXF: файл слишком короткий");

  let inEntities = false;
  let awaitingSectionName = false;
  let current: RawEntity | null = null;
  const budget = { left: MAX_SEGMENTS };
  let polyline: { flags: number; vertices: Array<[number, string]>; invalid: boolean } | null = null;
  const warnPolyline = () => { if (!result.skipped.includes("POLYLINE(неподдерживаемая или незавершённая)")) result.skipped.push("POLYLINE(неподдерживаемая или незавершённая)"); };
  const finishPolyline = (complete: boolean) => {
    if (!polyline) return;
    if (!complete || polyline.invalid) warnPolyline();
    else {
      const synthetic: RawEntity = { type: "LWPOLYLINE", codes: new Map([[70, [String(polyline.flags)]]]), pairs: polyline.vertices };
      flushEntity(synthetic, result, budget);
      result.entities--; // исходные POLYLINE/VERTEX/SEQEND уже посчитаны
    }
    polyline = null;
  };

  const flush = () => {
    if (!inEntities) return;
    if (current?.type === "POLYLINE") {
      finishPolyline(false);
      const flags = Number(current.codes.get(70)?.[0] ?? 0);
      polyline = { flags, vertices: [], invalid: !Number.isInteger(flags) || (flags & (2 | 4 | 8 | 16 | 32 | 64)) !== 0 };
      result.entities++;
    } else if (current?.type === "VERTEX" && polyline) {
      const flags = Number(current.codes.get(70)?.[0] ?? 0);
      const x = current.codes.get(10)?.[0], y = current.codes.get(20)?.[0];
      const z = Number(current.codes.get(30)?.[0] ?? 0);
      if (!Number.isInteger(flags) || (flags & (1 | 2 | 8 | 16 | 32 | 64 | 128)) !== 0 || !Number.isFinite(z) || z !== 0 || x === undefined || y === undefined) polyline.invalid = true;
      else {
        polyline.vertices.push([10, x], [20, y]);
        const bulge = current.codes.get(42)?.[0];
        if (bulge !== undefined) polyline.vertices.push([42, bulge]);
      }
      result.entities++;
    } else if (current?.type === "SEQEND" && polyline) {
      result.entities++;
      finishPolyline(true);
    } else {
      if (current && polyline) finishPolyline(false);
      flushEntity(current, result, budget);
    }
    current = null;
    if (budget.left < 0) {
      throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
    }
  };

  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number.parseInt(rows[i].trim(), 10);
    const value = rows[i + 1].trim();
    if (!Number.isFinite(code)) continue;

    if (code === 0) {
      if (value === "SECTION") {
        awaitingSectionName = true;
        continue;
      }
      if (value === "ENDSEC") {
        flush();
        finishPolyline(false);
        inEntities = false;
        continue;
      }
      if (value === "EOF") break;
      if (awaitingSectionName) continue; // имя секции приходит кодом 2
      if (inEntities) {
        flush();
        if (result.entities >= MAX_ENTITIES) {
          throw new Error(`DXF слишком большой: более ${MAX_ENTITIES} сущностей`);
        }
        current = { type: value, codes: new Map(), pairs: [] };
      }
      continue;
    }
    if (code === 2 && awaitingSectionName) {
      inEntities = value === "ENTITIES";
      awaitingSectionName = false;
      continue;
    }
    awaitingSectionName = false;
    if (inEntities && current) {
      current.pairs.push([code, value]);
      const list = current.codes.get(code);
      if (list) list.push(value);
      else current.codes.set(code, [value]);
    }
  }
  flush();
  finishPolyline(false);

  if (result.entities === 0) {
    throw new Error("Не удалось прочитать DXF: секция ENTITIES пуста или файл не в формате DXF");
  }
  return result;
}
