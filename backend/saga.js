const { randomUUID } = require('crypto');
const { getShard, getShardNumber } = require('./router');

// Transaksi lokal PostgreSQL
async function transaction(pool, handler) {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        const result = await handler(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function httpError(status, message) {
    const error = new Error(message);
    error.httpStatus = status;
    return error;
}

// Reservasi stok pada shard produk
async function reserveStock(saga) {
    return transaction(
        getShard(saga.product_id),
        async client => {
            const product = await client.query(
                `SELECT * FROM products
                 WHERE product_id = $1 FOR UPDATE`,
                [saga.product_id]
            );

            if (!product.rows.length) {
                throw new Error('Product not found');
            }

            const existing = await client.query(
                `SELECT * FROM stock_reservations
                 WHERE saga_id = $1`,
                [saga.saga_id]
            );

            if (existing.rows.length) {
                const reservation = existing.rows[0];

                if (
                    reservation.product_id !== saga.product_id ||
                    reservation.quantity !== saga.quantity ||
                    reservation.status !== 'RESERVED'
                ) {
                    throw new Error('Invalid reservation');
                }

                return product.rows[0].price;
            }

            const updated = await client.query(
                `UPDATE products
                 SET stock = stock - $1
                 WHERE product_id = $2
                 AND stock >= $1
                 RETURNING price`,
                [saga.quantity, saga.product_id]
            );

            if (!updated.rows.length) {
                throw new Error('Insufficient stock');
            }

            await client.query(
                `INSERT INTO stock_reservations
                 (saga_id, product_id, quantity, status)
                 VALUES ($1, $2, $3, 'RESERVED')`,
                [
                    saga.saga_id,
                    saga.product_id,
                    saga.quantity
                ]
            );

            return updated.rows[0].price;
        }
    );
}

// Transaksi kompensasi pada shard produk
async function compensateStock(saga) {
    return transaction(
        getShard(saga.product_id),
        async client => {
            const product = await client.query(
                `SELECT product_id FROM products
                 WHERE product_id = $1 FOR UPDATE`,
                [saga.product_id]
            );

            if (!product.rows.length) return;

            const result = await client.query(
                `SELECT * FROM stock_reservations
                 WHERE saga_id = $1 FOR UPDATE`,
                [saga.saga_id]
            );

            if (!result.rows.length) {
                await client.query(
                    `INSERT INTO stock_reservations
                     (saga_id, product_id, quantity, status)
                     VALUES ($1, $2, $3, 'CANCELLED')`,
                    [
                        saga.saga_id,
                        saga.product_id,
                        saga.quantity
                    ]
                );
                return;
            }

            const reservation = result.rows[0];

            if (
                reservation.product_id !== saga.product_id ||
                reservation.quantity !== saga.quantity
            ) {
                throw new Error('Reservation mismatch');
            }

            if (reservation.status === 'RESERVED') {
                await client.query(
                    `UPDATE products
                     SET stock = stock + $1
                     WHERE product_id = $2`,
                    [reservation.quantity, reservation.product_id]
                );

                await client.query(
                    `UPDATE stock_reservations
                     SET status = 'CANCELLED'
                     WHERE saga_id = $1`,
                    [saga.saga_id]
                );
            }
        }
    );
}

// Membuat pesanan dan mencatat Saga secara permanen
async function createSaga(sagaId, customerId, productId,
                          quantity, simulateFailure) {

    return transaction(
        getShard(customerId),
        async client => {
            const customer = await client.query(
                `SELECT customer_id FROM customers
                 WHERE customer_id = $1`,
                [customerId]
            );

            if (!customer.rows.length) {
                throw httpError(404, 'Customer not found');
            }

            const inserted = await client.query(
                `INSERT INTO saga_transactions
                 (saga_id, order_id, customer_id,
                  product_id, quantity, status)
                 VALUES ($1, $1, $2, $3, $4, $5)
                 ON CONFLICT (saga_id) DO NOTHING
                 RETURNING saga_id`,
                [
                    sagaId,
                    customerId,
                    productId,
                    quantity,
                    simulateFailure ? 'PENDING_TEST' : 'PENDING'
                ]
            );

            if (inserted.rows.length) {
                await client.query(
                    `INSERT INTO orders
                     (order_id, customer_id, total, status)
                     VALUES ($1, $2, 0, 'PENDING')`,
                    [sagaId, customerId]
                );
            }

            const result = await client.query(
                `SELECT * FROM saga_transactions
                 WHERE saga_id = $1`,
                [sagaId]
            );

            const saga = result.rows[0];

            if (
                saga.customer_id !== customerId ||
                saga.product_id !== productId ||
                saga.quantity !== quantity
            ) {
                throw httpError(409, 'Saga ID already used');
            }

            return saga;
        }
    );
}

// Menjalankan atau melanjutkan Saga
async function processSaga(customerId, sagaId) {
    const pool = getShard(customerId);

    let status = await transaction(pool, async client => {
        const result = await client.query(
            `SELECT * FROM saga_transactions
             WHERE saga_id = $1 AND customer_id = $2
             FOR UPDATE`,
            [sagaId, customerId]
        );

        if (!result.rows.length) {
            throw httpError(404, 'Saga not found');
        }

        const saga = result.rows[0];

        if (!['PENDING', 'PENDING_TEST'].includes(saga.status)) {
            return saga.status;
        }

        let price;

        try {
            price = await reserveStock(saga);

            if (saga.status === 'PENDING_TEST') {
                throw new Error(
                    'Simulated failure after stock reservation'
                );
            }
        } catch (error) {
            console.error('Saga failure:', error.message);

            await client.query(
                `UPDATE saga_transactions
                 SET status = 'COMPENSATION_PENDING',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE saga_id = $1`,
                [sagaId]
            );

            return 'COMPENSATION_PENDING';
        }

        await client.query(
            `INSERT INTO order_items
             (order_id, customer_id, product_id,
              quantity, price)
             VALUES ($1, $2, $3, $4, $5)`,
            [
                saga.order_id,
                customerId,
                saga.product_id,
                saga.quantity,
                price
            ]
        );

        await client.query(
            `UPDATE orders
             SET total = $2::numeric * $3::integer,
                 status = 'COMPLETED'
             WHERE order_id = $1`,
            [saga.order_id, price, saga.quantity]
        );

        await client.query(
            `UPDATE saga_transactions
             SET status = 'COMPLETED',
                 updated_at = CURRENT_TIMESTAMP
             WHERE saga_id = $1`,
            [sagaId]
        );

        return 'COMPLETED';
    });

    // Kompensasi dijalankan setelah statusnya tersimpan
    if (status === 'COMPENSATION_PENDING') {
        status = await transaction(pool, async client => {
            const result = await client.query(
                `SELECT * FROM saga_transactions
                 WHERE saga_id = $1 FOR UPDATE`,
                [sagaId]
            );

            const saga = result.rows[0];

            if (saga.status !== 'COMPENSATION_PENDING') {
                return saga.status;
            }

            try {
                await compensateStock(saga);
            } catch (error) {
                console.error(
                    'Compensation pending:', error.message
                );

                return 'COMPENSATION_PENDING';
            }

            await client.query(
                `UPDATE orders
                 SET status = 'CANCELLED', total = 0
                 WHERE order_id = $1`,
                [saga.order_id]
            );

            await client.query(
                `UPDATE saga_transactions
                 SET status = 'CANCELLED',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE saga_id = $1`,
                [sagaId]
            );

            return 'CANCELLED';
        });
    }

    return getSaga(customerId, sagaId);
}

// Membaca status transaksi
async function getSaga(customerId, sagaId) {
    const result = await getShard(customerId).query(
        `SELECT s.*, o.total
         FROM saga_transactions s
         JOIN orders o ON o.order_id = s.order_id
         WHERE s.saga_id = $1 AND s.customer_id = $2`,
        [sagaId, customerId]
    );

    if (!result.rows.length) {
        throw httpError(404, 'Saga not found');
    }

    const saga = result.rows[0];

    return {
        transaction_type: 'Saga',
        saga_id: saga.saga_id,
        order_id: saga.order_id,
        customer_id: saga.customer_id,
        product_id: saga.product_id,
        customer_shard: getShardNumber(saga.customer_id),
        product_shard: getShardNumber(saga.product_id),
        quantity: saga.quantity,
        total: saga.total,
        status: saga.status
    };
}

// Validasi input
function validId(value) {
    return Number.isInteger(value) &&
           value > 0 && value <= 2147483647;
}

function validUUID(value) {
    return typeof value === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
        .test(value);
}

// Penanganan error endpoint Saga
function sagaRoute(handler) {
    return async (req, res) => {
        try {
            await handler(req, res);
        } catch (error) {
            console.error(error.message);

            res.status(error.httpStatus || 503).json({
                error: error.httpStatus
                    ? error.message
                    : 'Transaction unavailable. Retry using the same Saga ID.'
            });
        }
    };
}

function sendResult(res, result) {
    const statusCode =
        result.status === 'COMPLETED' ? 200 :
        result.status === 'CANCELLED' ? 409 : 202;

    res.status(statusCode).json(result);
}

function registerSagaRoutes(app) {
    app.post('/orders', sagaRoute(async (req, res) => {
        const customerId = Number(req.body.customer_id);
        const productId = Number(req.body.product_id);
        const quantity = Number(req.body.quantity);
        const sagaId = req.body.saga_id || randomUUID();

        if (
            !validId(customerId) ||
            !validId(productId) ||
            !validId(quantity) ||
            !validUUID(sagaId)
        ) {
            throw httpError(400, 'Invalid checkout data');
        }

        await createSaga(
            sagaId,
            customerId,
            productId,
            quantity,
            req.body.simulate_failure === true
        );

        const result = await processSaga(customerId, sagaId);

        sendResult(res, result);
    }));

    app.get('/sagas/:customerId/:sagaId',
        sagaRoute(async (req, res) => {
            const customerId = Number(req.params.customerId);
            const sagaId = req.params.sagaId;

            if (!validId(customerId) || !validUUID(sagaId)) {
                throw httpError(400, 'Invalid Saga ID');
            }

            res.json(await getSaga(customerId, sagaId));
        })
    );

    app.post('/sagas/:customerId/:sagaId/retry',
        sagaRoute(async (req, res) => {
            const customerId = Number(req.params.customerId);
            const sagaId = req.params.sagaId;

            if (!validId(customerId) || !validUUID(sagaId)) {
                throw httpError(400, 'Invalid Saga ID');
            }

            sendResult(
                res,
                await processSaga(customerId, sagaId)
            );
        })
    );
}

module.exports = { registerSagaRoutes };
