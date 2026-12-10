import { existsSync, readFileSync, writeFileSync } from "node:fs";

/** Items are saved as a JSON array of { id, text, done }. */
export function load(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}

export function save(file, items) {
  writeFileSync(file, JSON.stringify(items, null, 2));
}
