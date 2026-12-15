/**
 * Импорт DXF (ASCII, R12-совместимый) → сущности эскиза.
 *
 * Поддержаны: LINE, CIRCLE, ARC (нативная дуга эскиза), ELLIPSE (отрезки), LWPOLYLINE и 2D POLYLINE
 * (включая bulge — сегменты дуги), SPLINE (fit-точки → нативный сплайн эскиза;
 * только контрольные точки — дискретизация de Boor в отрезки; рациональные
 * пропускаются с предупреждением).
 * $INSUNITS переводится в мм; при отсутствии или нуле единицы принимаются за мм.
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

/** Сплайн с опорными точками (fit points) — переносится как нативная сущность. */
export interface DxfSpline {
  points: Array<{ x: number; y: number }>;
  closed: boolean;
}

export interface DxfParseResult {
  lines: DxfLine[];
  circles: DxfCircle[];
  arcs: DxfArc[];
  splines: DxfSpline[];
  /** Типы сущностей, которые не поддержаны (для статуса). */
  skipped: string[];
  /** Приближённые или неоднозначные импортированные сущности. */
  warnings: string[];
  /** Число прочитанных сущностей ENTITIES. */
  entities: number;
  /** Исходные единицы; null — не заданы. */
  units: string | null;
}

// DXF $INSUNITS: масштаб в миллиметры. Неизвестные единицы не импортируем молча.
const UNITS: Record<number, [string, number]> = {
  0: ["не заданы", 1], 1: ["дюймы", 25.4], 2: ["футы", 304.8],
  3: ["мили", 1609344], 4: ["мм", 1], 5: ["см", 10], 6: ["м", 1000],
  7: ["км", 1e6], 8: ["микродюймы", 0.0000254], 9: ["милы", 0.0254],
  10: ["ярды", 914.4], 11: ["ангстремы", 1e-7], 12: ["нанометры", 1e-6],
  13: ["микроны", 0.001], 14: ["дм", 100], 15: ["декаметры", 10000],
  16: ["гектометры", 100000], 17: ["гигаметры", 1e12],
  18: ["астрономические единицы", 149597870700000],
  19: ["световые годы", 9.4607304725808e18], 20: ["парсеки", 3.085677581491367e19],
  21: ["геодезические футы США", 1200 / 3937 * 1000],
  22: ["геодезические дюймы США", 100 / 3937 * 1000],
  23: ["геодезические ярды США", 3600 / 3937 * 1000],
  24: ["геодезические мили США", 6336000 / 3937 * 1000]
};

// Пустая строка DXF не является числом: Number("") ошибочно даёт ноль.
const dxfNumber = (value: string): number => value.trim() === "" ? NaN : Number(value);

const MAX_ENTITIES = 20000;
const MAX_SEGMENTS = 60000;

/** Разбиение дуги: шаг ≤5°, отклонение от хорды не более 0,1 мм. */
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
  // r * step² / 8 ограничивает стрелу прогиба; формула устойчива
  // к потере точности при огромном радиусе, в отличие от acos(1 - 0.1/r).
  const step = Math.min(Math.PI / 36, Math.sqrt(0.8 / absR));
  const n = Math.max(1, Math.ceil(Math.abs(sweepRad) / step));
  if (!Number.isFinite(n) || n > budget.left) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
  budget.left -= n;
  let px = cx + r * Math.cos(startRad);
  let py = cy + r * Math.sin(startRad);
  for (let i = 1; i <= n; i++) {
    const a = startRad + (sweepRad * i) / n;
    const qx = cx + r * Math.cos(a);
    const qy = cy + r * Math.sin(a);
    if (![px, py, qx, qy].every(Number.isFinite)) throw new Error("DXF: координаты дуги слишком велики");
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

/** Точка на B-сплайне (de Boor, span k: knots[k] ≤ t < knots[k+1], k ≥ degree). */
function deBoorPoint(
  ctrl: Array<{ x: number; y: number }>,
  knots: number[],
  degree: number,
  k: number,
  t: number
): { x: number; y: number } {
  const d = ctrl.slice(k - degree, k + 1);
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const den = knots[i + degree - r + 1] - knots[i];
      const alpha = den > 0 ? (t - knots[i]) / den : 1;
      d[j] = {
        x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
        y: (1 - alpha) * d[j - 1].y + alpha * d[j].y
      };
    }
  }
  return d[degree];
}

