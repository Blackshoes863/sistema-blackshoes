const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "..", "app.js"), "utf8");
const migration = readFileSync(join(__dirname, "..", "supabase", "migrations", "202610240001_accessory_subcategories.sql"), "utf8");
function slice(start, end) { return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))); }

function setup(products = [], custom = []) {
  const select = { value: "", innerHTML: "", disabled: false };
  const context = vm.createContext({
    state: { products, customProductCategories: custom },
    normalizeCustomProductCategories: rows => rows,
    canonicalProductCategory: category => category.toLowerCase() === "accesorios" ? "Accesorios" : category,
    isAccessoryCategory: () => false,
    htmlAttr: value => String(value),
    document: { getElementById: id => id === "productSubcategory" ? select : { value: "Accesorios" } },
  });
  vm.runInContext(slice("const clothingSubcategories =", "const categoryAliases =")
    + slice("function categoryKey(", "function canonicalCategory(")
    + slice("function productSubcategories(", "function isAccessoryCategory(")
    + slice("function renderProductSubcategoryOptions(", "function updateProductCode("), context);
  return { context, select };
}

test("Accesorios ofrece Gorras, Medias, Mochilas, Morrales y Bolsos", () => {
  const { context } = setup();
  assert.deepEqual(Array.from(context.productSubcategories("Accesorios")), ["Bolsos", "Gorras", "Medias", "Mochilas", "Morrales"]);
  assert.deepEqual(Array.from(context.productSubcategories("Remeras")), ["Deportivo", "Urbano"]);
});

test("la cache y productos viejos no reintroducen Bijouterie o Lentes en nuevas cargas", () => {
  const products = [{ category: "Accesorios", subcategory: "Lentes" }, { category: "Accesorios", subcategory: "Bijouterie" }];
  const before = JSON.stringify(products);
  const { context } = setup(products, [
    { category: "Accesorios", subcategory: "BIJOUTERIE", active: true },
    { category: "Accesorios", subcategory: "Lentes", active: true },
    { category: "Accesorios", subcategory: "Mochilas", active: true },
    { category: "Remeras", subcategory: "Lentes", active: true },
  ]);
  assert.deepEqual(Array.from(context.productSubcategories("Accesorios")), ["Bolsos", "Gorras", "Medias", "Mochilas", "Morrales"]);
  assert(context.productSubcategories("Remeras").includes("Lentes"));
  assert.equal(JSON.stringify(products), before);
});

test("un producto existente conserva su etiqueta anterior al editarlo", () => {
  const { context, select } = setup();
  context.renderProductSubcategoryOptions("Accesorios");
  assert.doesNotMatch(select.innerHTML, /Bijouterie|Lentes/);
  context.renderProductSubcategoryOptions("Accesorios", "Lentes");
  assert.match(select.innerHTML, /value="Lentes" selected/);
  assert.match(select.innerHTML, /Mochilas|Morrales|Bolsos/);
  assert.equal(select.disabled, false);
});

test("migracion de subcategorias en PostgreSQL", { skip: !process.env.BLACKSHOES_PGLITE_MODULE }, async () => {
  const { PGlite } = require(process.env.BLACKSHOES_PGLITE_MODULE);
  const db = new PGlite();
  try {
    await db.exec(`
      create table product_categories(id uuid primary key default gen_random_uuid(), slug text unique, archived_at timestamptz);
      create table product_subcategories(id uuid primary key default gen_random_uuid(),category_id uuid references product_categories,
        name text,slug text,active boolean default true,sort_order int default 0,archived_at timestamptz,updated_at timestamptz default now(),unique(category_id,slug));
      create table products(id uuid primary key default gen_random_uuid(),name text,subcategory_id uuid references product_subcategories,archived_at timestamptz);
    `);
    await assert.rejects(db.exec(migration), /No se encontro la categoria/);
    await db.exec("rollback");
    await db.exec(`
      insert into product_categories(slug) values ('accesorios'),('remeras');
      insert into product_subcategories(category_id,name,slug) select id,s.name,s.slug
      from product_categories cross join (values ('Bijouterie','bijouterie'),('Lentes','lentes'),('Gorras','gorras'),('Medias','medias')) s(name,slug);
      insert into product_subcategories(category_id,name,slug,active,archived_at)
        select id,'Mochilas','mochilas',false,now() from product_categories where slug='accesorios';
      insert into products(name,subcategory_id) select 'Producto previo',s.id from product_subcategories s
        join product_categories c on c.id=s.category_id where c.slug='accesorios' and s.slug='bijouterie';
    `);
    const before = (await db.query("select * from products")).rows;
    const oldId = (await db.query("select s.id from product_subcategories s join product_categories c on c.id=s.category_id where c.slug='accesorios' and s.slug='mochilas'")).rows[0].id;
    await db.exec(migration);
    await db.exec(migration);
    const rows = (await db.query("select s.* from product_subcategories s join product_categories c on c.id=s.category_id where c.slug='accesorios' order by s.slug")).rows;
    assert.equal(rows.length, 7);
    assert.equal(rows.find(r => r.slug === "lentes").active, false);
    assert.equal(rows.find(r => r.slug === "bijouterie").active, true);
    for (const slug of ["gorras", "medias", "mochilas", "morrales", "bolsos"]) assert.equal(rows.find(r => r.slug === slug).active, true);
    assert.equal(rows.find(r => r.slug === "mochilas").archived_at, null);
    assert.equal(rows.find(r => r.slug === "mochilas").id, oldId);
    assert.deepEqual((await db.query("select * from products")).rows, before);
    assert.equal((await db.query("select s.active from product_subcategories s join product_categories c on c.id=s.category_id where c.slug='remeras' and s.slug='lentes'")).rows[0].active, true);
  } finally { await db.close(); }
});
