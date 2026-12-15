/**
 * @mechcraft/feature-graph — граф зависимостей параметрических операций.
 *
 * Логика истории построения (порядок, зависимости, циклы, подавление),
 * а не вычисление геометрии. См. docs/FEATURE_GRAPH.md.
 */

export type FeatureKind = string;

export interface FeatureNode {
  id: string;
  kind: FeatureKind;
  label: string;
  parameters: Record<string, number | string | boolean>;
  dependsOn: string[];
  suppressed: boolean;
}

export interface FeatureGraph {
  nodes: FeatureNode[];
}

export type IssueCode =
  | "duplicate-id"
  | "missing-dependency"
  | "cycle"
  | "invalid-parameter"
  | "removal-blocked";

export interface GraphIssue {
  code: IssueCode;
  message: string;
  featureId?: string;
}

export interface EvaluateResult {
  valid: boolean;
  issues: GraphIssue[];
  /** Стабильный топологический порядок (без подавлённых узлов). */
  order: string[];
  suppressed: string[];
}

export function createFeatureGraph(): FeatureGraph {
  return { nodes: [] };
}

/** Добавляет узел (чистая функция: возвращает новый граф). */
export function addFeature(graph: FeatureGraph, node: FeatureNode): FeatureGraph {
  return { nodes: [...graph.nodes, { ...node, dependsOn: [...node.dependsOn] }] };
}

export interface RemoveResult {
  graph: FeatureGraph;
  removed: boolean;
  reason?: string;
}

/** Удаление с защитой: нельзя удалить узел, на который ссылаются другие. */
export function removeFeature(graph: FeatureGraph, id: string): RemoveResult {
  const target = graph.nodes.find(n => n.id === id);
  if (!target) {
    return { graph, removed: false, reason: `Операция ${id} не найдена` };
  }
  const dependents = graph.nodes.filter(n => n.dependsOn.includes(id));
  if (dependents.length > 0) {
    return {
      graph,
      removed: false,
      reason: `Нельзя удалить: от операции зависят ${dependents.map(d => d.id).join(", ")}`
    };
  }
  return { graph: { nodes: graph.nodes.filter(n => n.id !== id) }, removed: true };
}

/** Подавление/восстановление узла без его удаления (история параметрическая). */
export function suppressFeature(
  graph: FeatureGraph,
  id: string,
  suppressed: boolean
): FeatureGraph {
  return {
    ...graph,
    nodes: graph.nodes.map(n => (n.id === id ? { ...n, suppressed } : n))
  };
}

export function updateParameters(
  graph: FeatureGraph,
  id: string,
  parameters: Record<string, number | string | boolean>
): FeatureGraph {
  return {
    nodes: graph.nodes.map(n =>
      n.id === id ? { ...n, parameters: { ...n.parameters, ...parameters } } : n
    )
  };
}

export interface MoveResult {
  graph: FeatureGraph;
  moved: boolean;
  reason?: string;
}

/** Достижим ли to из from по рёбрам dependsOn (транзитивное замыкание). */
function isReachable(graph: FeatureGraph, from: string, to: string): boolean {
  if (from === to) return true;
  const seen = new Set<string>([from]);
  const stack = [from];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    const node = graph.nodes.find(n => n.id === cur);
    for (const dep of node?.dependsOn ?? []) {
      if (dep === to) return true;
      if (!seen.has(dep)) {
        seen.add(dep);
        stack.push(dep);
      }
    }
  }
  return false;
}

/**
 * Переставляет узел на одну позицию вверх/вниз в порядке истории (offset
 * −1/+1). Перестановка запрещена, если узлы связаны зависимостью прямо
 * или транзитивно — иначе нарушился бы порядок построения. Порядок узлов
 * в массиве — порядок оценки независимых шагов (tie-break топосортировки).
 */
