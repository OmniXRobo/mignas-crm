import { z } from 'zod';

type Unwrapped<T> = T extends z.ZodDefault<infer I> ? I : T;

/**
 * The fields of an input schema, each optional and without its default. Zod 4's `.partial()`
 * keeps defaults, so a PATCH that leaves a field out would reset it (an approved post lost its
 * caption, ADR 0062); a patch built with this only changes the fields that were sent.
 */
export function patchShape<T extends z.ZodRawShape>(
  shape: T,
): { [K in keyof T]: z.ZodOptional<Unwrapped<T[K]>> } {
  const out: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(shape)) {
    const inner = v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType);
    out[k] = inner.optional();
  }
  return out as { [K in keyof T]: z.ZodOptional<Unwrapped<T[K]>> };
}
