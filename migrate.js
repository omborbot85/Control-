const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

// .env faylidan o'qish (agar mavjud bo'lsa)
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q */ }

const connectionString = process.env.DATABASE_URL || "postgresql://sardor:PAROLINGIZNI_SHU_YERGA_YOZING@localhost:5432/shtrix_cod";
const pool = new Pool({ connectionString });

async function migrate() {
  const jsonPath = path.join(__dirname, "data.json");
  if (!fs.existsSync(jsonPath)) {
    console.error("❌ Xatolik: data.json fayli topilmadi!");
    process.exit(1);
  }

  console.log("🛠 PostgreSQL jadvallari tekshirilmoqda va yaratilmoqda...");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      barcode VARCHAR(50) UNIQUE NOT NULL,
      package_qty INT DEFAULT 1,
      stock INT DEFAULT 0,
      location VARCHAR(100),
      weight_per_piece NUMERIC DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS movements (
      id VARCHAR(50) PRIMARY KEY,
      product_id VARCHAR(50) REFERENCES products(id) ON DELETE CASCADE,
      product_name VARCHAR(200),
      barcode VARCHAR(50),
      action VARCHAR(10),
      unit VARCHAR(20),
      quantity INT,
      before_val INT,
      after_val INT,
      note TEXT,
      date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_config (
      key VARCHAR(50) PRIMARY KEY,
      val INT DEFAULT 0
    );
  `);

  console.log("📂 data.json o'qilmoqda...");
  const raw = fs.readFileSync(jsonPath, "utf8");
  const db = JSON.parse(raw);

  console.log("🔄 Ma'lumotlar 'shtrix_cod' bazasiga kiritilmoqda...");

  // 1. Tovarlarni ko'chirish
  let productCount = 0;
  if (Array.isArray(db.products)) {
    for (const p of db.products) {
      await pool.query(
        `INSERT INTO products (id, name, barcode, package_qty, stock, location, weight_per_piece, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) 
         ON CONFLICT (id) DO UPDATE SET 
           name = EXCLUDED.name,
           barcode = EXCLUDED.barcode,
           package_qty = EXCLUDED.package_qty,
           stock = EXCLUDED.stock,
           location = EXCLUDED.location,
           weight_per_piece = EXCLUDED.weight_per_piece`,
        [
          p.id, 
          p.name, 
          p.barcode, 
          p.packageQty || 1, 
          p.stock || 0, 
          p.location || '', 
          p.weight_per_piece || p.weightPerPiece || 0, 
          p.createdAt || new Date().toISOString()
        ]
      );
      productCount++;
    }
  }
  console.log(`✅ ${productCount} ta tovar muvaffaqiyatli ko'chirildi.`);

  // 2. Harakatlar jurnalini ko'chirish
  let movementCount = 0;
  if (Array.isArray(db.movements)) {
    for (const m of db.movements) {
      await pool.query(
        `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, quantity, before_val, after_val, note, date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) 
         ON CONFLICT (id) DO NOTHING`,
        [
          m.id, 
          m.productId, 
          m.productName, 
          m.barcode, 
          m.action, 
          m.unit || 'piece', 
          m.quantity || 0, 
          m.before !== undefined ? m.before : m.before_val, 
          m.after !== undefined ? m.after : m.after_val, 
          m.note || '', 
          m.date || new Date().toISOString()
        ]
      );
      movementCount++;
    }
  }
  console.log(`✅ ${movementCount} ta harakatlar tarixi ko'chirildi.`);

  // 3. Counter qiymatini yozish
  const counterVal = db.counter || 0;
  await pool.query(
    `INSERT INTO app_config (key, val) VALUES ('counter', $1) 
     ON CONFLICT (key) DO UPDATE SET val = EXCLUDED.val`,
    [counterVal]
  );
  console.log(`✅ Shtrix-kod counter qiymati (${counterVal}) bazaga yozildi.`);

  console.log("🎉 Migratsiya to'liq yakunlandi!");
  process.exit(0);
}

migrate().catch(err => {
  console.error("❌ Migratsiya paytida xatolik yuz berdi:", err);
  process.exit(1);
});
