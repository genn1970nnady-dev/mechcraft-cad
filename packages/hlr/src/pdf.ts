/**
 * Векторный PDF-экспорт чертежа (лист A4 альбомный, мм → pt).
 *
 * Базовые 14 шрифтов PDF не несут кириллицы, поэтому все строки
 * транслитерируются латиницей (ГОСТ 2.104 штамп остаётся читаемым).
 * Скрытые линии — штриховой паттерн [2.4 1.6] pt, как штрих на листе.
 */
import type { DrawingDoc, Seg2, TextItem } from "./index.js";

const MM_TO_PT = 72 / 25.4;

/** Транслитерация кириллицы → ASCII (для WinAnsi-шрифтов PDF). */
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  і: "i", ї: "yi", є: "e", ґ: "g"
};

function translit(s: string): string {
  let out = "";
  for (const ch of s) {
    const lower = ch.toLowerCase();
    if (lower in CYR) {
      const t = CYR[lower];
      out += t
        ? (ch === lower ? t : t.charAt(0).toUpperCase() + t.slice(1))
        : "";
    } else if (ch.charCodeAt(0) < 256) {
      // Latin-1 (например Ø для диаметров) есть в WinAnsiEncoding.
      out += ch;
    } else {
      out += "?";
    }
  }
  return out;
}

/** Ширины Helvetica, 1/1000 от размера шрифта, ASCII 32..126. */
const HELV: number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584
];

function textWidthPt(s: string, sizePt: number): number {
  let w = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    w += code >= 32 && code <= 126 ? HELV[code - 32] : 556;
  }
  return (w / 1000) * sizePt;
}

function pdfEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

interface StrokeGroup {
  width: number;
  dash: string | null;
  segs: Seg2[];
}

const fmt = (n: number): string => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? "0" : v.toString();
};

/** Собрать контентный поток страницы из документа чертежа. */
function contentStream(doc: DrawingDoc): string {
  const K = MM_TO_PT;
  const groups: StrokeGroup[] = [
    { width: 0.7, dash: null, segs: doc.frame },
    { width: 0.45, dash: null, segs: doc.title.lines },
    { width: 0.55, dash: null, segs: [] },
    { width: 0.4, dash: "[2.4 1.6] 0 d", segs: [] },
    // Размерные линии — самая тонкая сплошная группа (отдельный массив,
    // чтобы не мутировать сегменты рамки, переданные по ссылке).
    { width: 0.35, dash: null, segs: (doc.dims ?? []).flatMap(d => d.lines) },
    { width: 0.45, dash: null, segs: doc.roughnessMark?.lines ?? [] },
    { width: 0.25, dash: null, segs: (doc.threadLines ?? []).flatMap(t => t.segs) },
    { width: 0.35, dash: null, segs: doc.bom?.lines ?? [] }
  ];
  const visible = groups[2];
  const hidden = groups[3];
  const viewIds: string[] = doc.views.iso
    ? ["front", "top", "left", "iso"]
    : ["front", "top", "left"];
  for (const id of viewIds) {
    const v = doc.views[id as keyof typeof doc.views];
    if (!v) continue;
    visible.segs.push(...v.visible);
    hidden.segs.push(...v.hidden);
  }
  const ops: string[] = [];
  for (const g of groups) {
    if (g.segs.length === 0) continue;
    ops.push(`${fmt(g.width)} w`);
    if (g.dash) ops.push(g.dash);
    for (const s of g.segs) {
      ops.push(
        `${fmt(s.a[0] * K)} ${fmt(s.a[1] * K)} m ` +
        `${fmt(s.b[0] * K)} ${fmt(s.b[1] * K)} l`
      );
    }
    ops.push("S");
    if (g.dash) ops.push("[] 0 d");
  }
  const texts: TextItem[] = [
    ...doc.title.texts,
    ...(doc.bom?.texts ?? []),
    ...(doc.tech?.texts ?? []),
    ...(doc.roughnessMark?.texts ?? [])
  ];
  for (const d of doc.dims ?? []) {
    texts.push(d.text);
  }
  for (const t of texts) {
    if (!t.text) continue;
    const tx = translit(t.text);
    const sizePt = t.size * K;
    let x = t.x * K;
    if (t.align === "center") x -= textWidthPt(tx, sizePt) / 2;
    else if (t.align === "right") x -= textWidthPt(tx, sizePt);
    if (t.rotated) {
      // Поворот +90°: базовая линия идёт вверх, цифры читаются снизу вверх.
      let y = t.y * K;
      if (t.align === "center") y -= textWidthPt(tx, sizePt) / 2;
      ops.push(
        `BT /F1 ${fmt(sizePt)} Tf 0 1 -1 0 ${fmt(x)} ${fmt(y)} Tm (${pdfEscape(tx)}) Tj ET`
      );
      continue;
    }
    ops.push(
      `BT /F1 ${fmt(sizePt)} Tf ${fmt(x)} ${fmt(t.y * K)} Td (${pdfEscape(tx)}) Tj ET`
    );
  }
  return ops.join("\n");
}

/** Векторный PDF листа чертежа (A4 альбомный, 297×210 мм). */
export function drawingToPdf(doc: DrawingDoc): Uint8Array {
  const W = doc.sheetW * MM_TO_PT;
  const H = doc.sheetH * MM_TO_PT;
  const stream = contentStream(doc);
  const objs: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(W)} ${fmt(H)}] ` +
    `/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
  ];
  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    out += `${off.toString().padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefAt}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
