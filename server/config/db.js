import pg from "pg";
import dotenv from "dotenv";

dotenv.config();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. Add the Neon connection string to the Render API service environment.");
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: false
    },
    max: 5,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 30000,
    keepAlive: true,
    allowExitOnIdle: true
});

pool.on("error", (err) => {
    console.error("Unexpected Neon/PostgreSQL pool error:", err.message);
});

export default pool;
