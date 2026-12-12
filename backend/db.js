const { Pool } = require('pg');

const SHARD_COUNT = Number(process.env.SHARD_COUNT || 3);

const shards = Array.from(
    { length: SHARD_COUNT },
    (_, i) => new Pool({
        host: `shard${i + 1}`,
        port: 5432,
        user: 'admin',
        password: 'admin123',
        database: 'ecommerce',
        max: 20,
        connectionTimeoutMillis: 2000,
        statement_timeout: 5000
    })
);

shards.forEach((pool, i) => {
    pool.on('error', err => {
        console.error(`Shard ${i + 1}:`, err.message);
    });
});

module.exports = { shards, SHARD_COUNT };
