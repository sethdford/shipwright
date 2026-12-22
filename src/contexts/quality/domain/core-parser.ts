/**
 * Parser for the small TypeScript subset that `src/shared/kernel/verified-core.ts` is written in
 * (ADR-0046): exported functions over `number` and `boolean` that return one expression. Anything
 * else throws, so no line of that file can be left out of the translation unnoticed.
 */
export type CoreType = "number" | "boolean";

export type CoreExpr =
  | { readonly k: "int"; readonly value: number }
  | { readonly k: "bool"; readonly value: boolean }
  | { readonly k: "ref"; readonly name: string }
  | { readonly k: "call"; readonly name: string; readonly args: readonly CoreExpr[] }
  | { readonly k: "not"; readonly a: CoreExpr }
  | { readonly k: "bin"; readonly op: BinOp; readonly a: CoreExpr; readonly b: CoreExpr }
  | { readonly k: "if"; readonly c: CoreExpr; readonly a: CoreExpr; readonly b: CoreExpr };

export type BinOp = "||" | "&&" | "===" | "!==" | "<" | "<=" | ">" | ">=" | "+" | "-";

export interface CoreParam {
  readonly name: string;
  readonly type: CoreType;
}

export interface CoreFunction {
  readonly name: string;
  readonly params: readonly CoreParam[];
  readonly returns: CoreType;
  readonly body: CoreExpr;
}

/** Loosest first. Comparisons do not chain, so `a < b < c` is refused like any unknown syntax. */
const LEVELS: readonly (readonly BinOp[])[] = [
  ["||"],
  ["&&"],
  ["===", "!=="],
  ["<", "<=", ">", ">="],
  ["+", "-"],
];
const TOKEN_RE = /\s*(?:([A-Za-z_]\w*|\d+)|(===|!==|<=|>=|&&|\|\||[-+<>!?:;,(){}]))/y;

class Tokens {
  private pos = 0;
  private readonly list: readonly string[];

  constructor(source: string) {
    const text = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").trimEnd();
    const list: string[] = [];
    TOKEN_RE.lastIndex = 0;
    while (TOKEN_RE.lastIndex < text.length) {
      const at = TOKEN_RE.lastIndex;
      const m = TOKEN_RE.exec(text);
      if (!m)
        throw new Error(`verified core: unsupported syntax near "${text.slice(at, at + 30)}"`);
      list.push(m[1] ?? m[2] ?? "");
    }
    this.list = list;
  }

  get done(): boolean {
    return this.pos >= this.list.length;
  }

  peek(): string {
    return this.list[this.pos] ?? "end of file";
  }

  next(): string {
    const t = this.peek();
    this.pos += 1;
    return t;
  }

  take(token: string): boolean {
    if (this.peek() !== token) return false;
    this.pos += 1;
    return true;
  }

  expect(...tokens: readonly string[]): void {
    for (const token of tokens) {
      const got = this.next();
      if (got !== token) throw new Error(`verified core: expected "${token}", found "${got}"`);
    }
  }

  name(): string {
    const t = this.next();
    if (!/^[A-Za-z_]\w*$/.test(t)) throw new Error(`verified core: expected a name, found "${t}"`);
    return t;
  }
}

function parseList<T>(t: Tokens, item: () => T): readonly T[] {
  const out: T[] = [];
  t.expect("(");
  while (!t.take(")")) {
    out.push(item());
    if (t.peek() !== ")") t.expect(",");
    else continue;
  }
  return out;
}

function parsePrimary(t: Tokens): CoreExpr {
  if (t.take("!")) return { k: "not", a: parsePrimary(t) };
  if (t.take("(")) {
    const inner = parseExpr(t);
    t.expect(")");
    return inner;
  }
  if (/^\d+$/.test(t.peek())) return { k: "int", value: Number(t.next()) };
  const name = t.name();
  if (name === "true" || name === "false") return { k: "bool", value: name === "true" };
  if (t.peek() === "(") return { k: "call", name, args: parseList(t, () => parseExpr(t)) };
  return { k: "ref", name };
}

