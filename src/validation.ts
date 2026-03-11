export interface FieldDef {
  type: "string" | "boolean" | "date" | "enum" | "array" | "number";
  required?: boolean;
  default?: unknown;
  values?: string[]; // for enum type
  primary?: boolean;
}

export type TypeSchema = Record<string, FieldDef>;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  withDefaults: Record<string, unknown>;
}

export function validateMetadata(
  metadata: Record<string, unknown>,
  schema: Record<string, unknown>
): ValidationResult {
  const errors: string[] = [];
  const withDefaults = { ...metadata };
  const typedSchema = schema as TypeSchema;

  for (const [field, def] of Object.entries(typedSchema)) {
    const value = metadata[field];

    // Apply defaults
    if (value === undefined && def.default !== undefined) {
      withDefaults[field] = def.default;
      continue;
    }

    // Check required
    if (def.required && (value === undefined || value === null)) {
      errors.push(`Missing required field: ${field}`);
      continue;
    }

    // Skip if not present and not required
    if (value === undefined || value === null) continue;

    // Type check
    switch (def.type) {
      case "string":
        if (typeof value !== "string") errors.push(`${field}: expected string`);
        break;
      case "boolean":
        if (typeof value !== "boolean") errors.push(`${field}: expected boolean`);
        break;
      case "number":
        if (typeof value !== "number") errors.push(`${field}: expected number`);
        break;
      case "date":
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value))
          errors.push(`${field}: expected date string (YYYY-MM-DD)`);
        break;
      case "enum":
        if (!def.values?.includes(value as string))
          errors.push(`${field}: must be one of ${def.values?.join(", ")}`);
        break;
      case "array":
        if (!Array.isArray(value)) errors.push(`${field}: expected array`);
        break;
    }
  }

  return { valid: errors.length === 0, errors, withDefaults };
}

export function getPrimaryField(schema: Record<string, unknown>): string | null {
  const typedSchema = schema as TypeSchema;
  for (const [field, def] of Object.entries(typedSchema)) {
    if (def.primary) return field;
  }
  return null;
}

export function buildEmbedText(
  type: string,
  metadata: Record<string, unknown>,
  schema: Record<string, unknown>
): string {
  const primaryField = getPrimaryField(schema);
  const parts: string[] = [type + ":"];

  if (primaryField && metadata[primaryField]) {
    const primary = String(metadata[primaryField]);
    parts.push(primary.length > 2000 ? primary.slice(0, 2000) + "…" : primary);
  }

  for (const [key, value] of Object.entries(metadata)) {
    if (key === primaryField) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === "object") continue; // skip arrays/objects like sub_actions
    parts.push(key + ": " + String(value));
  }

  const result = parts.join(" ");
  return result.length > 6000 ? result.slice(0, 6000) + "…" : result;
}
