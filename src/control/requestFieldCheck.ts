import { parse } from "@foxglove/rosmsg";

type SchemaField = {
  name: string;
  type: string;
  isComplex?: boolean;
  isArray?: boolean;
  arrayLength?: number;
  isConstant?: boolean;
};
type SchemaDefinition = { name?: string; definitions: SchemaField[] };

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value);
}

function describeArrayLength(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return (value as unknown as { length: number }).length;
  return undefined;
}

function checkField(field: SchemaField, value: unknown, path: string, definitions: Map<string, SchemaField[]>, problems: string[]): void {
  if (value === undefined) {
    problems.push(`${path}: 要求に欄がありません`);
    return;
  }
  if (field.isArray === true) {
    const length = describeArrayLength(value);
    if (length === undefined) {
      problems.push(`${path}: 配列ではありません`);
    } else if (field.arrayLength !== undefined && length !== field.arrayLength) {
      problems.push(`${path}: 配列の長さが ${String(length)} です（schema は ${String(field.arrayLength)}）`);
    } else if (field.isComplex === true) {
      (value as unknown[]).forEach((entry, index) => { checkComplex(field.type, entry, `${path}[${String(index)}]`, definitions, problems); });
    }
    return;
  }
  if (field.isComplex === true) {
    checkComplex(field.type, value, path, definitions, problems);
  }
}

function checkComplex(typeName: string, value: unknown, path: string, definitions: Map<string, SchemaField[]>, problems: string[]): void {
  const fields = definitions.get(typeName);
  if (!fields) {
    problems.push(`${path}: schema に型 ${typeName} の定義がありません`);
    return;
  }
  checkRecord(fields, value, path, definitions, problems);
}

function checkRecord(fields: SchemaField[], value: unknown, path: string, definitions: Map<string, SchemaField[]>, problems: string[]): void {
  if (!isRecordValue(value)) {
    problems.push(`${path}: オブジェクトではありません`);
    return;
  }
  const dataFields = fields.filter((field) => field.isConstant !== true);
  for (const field of dataFields) {
    checkField(field, value[field.name], `${path}.${field.name}`, definitions, problems);
  }
  const knownNames = new Set(dataFields.map((field) => field.name));
  for (const key of Object.keys(value)) {
    if (!knownNames.has(key)) problems.push(`${path}.${key}: schema に欄がありません`);
  }
}

/**
 * 要求の値が、bridge の広告した schema の欄と過不足なく一致するかを調べる。
 * MessageWriter は足りない欄を黙って 0 や空で埋めるので、送る前にここで止める。
 * 戻り値は問題の一覧（空なら一致）。
 */
export function findRequestFieldProblems(schema: string, request: unknown): string[] {
  const parsed = parse(schema, { ros2: true }) as SchemaDefinition[];
  const root = parsed.find((definition) => definition.name === undefined) ?? parsed[0];
  if (!root) return ["schema が空です"];
  const definitions = new Map(parsed.map((definition) => [definition.name ?? "", definition.definitions]));
  const problems: string[] = [];
  checkRecord(root.definitions, request, "request", definitions, problems);
  return problems;
}
