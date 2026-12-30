import type { Json } from "@studio/plugin-api";

/** Copia o valor como JSON, para que os dois lados nunca compartilhem objetos. */
export function toJson(value: unknown): Json {
  return value === undefined ? null : (JSON.parse(JSON.stringify(value) ?? "null") as Json);
}
