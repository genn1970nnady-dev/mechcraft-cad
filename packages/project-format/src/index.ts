/**
 * @mechcraft/project-format — версионируемая схема документа .mcad (JSON).
 *
 * v1 — ранний формат foundation (только features, геометрия не сохранялась).
 * v2 — параметрическое ядро: эскизы (геометрия, ограничения, размеры)
 *      + граф операций. Миграция v1 → v2 выполняется при открытии.
 */

import type { Sketch } from "@mechcraft/sketch-solver";
import type { FeatureNode } from "@mechcraft/feature-graph";

export const PROJECT_SCHEMA = "mechcraft.project";
export const PROJECT_SCHEMA_VERSION = 2;

export interface ProjectDocument {
  name: string;
  createdWith: string;
}

export interface SketchDoc extends Sketch {
  id: string;
  name: string;
}

/** Настройки чертежа, сохраняемые вместе с проектом (опционально, v2). */
export interface DrawingSettings {
  baseView?: "front" | "back" | "left" | "right" | "top" | "bottom";
  iso?: boolean;
  scale?: number | null;
  /** Шероховатость Ra, мкм (ГОСТ 2.310); отсутствие — знак не рисуется. */
  ra?: number;
  /** Выносной элемент (ГОСТ 2.314): вкл., якорь (0 — центр, 1..N — отверстие), радиус и масштаб. */
  detailOn?: boolean;
  detailAnchor?: number;
  detailR?: number;
  detailMult?: 2 | 4;
  /** Спецификация (ГОСТ 2.106, упрощённая форма): вкл. и строки позиций. */
  bomOn?: boolean;
  bomRows?: Array<{ name: string; qty: number; note?: string }>;
  /** Технические требования (ГОСТ 2.316): вкл. и пункты (нумерация сквозная на листе). */
  techOn?: boolean;
  techItems?: string[];
}

export interface ProjectDoc {
  schema: typeof PROJECT_SCHEMA;
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  units: "mm";
  document: ProjectDocument;
  /** Код материала (например PLA), см. приложение. */
  material?: string;
  /** Настройки чертежа; отсутствие — настройки по умолчанию. */
  drawing?: DrawingSettings;
  sketches: SketchDoc[];
  features: FeatureNode[];
}

export interface ParsedProject {
  doc: ProjectDoc;
  /** Версия исходного файла, если выполнялась миграция. */
  migratedFrom?: number;
}

interface LegacyV1Feature {
  id: string;
  type: string;
  parameters: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function migrateV1(raw: Record<string, unknown>): ProjectDoc {
  const legacyFeatures = Array.isArray(raw.features) ? (raw.features as LegacyV1Feature[]) : [];
  const document = isRecord(raw.document) ? raw.document : {};
  const features: FeatureNode[] = legacyFeatures.map(f => {
    const params: Record<string, number | string | boolean> = {};
    let label = f.type;
    let dependsOn: string[] = [];
    let suppressed = false;
    for (const [key, value] of Object.entries(f.parameters ?? {})) {
      if (key === "label" && typeof value === "string") label = value;
      else if (key === "dependsOn" && typeof value === "string")
        dependsOn = value.split(",").map(s => s.trim()).filter(Boolean);
      else if (key === "suppressed" && typeof value === "boolean") suppressed = value;
      else if (typeof value === "number" || typeof value === "string" || typeof value === "boolean")
        params[key] = value;
    }
    // Legacy «body» (демо-куб foundation) мигрирует в операцию выдавливания.
    const isBody = f.type === "body";
    const depth = typeof params.depth === "number" ? params.depth : Number(params.depth);
    return {
      id: f.id,
      kind: isBody ? "extrude" : f.type,
      label,
      parameters: isBody
        ? { depth: Number.isFinite(depth) && depth > 0 ? depth : 12 }
        : params,
      dependsOn,
      suppressed
    };
  });
  return {
    schema: PROJECT_SCHEMA,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    units: "mm",
    document: {
      name: typeof document.name === "string" ? document.name : "Новый проект",
      createdWith: typeof document.createdWith === "string" ? document.createdWith : "MechCraft CAD"
    },
    sketches: [],
    features
  };
}

/** Разбирает JSON-документ проекта; для v1 выполняет миграцию. */
export function parseProject(text: string): ParsedProject {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Файл не является корректным JSON");
  }
  if (!isRecord(raw)) throw new Error("Ожидался объект проекта");
  if (raw.schema !== PROJECT_SCHEMA) throw new Error("Не файл проекта MechCraft CAD");

  const version = typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1;
  if (version > PROJECT_SCHEMA_VERSION)
    throw new Error(`Файл новее поддерживаемой схемы (v${version})`);

