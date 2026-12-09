const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "..", "app.js"), "utf8");
const search = source.slice(source.indexOf("const posEntryDrafts ="), source.indexOf("function productSearchOptions("));
const htmlAttr = source.slice(source.indexOf("function htmlAttr("), source.indexOf("function showActionToast("));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const row = (sku = "Z001", variants = []) => ({ id: `id-${sku}`, sku, name: `Producto ${sku}`,
  price: 100, tracks_stock: variants.length > 0, published: false, product_variants: variants });

function setup() {
  const calls = [], added = [], notices = [];
  const classList = () => ({ add() {}, remove() {}, toggle() {} });
  const elements = Object.fromEntries(["productSearch", "posProductSuggestions", "productSize", "productQty", "addProductCart"]
    .map(id => [id, { id, value: id === "productQty" ? "1" : "", innerHTML: "", disabled: false, classList: classList(), focus() { context.document.activeElement = this; } }]));
  let handler = async () => ({ data: [row()], error: null });
  let clock = 100000;
  const context = vm.createContext({
    state: { products: [], carts: [{ id: "cart-1", items: [] }] },
    supabaseSession: { user: { id: "user-1" } },
    cloudEnabledWithSession: () => Boolean(context.supabaseSession?.user),
    document: { getElementById: id => elements[id], activeElement: elements.productSearch },
    Date: class extends Date { static now() { return clock; } },
    setTimeout: callback => queueMicrotask(callback),
    console: { warn() {} },
    money: value => `$ ${value}`,
    updateLocalAccessorySubcategorySelect() {},
    productHasSizeVariants: product => Boolean(product?.sizeVariants?.length),
    productAvailableSizeVariants: product => product.sizeVariants.filter(v => v.stock > 0),
    productNeedsCloudVariantHydration: () => false,
    activeCart: () => context.state.carts[0],
    addProductToCart: async (...args) => { added.push(args); },
    showActionToast: message => notices.push(message),
    alert: message => notices.push(message),
    supabaseClient: { from(table) {
      const request = { table };
      const builder = {
        select(value) { request.select = value; return builder; },
        is(field, value) { request[field] = value; return builder; },
        neq(field, value) { request.exclude = [field, value]; return builder; },
        ilike(field, value) { request.field = field; request.pattern = value; return builder; },
        order() { return builder; },
        limit(value) { request.limit = value; calls.push(request); return handler(request); },
      };
      return builder;
    } },
    mergeCloudProductsIntoState(rows) {
      const products = rows.map(r => ({ id: r.id, code: r.sku, description: r.name, category: "Zapatillas", price: r.price,
        tracksStock: r.tracks_stock, sizeVariants: (r.product_variants || []).map(v => ({ id: v.id, size: v.size, stock: v.current_stock })) }));
      products.forEach(product => { const index = context.state.products.findIndex(p => p.id === product.id);
        if (index < 0) context.state.products.push(product); else context.state.products[index] = product; });
      return products;
    },
  });
  vm.runInContext(htmlAttr + search + `
    globalThis.inspectSearch = () => ({ loads: posProductSearchLoads.size, cached: posProductSearchCache.size });
    globalThis.invalidateSearch = () => {posProductSearchRevision++;posProductSearchCache.clear();posProductSearchLoads.clear();};
  `, context);
  return { context, elements, calls, added, notices, handle: fn => { handler = fn; }, advance: ms => { clock += ms; } };
}

test("conserva codigo, talle y cantidad por venta y separa usuarios", () => {
  const h = setup();
  h.elements.productSearch.value = "Z001";
  h.context.rememberPosEntryField(h.elements.productSearch);
  h.elements.productSize.value = "41";
  h.context.rememberPosEntryField(h.elements.productSize);
  h.elements.productQty.value = "3";
  h.context.rememberPosEntryField(h.elements.productQty);
  const firstCart = h.context.state.carts[0];
  h.context.state.carts[0] = { id: "cart-2", items: [] };
  assert.equal(h.context.posEntryDraft().code, "");
  h.context.state.carts[0] = firstCart;
  assert.deepEqual(JSON.parse(JSON.stringify(h.context.posEntryDraft())), { code: "Z001", size: "41", quantity: "3" });
  h.elements.productSearch.value = "F001";
  h.context.rememberPosEntryField(h.elements.productSearch);
  assert.equal(h.context.posEntryDraft().size, "");
  assert.equal(h.elements.productSize.value, "");
  h.context.supabaseSession = { user: { id: "other-user" } };
  assert.equal(h.context.posEntryDraft().code, "");
});

