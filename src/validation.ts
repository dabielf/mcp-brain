export interface FieldDef {
  type: "string" | "boolean" | "date" | "enum" | "array" | "number";
  required?: boolean;
  default?: unknown;
  values?: string[]; // for enum type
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