/** Нерациональный B-сплайн: 12 хорд на каждый непустой узловой интервал.
 * Оцениваем края каждого интервала отдельно: при разрыве нельзя соединять
 * левый и правый предел искусственным отрезком. Это приближение, не точная кривая.
 */
function bsplineToSegments(
  ctrl: Array<{ x: number; y: number }>,
  knots: number[],
  degree: number,
  out: DxfLine[],
  budget: { left: number }
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const n = ctrl.length;
  const spans: number[] = [];
  for (let k = degree; k < n; k++) if (knots[k + 1] > knots[k]) spans.push(k);
  if (!spans.length) throw new Error("DXF SPLINE: некорректный узловой вектор");
  const steps = degree === 1 ? 1 : 12;
  if (spans.length * steps > budget.left) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
  budget.left -= spans.length * steps;
  let start = deBoorPoint(ctrl, knots, degree, spans[0], knots[spans[0]]);
  let end = start;
  for (const k of spans) {
    const t0 = knots[k], t1 = knots[k + 1];
    let prev = deBoorPoint(ctrl, knots, degree, k, t0);
    for (let s = 1; s <= steps; s++) {
      const p = deBoorPoint(ctrl, knots, degree, k, t0 + (t1 - t0) * s / steps);
      if (Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-12) {
        out.push({ x1: prev.x, y1: prev.y, x2: p.x, y2: p.y });
      }
      prev = p;
    }
    end = prev;
  }
  return { start, end };
}

