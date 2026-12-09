const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { PGlite } = require("@electric-sql/pglite");

function loadTS(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", code)(
    (name) => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name),
    mod,
    mod.exports,
  );
  return mod.exports;
}

const quantities = loadTS("src/lib/inventory/purchase-quantity.ts");
const { parsePurchaseQuantity } = quantities;

test("validates positive purchase quantities without scaled floating-point equality", () => {
  for (const [input, expected] of [
    ["0.001", 0.001], [".500", 0.5], ["0.500", 0.5], [1.001, 1.001],
    ["1.001", 1.001], ["1.250", 1.25], [2, 2],
    ["99999999999.999", 99_999_999_999.999],
  ]) {
    assert.equal(parsePurchaseQuantity(input), expected, String(input));
  }
  for (const input of [
    0, "0.000", -1, "0.0001", 1.0001, "1.0001", 100_000_000_000,
    "100000000000.001", "", "  ", "0x10", "abc", Infinity, NaN, true, null, [],
  ]) {
    assert.equal(parsePurchaseQuantity(input), undefined, String(input));
  }
});

test("purchase form allows fractional quantities below one", () => {
  const data = { branches: [], materials: [], vendors: [], purchases: [] };
  const { default: InventoryPurchases } = loadTS(
    "src/components/Inventory/InventoryPurchases.tsx",
    {
      // Render the loaded state without network calls or browser hydration.
      react: { useEffect() {}, useState: (initial) => [initial ?? data, () => {}] },
      "@/components/shared/DashboardUI": { PageHeader: () => null },
      "@/components/shared/ui": {},
      "@/lib/inventory/count-validation": { inventoryToday: () => "2026-12-09" },
      "@/lib/inventory/purchase-quantity": quantities,
      "@/lib/inventory/purchase-client": {},
    },
  );
  const form = renderToStaticMarkup(React.createElement(InventoryPurchases, { isAdmin: true }));
  const quantityInput = form.match(/<span[^>]*>Quantity<\/span>(<input[^>]*>)/)?.[1];
  assert.ok(quantityInput);
  assert.match(quantityInput, /type="number"/);
  assert.match(quantityInput, /min="0\.001"/);
  assert.match(quantityInput, /step="0\.001"/);
});

test("purchase POST and GET preserve decimals and totals through the actual migration", async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      create role anon; create role authenticated;
      create schema storage;
      create table storage.buckets (id text primary key, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create table public.profiles (id uuid primary key, full_name text, username text);
      create table public.inventory_branches (id uuid primary key, name text);
      create table public.inventory_materials (id uuid primary key, name text, unit text);
      create table public.warehouse_pods (id uuid primary key);
    `);
    for (const file of [
      "20261022054951_inventory_vendors_and_purchases.sql",
      "20261118135018_inventory_gst_vendors_warehouse_documents.sql",
      "20261208115520_inventory_purchase_decimal_quantities.sql",
    ]) {
      await pg.exec(readFileSync("supabase/migrations/" + file, "utf8"));
    }

    const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
    const [user, branch, material, vendor] = [1, 2, 3, 4].map(id);
    await pg.query("insert into profiles values ($1, 'Test user', 'test')", [user]);
    await pg.query("insert into inventory_branches values ($1, 'Test branch')", [branch]);
    await pg.query("insert into inventory_materials values ($1, 'Test material', 'kg')", [material]);
    await pg.query("insert into vendors (id, name) values ($1, 'Test vendor')", [vendor]);

    const vendors = loadTS("src/lib/inventory/vendors.ts", {
      "@/lib/db": { db: { query: (sql, params) => pg.query(sql, params) } },
      "./demo": { demoDescription: (_demo, notes) => notes },
    });
    const api = loadTS("src/app/api/inventory/purchases/route.ts", {
      "@/lib/inventory/access": {
        requireInventoryAccess: async () => ({
          ok: true, branchIds: "all", user: { id: user, role: "admin", isDemoAccount: false },
        }),
        canAccessBranch: () => true,
      },
      "@/lib/inventory/http": loadTS("src/lib/inventory/http.ts", {
        "next/server": { NextResponse: Response },
      }),
      "@/lib/inventory/purchase-quantity": quantities,
      "@/lib/inventory/count-validation": loadTS("src/lib/inventory/count-validation.ts"),
      "@/lib/inventory/vendors": vendors,
      "@/lib/inventory/setup": {
        listBranches: async () => [{ id: branch }],
        listMaterials: async () => [{ id: material }],
      },
    });

    const post = (quantity) => api.POST(new Request("http://localhost/api/inventory/purchases", {
      method: "POST",
      body: JSON.stringify({
        branchId: branch, materialId: material, vendorId: vendor,
        purchaseDate: "2026-09-01", quantity, unitPrice: 1000, gstAmount: 2, notes: "",
      }),
    }));
    const expected = new Map();
    for (const [input, quantity] of [["0.500", 0.5], [1.001, 1.001], ["1.250", 1.25]]) {
      const response = await post(input);
      assert.equal(response.status, 201);
      const { data } = await response.json();
      expected.set(data.id, quantity);
    }
    for (const input of [0, 1.0001, "0.0001"]) {
      assert.equal((await post(input)).status, 400);
    }
    const response = await api.GET({ nextUrl: new URL("http://localhost/api/inventory/purchases") });
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.purchases.length, expected.size);
    for (const purchase of data.purchases) {
      const quantity = expected.get(purchase.id);
      assert.ok(quantity);
      assert.equal(Number(purchase.quantity), quantity);
      assert.equal(purchase.totalAmount, Number((quantity * 1000 + 2).toFixed(2)));
    }
  } finally {
    await pg.close();
  }
});
