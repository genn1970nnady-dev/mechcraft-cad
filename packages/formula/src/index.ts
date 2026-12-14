/**
 * @mechcraft/formula — безопасный вычислитель выражений для кривых по формуле.
 *
 * Рекурсивный спуск по строке в замыкание от t: без eval/new Function,
 * имена функций и констант фиксированы, число аргументов проверяется при
 * разборе. Грамматика: expr := term (('+'|'-') term)*;
 * term := unary (('*'|'/') unary)*; unary := '-' unary | power;
 * power := atom ('^' unary)? — правоассоциативно, унарный минус слабее '^'
 * (−2^2 = −4). Функции в радианах; log/ln — натуральный логарифм.
 */

export interface FormulaOk {
  ok: true;
  /** Чистая функция от t (замыкание, без побочных эффектов). */
  fn: (t: number) => number;
}
export interface FormulaError {
  ok: false;
  error: string;
}
export type FormulaResult = FormulaOk | FormulaError;

type NumFn = (...args: number[]) => number;

const CONSTANTS: Record<string, number> = { pi: Math.PI, tau: 2 * Math.PI, e: Math.E };

/** Имя → [функция, точное число аргументов] (арность проверяется при разборе). */
const FUNCTIONS: Record<string, [NumFn, number]> = {
  sin: [Math.sin, 1],
  cos: [Math.cos, 1],
  tan: [Math.tan, 1],
  asin: [Math.asin, 1],
  acos: [Math.acos, 1],
  atan: [Math.atan, 1],
  atan2: [Math.atan2, 2],
  abs: [Math.abs, 1],
  sqrt: [Math.sqrt, 1],
  exp: [Math.exp, 1],
  log: [Math.log, 1],
  ln: [Math.log, 1],
  log10: [Math.log10, 1],
  log2: [Math.log2, 1],
  sinh: [Math.sinh, 1],
  cosh: [Math.cosh, 1],
  tanh: [Math.tanh, 1],
  floor: [Math.floor, 1],
  ceil: [Math.ceil, 1],
  round: [Math.round, 1],
  sign: [Math.sign, 1],
  min: [Math.min, 2],
  max: [Math.max, 2],
  pow: [Math.pow, 2],
  mod: [(a, b) => ((a % b) + b) % b, 2]
};

interface Token {
  kind: "num" | "ident" | "op";
  text: string;
  pos: number;
}

function tokenize(src: string): { ok: true; tokens: Token[] } | FormulaError {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      let j = i;
      let dots = 0;
      while (j < src.length && ((src[j] >= "0" && src[j] <= "9") || src[j] === ".")) {
        if (src[j] === ".") dots++;
        j++;
      }
      const text = src.slice(i, j);
      if (dots > 1 || !Number.isFinite(Number(text))) {
        return { ok: false, error: `Формула: некорректное число «${text}» (позиция ${i + 1})` };
      }
      tokens.push({ kind: "num", text, pos: i });
      i = j;
      continue;
    }
    if (/[a-zA-Zа-яА-Я_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Zа-яА-Я0-9_]/.test(src[j])) j++;
      tokens.push({ kind: "ident", text: src.slice(i, j).toLowerCase(), pos: i });
      i = j;
      continue;
    }
    if ("+-*/^(),".includes(ch)) {
      tokens.push({ kind: "op", text: ch, pos: i });
      i++;
      continue;
    }
    return { ok: false, error: `Формула: недопустимый символ «${ch}» (позиция ${i + 1})` };
  }
  return { ok: true, tokens };
}

type Eval = (t: number) => number;

