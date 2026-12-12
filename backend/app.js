const express = require('express');
const path = require('path');
const { shards, SHARD_COUNT } = require('./db');
const { getShard, getShardNumber } = require('./router');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// Penanganan kegagalan query
function dbRoute(handler) {
    return async (req, res) => {
        try {
            await handler(req, res);
        } catch (error) {
            console.error(error.message);
            res.status(503).json({
                error: 'Database unavailable',
                message: 'Query tidak dapat diselesaikan'
            });
        }
    };
}

// Monitoring database
app.get('/health', async (req, res) => {
    const results = await Promise.all(
        shards.map(async (pool, i) => {
            try {
                await pool.query('SELECT 1');
                return {
                    shard: i + 1,
                    status: 'ONLINE'
                };
            } catch (error) {
                return {
                    shard: i + 1,
                    status: 'OFFLINE'
                };
            }
        })
    );

    res.json({
        application: 'Distributed E-Commerce',
        shard_count: SHARD_COUNT,
        database_status: results
    });
});

// SINGLE SHARD QUERY
app.get('/customers/:id', dbRoute(async (req, res) => {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) ||
        id < 1 || id > 2147483647) {
        return res.status(400).json({
            error: 'Invalid customer ID'
        });
    }

    const shard = getShardNumber(id);
    const pool = getShard(id);

    const result = await pool.query(
        'SELECT * FROM customers WHERE customer_id = $1',
        [id]
    );

    if (result.rows.length === 0) {
        return res.status(404).json({
            error: 'Customer not found'
        });
    }

    res.json({
        query_type: 'single-shard',
        shard: shard,
        data: result.rows[0]
    });
}));

// SCATTER-GATHER CUSTOMERS
app.get('/customers', dbRoute(async (req, res) => {
    const results = await Promise.all(
        shards.map(async (pool, i) => {
            const result = await pool.query(
                'SELECT * FROM customers'
            );

            return result.rows.map(row => ({
                ...row,
                shard: i + 1
            }));
        })
    );

    const customers = results.flat().sort(
        (a, b) => a.customer_id - b.customer_id
    );

    res.json({
        query_type: 'scatter-gather',
        shards_accessed: SHARD_COUNT,
        total: customers.length,
        data: customers
    });
}));

// SCATTER-GATHER PRODUCTS
app.get('/products', dbRoute(async (req, res) => {
    const results = await Promise.all(
        shards.map(async (pool, i) => {
            const result = await pool.query(`
                SELECT
                    p.product_id,
                    p.name,
                    p.price,
                    p.stock,
                    c.name AS category
                FROM products p
                LEFT JOIN categories c
                ON p.category_id = c.category_id
            `);

            return result.rows.map(row => ({
                ...row,
                shard: i + 1
            }));
        })
    );

    const products = results.flat().sort(
        (a, b) => a.product_id - b.product_id
    );

    res.json({
        query_type: 'scatter-gather',
        shards_accessed: SHARD_COUNT,
        total: products.length,
        data: products
    });
}));

// Format nominal tanpa pembulatan floating point
function formatMoney(cents) {
    return `${cents / 100n}.${(
        cents % 100n
    ).toString().padStart(2, '0')}`;
}

// AGREGASI LINTAS SHARD
app.get('/analytics/orders', dbRoute(async (req, res) => {
    const results = await Promise.all(
        shards.map(async (pool, i) => {
            const result = await pool.query(`
                SELECT
                    COUNT(*) AS total_orders,
                    COALESCE(SUM(total * 100), 0)
                        ::bigint AS revenue_cents
                FROM orders
                WHERE status = 'COMPLETED'
            `);

            return {
                shard: i + 1,
                total_orders: Number(
                    result.rows[0].total_orders
                ),
                revenue_cents: BigInt(
                    result.rows[0].revenue_cents
                )
            };
        })
    );

    const totalOrders = results.reduce(
        (sum, row) => sum + row.total_orders, 0
    );

    const totalRevenue = results.reduce(
        (sum, row) => sum + row.revenue_cents, 0n
    );

    res.json({
        query_type: 'cross-shard aggregation',
        shards_accessed: SHARD_COUNT,
        total_orders: totalOrders,
        total_revenue: formatMoney(totalRevenue),
        shard_details: results.map(row => ({
            shard: row.shard,
            total_orders: row.total_orders,
            revenue: formatMoney(row.revenue_cents)
        }))
    });
}));

require('./saga').registerSagaRoutes(app);

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Active shards: ${SHARD_COUNT}`);
});
