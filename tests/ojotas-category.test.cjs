const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const root = join(__dirname, "..");
const source = readFileSync(join(root, "app.js"), "utf8");
const migration = readFileSync(join(root, "supabase", "migrations", "202612030001_ojotas_category.sql"), "utf8");
function slice(start, end) { return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))); }
function setup(custom = []) {
  const context = vm.createContext({
    state: { products: [{ code: "F001" }, { code: "F003" }], customProductCategories: custom },
    normalizeCustomProductCategories: rows => rows,
    document: { getElementById: () => null },
    isAccessoryCategory: () => false,
  });
  vm.runInContext(slice("const categoryPrefixes =", "const commonProductColors =")
    + slice("const clothingSubcategories =", "const argentineProvinces =")
    + slice("const clothingSizeOptions =", "function nextSuggestedProductSize(")
    + slice("function categoryKey(", "function canonicalSaleItemCategory(")
    + slice("function productSubcategories(", "function isAccessoryCategory(")
    + slice("function prefixForCategory(", "async function nextCloudProductCode(")
    + "\nglobalThis.categories = baseProductCategories;", context);
  return context;
}

test("Ojotas aparece como categoria con talles numericos y combinados de calzado", () => {
  const c = setup();
  assert(c.categories.includes("Ojotas"));
  assert.deepEqual(Array.from(c.productSuggestedSizes("Ojotas")), Array.from(c.productSuggestedSizes("Zapatillas")));
  for (const size of ["34", "35/36", "40/41", "45"]) assert(c.productSuggestedSizes("Ojotas").includes(size));
  assert(!c.productSuggestedSizes("Ojotas").includes("M"));
  assert(c.productSuggestedSizes("Remeras").includes("M/L"));
});

test("Ojotas usa Deportivo/Urbano y genera F sin interferir con otros codigos", () => {
  const c = setup();
  assert.deepEqual(Array.from(c.productSubcategories("Ojotas")), ["Deportivo", "Urbano"]);
  assert.equal(c.prefixForCategory("Ojotas"), "F");
  assert.equal(c.nextProductCode("Ojotas"), "F002");
  assert.equal(c.prefixForCategory("Conjuntos"), "O");
  assert.equal(c.prefixForCategory("Zapatillas"), "Z");
  assert.deepEqual(Array.from(c.productSuggestedSizes("ojotas")), Array.from(c.productSuggestedSizes("Ojotas")));
});

test("conserva el prefijo de Ojotas si ya habia sido configurada manualmente", () => {
  const c = setup([{ category: "Ojotas", subcategory: "", prefix: "Q", active: true }]);
  assert.equal(c.prefixForCategory("Ojotas"), "Q");
  assert.equal(c.nextProductCode("Ojotas"), "Q001");
});

test("migracion Ojotas en PostgreSQL: idempotencia y proteccion de datos", { skip: !process.env.BLACKSHOES_PGLITE_MODULE }, async () => {
  const { PGlite } = require(process.env.BLACKSHOES_PGLITE_MODULE);
  const db = new PGlite();
  try {
    await db.exec(`
      create table product_categories(id uuid primary key default gen_random_uuid(),name text,slug text unique,code text,
        active boolean default true,sort_order int default 0,archived_at timestamptz,updated_at timestamptz default now());
      create table product_subcategories(id uuid primary key default gen_random_uuid(),category_id uuid references product_categories,
        name text,slug text,active boolean default true,sort_order int default 0,archived_at timestamptz,
        updated_at timestamptz default now(),unique(category_id,slug));
      create table products(id uuid primary key default gen_random_uuid(),category_id uuid references product_categories,sku text unique,name text);
      insert into product_categories(name,slug,code) values('Zapatillas','zapatillas','Z');
      insert into products(category_id,sku,name) select id,'Z001','Producto previo' from product_categories;
    `);
    const before = (await db.query("select * from products")).rows;
    await db.exec(migration);
    await db.exec(migration);
    let category = (await db.query("select * from product_categories where slug='ojotas'")).rows;
    assert.equal(category.length, 1);
    assert.equal(category[0].code, "F");
    assert.equal(category[0].active, true);
    const categoryId = category[0].id;
    const subcategories = (await db.query("select * from product_subcategories order by slug")).rows;
    assert.deepEqual(subcategories.map(s => s.name), ["Deportivo", "Urbano"]);
    await db.exec("update product_categories set code='Q', active=false, archived_at=now() where slug='ojotas'; update product_subcategories set active=false,archived_at=now();");
    await db.exec(migration);
    category = (await db.query("select * from product_categories where slug='ojotas'")).rows[0];
    assert.equal(category.id, categoryId);
    assert.equal(category.code, "Q");
    assert.equal(category.archived_at, null);
    assert.equal((await db.query("select count(*)::int as n from product_subcategories where active and archived_at is null")).rows[0].n, 2);
    assert.deepEqual((await db.query("select * from products")).rows, before);
    await db.exec("delete from product_subcategories; delete from product_categories where slug='ojotas'; insert into product_categories(name,slug,code) values('Categoria propia','propia','F');");
    await assert.rejects(db.exec(migration), /prefijo F ya esta en uso/);
    await db.exec("rollback");
    assert.equal((await db.query("select count(*)::int as n from product_categories where slug='ojotas'")).rows[0].n, 0);
    await db.exec("update product_categories set code='B' where slug='propia'; insert into products(category_id,sku,name) select id,'F001','Codigo previo' from product_categories where slug='propia';");
    await assert.rejects(db.exec(migration), /prefijo F ya esta en uso/);
    await db.exec("rollback");
  } finally { await db.close(); }
});
