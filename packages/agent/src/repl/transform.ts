/**
 * Source rewrite that makes one REPL script behave like a line in a persistent
 * session while still allowing top-level `await` and `return`.
 *
 * The script runs inside an async wrapper (top-level `await`), which would
 * otherwise scope every declaration to that one call. Via acorn we lift the
 * simple forms to `globalThis`, so the next call can read them:
 *
 * - top-level `const/let/var x = expr` → `globalThis.x = expr` (simple
 *   identifier declarators only; destructuring is left as-is)
 * - top-level `function f() {}` / `class C {}` → `globalThis.f = function …`
 * - a non-function `return expr` → `throw { __replReturn: true, value: expr }`;
 *   the wrapper catches that sentinel, so an early return inside a top-level
 *   `if`/loop short-circuits instead of just assigning and carrying on
 *
 * `return` inside a function/method is left alone. Unsupported syntax is
 * reported as a normal script syntax error.
 */
import { parse } from "acorn";

interface Edit {
  start: number;
  end: number;
  text: string;
}

interface AnyNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface TransformedReplSource {
  code: string;
  /** Whether the wrapper was rewritten at all (for diagnostics/tests). */
  transformed: boolean;
}

function node(value: unknown): AnyNode | null {
  return value && typeof value === "object" && "type" in value
    ? (value as AnyNode)
    : null;
}

function transformTopLevelDeclaration(
  source: string,
  statement: AnyNode,
  edits: Edit[],
): void {
  if (statement.type === "VariableDeclaration") {
    const kind = statement.kind as string;
    if (kind !== "const" && kind !== "let" && kind !== "var") return;
    const declarations = (statement.declarations as AnyNode[]) ?? [];
    if (declarations.length === 0) return;

    const lifted: string[] = [];
    for (const declaration of declarations) {
      const id = node(declaration.id);
      if (!id || id.type !== "Identifier") return;
      const init = node(declaration.init);
      const value = init ? source.slice(init.start, init.end) : "undefined";
      lifted.push(`globalThis.${String(id.name)} = ${value}`);
    }
    edits.push({
      start: statement.start,
      end: statement.end,
      text: `${lifted.join(", ")};`,
    });
    return;
  }

  if (
    statement.type === "FunctionDeclaration" ||
    statement.type === "ClassDeclaration"
  ) {
    const id = node(statement.id);
    if (!id || id.type !== "Identifier") return;
    edits.push({
      start: statement.start,
      end: statement.start,
      text: `globalThis.${String(id.name)} = `,
    });
  }
}

function walk(
  current: AnyNode,
  inFunction: boolean,
  topLevel: boolean,
  source: string,
  edits: Edit[],
): void {
  if (topLevel) {
    transformTopLevelDeclaration(source, current, edits);
  }

  if (
    current.type === "FunctionDeclaration" ||
    current.type === "FunctionExpression" ||
    current.type === "ArrowFunctionExpression"
  ) {
    // Parameters default values are evaluated outside the function body, but
    // a `return` cannot appear there; treating everything as "in function" is
    // correct for the only edit this matters for.
    inFunction = true;
  }

  if (current.type === "ReturnStatement" && !inFunction) {
    const argument = node(current.argument);
    edits.push({
      start: current.start,
      end: current.end,
      text: `throw { __replReturn: true, value: ${
        argument ? source.slice(argument.start, argument.end) : "undefined"
      } };`,
    });
  }

  for (const [key, value] of Object.entries(current)) {
    if (key === "start" || key === "end" || key === "type") continue;
    if (Array.isArray(value)) {
      for (const child of value) {
        const nodeValue = node(child);
        if (nodeValue) {
          walk(nodeValue, inFunction, false, source, edits);
        }
      }
    } else {
      const nodeValue = node(value);
      if (nodeValue) {
        walk(nodeValue, inFunction, false, source, edits);
      }
    }
  }
}

export function transformReplSource(source: string): TransformedReplSource {
  const program = parse(source, {
    ecmaVersion: "latest",
    sourceType: "script",
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
  }) as unknown as AnyNode;

  const edits: Edit[] = [];
  const body = (program.body as AnyNode[]) ?? [];
  for (const statement of body) {
    walk(statement, false, true, source, edits);
  }

  if (edits.length === 0) return { code: source, transformed: false };

  edits.sort((a, b) => b.start - a.start);
  let code = source;
  for (const edit of edits) {
    code = code.slice(0, edit.start) + edit.text + code.slice(edit.end);
  }
  return { code, transformed: true };
}