test("redibujar Venta Local restaura el borrador y revalida los talles remotos", async () => {
  const h = setup();
  Object.assign(h.context, {
    saleLocalPaymentOptions: () => "", cartSubtotal: () => 0, cartTotal: () => 0,
    cartPaidAmount: () => 0, cartOutstandingDebt: () => 0, cartItemMetaLabel: () => "",
  });
  h.context.state.customers = [];
  h.context.state.activeView = "pos";
  vm.runInContext(source.slice(source.indexOf("function renderCartWorkspace("), source.indexOf("function updateCartPaymentPreview(")), h.context);
  const workspace = {};
  Object.defineProperty(workspace, "innerHTML", {
    set(html) {
      this.html = html;
      for (const id of ["productSearch", "productQty"]) {
        h.elements[id] = { ...h.elements[id], value: html.match(new RegExp(`id="${id}"[^>]*value="([^"]*)"`))[1] };
      }
      h.elements.productSize = { ...h.elements.productSize, value: "" };
    },
  });
  h.elements.cartWorkspace = workspace;
  Object.assign(h.context.posEntryDraft(), { code: "Z001", size: "41", quantity: "2" });
  h.handle(async () => ({ data: [row("Z001", [{ id: "v41", size: "41", current_stock: 4 }])], error: null }));
  h.context.renderCartWorkspace(h.context.state.carts[0]);
  await tick();
  assert.equal(h.elements.productSearch.value, "Z001");
  assert.equal(h.elements.productQty.value, "2");
  assert.equal(h.elements.productSize.disabled, false);
  assert.match(h.elements.productSize.innerHTML, /value="41" selected/);
  // Another navigation redraw replaces the inputs but keeps the same draft.
  h.context.renderCartWorkspace(h.context.state.carts[0]);
  await tick();
  assert.equal(h.elements.productSearch.value, "Z001");
  assert.match(h.elements.productSize.innerHTML, /value="41" selected/);
  assert.equal(h.added.length, 0);
});

test("busca prefijos en Supabase aunque no haya productos precargados", async () => {
  const h = setup();
  const products = await h.context.loadPosProducts("Z0");
  assert.equal(products[0].code, "Z001");
  assert.equal(h.context.state.products.length, 1);
  assert.equal(h.calls[0].table, "products");
  assert.equal(h.calls[0].pattern, "z0%");
  assert.equal(h.calls[0].limit, 12);
  assert.equal(h.calls[0].archived_at, null);
  assert.deepEqual(h.calls[0].exclude, ["sku", "MANUAL_INTERNAL"]);
  assert.match(h.calls[0].select, /product_variants/);
});

test("deduplica solicitudes, cachea brevemente y permite refrescar al agregar", async () => {
  const h = setup(); const pending = deferred();
  h.handle(() => pending.promise);
  const first = h.context.loadPosProducts("z001", { exact: true });
  const second = h.context.loadPosProducts("Z001", { exact: true });
  assert.equal(h.calls.length, 1);
  pending.resolve({ data: [row()], error: null });
  await Promise.all([first, second]);
  assert.equal(h.context.inspectSearch().loads, 0);
  h.handle(async () => ({ data: [row()], error: null }));
  await h.context.loadPosProducts("z001", { exact: true });
  assert.equal(h.calls.length, 1);
  await h.context.loadPosProducts("z001", { exact: true, force: true });
  assert.equal(h.calls.length, 2);
  h.advance(31000);
  await h.context.loadPosProducts("z001", { exact: true });
  assert.equal(h.calls.length, 3);
});

test("un error limpia la promesa y se puede reintentar", async () => {
  const h = setup();
  h.handle(async () => ({ error: { message: "sin conexion" } }));
  await assert.rejects(h.context.loadPosProducts("z001"), /sin conexion/);
  assert.equal(h.context.inspectSearch().loads, 0);
  h.handle(async () => ({ data: [row()], error: null }));
  assert.equal((await h.context.loadPosProducts("z001"))[0].code, "Z001");
});

