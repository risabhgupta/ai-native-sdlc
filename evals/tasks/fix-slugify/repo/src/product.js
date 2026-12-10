import { slugify } from "./slugify.js";

export function productUrl({ id, title }) {
  return `/products/${id}/${slugify(title)}`;
}