export function moveFeature(
  graph: FeatureGraph,
  id: string,
  offset: 1 | -1
): MoveResult {
  const idx = graph.nodes.findIndex(n => n.id === id);
  if (idx < 0) {
    return { graph, moved: false, reason: `Операция ${id} не найдена` };
  }
  const target = idx + offset;
  if (target < 0) {
    return { graph, moved: false, reason: "Шаг уже в начале истории" };
  }
  if (target >= graph.nodes.length) {
    return { graph, moved: false, reason: "Шаг уже в конце истории" };
  }
  const neighbor = graph.nodes[target];
  if (isReachable(graph, id, neighbor.id) || isReachable(graph, neighbor.id, id)) {
    return {
      graph,
      moved: false,
      reason: `Шаги «${neighbor.label}» и «${graph.nodes[idx].label}» связаны зависимостью — порядок менять нельзя`
    };
  }
  const nodes = [...graph.nodes];
  const moving = { ...nodes[idx], dependsOn: [...nodes[idx].dependsOn] };
  nodes[idx] = { ...nodes[target], dependsOn: [...nodes[target].dependsOn] };
  nodes[target] = moving;
  return { graph: { nodes }, moved: true };
}

/**
 * Вставляет узел после afterId (или в конец истории, если afterId не задан
 * либо не найден). Новый узел добавляется без проверки зависимостей —
 * их корректность (отсутствие циклов) контролирует evaluateFeatureGraph.
 */
export function insertFeature(
  graph: FeatureGraph,
  node: FeatureNode,
  afterId?: string
): FeatureGraph {
  const copy = { ...node, dependsOn: [...node.dependsOn] };
  const idx = afterId ? graph.nodes.findIndex(n => n.id === afterId) : -1;
  if (idx < 0) return { nodes: [...graph.nodes, copy] };
  const nodes = [...graph.nodes];
  nodes.splice(idx + 1, 0, copy);
  return { nodes };
}

export function evaluateFeatureGraph(graph: FeatureGraph): EvaluateResult {
  const issues: GraphIssue[] = [];
  const ids = new Set<string>();

  // Дубликаты
  for (const node of graph.nodes) {
    if (ids.has(node.id)) {
      issues.push({ code: "duplicate-id", message: `Дубликат id операции: ${node.id}`, featureId: node.id });
    }
    ids.add(node.id);
  }

  // Зависимости и параметры
  for (const node of graph.nodes) {
    for (const dep of node.dependsOn) {
      if (!ids.has(dep)) {
        issues.push({
          code: "missing-dependency",
          message: `Операция ${node.id} ссылается на несуществующую ${dep}`,
          featureId: node.id
        });
      }
    }
    for (const [key, value] of Object.entries(node.parameters)) {
      if (typeof value === "number" && !Number.isFinite(value)) {
        issues.push({
          code: "invalid-parameter",
          message: `Операция ${node.id}: параметр ${key} не является конечным числом`,
          featureId: node.id
        });
      }
    }
  }

  // Стабильная топологическая сортировка (Kahn, tie-break по порядку добавления)
  const order: string[] = [];
  const suppressed: string[] = [];
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const node of graph.nodes) {
    indegree.set(node.id, 0);
    dependents.set(node.id, []);
  }
  for (const node of graph.nodes) {
    for (const dep of node.dependsOn) {
      if (!ids.has(dep) || dep === node.id) continue;
      indegree.set(node.id, (indegree.get(node.id) ?? 0) + 1);
      dependents.get(dep)?.push(node.id);
    }
  }
  const queue = graph.nodes.filter(n => (indegree.get(n.id) ?? 0) === 0).map(n => n.id);
  while (queue.length > 0) {
    const id = queue.shift() as string;
    const node = graph.nodes.find(n => n.id === id);
    if (node?.suppressed) {
      suppressed.push(id);
    } else {
      order.push(id);
    }
    for (const child of dependents.get(id) ?? []) {
      const next = (indegree.get(child) ?? 1) - 1;
      indegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }
  if (order.length + suppressed.length < ids.size) {
    const remaining = graph.nodes
      .filter(n => !order.includes(n.id) && !suppressed.includes(n.id))
      .map(n => n.id);
    issues.push({
      code: "cycle",
      message: `Обнаружен цикл зависимостей: ${remaining.join(", ")}`
    });
  }

  return { valid: issues.length === 0, issues, order, suppressed };
}

