/** @jest-environment node */
import { performance } from 'node:perf_hooks';

async function measureTimeAsync(fn, label) {
  const start = performance.now();
  const result = await fn();
  const end = performance.now();
  const duration = end - start;
  console.log(`${label}: ${duration.toFixed(2)}ms`);
  return { result, duration };
}

describe('Database Performance', () => {
  let dbQuery, closePool;

  beforeAll(async () => {
    // Never use the application's production DATABASE_URL in benchmarks.
    process.env.DATABASE_URL = 'postgres://localhost:5432/incidents_json';
    const dbModule = await import('../database/connect_db.js');
    dbQuery = dbModule.dbQuery;
    closePool = dbModule.closePool;
  });

  afterAll(async () => {
    await closePool?.();
  });

  test('Connection pool performance - concurrent queries', async () => {
    const numQueries = 20;
    const query = 'SELECT 1 as test';

    // Measure time for concurrent queries (should use pool)
    const { result, duration: poolDuration } = await measureTimeAsync(async () => {
      const promises = Array(numQueries).fill(null).map(() =>
        dbQuery(query)
      );
      return Promise.all(promises);
    }, `${numQueries} concurrent queries with pool`);

    // Performance assertion: should complete within reasonable time
    // With pooling, 20 queries should complete in under 500ms
    expect(result.map(res => res.rows[0].test)).toEqual(Array(numQueries).fill(1));
    expect(poolDuration).toBeLessThan(500);

    // Calculate average query time
    const avgQueryTime = poolDuration / numQueries;
    console.log(`Average query time: ${avgQueryTime.toFixed(2)}ms`);
    expect(avgQueryTime).toBeLessThan(50);
  });

  test('Query performance - incidents fetch', async () => {
    const query = `
      SELECT COUNT(*) as count
      FROM incidents
      WHERE calculated_end_date >= CURRENT_DATE - INTERVAL '12 months'
    `;

    const { result, duration } = await measureTimeAsync(async () => {
      return dbQuery(query);
    }, 'Count incidents query');

    // Should complete within 100ms for a count query
    expect(result.rows[0].count).toMatch(/^\d+$/);
    expect(duration).toBeLessThan(100);
  });
});
