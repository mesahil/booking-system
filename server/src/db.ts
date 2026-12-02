import pg from "pg";

export const connectionString = process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/clinic";

export const pool = new pg.Pool({
  connectionString,
  max: Number(process.env.DB_POOL ?? 20),
});

pool.on("error", (err) => {
  console.error("Postgres pool client error:", err.message);
});

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      // Ignore rollback errors if the connection dropped mid-transaction.
    }
    throw err;
  } finally {
    client.release();
  }
}
