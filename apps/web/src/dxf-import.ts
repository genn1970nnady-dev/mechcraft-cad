/**
 * Импорт DXF (ASCII, R12-совместимый) → сущности эскиза.
 *
 * Поддержаны: LINE, CIRCLE, ARC (нативная дуга эскиза), LWPOLYLINE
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
  out: DxfLine[]
): void {
  const absR = Math.abs(r);
  const tolStep = absR > 0 ? 2 * Math.acos(Math.max(-1, Math.min(1, 1 - 0.1 / absR))) : 0.1;
  const step = Math.max(Math.min(tolStep, Math.PI / 36), 1e-3);
  const n = Math.max(1, Math.ceil(Math.abs(sweepRad) / step));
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
  out: DxfLine[]
): void {
  if (Math.abs(bulge) < 1e-12) {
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
  arcToSegments(cx, cy, r, start, theta, out);
}

interface RawEntity {
  type: string;
  codes: Map<number, string[]>;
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
  const all = (code: number): string[] => ent.codes.get(code) ?? [];

  if (ent.type === "LINE") {
    const line: DxfLine = { x1: first(10), y1: first(20), x2: first(11), y2: first(21) };
    if ([line.x1, line.y1, line.x2, line.y2].every(Number.isFinite)) {
      result.lines.push(line);
      segmentBudget.left--;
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
      let sweep = ((a1 - a0) * Math.PI) / 180;
      if (sweep <= 1e-12) sweep += Math.PI * 2;
      // Нативная дуга эскиза (не сегменты) — концы стыкуются с линиями
      // по координатам при сборке контура.
      result.arcs.push({ cx, cy, r, start, sweep });
    } else {
      result.skipped.push("ARC(данные)");
    }
  } else if (ent.type === "LWPOLYLINE") {
    const xs = all(10).map(Number);
    const ys = all(20).map(Number);
    const bulgesRaw = all(42).map(Number);
    const flags = first(70);
    const closed = Number.isFinite(flags) && (Math.round(flags) & 1) === 1;
    const n = Math.min(xs.length, ys.length);
    if (n >= 2 && xs.every(Number.isFinite) && ys.every(Number.isFinite)) {
      const bulgeAt = (i: number): number => {
        const b = bulgesRaw[i];
        return Number.isFinite(b) ? b : 0;
      };
      for (let i = 0; i < n - 1; i++) {
        bulgeSegment(xs[i], ys[i], xs[i + 1], ys[i + 1], bulgeAt(i), result.lines);
        segmentBudget.left--;
      }
      if (closed) {
        bulgeSegment(xs[n - 1], ys[n - 1], xs[0], ys[0], bulgeAt(n - 1), result.lines);
        segmentBudget.left--;
      }
    } else {
      result.skipped.push("LWPOLYLINE(вершины)");
    }
  } else if (ent.type !== "SEQEND" && ent.type !== "VERTEX" && ent.type !== "POLYLINE") {
    // SEQEND/VERTEX/POLYLINE — служебные; прочие типы помечаем как пропущенные.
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

  const flush = () => {
    if (!inEntities) return;
    flushEntity(current, result, budget);
    current = null;
    if (budget.left <= 0) {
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
        current = { type: value, codes: new Map() };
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
      const list = current.codes.get(code);
      if (list) list.push(value);
      else current.codes.set(code, [value]);
    }
  }
  flush();

  if (result.entities === 0) {
    throw new Error("Не удалось прочитать DXF: секция ENTITIES пуста или файл не в формате DXF");
  }
  return result;
}
