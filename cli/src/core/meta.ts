// Reads a graph module's `meta` without running the module: graph code is untrusted
// and only ever executes inside the sandboxed iframe.
import { parse } from "acorn";

function literal(node: any): unknown {
  switch (node?.type) {
    case "Literal":
      if (!node.regex && !node.bigint) return node.value;
      break;
    case "TemplateLiteral":
      if (node.expressions.length === 0) return node.quasis[0].value.cooked;
      break;
    case "ArrayExpression":
      return node.elements.map(literal);
    case "ObjectExpression":
      return Object.fromEntries(
        node.properties.map((p: any) => {
          if (p.type !== "Property" || p.computed || p.kind !== "init" || p.method || p.shorthand) {
            throw new Error("`meta` must be a plain object literal");
          }
          return [p.key.type === "Identifier" ? p.key.name : String(p.key.value), literal(p.value)];
        }),
      );
    case "UnaryExpression": {
      const value = literal(node.argument);
      if (node.operator === "-" && typeof value === "number") return -value;
      break;
    }
    case "BinaryExpression": {
      const left = literal(node.left);
      const right = literal(node.right);
      if (node.operator === "+" && typeof left === "string" && typeof right === "string") return left + right;
      break;
    }
  }
  throw new Error("`meta` must use literal values only");
}

/** `inputs.tableColumns`, if given, names some of the input tables and at least one column of each. */
function checkTableColumns(inputs: any): void {
  const { tableColumns, tables } = inputs ?? {};
  if (tableColumns === undefined) return;
  if (tableColumns === null || typeof tableColumns !== "object" || Array.isArray(tableColumns)) {
    throw new Error("`meta.inputs.tableColumns` must be an object of column name lists");
  }
  for (const [table, columns] of Object.entries(tableColumns)) {
    if (!Array.isArray(tables) || !tables.includes(table)) throw new Error(`\`meta.inputs.tableColumns\` names "${table}", which is not in inputs.tables`);
    if (!Array.isArray(columns) || columns.length === 0 || columns.some((c) => typeof c !== "string" || !c) || new Set(columns).size < columns.length) {
      throw new Error(`\`meta.inputs.tableColumns.${table}\` must be a non-empty list of different column names`);
    }
  }
}

export function readGraphMeta(source: string): unknown {
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module" }) as any;
  const declarations = new Map<string, any>();
  let local: string | undefined;
  for (const node of body) {
    const declaration = node.type === "ExportNamedDeclaration" ? node.declaration : node;
    if (declaration?.type === "VariableDeclaration" && declaration.kind === "const") {
      for (const d of declaration.declarations) {
        declarations.set(d.id.name, d.init);
        if (node !== declaration && d.id.name === "meta") local = "meta";
      }
    }
    if (node.type === "ExportNamedDeclaration" && !node.source) {
      for (const s of node.specifiers) if (s.exported.name === "meta") local = s.local.name;
    }
  }
  if (!local || !declarations.has(local)) throw new Error("no `export const meta = {...}` found");
  const meta = literal(declarations.get(local)) as any;
  checkTableColumns(meta?.inputs);
  return meta;
}
