export type ConfigField<T> = T | { get(): T | undefined }

export function fieldValue<T>(field: ConfigField<T> | undefined, fallback: T): T {
  if (field === undefined) return fallback
  return typeof field === 'object' && field !== null && 'get' in field ? field.get() ?? fallback : field
}
