const { shards, SHARD_COUNT } = require('./db');
const categories = ['Split Standard','Split Inverter','Split Low Watt','Cassette','Floor Standing','Split Premium','Split Smart','Split Compact','Cassette Inverter','Floor Standing Inverter'];
const brands = ['Daikin','Panasonic','Sharp','LG','Gree','Midea','Samsung','Aqua','Toshiba','Hisense'];
const base = [2700000,4200000,3100000,8500000,12000000,5500000,4600000,2500000,11000000,15000000];
function product(id) {
    const n=id-1, c=n%10, b=(Math.floor(n/10)+c)%10;
    const capacities = [3,4,8,9].includes(c) ? ['2','2.5','3','4','5'] : ['0.5','0.75','1','1.5','2'];
    const cap=capacities[Math.floor(n/100)%5];
    return {product_id:id,name:`${brands[b]} ${categories[c]} ${cap} PK · AGS-${String(id).padStart(4,'0')}`,price:base[c]+Math.round(Number(cap)*750000)+(b*65000)+Math.floor(n/500)*50000,stock:100,category_id:c+1};
}
function order(id) {
    const a=product((id-1)%3000+1),b=product(id%3000+1);
    const oid='00000000-0000-0000-0000-'+String(id).padStart(12,'0');
    return {order_id:oid,customer_id:id,total:a.price+b.price,items:[a,b].map(p=>({order_id:oid,customer_id:id,product_id:p.product_id,quantity:1,price:p.price}))};
}
async function seed(){
    console.log(`Seeding ALTAMA: ${SHARD_COUNT} shards...`);
    for(let i=0;i<SHARD_COUNT;i++){
        const client=await shards[i].connect();
        try{
            await client.query('BEGIN');
            await client.query(`INSERT INTO categories(category_id,name) SELECT x.category_id,x.name FROM jsonb_to_recordset($1::jsonb) AS x(category_id integer,name text) ON CONFLICT(category_id) DO UPDATE SET name=EXCLUDED.name`,[JSON.stringify(categories.map((name,i)=>({category_id:i+1,name})))]);
            await client.query(`INSERT INTO customers(customer_id,name,email) SELECT id,'Customer '||id,'customer'||id||'@example.com' FROM generate_series(1,9000) g(id) WHERE id % $1=$2 ON CONFLICT(customer_id) DO NOTHING`,[SHARD_COUNT,i]);
            const products=Array.from({length:3000},(_,j)=>j+1).filter(id=>id%SHARD_COUNT===i).map(product);
            await client.query(`INSERT INTO products(product_id,name,price,stock,category_id) SELECT product_id,name,price,stock,category_id FROM jsonb_to_recordset($1::jsonb) AS x(product_id integer,name text,price numeric,stock integer,category_id integer) ON CONFLICT(product_id) DO NOTHING`,[JSON.stringify(products)]);
            const orders=Array.from({length:6000},(_,j)=>j+1).filter(id=>id%SHARD_COUNT===i).map(order);
            const inserted=await client.query(`INSERT INTO orders(order_id,customer_id,total,status) SELECT order_id,customer_id,total,'COMPLETED' FROM jsonb_to_recordset($1::jsonb) AS x(order_id uuid,customer_id integer,total numeric) ON CONFLICT(order_id) DO NOTHING RETURNING order_id`,[JSON.stringify(orders.map(({items,...o})=>o))]);
            const fresh=new Set(inserted.rows.map(x=>x.order_id));
            const items=orders.filter(o=>fresh.has(o.order_id)).flatMap(o=>o.items);
            await client.query(`INSERT INTO order_items(order_id,customer_id,product_id,quantity,price) SELECT order_id,customer_id,product_id,quantity,price FROM jsonb_to_recordset($1::jsonb) AS x(order_id uuid,customer_id integer,product_id integer,quantity integer,price numeric)`,[JSON.stringify(items)]);
            await client.query('COMMIT');console.log(`Shard ${i+1}: SUCCESS`);
        }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e}finally{client.release()}
    }
    console.log('Seeding completed successfully!');
}
seed().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>Promise.all(shards.map(p=>p.end())));
