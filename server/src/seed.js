import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { db, pool } from './db.js';
import { categories, menuItems, staffUsers } from './schema.js';
const source = JSON.parse(await readFile(new URL('../seed.json', import.meta.url), 'utf8'));
for (const c of source.categories)
    await db.insert(categories).values(c).onConflictDoUpdate({ target: categories.slug, set: { name: c.name } });
const cats = await db.select().from(categories);
for (const i of source.items) {
    const c = cats.find(x => x.name === i.category);
    await db.insert(menuItems).values({ ...i, categoryId: c?.id ?? null, currency: 'NGN' }).onConflictDoUpdate({ target: menuItems.id, set: { ...i, categoryId: c?.id ?? null } });
}
if (process.env.STAFF_EMAIL && process.env.STAFF_PASSWORD) {
    const passwordHash = await bcrypt.hash(process.env.STAFF_PASSWORD, 12);
    await db.insert(staffUsers).values({ email: process.env.STAFF_EMAIL.toLowerCase(), passwordHash, role: 'admin' }).onConflictDoUpdate({ target: staffUsers.email, set: { passwordHash, active: true } });
}
await pool.end();
console.log('Seeded menu and configured staff account');