function parseLevel(t: Tokens, level: number): CoreExpr {
  const ops = LEVELS[level];
  if (!ops) return parsePrimary(t);
  let left = parseLevel(t, level + 1);
  const repeats = level < 2 || level === LEVELS.length - 1;
  while (ops.includes(t.peek() as BinOp)) {
    const op = t.next() as BinOp;
    left = { k: "bin", op, a: left, b: parseLevel(t, level + 1) };
    if (!repeats) break;
  }
  return left;
}

function parseExpr(t: Tokens): CoreExpr {
  const c = parseLevel(t, 0);
  if (!t.take("?")) return c;
  const a = parseExpr(t);
  t.expect(":");
  return { k: "if", c, a, b: parseExpr(t) };
}

function parseType(t: Tokens): CoreType {
  const type = t.name();
  if (type !== "number" && type !== "boolean") {
    throw new Error(`verified core: type "${type}" is not supported`);
  }
  return type;
}

function parseFunction(t: Tokens): CoreFunction {
  t.expect("export", "function");
  const name = t.name();
  const params = parseList(t, () => {
    const param = t.name();
    t.expect(":");
    return { name: param, type: parseType(t) };
  });
  t.expect(":");
  const returns = parseType(t);
  t.expect("{", "return");
  const body = parseExpr(t);
  t.expect(";", "}");
  return { name, params, returns, body };
}

const need = (type: CoreType, want: CoreType, where: string) => {
  if (type !== want) throw new Error(`verified core: ${where} needs a ${want}, found a ${type}`);
};

type Scope = { readonly fn: CoreFunction; readonly known: ReadonlyMap<string, CoreFunction> };

function typeOfCall(e: Extract<CoreExpr, { k: "call" }>, s: Scope): CoreType {
  const callee = s.known.get(e.name);
  if (!callee) throw new Error(`verified core: ${s.fn.name} calls unknown "${e.name}"`);
  if (callee.params.length !== e.args.length) {
    throw new Error(`verified core: wrong number of arguments for "${e.name}"`);
  }
  callee.params.forEach((p, i) => {
    need(typeOf(e.args[i] as CoreExpr, s), p.type, `${e.name}(${p.name})`);
  });
  return callee.returns;
}

function typeOfBin(e: Extract<CoreExpr, { k: "bin" }>, s: Scope): CoreType {
  const a = typeOf(e.a, s);
  const b = typeOf(e.b, s);
  if (e.op === "&&" || e.op === "||") need(a, "boolean", e.op);
  else if (e.op !== "===" && e.op !== "!==") need(a, "number", e.op);
  need(b, a, e.op);
  return e.op === "+" || e.op === "-" ? "number" : "boolean";
}

function typeOf(e: CoreExpr, s: Scope): CoreType {
  if (e.k === "int") return "number";
  if (e.k === "bool") return "boolean";
  if (e.k === "call") return typeOfCall(e, s);
  if (e.k === "bin") return typeOfBin(e, s);
  if (e.k === "ref") {
    const param = s.fn.params.find((p) => p.name === e.name);
    if (!param) throw new Error(`verified core: ${s.fn.name} uses unknown "${e.name}"`);
    return param.type;
  }
  need(typeOf(e.k === "not" ? e.a : e.c, s), "boolean", e.k);
  if (e.k === "not") return "boolean";
  const type = typeOf(e.a, s);
  need(typeOf(e.b, s), type, "both branches of ?:");
  return type;
}

/** A function may call only functions above it, so the translation always ends. */
export function parseVerifiedCore(source: string): readonly CoreFunction[] {
  const t = new Tokens(source);
  const known = new Map<string, CoreFunction>();
  while (!t.done) {
    const fn = parseFunction(t);
    if (known.has(fn.name)) throw new Error(`verified core: "${fn.name}" is defined twice`);
    need(typeOf(fn.body, { fn, known }), fn.returns, `the result of ${fn.name}`);
    known.set(fn.name, fn);
  }
  if (known.size === 0) throw new Error("verified core: no functions found");
  return [...known.values()];
}
