const { shards, SHARD_COUNT } = require('./db');

async function seed() {
    console.log(`Seeding ${SHARD_COUNT} shards...`);

    for (let i = 0; i < SHARD_COUNT; i++) {
        const client = await shards[i].connect();

        try {
            await client.query('BEGIN');

            // Data customers
            await client.query(`
                INSERT INTO customers
                    (customer_id, name, email)
                SELECT
                    id,
                    'Customer ' || id,
                    'customer' || id || '@example.com'
                FROM generate_series(1, 9000) AS g(id)
                WHERE id % $1 = $2
                ON CONFLICT (customer_id) DO NOTHING
            `, [SHARD_COUNT, i]);

            // Data products
            await client.query(`
                INSERT INTO products
                    (product_id, name, price, stock, category_id)
                SELECT
                    id,
                    'Product ' || id,
                    10000 + id * 100,
                    100,
                    ((id - 1) % 10) + 1
                FROM generate_series(1, 3000) AS g(id)
                WHERE id % $1 = $2
                ON CONFLICT (product_id) DO NOTHING
            `, [SHARD_COUNT, i]);

            // Data orders
            await client.query(`
                INSERT INTO orders
                    (order_id, customer_id, total, status)
                SELECT
                    ('00000000-0000-0000-0000-' ||
                    LPAD(id::text, 12, '0'))::uuid,
                    id,
                    20000 + 100 * (
                        ((id - 1) % 3000) + 1 +
                        (id % 3000) + 1
                    ),
                    'COMPLETED'
                FROM generate_series(1, 6000) AS g(id)
                WHERE id % $1 = $2
                ON CONFLICT (order_id) DO NOTHING
            `, [SHARD_COUNT, i]);

            // Data order items
            await client.query(`
                INSERT INTO order_items
                    (order_id, customer_id,
                     product_id, quantity, price)
                SELECT
                    o.order_id,
                    o.customer_id,
                    p.product_id,
                    1,
                    10000 + p.product_id * 100
                FROM orders o
                CROSS JOIN LATERAL (
                    VALUES
                    (((o.customer_id - 1) % 3000) + 1),
                    ((o.customer_id % 3000) + 1)
                ) AS p(product_id)
                WHERE o.customer_id BETWEEN 1 AND 6000
                AND o.order_id = (
                    '00000000-0000-0000-0000-' ||
                    LPAD(o.customer_id::text, 12, '0')
                )::uuid
                AND NOT EXISTS (
                    SELECT 1 FROM order_items oi
                    WHERE oi.order_id = o.order_id
                )
            `);

            await client.query('COMMIT');

            console.log(`Shard ${i + 1}: SUCCESS`);

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    console.log('Seeding completed successfully!');
}

seed()
    .catch(error => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await Promise.all(shards.map(pool => pool.end()));
    });
