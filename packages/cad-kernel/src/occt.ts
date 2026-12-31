/// <reference path="./opencascade.d.ts" />
/**
 * OCCT/WASM-движок (opencascade.js, LGPL-2.1) — скругления, STEP, 3D-операции.
 *
 * Инициализация асинхронная (initOcct), дальше вызовы синхронные:
 * wasm-вызовы блокирующие. В Node (geometry-check) пакет грузится из dist/
 * с wasmBinary; в браузере — через index.js (URL ассета от Vite).
 *
 * Все объекты embind проходят через коллектор trash и удаляются после сборки —
 * иначе wasm-куча растёт при каждой пересборке.
 */
import type { MeshData } from "./index";

type Occt = Record<string, any>;
type TrashFn = <U extends { delete?: () => void }>(obj: U) => U;

let oc: Occt | null = null;
let initPromise: Promise<boolean> | null = null;

export function occtReady(): boolean {
  return oc !== null;
}

/** Доступ к загруженному модулю embind (интроспекция, отладка). */
export function occtModule(): Occt | null {
  return oc;
}

/** Признак живого модуля: embind-привязки реально зарегистрированы. */
function occtModuleValid(m: Occt | null): boolean {
  return (
    m !== null &&
    typeof (m as unknown as Record<string, unknown>).BRepPrimAPI_MakeBox_1 === "function"
  );
}

/** Ленивая идемпотентная инициализация OCCT. false = движок недоступен. */
export function initOcct(): Promise<boolean> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    // Первая загрузка glue в Node бывает без embind-привязок (flaky-инициализация
    // embind) — геометрия не строится. Валидируем результат и перезагружаем.
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const g = globalThis as Record<string, any>;
        const isNode =
          typeof g.process?.versions?.node === "string" && typeof g.window === "undefined";
        if (isNode) {
        const fsSpec = "node:fs";
        const pathSpec = "node:path";
        const urlSpec = "node:url";
        const fs = (await import(/* @vite-ignore */ fsSpec)) as any;
        const path = (await import(/* @vite-ignore */ pathSpec)) as any;
        const { pathToFileURL } = (await import(/* @vite-ignore */ urlSpec)) as any;
        g.__occtNodeFs = fs;
        g.__occtNodePath = path;
        const root: string = g.process.cwd();
        const glue = path.resolve(root, "node_modules/opencascade.js/dist/opencascade.wasm.js");
        const wasm = path.resolve(root, "node_modules/opencascade.js/dist/opencascade.wasm.wasm");
        const mod = (await import(/* @vite-ignore */ pathToFileURL(glue).href)) as {
          default: (o: unknown) => Promise<Occt>;
        };
        oc = await mod.default({ wasmBinary: fs.readFileSync(wasm) });
      } else {
        const { initOpenCascade } = await import("opencascade.js");
        oc = (await initOpenCascade()) as Occt;
      }
        if (!occtModuleValid(oc)) {
          oc = null;
          throw new Error("glue загружен без embind-привязок");
        }
        return true;
        } catch (err) {
          (globalThis as Record<string, any>).console?.warn?.(
            "[occt] инициализация не удалась (попытка " + attempt + "):",
            err instanceof Error ? err.message : err
          );
          oc = null;
          initPromise = null;
          if (attempt === 3) return false;
        }
      }
      return false;
    })();
    return initPromise;
  }

type Ring = Array<[number, number]>;

function signedArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

/**
 * Спецификация базового тела: призма (выдавливание) или тело вращения.
 */
type BodySpec =
  | { kind: "prism"; rings: Ring[]; depth: number; cutDepth?: number; cutDepths?: number[] }
  | { kind: "revolve"; rings: Ring[]; axis: "x" | "y"; angleDeg: number; cutDepths?: number[] }
  | { kind: "loft"; sections: Array<{ ring: Ring; z: number }> };

/**
 * Общий конвейер: строит OCCT-форму (базовое тело [−] вырезы [+] скругление
 * всех рёбер) и отдаёт её в callback; всё созданное удаляется в finally.
 * Кольца CCW; отверстия добавляются развёрнутыми.
 */