// --- Массивы операций (линейный/круговой) ---

/** Петля-инструмент массива (совместима с ProfileLoop ядра). */
export type PatternLoop =
  | { kind: "polygon"; points: Array<[number, number]> }
  | { kind: "circle"; center: [number, number]; r: number };

export interface PatternInstance {
  loop: PatternLoop;
  depth: number;
}

export interface ResolvedPatternSource {
  loops: PatternLoop[];
  depth: number;
}

function patternNum(
  p: Record<string, number | string | boolean>,
  key: string,
  def: number
): number {
  const v = Number(p[key]);
  return Number.isFinite(v) ? v : def;
}

export interface PatternParams {
  source: string;
  kind: "linear" | "circular";
  dx: number;
  dy: number;
  cx: number;
  cy: number;
  angleDeg: number;
  count: number;
  skip: number[];
}

/** Разбор параметров узла kind=pattern (count нормализуется в 2..200). */
export function patternParamsOf(node: FeatureNode): PatternParams {
  const p = node.parameters ?? {};
  const count = Math.max(2, Math.min(200, Math.round(patternNum(p, "count", 3))));
  const skipRaw = String(p.skip ?? "");
  const skip = skipRaw
    .split(",")
    .map(part => parseInt(part.trim(), 10))
    .filter(n => Number.isFinite(n) && n >= 1 && n < count);
  return {
    source: String(p.source ?? ""),
    kind: p.kind === "circular" ? "circular" : "linear",
    dx: patternNum(p, "dx", 12),
    dy: patternNum(p, "dy", 0),
    cx: patternNum(p, "cx", 0),
    cy: patternNum(p, "cy", 0),
    angleDeg: patternNum(p, "angleDeg", 90),
    count,
    skip
  };
}

/** Трансформация петли для экземпляра i (1..count-1). */
export function transformPatternLoop(
  loop: PatternLoop,
  params: PatternParams,
  i: number
): PatternLoop {
  if (params.kind === "linear") {
    const tx = params.dx * i;
    const ty = params.dy * i;
    return loop.kind === "circle"
      ? { kind: "circle", center: [loop.center[0] + tx, loop.center[1] + ty], r: loop.r }
      : {
          kind: "polygon",
          points: loop.points.map(([x, y]) => [x + tx, y + ty] as [number, number])
        };
  }
  const rad = (params.angleDeg * i * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rot = ([x, y]: [number, number]): [number, number] => [
    params.cx + (x - params.cx) * cos - (y - params.cy) * sin,
    params.cy + (x - params.cx) * sin + (y - params.cy) * cos
  ];
  return loop.kind === "circle"
    ? { kind: "circle", center: rot(loop.center), r: loop.r }
    : { kind: "polygon", points: loop.points.map(rot) };
}

/**
 * Разворачивает активные узлы kind=pattern в экземпляры-инструменты.
 * resolveSource(id) возвращает петли источника (отверстие/вырез) и его
 * глубину или null (источник подавлен/не найден). Исходный экземпляр (№0)
 * уже применён источником — массив добавляет №1..count-1; skip исключает
 * номера экземпляров.
 */
export function expandPatternNodes(
  nodes: FeatureNode[],
  resolveSource: (sourceId: string) => ResolvedPatternSource | null
): PatternInstance[] {
  const out: PatternInstance[] = [];
  for (const node of nodes) {
    if (node.kind !== "pattern" || node.suppressed) continue;
    const params = patternParamsOf(node);
    const src = resolveSource(params.source);
    if (!src) continue;
    for (let i = 1; i < params.count; i++) {
      if (params.skip.includes(i)) continue;
      for (const loop of src.loops) {
        out.push({ loop: transformPatternLoop(loop, params, i), depth: src.depth });
      }
    }
  }
  return out;
}