test("una respuesta vieja no pisa las sugerencias de otro codigo", async () => {
  const h = setup(); const old = deferred(); const current = deferred();
  h.handle(request => request.pattern === "z0%" ? old.promise : current.promise);
  h.elements.productSearch.value = "Z0";
  const a = h.context.renderPosProductCodeSuggestions(); await tick();
  h.elements.productSearch.value = "F0";
  const b = h.context.renderPosProductCodeSuggestions(); await tick();
  current.resolve({ data: [row("F001")], error: null }); await b;
  old.resolve({ data: [row("Z001")], error: null }); await a;
  assert.match(h.elements.posProductSuggestions.innerHTML, /F001/);
  assert.doesNotMatch(h.elements.posProductSuggestions.innerHTML, /Z001/);
});

test("cerrar las sugerencias impide que una respuesta pendiente las reabra", async () => {
  const h = setup(); const pending = deferred();
  h.handle(() => pending.promise); h.elements.productSearch.value = "Z0";
  const request = h.context.renderPosProductCodeSuggestions(); await tick();
  h.context.closePosProductCodeSuggestions();
  pending.resolve({ data: [row()], error: null }); await request;
  assert.equal(h.elements.posProductSuggestions.innerHTML, "");
});

test("carga los talles de un codigo remoto sin visitar Productos", async () => {
  const h = setup(); h.elements.productSearch.value = "Z001";
  h.handle(async () => ({ data: [row("Z001", [{ id: "variant-1", size: "40/41", current_stock: 3 }])], error: null }));
  await h.context.updatePosSizeSelect();
  assert.equal(h.elements.productSize.disabled, false);
  assert.match(h.elements.productSize.innerHTML, /40\/41/);
  assert.equal(h.calls[0].pattern, "z001");
});

test("Agregar busca el codigo remoto directamente y evita dobles clics", async () => {
  const h = setup(); const pending = deferred();
  h.elements.productSearch.value = "Z001"; h.elements.productQty.value = "2";
  h.handle(() => pending.promise);
  const a = h.context.addPosProductFromSearch();
  const b = h.context.addPosProductFromSearch();
  pending.resolve({ data: [row()], error: null }); await Promise.all([a, b]);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.added, [["cart-1", "id-Z001", 2, ""]]);
  assert.equal(h.elements.addProductCart.disabled, false);
});

test("Agregar sin talle muestra los talles y no crea un item incompleto", async () => {
  const h = setup(); h.elements.productSearch.value = "Z001";
  h.handle(async () => ({ data: [row("Z001", [{ id: "v1", size: "M/L", current_stock: 1 }])], error: null }));
  await h.context.addPosProductFromSearch();
  assert.equal(h.added.length, 0);
  assert.match(h.elements.productSize.innerHTML, /M\/L/);
  assert.equal(h.context.document.activeElement, h.elements.productSize);
});

test("no agrega un producto si cambia el codigo mientras espera", async () => {
  const h = setup(); const pending = deferred(); h.handle(() => pending.promise);
  h.elements.productSearch.value = "Z001";
  const request = h.context.addPosProductFromSearch();
  h.elements.productSearch.value = "F001";
  pending.resolve({ data: [row()], error: null }); await request;
  assert.equal(h.added.length, 0);
});

test("descarta respuestas invalidadas y no comparte cache entre usuarios", async () => {
  const h = setup(); const pending = deferred(); h.handle(() => pending.promise);
  const request = h.context.loadPosProducts("z001");
  h.context.invalidateSearch(); pending.resolve({ data: [row()], error: null });
  assert.equal((await request).length, 0);
  assert.equal(h.context.state.products.length, 0);
  h.handle(async () => ({ data: [row()], error: null }));
  await h.context.loadPosProducts("z001");
  h.context.supabaseSession = { user: { id: "user-2" } };
  await h.context.loadPosProducts("z001");
  assert.equal(h.calls.length, 3);
});

test("escapa comodines, consulta vacia no descarga y offline conserva busqueda local", async () => {
  const h = setup();
  await h.context.loadPosProducts(""); assert.equal(h.calls.length, 0);
  await h.context.loadPosProducts("Z_%");
  assert.equal(h.calls[0].pattern, "z\\_\\%%");
  h.context.supabaseSession = null;
  assert.equal((await h.context.loadPosProducts("Z001", { exact: true }))[0].code, "Z001");
  assert.equal(h.calls.length, 1);
});