function occtBuildWith<R>(
  spec: BodySpec,
  cutRings: Ring[][] | null,
  fillet: number,
  chamfer: number,
  fn: (O: Occt, T: TrashFn, shape: any) => R,
  filletEdges?: number[] | null,
  filletEdgeRadii?: number[] | null
): R {
  const O = oc;
  if (!O) throw new Error("OCCT-движок не загружен");
  const trash: Array<{ delete?: () => void }> = [];
  const T: TrashFn = obj => {
    if (obj) trash.push(obj);
    return obj;
  };
  const ccw = (ring: Ring): Ring => (signedArea(ring) >= 0 ? ring : ([...ring].reverse() as Ring));
  const pnt = (x: number, y: number, z: number): any => T(new O.gp_Pnt_3(x, y, z));
  // Индексы перегрузок gp_Vec различаются между Node- и браузерной сборкой glue.
  const mkVec = (x: number, y: number, z: number): any => {
    for (const idx of [1, 4, 2, 3, 5, 6]) {
      const C = O[`gp_Vec_${idx}`];
      if (typeof C !== "function") continue;
      try {
        const v = T(new C(x, y, z));
        if (typeof v.X === "function" && v.X() === x && v.Y() === y && v.Z() === z) {
          return v;
        }
        v.delete?.();
      } catch {
        /* пробуем следующий индекс */
      }
    }
    throw new Error("gp_Vec: не удалось построить вектор");
  };

  const makeWire = (ring: Ring, z: number): any => {
    const r = ccw(ring);
    const wmk = T(new O.BRepBuilderAPI_MakeWire_1());
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[i];
      const b = r[(i + 1) % n];
      const emk = T(new O.BRepBuilderAPI_MakeEdge_3(pnt(a[0], a[1], z), pnt(b[0], b[1], z)));
      if (!emk.IsDone()) throw new Error("Не удалось построить ребро контура");
      const edge = T(emk.Edge());
      let added = false;
      for (const add of ["Add_1", "Add"]) {
        try {
          wmk[add](edge);
          added = true;
          break;
        } catch {
          /* пробуем следующую перегрузку */
        }
      }
      if (!added) throw new Error("Не удалось собрать контур (wire)");
    }
    if (!wmk.IsDone()) throw new Error("Контур не замкнулся");
    return T(wmk.Wire());
  };

  const makeFace = (outerRing: Ring, holeRings: Ring[], z: number): any => {
    const pln = T(new O.gp_Pln_3(pnt(0, 0, z), T(new O.gp_Dir_4(0, 0, 1))));
    const fmk = T(new O.BRepBuilderAPI_MakeFace_3(pln));
    fmk.Add(makeWire(outerRing, z));
    for (const hole of holeRings) {
      // Отверстие добавляется развёрнутым относительно внешнего контура.
      const wire = makeWire(hole, z);
      fmk.Add(T(O.TopoDS.Wire_1(T(wire.Reversed()))));
    }
    if (!fmk.IsDone()) throw new Error("Не удалось построить грань профиля");
    return T(fmk.Face());
  };

  const appendToList = (list: any, shape: any): void => {
    for (const m of ["Append_1", "Append"]) {
      try {
        list[m](shape);
        return;
      } catch {
        /* пробуем следующую перегрузку */
      }
    }
    throw new Error("TopTools_ListOfShape: не удалось добавить форму");
  };

  // Сборка выреза: бинарный конструктор либо SetArguments/SetTools —
  // индексы перегрузок различаются между Node- и браузерной сборкой glue.
  const cutShapes = (a: any, b: any): any => {
    for (const idx of [1, 2]) {
      const C = O[`BRepAlgoAPI_Cut_${idx}`];
      if (typeof C !== "function") continue;
      try {
        const c = T(new C(a, b));
        c.Build();
        if (c.IsDone()) return T(c.Shape());
      } catch {
        /* пробуем следующий путь */
      }
    }
    const cut = T(new O.BRepAlgoAPI_Cut_1());
    const args = T(new O.TopTools_ListOfShape_1());
    const tools = T(new O.TopTools_ListOfShape_1());
    appendToList(args, a);
    appendToList(tools, b);
    cut.SetArguments(args);
    cut.SetTools(tools);
    cut.Build();
    if (!cut.IsDone()) throw new Error("Операция выреза не выполнилась (OCCT)");
    return T(cut.Shape());
  };

  // Есть ли в форме грани (пустой результат выреза — раньше ронял мешалку wasm).
  const hasFaces = (shape: any): boolean => {
    const e = T(
      new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_FACE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    return e.More();
  };

  const makePrism = (face: any, h: number): any => {
    const vec = mkVec(0, 0, h);
    // Canonize=true: стены призмы становятся Geom_Plane, а не
    // SurfaceOfLinearExtrusion — иначе IGES-писатель пишет их типом 122,
    // который ридер OCCT не переводит в грани (roundtrip терял 4 стены).
    const pmk = T(new O.BRepPrimAPI_MakePrism_1(face, vec, false, true));
    if (!pmk.IsDone()) throw new Error("Не удалось выполнить выдавливание (OCCT)");
    return T(pmk.Shape());
  };

  // Вращение грани вокруг оси эскиза (радианы; частичный угол — с крышками).
  const makeRevol = (face: any, axis: "x" | "y", angleDeg: number): any => {
    const dir = T(new O.gp_Dir_4(axis === "y" ? 0 : 1, axis === "y" ? 1 : 0, 0));
    const ax = T(new O.gp_Ax1_2(pnt(0, 0, 0), dir));
    const mk = T(new O.BRepPrimAPI_MakeRevol_1(face, ax, (angleDeg * Math.PI) / 180, false));
    mk.Build();
    if (!mk.IsDone()) throw new Error("Не удалось выполнить вращение (OCCT)");
    return T(mk.Shape());
  };

  try {
    //1а. Лофт: переход между двумя проволоками (ThruSections, ruled)
    if (spec.kind === "loft") {
      if (spec.sections.length < 2) {
        throw new Error("Лофт: нужно минимум два сечения");
      }
      const loft = T(new O.BRepOffsetAPI_ThruSections(true, true, 1e-6));
      for (const sec of spec.sections) {
        loft.AddWire(makeWire(sec.ring, sec.z));
      }
      loft.Build();
      if (typeof loft.IsDone === "function" && !loft.IsDone()) {
        throw new Error("Лофт: OCCT не смог построить переход между контурами");
      }
      // Shape() — результат (solid); FirstShape() в этой сборке отдаёт
      // мусорную обёртку (проверено: ShapeType() → ctor-объект)
      const base = T(loft.Shape());
      // Тесселяция прямо в callback (вырезы/скругления для лофта не применяются)
      return fn(O, T, base);
    }
    //1. Базовое тело из профиля в z=0
    const rings = spec.rings;
    const outer = rings[0];
    const holes = rings.slice(1);
    if (!outer || outer.length < 3) {
      throw new Error(
        spec.kind === "prism"
          ? "Нет замкнутого контура для выдавливания"
          : "Нет замкнутого контура для вращения"
      );
    }
    const face = makeFace(outer, holes, 0);
    let shape: any;
    if (spec.kind === "prism") {
      if (!(spec.depth > 0)) throw new Error("Глубина должна быть больше нуля");
      shape = makePrism(face, spec.depth);
    } else {
      if (!Number.isFinite(spec.angleDeg) || spec.angleDeg <= 0 || spec.angleDeg > 360) {
        throw new Error("Угол вращения: от 0.1° до 360°");
      }
      shape = makeRevol(face, spec.axis, spec.angleDeg);
    }

    //2. Вырезы: инструменты насквозь вдоль Z (для вращения Z-диапазон
    //    покрывает весь корпус: ±(макс. радиус профиля +1))
    if (cutRings && cutRings.length > 0) {
      // Для вращения инструмент покрывает весь корпус: ±(макс. радиус + 1).
      let revolveZ = -1;
      let revolveH = 0;
      if (spec.kind !== "prism") {
        let maxR = 0;
        for (const ring of spec.rings) {
          for (const [x, y] of ring) {
            const r = spec.axis === "y" ? Math.abs(x) : Math.abs(y);
            if (r > maxR) maxR = r;
          }
        }
        revolveZ = -(maxR + 1);
        revolveH = 2 * (maxR + 1);
      }
      for (let ti = 0; ti < cutRings.length; ti++) {
        const toolRings = cutRings[ti];
        let toolZ: number;
        let toolH: number;
        if (spec.kind === "prism") {
          // Глубина инструмента: cutDepths[ti] (отверстия со своей глубиной)
          // или общий cutDepth. 0/≥ depth — сквозь; >0 и < depth — карман
          // от (depth−cd) вверх с заходом над верхом.
          const cd = spec.cutDepths ? spec.cutDepths[ti] ?? 0 : spec.cutDepth ?? 0;
          const blind = cd > 0 && cd < spec.depth;
          toolZ = blind ? spec.depth - cd : -1;
          toolH = blind ? cd + 1 : spec.depth + 2;
        } else {
          // Карман при вращении: глубина cd ровно от плоскости эскиза (z=0) в
          // сторону материала — ось x уводит тело в +z, ось y в −z (направление
          // обхода BRepPrimAPI_MakeRevol вокруг +x/+y). При частичном угле
          // плоскость эскиза — реальная грань: заход 1 мм за неё (в пустоту)
          // даёт чистый булев разрез. При 360° плоскость эскиза — экватор
          // внутри материала, захода нет: инструмент строго [0, cd] / [−cd, 0].
          const cd = spec.kind === "revolve" ? spec.cutDepths?.[ti] ?? 0 : 0;
          if (cd > 0) {
            const full = Math.abs(spec.angleDeg - 360) < 1e-7;
            if (spec.axis === "y") {
              toolZ = -cd;
              toolH = full ? cd : cd + 1;
            } else {
              toolZ = full ? 0 : -1;
              toolH = full ? cd : cd + 1;
            }
          } else {
            toolZ = revolveZ;
            toolH = revolveH;
          }
        }
        const tool = makePrism(makeFace(toolRings[0], toolRings.slice(1), toolZ), toolH);
        shape = cutShapes(shape, tool);
        if (!hasFaces(shape)) {
          throw new Error("Вырез полностью удалил тело — измените контур выреза");
        }
      }
    }

    //3. Скругление рёбер. HasResult() у этой сборки OCCT ложный (false
    // даже при успехе) — опираемся на IsDone и успешный Shape().
    // Переменный радиус: filletEdgeRadii параллелен filletEdges — свой
    // радиус каждого выбранного ребра (Add(r, edge)); без радиусов — общий
    // fillet для выбранных (или всех рёбер).
    const hasEdgeRadii = Array.isArray(filletEdgeRadii) && filletEdgeRadii.length > 0;
    if (fillet > 0 || hasEdgeRadii) {
      const fil = T(new O.BRepFilletAPI_MakeFillet(shape, O.ChFi3d_FilletShape.ChFi3d_Rational));
      const exp = T(
        new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_EDGE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      const edgeList: any[] = [];
      while (exp.More()) {
        const edge = T(O.TopoDS.Edge_1(exp.Current()));
        // Вырожденные ребра (на оси вращения) не скругляются; обход дерева
        // посещает ребро по каждому из двух смежных вхождений — дедуп IsSame.
        if (!O.BRep_Tool.Degenerated(edge)) {
          let dup = false;
          for (const seen of edgeList) {
            if (edge.IsSame(seen)) {
              dup = true;
              break;
            }
          }
          if (!dup) edgeList.push(edge);
        }
        exp.Next();
      }
      // Выбор рёбер: индексы в порядке обхода TopExp_Explorer (детерминирован
      // для одинаковой сборки шейпа); null/пусто — все рёбра.
      let targets = edgeList;
      let targetRadii: number[] | null = null;
      if (filletEdges && filletEdges.length > 0) {
        for (const idx of filletEdges) {
          if (!Number.isInteger(idx) || idx < 0 || idx >= edgeList.length) {
            throw new Error(`Ребро ${idx} не существует (всего рёбер: ${edgeList.length})`);
          }
        }
        targets = filletEdges.map(idx => edgeList[idx]);
        if (hasEdgeRadii) {
          const radii = filletEdgeRadii as number[];
          if (radii.length !== filletEdges.length) {
            throw new Error(
              `Число радиусов (${radii.length}) должно совпадать с числом выбранных рёбер (${filletEdges.length})`
            );
          }
          for (let k = 0; k < radii.length; k++) {
            const r = radii[k];
            if (!Number.isFinite(r) || r <= 0 || r > 1e4) {
              throw new Error(`Радиус ребра ${filletEdges[k]}: от 0.1 до 10000 мм`);
            }
          }
          targetRadii = radii;
        }
      } else if (hasEdgeRadii) {
        throw new Error("Радиусы по рёбрам заданы без выбора рёбер — сначала выберите рёбра");
      }
      let edgeCount = 0;
      const tooBig = () =>
        new Error("Скругление не удалось: радиус слишком велик для этой геометрии");
      try {
        targets.forEach((edge, k) => {
          fil.Add_2(targetRadii ? targetRadii[k] : fillet, edge);
          edgeCount++;
        });
      } catch {
        throw tooBig();
      }
      if (edgeCount === 0) throw new Error("Нет рёбер для скругления");
      try {
        fil.Build();
        if (!fil.IsDone()) throw new Error("IsDone=false");
        shape = T(fil.Shape());
      } catch {
        throw tooBig();
      }
    } else if (chamfer > 0) {
      // Фаска всех рёбер: та же обходка, что у скругления; Add_2(dist, edge).
      const ch = T(new O.BRepFilletAPI_MakeChamfer(shape));
      const exp = T(
        new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_EDGE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      let edgeCount = 0;
      const tooBig = () =>
        new Error("Фаска не удалась: расстояние слишком велико для этой геометрии");
      try {
        while (exp.More()) {
          const edge = T(O.TopoDS.Edge_1(exp.Current()));
          if (O.BRep_Tool.Degenerated(edge)) {
            exp.Next();
            continue;
          }
          ch.Add_2(chamfer, edge);
          edgeCount++;
          exp.Next();
        }
      } catch {
        throw tooBig();
      }
      if (edgeCount === 0) throw new Error("Нет рёбер для фаски");
      try {
        ch.Build();
        if (!ch.IsDone()) throw new Error("IsDone=false");
        shape = T(ch.Shape());
      } catch {
        throw tooBig();
      }
    }

    return fn(O, T, shape);
  } finally {
    for (const obj of trash) {
      try {
        obj.delete?.();
      } catch {
        /* у уже удалённых — игнорируем */
      }
    }
  }
}

/**
 * Полилиния ребра: 24 точки по параметру кривой (для пикинга в 3D-виде).
 * Перегрузки конструктора BRepAdaptor_Curve различаются между сборками —
 * пробуем по индексам, как mkVec.
 */
function sampleEdgePolyline(
  O: Occt,
  T: TrashFn,
  edge: any
): Array<[number, number, number]> {
  let curve: any = null;
  for (const idx of [2, 1, 3]) {
    const C = (O as unknown as Record<string, unknown>)[`BRepAdaptor_Curve_${idx}`];
    if (typeof C !== "function") continue;
    try {
      curve = T(new (C as new (e: unknown) => unknown)(edge) as any);
      if (typeof (curve as any).FirstParameter === "function") break;
      curve = null;
    } catch {
      /* пробуем следующий индекс */
    }
  }
  if (!curve) {
    throw new Error("Выбор рёбер: движок не поддерживает обход кривых рёбер");
  }
  const first = curve.FirstParameter() as number;
  const last = curve.LastParameter() as number;
  const n = 24;
  const pts: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    const u = first + ((last - first) * i) / (n - 1);
    const p = T(curve.Value(u));
    pts.push([p.X(), p.Y(), p.Z()]);
  }
  return pts;
}

/**
 * Перечисление рёбер тела как полилиний (порядок = порядок обхода
 * TopExp_Explorer, тот же, что в скруглении). Вырожденные рёбра пропущены.
 * Используется UI для пикинга рёбер при выборе скругления.
 */
export function occtListEdgePolylines(
  spec: BodySpec,
  cutRings: Ring[][] | null
): Array<Array<[number, number, number]>> {
  return occtBuildWith(spec, cutRings, 0, 0, (O, T, shape) => {
    const exp = T(
      new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_EDGE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    const out: Array<Array<[number, number, number]>> = [];
    const seenEdges: any[] = [];
    while (exp.More()) {
      const edge = T(O.TopoDS.Edge_1(exp.Current()));
      if (!O.BRep_Tool.Degenerated(edge)) {
        // Тот же дедуп IsSame, что в скруглении: индексы совпадают.
        let dup = false;
        for (const seen of seenEdges) {
          if (edge.IsSame(seen)) {
            dup = true;
            break;
          }
        }
        if (!dup) {
          seenEdges.push(edge);
          out.push(sampleEdgePolyline(O, T, edge));
        }
      }
      exp.Next();
    }
    return out;
  });
}

/** Призма (выдавливание) → MeshData (тесселяция). */
export function occtBuildSolid(
  rings: Ring[],
  depth: number,
  cutRings: Ring[][] | null,
  fillet: number,
  cutDepth = 0,
  chamfer = 0,
  cutDepths?: number[],
  filletEdges?: number[] | null,
  filletEdgeRadii?: number[] | null
): MeshData {
  return occtBuildWith(
    { kind: "prism", rings, depth, cutDepth, cutDepths },
    cutRings,
    fillet,
    chamfer,
    occtTessellate,
    filletEdges,
    filletEdgeRadii
  );
}

/** Тело вращения → MeshData (тесселяция). */
export function occtBuildRevolveSolid(
  rings: Ring[],
  axis: "x" | "y",
  angleDeg: number,
  cutRings: Ring[][] | null,
  fillet: number,
  chamfer = 0,
  cutDepths?: number[] | null,
  filletEdges?: number[] | null,
  filletEdgeRadii?: number[] | null
): MeshData {
  return occtBuildWith(
    { kind: "revolve", rings, axis, angleDeg, cutDepths: cutDepths ?? undefined },
    cutRings,
    fillet,
    chamfer,
    occtTessellate,
    filletEdges,
    filletEdgeRadii
  );
}

function occtTessellate(O: Occt, T: TrashFn, shape: any): MeshData {
  //4. Тесселяция. Отклонение 0.01 мм: при 0.05 расщеплённые булевым разрезом
  //    куски цилиндрических граней (карманные вырезы на вращении) получали
  //    вырожденную триангуляцию — объём меша уходил на ~2-20 мм³ от BRep.
  T(new O.BRepMesh_IncrementalMesh_2(shape, 0.01, false, 0.3, false));
  const loc = T(new O.TopLoc_Location_1());
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const fexp = T(
    new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_FACE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (fexp.More()) {
    const face = T(O.TopoDS.Face_1(fexp.Current()));
    const handle = T(O.BRep_Tool.Triangulation(face, loc));
    const tri = handle && !handle.IsNull() ? handle.get() : null;
    if (tri) {
      const reversed = face.Orientation_1() === O.TopAbs_Orientation.TopAbs_REVERSED;
      const trsf = T(loc.Transformation());
      const base = positions.length / 3;
      const n = tri.NbNodes();
      // Гладкие нормали внутри грани, резкий шов между гранями.
      const acc: number[] = new Array(n * 3).fill(0);
      const pts: Array<[number, number, number]> = [];
      for (let i = 1; i <= n; i++) {
        const p = T(tri.Node(i));
        p.Transform(trsf);
        pts.push([p.X(), p.Y(), p.Z()]);
      }
      const triIdx: Array<[number, number, number]> = [];
      for (let i = 1; i <= tri.NbTriangles(); i++) {
        const tt = T(tri.Triangle(i));
        let a = tt.Value(1) - 1;
        let b = tt.Value(2) - 1;
        let c = tt.Value(3) - 1;
        if (reversed) {
          const tmp = b;
          b = c;
          c = tmp;
        }
        triIdx.push([a, b, c]);
        const [ax, ay, az] = pts[a];
        const [bx, by, bz] = pts[b];
        const [cx, cy, cz] = pts[c];
        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cx - ax;
        const e2y = cy - ay;
        const e2z = cz - az;
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        for (const vi of [a, b, c]) {
          acc[vi * 3] += nx;
          acc[vi * 3 + 1] += ny;
          acc[vi * 3 + 2] += nz;
        }
      }
      for (let i = 0; i < n; i++) {
        positions.push(pts[i][0], pts[i][1], pts[i][2]);
        const nx = acc[i * 3];
        const ny = acc[i * 3 + 1];
        const nz = acc[i * 3 + 2];
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-12) {
          normals.push(nx / len, ny / len, nz / len);
        } else {
          normals.push(0, 0, 1);
        }
      }
      for (const [a, b, c] of triIdx) {
        indices.push(base + a, base + b, base + c);
      }
    }
    fexp.Next();
  }
  if (indices.length === 0) throw new Error("OCCT: тело не удалось тесселировать");

  //5. Страховка: положительный объём (наружные нормали)
  let vol6 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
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
      ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  if (vol6 < 0) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const tmp = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = tmp;
    }
    for (let i = 0; i < normals.length; i += 3) {
      normals[i] = -normals[i];
      normals[i + 1] = -normals[i + 1];
      normals[i + 2] = -normals[i + 2];
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}

/**
 * Призма → текст STEP (ISO-10303-21, AP214, мм) через STEPControl_Writer.
 *
 * Нюанс этой сборки OCCT: STEPControl_Writer.Write() возвращает RetVoid и не
 * пишет файл — рабочий путь WS().WriteFile_1(path) (проверено: Done + файл).
 */
export function occtBuildStep(
  rings: Ring[],
  depth: number,
  cutRings: Ring[][] | null,
  fillet: number,
  cutDepth = 0,
  chamfer = 0,
  cutDepths?: number[],
  filletEdges?: number[] | null,
  filletEdgeRadii?: number[] | null
): string {
  return occtBuildWith(
    { kind: "prism", rings, depth, cutDepth, cutDepths },
    cutRings,
    fillet,
    chamfer,
    occtWriteStep,
    filletEdges,
    filletEdgeRadii
  );
}
/** Призма → текст IGES (S/G/D/P/T-секции) через IGESControl_Writer. */
export function occtBuildIges(
  rings: Ring[],
  depth: number,
  cutRings: Ring[][] | null,
  fillet: number,
  cutDepth = 0,
  chamfer = 0,
  cutDepths?: number[],
  filletEdges?: number[] | null,
  filletEdgeRadii?: number[] | null
): string {
  return occtBuildWith(
    { kind: "prism", rings, depth, cutDepth, cutDepths },
    cutRings,
    fillet,
    chamfer,
    occtWriteIges,
    filletEdges,
    filletEdgeRadii
  );
}
/** Тело вращения → текст IGES через IGESControl_Writer. */
export function occtBuildRevolveIges(
  rings: Ring[],
  axis: "x" | "y",
  angleDeg: number,
  cutRings: Ring[][] | null,
  fillet: number,
  chamfer = 0,
  filletEdges?: number[] | null,
  cutDepths?: number[] | null,
  filletEdgeRadii?: number[] | null
): string {
  return occtBuildWith(
    { kind: "revolve", rings, axis, angleDeg, cutDepths: cutDepths ?? undefined },
    cutRings,
    fillet,
    chamfer,
    occtWriteIges,
    filletEdges,
    filletEdgeRadii
  );
}
/** Тело вращения → текст STEP (ISO-10303-21, AP214, мм). */
export function occtBuildRevolveStep(
  rings: Ring[],
  axis: "x" | "y",
  angleDeg: number,
  cutRings: Ring[][] | null,
  fillet: number,
  chamfer = 0,
  filletEdges?: number[] | null,
  cutDepths?: number[] | null,
  filletEdgeRadii?: number[] | null
): string {
  return occtBuildWith(
    { kind: "revolve", rings, axis, angleDeg, cutDepths: cutDepths ?? undefined },
    cutRings,
    fillet,
    chamfer,
    occtWriteStep,
    filletEdges,
    filletEdgeRadii
  );
}
/** Лофт (N сечений с z-позициями) → текст STEP через ThruSections + STEPControl_Writer. */
export function occtBuildLoftStep(
  sections: Array<{ ring: Ring; z: number }>
): string {
  return occtBuildWith({ kind: "loft", sections }, null, 0, 0, occtWriteStep);
}

/** Лофт (N сечений с z-позициями) → текст IGES через ThruSections + IGESControl_Writer. */
export function occtBuildLoftIges(
  sections: Array<{ ring: Ring; z: number }>
): string {
  return occtBuildWith({ kind: "loft", sections }, null, 0, 0, occtWriteIges);
}

function occtWriteStep(O: Occt, T: TrashFn, shape: any): string {
  const writer = T(new O.STEPControl_Writer_1());
  const done = O.IFSelect_ReturnStatus.IFSelect_RetDone;
  const mode = O.STEPControl_StepModelType.STEPControl_AsIs;
  const st = writer.Transfer(shape, mode, null);
  if (st !== done) throw new Error("STEP: не удалось передать тело в модель");
  const wsHandle = T(writer.WS());
  const ws = wsHandle.get ? wsHandle.get() : wsHandle;
  // ВАЖНО: путь ≤10 символов — в этой сборке OCCT/std::string длинные
  // аргументы приходят в C++ с повреждённым буфером (UAF), файл уходит
  // в МУСОРНОЕ имя MEMFS. Короткие имена стабильны (пробы probe_len).
  const file = "/m.step";
  let wst: any = null;
  // Write() сломан в этой сборке; WriteFile_1 рабочий, остальные — запасные пути.
  for (const attempt of [
    () => ws.WriteFile_1(file),
    () => ws.WriteFile_2(file, null),
    () => ws.SendAll(file, null),
  ]) {
    try {
      wst = attempt();
      if (wst === done) break;
    } catch {
      /* следующий путь */
    }
  }
  if (wst !== done) throw new Error("STEP: не удалось записать файл");
  if (!O.FS.analyzePath(file).exists) {
    throw new Error("STEP: файл не записался (ошибка имени в OCCT)");
  }
  let text: string;
  try {
    text = O.FS.readFile(file, { encoding: "utf8" });
  } finally {
    try {
      O.FS.unlink(file);
    } catch {
      /* файла может не быть — не важно */
    }
  }
  if (typeof text !== "string" || !text.startsWith("ISO-10303-21")) {
    throw new Error("STEP: записан пустой или неверный файл");
  }
  return text;
}

/**
 * Тело → текст IGES через IGESControl_Writer.
 *
 * Нюансы этой сборки OCCT: у безымянного класса нет публичного конструктора
 * (работает IGESControl_Writer_1); Write_1 (ostream-вариант) unbound —
 * рабочий путь Write_2(path, false); путь ≤10 символов (UAF std::string),
 * как и у STEP.
 */
function occtWriteIges(O: Occt, T: TrashFn, shape: any): string {
  const writer = T(new O.IGESControl_Writer_1());
  if (writer.AddShape(shape) !== true) {
    throw new Error("IGES: не удалось добавить тело в модель");
  }
  writer.ComputeModel();
  // Короткое имя файла в MEMFS (правило ≤10 символов из-за UAF std::string).
  const file = "/m.iges";
  let ok = false;
  for (const attempt of [
    () => writer.Write_2(file, false),
    () => writer.Write_2(file, true),
  ]) {
    try {
      if (attempt() === true) {
        ok = true;
        break;
      }
    } catch {
      /* следующий путь */
    }
  }
  if (!ok) throw new Error("IGES: не удалось записать файл");
  if (!O.FS.analyzePath(file).exists) {
    throw new Error("IGES: файл не записался (ошибка имени в OCCT)");
  }
  let text: string;
  try {
    text = O.FS.readFile(file, { encoding: "utf8" });
  } finally {
    try {
      O.FS.unlink(file);
    } catch {
      /* файла может не быть — не важно */
    }
  }
  // Валидация по структуре IGES: секции S/G/D/P/T в 73-й колонке.
  const lines = text.split("\n");
  const hasSection = (flag: string) => lines.some(l => l.length >= 73 && l[72] === flag);
  if (typeof text !== "string" || text.length < 100 || !hasSection("S") || !hasSection("G") || !hasSection("T")) {
    throw new Error("IGES: записан пустой или неверный файл");
  }
  return text;
}


// ---------------------------------------------------------------------------
// Импорт STEP/IGES: текст файла → shape → меш / повторный экспорт
// ---------------------------------------------------------------------------

/** Коллектор + доступ к движку для разовых операций (импорт). */
function withOcct<R>(fn: (O: Occt, T: TrashFn) => R): R {
  const O = oc;
  if (!O) throw new Error("OCCT-движок не загружен");
  const trash: Array<{ delete?: () => void }> = [];
  const T: TrashFn = obj => {
    if (obj) trash.push(obj);
    return obj;
  };
  try {
    return fn(O, T);
  } finally {
    for (const obj of trash) {
      try {
        obj.delete?.();
      } catch {
        /* у уже удалённых — игнорируем */
      }
    }
  }
}

/** Текст STEP/IGES → TopoDS_Shape. Короткие имена файлов (≤10, UAF std::string). */
function occtImportShape(O: Occt, T: TrashFn, text: string, format: "step" | "iges"): any {
  const label = format.toUpperCase();
  if (typeof text !== "string" || text.length < 20) {
    throw new Error("Файл пуст или слишком мал для импорта");
  }
  const file = format === "iges" ? "/i.iges" : "/i.step";
  try {
    O.FS.writeFile(file, text);
  } catch {
    throw new Error(`${label}: не удалось прочитать файл`);
  }
  try {
    const rd =
      format === "iges" ? T(new O.IGESControl_Reader_1()) : T(new O.STEPControl_Reader_1());
    let st: any;
    try {
      // У STEP-ридера метод ReadFile (без суффикса), у IGES — ReadFile_1.
      st = typeof rd.ReadFile_1 === "function" ? rd.ReadFile_1(file) : rd.ReadFile(file);
    } catch {
      throw new Error(`${label}: файл не распознан`);
    }
    const done = O.IFSelect_ReturnStatus.IFSelect_RetDone;
    if (st !== done) {
      throw new Error(`${label}: файл не распознан`);
    }
    rd.TransferRoots();
    const shape = T(rd.OneShape());
    // Пустое тело нельзя тесселлять (wasm-краш) — проверяем наличие граней.
    const exp = T(
      new O.TopExp_Explorer_2(shape, O.TopAbs_ShapeEnum.TopAbs_FACE, O.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    let faces = 0;
    while (exp.More()) {
      faces++;
      exp.Next();
    }
    if (faces === 0) {
      throw new Error(`${label}: в файле нет тел (пустая геометрия)`);
    }
    return shape;
  } finally {
    try {
      O.FS.unlink(file);
    } catch {
      /* файла может не быть — не важно */
    }
  }
}

/** Текст STEP/IGES → меш (тесселяция OCCT). */
export function occtImportMeshText(text: string, format: "step" | "iges"): MeshData {
  return withOcct((O, T) => occtTessellate(O, T, occtImportShape(O, T, text, format)));
}

/** Импортированное тело → текст STEP/IGES (roundtrip-экспорт). */
/**
 * Меш OCCT-тесселяции → бинарный STL (мм, little-endian): 80-байтовый
 * заголовок, uint32 число треугольников, по 50 байт на треугольник
 * (нормаль + 3 вершины float32 + uint16 атрибут). Нормали — по граням.
 */
export function occtMeshToStl(
  mesh: MeshData,
  name = "MechCraft CAD 1.2 Parametric Core"
): Uint8Array {
  const idx = mesh.indices;
  const pos = mesh.positions;
  const nTri = Math.floor(idx.length / 3);
  const out = new ArrayBuffer(84 + nTri * 50);
  const dv = new DataView(out);
  const header = name.slice(0, 39);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, nTri, true);
  let off = 84;
  for (let t = 0; t < nTri; t++) {
    const a = idx[t * 3] * 3;
    const b = idx[t * 3 + 1] * 3;
    const c = idx[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    dv.setFloat32(off, nx, true);
    dv.setFloat32(off + 4, ny, true);
    dv.setFloat32(off + 8, nz, true);
    dv.setFloat32(off + 12, ax, true);
    dv.setFloat32(off + 16, ay, true);
    dv.setFloat32(off + 20, az, true);
    dv.setFloat32(off + 24, bx, true);
    dv.setFloat32(off + 28, by, true);
    dv.setFloat32(off + 32, bz, true);
    dv.setFloat32(off + 36, cx, true);
    dv.setFloat32(off + 40, cy, true);
    dv.setFloat32(off + 44, cz, true);
    dv.setUint16(off + 48, 0, true);
    off += 50;
  }
  return new Uint8Array(out);
}

/** Тесселяция солида → бинарный STL. */
/** Число с ≤6 знаками после точки, без хвостовых нулей (единый формат ASCII-STL). */
function stlAsciiNum(v: number): string {
  let s = v.toFixed(6);
  s = s.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}

/** Меш → ASCII-STL («solid … endfacet … endsolid») — читается текстовым редактором и диффами. */
export function occtMeshToStlAscii(
  mesh: MeshData,
  name = "MechCraft CAD 1.2 Parametric Core"
): Uint8Array {
  const idx = mesh.indices;
  const pos = mesh.positions;
  const nTri = Math.floor(idx.length / 3);
  const safe = name.replace(/[^\x20-\x7e]/g, " ").trim() || "mesh";
  const f = stlAsciiNum;
  const lines: string[] = [`solid ${safe}`];
  for (let t = 0; t < nTri; t++) {
    const a = idx[t * 3] * 3;
    const b = idx[t * 3 + 1] * 3;
    const c = idx[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    lines.push(`  facet normal ${f(nx)} ${f(ny)} ${f(nz)}`);
    lines.push("    outer loop");
    lines.push(`      vertex ${f(ax)} ${f(ay)} ${f(az)}`);
    lines.push(`      vertex ${f(bx)} ${f(by)} ${f(bz)}`);
    lines.push(`      vertex ${f(cx)} ${f(cy)} ${f(cz)}`);
    lines.push("    endloop");
    lines.push("  endfacet");
  }
  lines.push(`endsolid ${safe}`);
  return new TextEncoder().encode(lines.join("\n") + "\n");
}

function occtWriteStl(O: Occt, T: TrashFn, shape: any, ascii = false): Uint8Array {
  const mesh = occtTessellate(O, T, shape);
  return ascii ? occtMeshToStlAscii(mesh) : occtMeshToStl(mesh);
}

/** Призма → бинарный STL (все опции призмы: вырезы, скругления, фаски). */
export function occtBuildStl(
  rings: Ring[],
  depth: number,
  cutRings: Ring[][] | null,
  fillet: number,
  cutDepth = 0,
  chamfer = 0,
  cutDepths?: number[],
  filletEdges?: number[] | null,
  ascii = false,
  filletEdgeRadii?: number[] | null
): Uint8Array {
  return occtBuildWith(
    { kind: "prism", rings, depth, cutDepth, cutDepths },
    cutRings,
    fillet,
    chamfer,
    (O, T, shape) => occtWriteStl(O, T, shape, ascii),
    filletEdges,
    filletEdgeRadii
  );
}

/** Тело вращения → бинарный STL. */
export function occtBuildRevolveStl(
  rings: Ring[],
  axis: "x" | "y",
  angleDeg: number,
  cutRings: Ring[][] | null,
  fillet: number,
  chamfer = 0,
  filletEdges?: number[] | null,
  cutDepths?: number[] | null,
  ascii = false,
  filletEdgeRadii?: number[] | null
): Uint8Array {
  return occtBuildWith(
    { kind: "revolve", rings, axis, angleDeg, cutDepths: cutDepths ?? undefined },
    cutRings,
    fillet,
    chamfer,
    (O, T, shape) => occtWriteStl(O, T, shape, ascii),
    filletEdges,
    filletEdgeRadii
  );
}

/** Лофт (N сечений с z-позициями) → бинарный STL через ThruSections. */
export function occtBuildLoftStl(
  sections: Array<{ ring: Ring; z: number }>,
  ascii = false
): Uint8Array {
  return occtBuildWith(
    { kind: "loft", sections },
    null,
    0,
    0,
    (O, T, shape) => occtWriteStl(O, T, shape, ascii)
  );
}

export function occtExportImportedText(
  text: string,
  format: "step" | "iges",
  out: "step" | "iges"
): string {
  return withOcct((O, T) => {
    const shape = occtImportShape(O, T, text, format);
    return out === "step" ? occtWriteStep(O, T, shape) : occtWriteIges(O, T, shape);
  });
}

/** Импортированное тело (STEP/IGES-текст) → бинарный STL. */
export function occtExportImportedStl(
  text: string,
  format: "step" | "iges",
  ascii = false
): Uint8Array {
  return withOcct((O, T) => occtWriteStl(O, T, occtImportShape(O, T, text, format), ascii));
}