  if (version === 1) {
    return { doc: migrateV1(raw), migratedFrom: 1 };
  }

  const sketches: SketchDoc[] = [];
  if (Array.isArray(raw.sketches)) {
    for (const entry of raw.sketches) {
      if (!isRecord(entry)) continue;
      sketches.push({
        id: typeof entry.id === "string" ? entry.id : "sketch",
        name: typeof entry.name === "string" ? entry.name : "Эскиз",
        points: Array.isArray(entry.points) ? entry.points : [],
        lines: Array.isArray(entry.lines) ? entry.lines : [],
        circles: Array.isArray(entry.circles) ? entry.circles : [],
        arcs: Array.isArray(entry.arcs) ? entry.arcs : [],
        splines: Array.isArray(entry.splines) ? entry.splines : [],
        superellipses: Array.isArray(entry.superellipses) ? entry.superellipses : [],
        constraints: Array.isArray(entry.constraints) ? entry.constraints : []
      });
    }
  }
  const features: FeatureNode[] = [];
  if (Array.isArray(raw.features)) {
    for (const entry of raw.features) {
      if (!isRecord(entry)) continue;
      features.push({
        id: typeof entry.id === "string" ? entry.id : "feature",
        kind: typeof entry.kind === "string" ? entry.kind : "feature",
        label: typeof entry.label === "string" ? entry.label : "Операция",
        parameters: isRecord(entry.parameters) ? entry.parameters as Record<string, number | string | boolean> : {},
        dependsOn: Array.isArray(entry.dependsOn) ? entry.dependsOn.filter((d): d is string => typeof d === "string") : [],
        suppressed: entry.suppressed === true
      });
    }
  }
  const document = isRecord(raw.document) ? raw.document : {};
  return {
    doc: {
      schema: PROJECT_SCHEMA,
      schemaVersion: PROJECT_SCHEMA_VERSION,
      units: "mm",
      document: {
        name: typeof document.name === "string" ? document.name : "Новый проект",
        createdWith: typeof document.createdWith === "string" ? document.createdWith : "MechCraft CAD"
      },
      material: typeof raw.material === "string" ? raw.material : undefined,
      drawing: (() => {
        const d = isRecord(raw.drawing) ? raw.drawing : {};
        const out: DrawingSettings = {};
        const views = ["front", "back", "left", "right", "top", "bottom"] as const;
        if (views.includes(d.baseView as (typeof views)[number])) {
          out.baseView = d.baseView as DrawingSettings["baseView"];
        }
        if (d.iso === true) out.iso = true;
        if (d.scale === null || (typeof d.scale === "number" && Number.isFinite(d.scale))) {
          out.scale = d.scale as number | null;
        }
        if (typeof d.ra === "number" && Number.isFinite(d.ra) && d.ra > 0) {
          out.ra = d.ra;
        }
        if (d.detailOn === true) out.detailOn = true;
        if (typeof d.detailAnchor === "number" && Number.isFinite(d.detailAnchor) && d.detailAnchor >= 0) {
          out.detailAnchor = d.detailAnchor;
        }
        if (typeof d.detailR === "number" && Number.isFinite(d.detailR) && d.detailR >= 3) {
          out.detailR = Math.min(60, d.detailR);
        }
        if (d.detailMult === 4) out.detailMult = 4;
        else if (d.detailOn === true) out.detailMult = 2;
        if (d.bomOn === true) out.bomOn = true;
        if (Array.isArray(d.bomRows)) {
          const rows = d.bomRows
            .filter(isRecord)
            .map(r => ({
              name: typeof r.name === "string" ? r.name.trim().slice(0, 60) : "",
              qty:
                typeof r.qty === "number" && Number.isFinite(r.qty) && r.qty >= 1
                  ? Math.round(r.qty)
                  : 1,
              ...(typeof r.note === "string" && r.note.trim() ? { note: r.note.trim().slice(0, 30) } : {})
            }))
            .filter(r => r.name.length > 0)
            .slice(0, 12);
          if (rows.length > 0) out.bomRows = rows;
        }
        if (d.techOn === true) out.techOn = true;
        if (Array.isArray(d.techItems)) {
          const items = d.techItems
            .filter((s): s is string => typeof s === "string")
            .map(s => s.trim().slice(0, 120))
            .filter(s => s.length > 0)
            .slice(0, 12);
          if (items.length > 0) out.techItems = items;
        }
        return Object.keys(out).length > 0 ? out : undefined;
      })(),
      sketches,
      features
    }
  };
}

export function serializeProject(doc: ProjectDoc): string {
  return JSON.stringify(doc, null, 2);
}
