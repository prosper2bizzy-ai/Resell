// Creates the admin, category tree, and sample deals when the database is empty.
import { config } from "./config.js";
import { CATEGORY_SEED } from "./seed-data.js";
import { getStore } from "./store/index.js";

export async function seedIfNeeded() {
  const store = getStore();
  const existingCategories = await store.listCategories();
  const bySlug = new Map(existingCategories.map((category) => [category.slug, category]));
  for (const [index, parent] of CATEGORY_SEED.entries()) {
    let created = bySlug.get(parent.slug);
    if (!created) {
      created = await store.createCategory({ name: parent.name, slug: parent.slug, icon: parent.icon, sort_order: index });
      bySlug.set(parent.slug, created);
    }
    for (const [childIndex, child] of parent.children.entries()) {
      if (bySlug.has(child.slug)) continue;
      const childRow = await store.createCategory({ name: child.name, slug: child.slug, icon: child.icon, parent_id: created.id, sort_order: childIndex });
      bySlug.set(child.slug, childRow);
    }
  }
  if (config.adminEmail && config.adminPassword) {
    await store.ensureAdmin({
      email: config.adminEmail,
      password: config.adminPassword,
      name: config.adminName || "3vela Admin",
    });
  }
}