/** Разбирает выражение и возвращает функцию от t; при ошибке — сообщение. */
export function parseFormula(src: string): FormulaResult {
  const trimmed = src.trim();
  if (trimmed.length === 0) return { ok: false, error: "Формула пуста" };
  const toks = tokenize(trimmed);
  if (!toks.ok) return toks;
  const tokens = toks.tokens;

  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const expectOp = (text: string): FormulaError | null => {
    const t = tokens[pos];
    if (!t || t.kind !== "op" || t.text !== text) {
      return {
        ok: false,
        error: `Формула: ожидалось «${text}»${t ? ` (позиция ${t.pos + 1})` : " — выражение оборвано"}`
      };
    }
    pos++;
    return null;
  };

  const parseExpr = (): FormulaOk | FormulaError => {
    let left = parseTerm();
    if (!left.ok) return left;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.text !== "+" && t.text !== "-")) break;
      pos++;
      const right = parseTerm();
      if (!right.ok) return right;
      const lf: Eval = left.fn;
      const rf: Eval = right.fn;
      const plus = t.text === "+";
      left = { ok: true, fn: plus ? (v: number) => lf(v) + rf(v) : (v: number) => lf(v) - rf(v) };
    }
    return left;
  };

  const parseTerm = (): FormulaOk | FormulaError => {
    let left = parseUnary();
    if (!left.ok) return left;
    for (;;) {
      const t = peek();
      if (!t || t.kind !== "op" || (t.text !== "*" && t.text !== "/")) break;
      pos++;
      const right = parseUnary();
      if (!right.ok) return right;
      const lf: Eval = left.fn;
      const rf: Eval = right.fn;
      const mul = t.text === "*";
      left = { ok: true, fn: mul ? (v: number) => lf(v) * rf(v) : (v: number) => lf(v) / rf(v) };
    }
    return left;
  };

  const parseUnary = (): FormulaOk | FormulaError => {
    const t = peek();
    if (t && t.kind === "op" && t.text === "-") {
      pos++;
      const inner = parseUnary();
      if (!inner.ok) return inner;
      const f = inner.fn;
      return { ok: true, fn: (v: number) => -f(v) };
    }
    if (t && t.kind === "op" && t.text === "+") {
      pos++;
      return parseUnary();
    }
    return parsePower();
  };

  const parsePower = (): FormulaOk | FormulaError => {
    const base = parseAtom();
    if (!base.ok) return base;
    const t = peek();
    if (t && t.kind === "op" && t.text === "^") {
      pos++;
      const exp = parseUnary();
      if (!exp.ok) return exp;
      const bf = base.fn;
      const ef = exp.fn;
      return { ok: true, fn: (v: number) => Math.pow(bf(v), ef(v)) };
    }
    return base;
  };

  const parseAtom = (): FormulaOk | FormulaError => {
    const t = peek();
    if (!t) return { ok: false, error: "Формула: выражение оборвано" };
    if (t.kind === "num") {
      pos++;
      const value = Number(t.text);
      return { ok: true, fn: () => value };
    }
    if (t.kind === "op" && t.text === "(") {
      pos++;
      const inner = parseExpr();
      if (!inner.ok) return inner;
      const err = expectOp(")");
      if (err) return err;
      return inner;
    }
    if (t.kind === "ident") {
      pos++;
      const name = t.text;
      const next = peek();
      if (next && next.kind === "op" && next.text === "(") {
        const def = FUNCTIONS[name];
        if (!def) {
          return { ok: false, error: `Формула: неизвестная функция «${name}» (позиция ${t.pos + 1})` };
        }
        pos++;
        const args: Eval[] = [];
        if (peek() && peek()?.kind === "op" && peek()?.text === ")") {
          pos++;
        } else {
          for (;;) {
            const arg = parseExpr();
            if (!arg.ok) return arg;
            args.push(arg.fn);
            const sep = peek();
            if (sep && sep.kind === "op" && sep.text === ",") {
              pos++;
              continue;
            }
            break;
          }
          const err = expectOp(")");
          if (err) return err;
        }
        const [fn, arity] = def;
        if (args.length !== arity) {
          return {
            ok: false,
            error: `Формула: ${name} требует ${arity} арг. — передано ${args.length} (позиция ${t.pos + 1})`
          };
        }
        if (arity === 1) {
          const a = args[0];
          return { ok: true, fn: (v: number) => fn(a(v)) };
        }
        const [a, b] = args;
        return { ok: true, fn: (v: number) => fn(a(v), b(v)) };
      }
      if (name === "t") return { ok: true, fn: (v: number) => v };
      if (name in CONSTANTS) {
        const value = CONSTANTS[name];
        return { ok: true, fn: () => value };
      }
      return { ok: false, error: `Формула: неизвестное имя «${name}» (позиция ${t.pos + 1})` };
    }
    return { ok: false, error: `Формула: неожиданный символ «${t.text}» (позиция ${t.pos + 1})` };
  };

  const result = parseExpr();
  if (!result.ok) return result;
  if (pos < tokens.length) {
    return {
      ok: false,
      error: `Формула: лишний текст после выражения «${tokens[pos].text}» (позиция ${tokens[pos].pos + 1})`
    };
  }
  return result;
}

export interface SampleOk {
  ok: true;
  /** Сэмплы: для closed — ровно n точек (конец не дублирует начало),
   * для open — n+1 точка с точными концами t0 и t1. */
  points: Array<[number, number]>;
}
export interface SampleError {
  ok: false;
  error: string;
}
export type SampleResult = SampleOk | SampleError;

/**
 * Сэмплирует параметрическую кривую X(t), Y(t) на [t0, t1] равномерно по t.
 * Любое нечисловое значение (Infinity/NaN) — отказ с указанием t.
 */
export function sampleFormula(
  xFn: (t: number) => number,
  yFn: (t: number) => number,
  t0: number,
  t1: number,
  samples: number,
  closed: boolean
): SampleResult {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) {
    return { ok: false, error: "Кривая по формуле: границы t должны быть числами" };
  }
  if (!Number.isFinite(samples) || samples < 3 || samples > 2000) {
    return { ok: false, error: "Кривая по формуле: число точек от 3 до 2000" };
  }
  const n = Math.floor(samples);
  const points: Array<[number, number]> = [];
  const count = closed ? n : n + 1;
  for (let i = 0; i < count; i++) {
    const t = closed ? t0 + ((t1 - t0) * i) / n : t0 + ((t1 - t0) * i) / n;
    const x = xFn(t);
    const y = yFn(t);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return {
        ok: false,
        error: `Кривая по формуле: значение не является числом при t = ${t.toFixed(4)} — проверьте область определения`
      };
    }
    points.push([x, y]);
  }
  return { ok: true, points };
}
