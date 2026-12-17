import 'dotenv/config';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to start the Fitmeal API');
export const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes('neon.tech') ? { rejectUnauthorized: false } : undefined });
export const db = drizzle(pool, { schema });
