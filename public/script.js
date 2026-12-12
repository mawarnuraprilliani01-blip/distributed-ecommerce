const $ = id => document.getElementById(id);

const rupiah = value =>
    new Intl.NumberFormat('id-ID', {
        style: 'currency',
        currency: 'IDR',
        maximumFractionDigits: 0
    }).format(Number(value));

const number = value =>
    Number(value).toLocaleString('id-ID');

let customers = [];
let products = [];

let customerPage = 1;
let productPage = 1;

const pageSize = 10;

let lastCheckout = null;
let checkoutBusy = false;

// Mengambil data API
async function api(url, options) {
    const response = await fetch(url, options);
    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || 'Request failed');
    }

    return data;
}

// Membuat tabel secara aman
function renderRows(id, rows) {
    const tbody = $(id);
    tbody.replaceChildren();

    rows.forEach(row => {
        const tr = document.createElement('tr');

        row.forEach(value => {
            const td = document.createElement('td');
            td.textContent = value;
            tr.appendChild(td);
        });

        tbody.appendChild(tr);
    });
}

// Status database
async function loadHealth() {
    try {
        const data = await api('/health');
        $('nodes').replaceChildren();

        data.database_status.forEach(node => {
            const div = document.createElement('div');
            div.className = 'node';

            const title = document.createElement('h3');
            title.textContent = `Shard ${node.shard}`;

            const status = document.createElement('strong');
            status.className =
                node.status === 'ONLINE'
                    ? 'online' : 'offline';

            status.textContent = node.status;

            div.append(title, status);
            $('nodes').appendChild(div);
        });
    } catch (error) {
        $('nodes').textContent =
            'Monitoring tidak tersedia: ' + error.message;
    }
}

// Pagination customers
function renderCustomers() {
    const totalPages = Math.max(
        1, Math.ceil(customers.length / pageSize)
    );

    customerPage = Math.min(customerPage, totalPages);

    const start = (customerPage - 1) * pageSize;

    renderRows(
        'customerTable',
        customers.slice(start, start + pageSize)
            .map(c => [
                c.customer_id,
                c.name,
                c.email,
                'Shard ' + c.shard
            ])
    );

    $('customerPage').textContent =
        `${customerPage} / ${totalPages}`;

    $('customerPrev').disabled = customerPage === 1;
    $('customerNext').disabled = customerPage >= totalPages;
}

// Pagination products
function renderProducts() {
    const totalPages = Math.max(
        1, Math.ceil(products.length / pageSize)
    );

    productPage = Math.min(productPage, totalPages);

    const start = (productPage - 1) * pageSize;

    renderRows(
        'productTable',
        products.slice(start, start + pageSize)
            .map(p => [
                p.product_id,
                p.name,
                p.category,
                rupiah(p.price),
                p.stock,
                'Shard ' + p.shard
            ])
    );

    $('productPage').textContent =
        `${productPage} / ${totalPages}`;

    $('productPrev').disabled = productPage === 1;
    $('productNext').disabled = productPage >= totalPages;
}

// Scatter-gather customers
async function loadCustomers() {
    try {
        const data = await api('/customers');
        customers = data.data;
        $('customerCount').textContent = number(data.total);
        renderCustomers();
    } catch (error) {
        customers = [];
        renderCustomers();
        $('customerCount').textContent = 'Unavailable';
        renderRows('customerTable', [[error.message]]);
    }
}

// Scatter-gather products
async function loadProducts() {
    try {
        const data = await api('/products');
        products = data.data;
        $('productCount').textContent = number(data.total);
        renderProducts();
    } catch (error) {
        products = [];
        renderProducts();
        $('productCount').textContent = 'Unavailable';
        renderRows('productTable', [[error.message]]);
    }
}

// Agregasi lintas shard
async function loadAnalytics() {
    try {
        const data = await api('/analytics/orders');

        $('orderCount').textContent =
            number(data.total_orders);

        $('revenue').textContent =
            rupiah(data.total_revenue);

        renderRows(
            'analyticsTable',
            data.shard_details.map(s => [
                'Shard ' + s.shard,
                number(s.total_orders),
                rupiah(s.revenue)
            ])
        );
    } catch (error) {
        $('orderCount').textContent = 'Unavailable';
        $('revenue').textContent = 'Unavailable';

        renderRows(
            'analyticsTable',
            [[error.message]]
        );
    }
}

// Single shard query
$('searchForm').addEventListener('submit', async e => {
    e.preventDefault();

    const id = $('searchId').value;

    try {
        const data = await api(`/customers/${id}`);

        $('searchResult').textContent =
            JSON.stringify(data, null, 2);
    } catch (error) {
        $('searchResult').textContent = error.message;
    }
});

// Transaksi Saga
async function submitCheckout(payload) {
    if (checkoutBusy) return;

    checkoutBusy = true;
    $('checkoutButton').disabled = true;
    $('retryButton').disabled = true;

    $('checkoutResult').textContent =
        'Memproses transaksi...';

    try {
        const response = await fetch('/orders', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        const data = await response.json();

        $('checkoutResult').textContent =
            `HTTP ${response.status}\n` +
            JSON.stringify(data, null, 2);

        await refreshDashboard();
    } catch (error) {
        $('checkoutResult').textContent =
            'Koneksi gagal. Gunakan Retry Transaksi Terakhir.' +
            '\nSaga ID: ' + payload.saga_id;
    } finally {
        checkoutBusy = false;
        $('checkoutButton').disabled = false;
        $('retryButton').disabled = false;
    }
}

$('checkoutForm').addEventListener('submit', async e => {
    e.preventDefault();

    if (checkoutBusy) return;

    lastCheckout = {
        saga_id: crypto.randomUUID(),
        customer_id: Number($('customerId').value),
        product_id: Number($('productId').value),
        quantity: Number($('quantity').value),
        simulate_failure: $('simulateFailure').checked
    };

    await submitCheckout(lastCheckout);
});

// Retry menggunakan Saga ID yang sama
$('retryButton').addEventListener('click', async () => {
    if (lastCheckout) {
        await submitCheckout(lastCheckout);
    }
});

$('customerPrev').onclick = () => {
    if (customerPage > 1) customerPage--;
    renderCustomers();
};

$('customerNext').onclick = () => {
    customerPage++;
    renderCustomers();
};

$('productPrev').onclick = () => {
    if (productPage > 1) productPage--;
    renderProducts();
};

$('productNext').onclick = () => {
    productPage++;
    renderProducts();
};

// Refresh seluruh dashboard
async function refreshDashboard() {
    await Promise.all([
        loadHealth(),
        loadCustomers(),
        loadProducts(),
        loadAnalytics()
    ]);
}

$('refresh').addEventListener('click', refreshDashboard);

refreshDashboard();