/** Контрольные точки и узлы предпочтительнее fit-точек: они задают кривую DXF. */
function parseSpline(
  ent: RawEntity,
  first: (code: number) => number,
  result: DxfParseResult,
  budget: { left: number }
): void {
  const flagsRaw = ent.codes.has(70) ? first(70) : 0;
  const degreeRaw = ent.codes.has(71) ? first(71) : 3;
  if (!Number.isInteger(flagsRaw) || !Number.isInteger(degreeRaw)) {
    result.skipped.push("SPLINE(данные)");
    return;
  }
  const flags = flagsRaw;
  const closed = (flags & 1) !== 0;
  const degree = degreeRaw;

  // Веса: нерациональные только (weights ≠ 1 меняют геометрию — не аппроксимируем).
  const weights = ent.codes.get(41)?.map(dxfNumber) ?? [];
  if (((flags & 4) !== 0 && weights.length === 0) || weights.some(w => !Number.isFinite(w) || Math.abs(w - 1) > 1e-9)) {
    result.skipped.push("SPLINE(рациональная)");
    return;
  }

  // Точки идут тройками (10/20/30 для контрольных, 11/21/31 для fit).
  const readPts = (xCode: number, yCode: number, zCode: number): Array<{ x: number; y: number; z: number }> => {
    const pts: Array<{ x: number; y: number; z: number }> = [];
    let cur: { x: number; y: number; z: number } | null = null;
    for (const [code, value] of ent.pairs) {
      if (code === xCode) {
        cur = { x: dxfNumber(value), y: NaN, z: 0 };
        pts.push(cur);
      } else if (code === yCode && cur) {
        cur.y = dxfNumber(value);
      } else if (code === zCode && cur) {
        cur.z = dxfNumber(value);
      }
    }
    return pts;
  };

  const ctrlRaw = readPts(10, 20, 30);
  if (ctrlRaw.length > 0) {
    if (ctrlRaw.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) {
      result.skipped.push("SPLINE(данные)");
      return;
    }
    if (ctrlRaw.some(p => Math.abs(p.z) > 1e-9)) {
      result.skipped.push("SPLINE(3D)");
      return;
    }
    const ctrl = ctrlRaw;
    const knots = (ent.codes.get(40) ?? []).map(dxfNumber);
    const valid = degree >= 1 && degree <= 5 && ctrl.length > degree &&
      knots.length === ctrl.length + degree + 1 && knots.every(Number.isFinite) &&
      knots.every((k, i) => i === 0 || k >= knots[i - 1]) && knots[ctrl.length] > knots[degree] &&
      (weights.length === 0 || weights.length === ctrl.length);
    if (!valid) {
      result.skipped.push("SPLINE(данные)");
      return;
    }
    const { start, end } = bsplineToSegments(ctrl, knots, degree, result.lines, budget);
    if (closed && Math.hypot(start.x - end.x, start.y - end.y) > 1e-9) {
      result.warnings.push("SPLINE помечена замкнутой, но концы не совпадают");
    }
    return;
  }

  // Одни fit-точки не определяют исходную DXF-кривую однозначно (касательные,
  // параметризация и допуски могут отличаться). Catmull–Rom — только приближение.
  const fit = readPts(11, 21, 31);
  if (fit.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z))) {
    result.skipped.push("SPLINE(данные)");
    return;
  }
  if (fit.some(p => Math.abs(p.z) > 1e-9)) {
    result.skipped.push("SPLINE(3D)");
    return;
  }
  if (fit.length >= 3) {
    // Fit-точки тоже потребляют ресурсы решателя и отрисовки.
    if (fit.length > budget.left) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов или точек`);
    budget.left -= fit.length;
    result.splines.push({ points: fit, closed });
    result.warnings.push("SPLINE по fit-точкам приближена; форма может отличаться");
    return;
  }
  if (fit.length === 2 && !closed) {
    result.lines.push({ x1: fit[0].x, y1: fit[0].y, x2: fit[1].x, y2: fit[1].y });
    budget.left--;
    if (budget.left < 0) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
    result.warnings.push("SPLINE по двум fit-точкам заменена отрезком");
    return;
  }
  result.skipped.push("SPLINE(точек)");
}

interface RawEntity {
  type: string;
  codes: Map<number, string[]>;
  pairs: Array<[number, string]>;
}

/** Отсутствующее значение равно нулю; явное некорректное число не принимаем. */
function zeroCodes(ent: RawEntity, codes: number[]): boolean {
  return codes.every(code => (ent.codes.get(code) ?? []).every(v => v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) === 0));
}

/** Только явно видимые сущности пространства модели; состояние слоёв здесь не разбирается. */
function modelVisibleEntity(ent: RawEntity): boolean {
  return [60, 67].every(code => (ent.codes.get(code) ?? []).every(v => dxfNumber(v) === 0));
}

/** Импорт только в XY: не проецировать наклонённую OCS/толщину молча. */
function planarEntity(ent: RawEntity, zCodes: number[]): boolean {
  const valuesAre = (code: number, target: number): boolean =>
    (ent.codes.get(code) ?? []).every(v => v.trim() !== "" && Number.isFinite(Number(v)) && Math.abs(Number(v) - target) < 1e-12);
  return valuesAre(210, 0) && valuesAre(220, 0) && valuesAre(230, 1) &&
    valuesAre(39, 0) && zCodes.every(code => valuesAre(code, 0));
}

function flushEntity(
  ent: RawEntity | null,
  result: DxfParseResult,
  segmentBudget: { left: number }
): void {
  if (!ent) return;
  result.entities++;
  if (!modelVisibleEntity(ent)) {
    result.skipped.push(`${ent.type}(скрыта или пространство листа)`);
    return;
  }
  const first = (code: number): number => {
    const v = ent.codes.get(code)?.[0];
    return v === undefined ? NaN : dxfNumber(v);
  };

  const zCodes: Record<string, number[]> = {
    LINE: [30, 31], CIRCLE: [30], ARC: [30], ELLIPSE: [30, 31], LWPOLYLINE: [38], SPLINE: []
  };
  if (Object.hasOwn(zCodes, ent.type) && !planarEntity(ent, zCodes[ent.type])) {
    result.skipped.push(`${ent.type}(3D/OCS)`);
    return;
  }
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
      // Нормируем отдельно, чтобы разность/умножение больших конечных углов не переполнились.
      const startDeg = ((a0 % 360) + 360) % 360;
      const endDeg = ((a1 % 360) + 360) % 360;
      const start = startDeg * Math.PI / 180;
      const sweep = ((endDeg - startDeg + 360) % 360) * Math.PI / 180;
      if (sweep <= 1e-12) {
        // Три точки SketchArc не представляют полный оборот. Явно сообщаем
        // о неоднозначности равных углов вместо незаметной потери сущности.
        result.circles.push({ cx, cy, r });
        result.warnings.push("ARC с совпадающими углами принят за окружность");
      } else {
        result.arcs.push({ cx, cy, r, start, sweep });
      }
    } else {
      result.skipped.push("ARC(данные)");
    }
  } else if (ent.type === "ELLIPSE") {
    const cx = first(10), cy = first(20), ax = first(11), ay = first(21), ratio = first(40);
    const startRaw = ent.codes.has(41) ? first(41) : 0;
    const endRaw = ent.codes.has(42) ? first(42) : Math.PI * 2;
    const major = Math.hypot(ax, ay);
    if (![cx, cy, ax, ay, ratio, startRaw, endRaw, major].every(Number.isFinite) || major <= 0 || ratio <= 0 || ratio > 1) {
      result.skipped.push("ELLIPSE(данные)");
      return;
    }
    const tau = Math.PI * 2;
    const norm = (angle: number) => ((angle % tau) + tau) % tau;
    const start = norm(startRaw), end = norm(endRaw);
    let sweep = (end - start + tau) % tau;
    const full = sweep < 1e-12;
    if (full) sweep = tau;
    // Для параметрической эллиптической дуги ||P''(t)|| ≤ major. Оценка
    // отклонения от хорды ≤ major*step²/8, плюс угловой шаг ≤5°.
    const step = Math.min(Math.PI / 36, Math.sqrt(0.8 / major));
    const n = Math.max(1, Math.ceil(sweep / step));
    if (!Number.isFinite(n) || n > segmentBudget.left) throw new Error(`DXF слишком сложный: более ${MAX_SEGMENTS} сегментов`);
    segmentBudget.left -= n;
    const point = (t: number) => ({ x: cx + ax * Math.cos(t) - ay * ratio * Math.sin(t), y: cy + ay * Math.cos(t) + ax * ratio * Math.sin(t) });
    const firstPoint = point(start);
    let prev = firstPoint;
    for (let i = 1; i <= n; i++) {
      const next = full && i === n ? firstPoint : point(start + sweep * i / n);
      if (![prev.x, prev.y, next.x, next.y].every(Number.isFinite)) throw new Error("DXF ELLIPSE: координаты слишком велики");
      result.lines.push({ x1: prev.x, y1: prev.y, x2: next.x, y2: next.y });
      prev = next;
    }
    result.warnings.push("ELLIPSE импортирован отрезками с допуском 0,1 мм");
  } else if (ent.type === "SPLINE") {
    parseSpline(ent, first, result, segmentBudget);
  } else if (ent.type === "LWPOLYLINE") {
    // Широкая полилиния — не тонкая линия и не замкнутый контур её границы.
    if (!zeroCodes(ent, [40, 41, 43])) {
      result.skipped.push("LWPOLYLINE(ширина)");
      return;
    }
    const vertices: Array<{ x: number; y: number; bulge: number }> = [];
    for (const [code, value] of ent.pairs) {
      if (code === 10) vertices.push({ x: dxfNumber(value), y: NaN, bulge: 0 });
      else if (code === 20 && vertices.length) vertices[vertices.length - 1].y = dxfNumber(value);
      else if (code === 42 && vertices.length) vertices[vertices.length - 1].bulge = dxfNumber(value);
    }
    const flags = ent.codes.has(70) ? first(70) : 0;
    if (!Number.isInteger(flags)) {
      result.skipped.push("LWPOLYLINE(флаги)");
      return;
    }
    const closed = (flags & 1) === 1;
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
  const result: DxfParseResult = { lines: [], circles: [], arcs: [], splines: [], skipped: [], warnings: [], entities: 0, units: null };
  const rows = text.split(/\r\n|\r|\n/);
  if (rows.length < 4) throw new Error("Не удалось прочитать DXF: файл слишком короткий");

  // Первый проход позволяет учесть HEADER независимо от его положения в файле.
  let header = false, sectionPending = false, unitsPending = false;
  let unitsCode: number | null = null;
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number(rows[i].trim()), value = rows[i + 1].trim();
    if (code === 0 && value === "SECTION") { sectionPending = true; continue; }
    if (code === 0 && value === "ENDSEC") { if (unitsPending) throw new Error("DXF: отсутствует значение $INSUNITS"); header = false; unitsPending = false; continue; }
    if (sectionPending && code === 2) { header = value === "HEADER"; sectionPending = false; continue; }
    if (!header) continue;
    if (code === 9) { if (unitsPending) throw new Error("DXF: отсутствует значение $INSUNITS"); unitsPending = value === "$INSUNITS"; continue; }
    if (unitsPending && code === 70) {
      const parsed = dxfNumber(value);
      if (!value || !Number.isInteger(parsed) || !Object.hasOwn(UNITS, parsed)) throw new Error(`DXF: неизвестные единицы $INSUNITS: ${value}`);
      if (unitsCode !== null && unitsCode !== parsed) throw new Error("DXF: противоречивые значения $INSUNITS");
      unitsCode = parsed;
      unitsPending = false;
    }
  }
  if (unitsPending) throw new Error("DXF: отсутствует значение $INSUNITS");
  const scale = UNITS[unitsCode ?? 0][1];
  result.units = unitsCode === null || unitsCode === 0 ? null : UNITS[unitsCode][0];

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
      const flags = dxfNumber(current.codes.get(70)?.[0] ?? "0");
      polyline = { flags, vertices: [], invalid: !modelVisibleEntity(current) || !Number.isInteger(flags) || (flags & (2 | 4 | 8 | 16 | 32 | 64)) !== 0 || !planarEntity(current, [30, 38]) || !zeroCodes(current, [40, 41]) };
      result.entities++;
    } else if (current?.type === "VERTEX" && polyline) {
      const flags = dxfNumber(current.codes.get(70)?.[0] ?? "0");
      const x = current.codes.get(10)?.[0], y = current.codes.get(20)?.[0];
      const z = dxfNumber(current.codes.get(30)?.[0] ?? "0");
      if (!modelVisibleEntity(current) || !Number.isInteger(flags) || (flags & (1 | 2 | 8 | 16 | 32 | 64 | 128)) !== 0 || !Number.isFinite(z) || z !== 0 || x === undefined || y === undefined || !zeroCodes(current, [40, 41])) polyline.invalid = true;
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
        if (inEntities) throw new Error("DXF: секция ENTITIES не завершена");
        awaitingSectionName = true;
        continue;
      }
      if (value === "ENDSEC") {
        flush();
        finishPolyline(false);
        inEntities = false;
        continue;
      }
      if (value === "EOF") {
        if (inEntities) throw new Error("DXF: секция ENTITIES не завершена");
        break;
      }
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
      // Bulge (42) и углы (50/51) безразмерны; координаты и радиус масштабируются.
      const dimensional = (code >= 10 && code <= 18) || (code >= 20 && code <= 28) || (code >= 30 && code <= 38) ||
        (code === 40 && current.type !== "ELLIPSE" && current.type !== "SPLINE");
      let stored = value;
      if (dimensional && scale !== 1 && value !== "") {
        const number = dxfNumber(value);
        if (Number.isFinite(number)) {
          const converted = number * scale;
          if (!Number.isFinite(converted)) throw new Error("DXF: координаты слишком велики после пересчёта в миллиметры");
          stored = String(converted);
        }
      }
      current.pairs.push([code, stored]);
      const list = current.codes.get(code);
      if (list) list.push(stored);
      else current.codes.set(code, [stored]);
    }
  }
  if (inEntities) throw new Error("DXF: секция ENTITIES не завершена");
  flush();
  finishPolyline(false);

  if (result.entities === 0) {
    throw new Error("Не удалось прочитать DXF: секция ENTITIES пуста или файл не в формате DXF");
  }
  return result;
}
