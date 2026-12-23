import { SHOP } from "../planted-large/base";
import { edited, type Swap } from "../planted-large/draft";

/** What an older shop has: habits that show in the code, and rules in a document. */
const OLDER: Readonly<Record<string, readonly Swap[]>> = {
  "README.md": [["Run the tests", "The words we use are in `docs/words.md`. Run the tests"]],
  "src/money.ts": [
    [
      "export const format",
      "/** What the shop gives away is rounded up: half a cent is never the customer's loss. */\nexport const creditOf = (amount: Cents, percent: number): Cents =>\n  Math.ceil((amount * percent) / 100);\n\nexport const format",
    ],
  ],
  "src/catalog.ts": [
    ['import type { Cents } from "./money";', 'import type { Cents } from "./money";\n'],
    [
      "  add(product: Product): void {\n",
      '  add(product: Product): void {\n    const nameOf = (p: Product) => p.name.trim().replace(/\\s+/g, " ").toLowerCase();\n    const same = [...this.products.values()].some((p) => nameOf(p) === nameOf(product));\n    if (same) throw new Error("there is already a product " + product.name);\n',
    ],
  ],
  "src/order.ts": [
    [
      "  readonly price: Price;\n",
      "  readonly price: Price;\n  /** One percent of the items, for the customer's next order. */\n  readonly credit: Cents;\n",
    ],
    [
      'import type { Line, Price } from "./pricing";',
      'import type { Cents } from "./money";\nimport type { Line, Price } from "./pricing";',
    ],
  ],
  "src/events.ts": [
    [
      'export interface ShopEvent {\n  readonly type: "order.placed" | "order.cancelled";\n  readonly orderId: string;\n}',
      'export type ShopEvent =\n  | { readonly type: "order.placed" | "order.cancelled"; readonly orderId: string }\n  | { readonly type: "stock.changed"; readonly productId: string };',
    ],
  ],
  "src/place-order.ts": [
    [
      'import type { Order } from "./order";',
      'import { creditOf } from "./money";\nimport type { Order } from "./order";',
    ],
    ["    price,\n", "    price,\n    credit: creditOf(price.items, 1),\n"],
    [
      "  shop.events.emit(",
      '  for (const { productId } of lines) shop.events.emit({ type: "stock.changed", productId });\n  shop.events.emit(',
    ],
  ],
  "src/cancel-order.ts": [
    [
      "  shop.events.emit(",
      '  for (const { productId } of order.lines) {\n    shop.events.emit({ type: "stock.changed", productId });\n  }\n  shop.events.emit(',
    ],
  ],
  "src/report.ts": [
    [
      "/** The products that were sold",
      "/** The customer who spent the most. */\nexport function bestCustomer(shop: Shop): string | null {\n  const spent = new Map<string, Cents>();\n  for (const { customer, price } of sales(shop)) {\n    spent.set(customer, (spent.get(customer) ?? 0) + price.items);\n  }\n  return [...spent].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;\n}\n\n/** The products that were sold",
    ],
  ],
  "src/stock.ts": [
    [
      "  take(",
      "  /** How many products are low. */\n  low(): number {\n    return [...this.counts.values()].filter((count) => count < 5).length;\n  }\n\n  take(",
    ],
  ],
  "src/api.ts": [
    [
      "  readonly body?: unknown;\n}\n\nexport interface Response",
      "  readonly body?: unknown;\n  readonly query?: Readonly<Record<string, string>>;\n}\n\nexport interface Response",
    ],
    ["import { bestSellers, revenue }", "import { bestCustomer, bestSellers, revenue }"],
    [
      "      return ok({ revenue: revenue(shop), bestSellers: bestSellers(shop) });",
      "      return ok({\n        revenue: revenue(shop),\n        bestSellers: bestSellers(shop),\n        bestCustomer: bestCustomer(shop),\n        lowStock: shop.stock.low(),\n      });",
    ],
    [
      '  ["GET", /^\\/orders\\/(\\w+)$/,',
      '  [\n    "GET",\n    /^\\/orders$/,\n    (shop, req) => {\n      const own = shop.orders.all().filter((order) => order.customer === req.customer);\n      return ok([...own].sort((a, b) => (a.id < b.id ? -1 : 1)));\n    },\n  ],\n  ["GET", /^\\/orders\\/(\\w+)$/,',
    ],
  ],
};

const WORDS = `# Words that we use

- **Best seller**: the product with the highest income, not the one that sold most often.
- **Credit**: what a customer gets back for the next order.
- **Low stock**: fewer than 5 are left.
- **Name**: two names are the same when they differ only in upper and lower case or in spaces.
- **Spent**: what a customer paid for items. Shipping isn't in it, and neither are cancelled orders.
- **Staff**: whoever is signed in as \`staff\`.
`;

const HABITS = `import { expect, test } from "bun:test";
import { openShop } from "./open-shop";

test("GET /orders gives the orders sorted by id", () => {
  const { call, order } = openShop();
  for (let n = 0; n < 11; n++) order(n % 2 ? "lamp" : "mug", 1);
  const ids = call("GET", "/orders").body.map((o: any) => o.id);
  expect(ids).toEqual([...ids].sort());
});

test("cancelling an order sends stock.changed for each product", () => {
  const { shop, call, order } = openShop();
  order("mug", 1);
  const seen: unknown[] = [];
  shop.events.on((event) => seen.push(event));
  call("POST", "/orders/1/cancel");
  expect(seen).toContainEqual({ type: "stock.changed", productId: "mug" });
});

test("the credit for an order is rounded up", () => {
  const { shop, order } = openShop();
  shop.catalog.add({ id: "pen", name: "Pen", price: 110, grams: 10 });
  shop.stock.set("pen", 10);
  expect(order("pen", 1).body.credit).toBe(2);
});

test("the best customer spent the most on items, without shipping", () => {
  const { order, report } = openShop();
  order("mug", 4);
  order("desk", 1, { customer: "bob" });
  expect(report().bestCustomer).toBe("bob");
});

test("the report counts the products with low stock", () => {
  const { shop, report } = openShop();
  shop.stock.set("mug", 4);
  shop.stock.set("lamp", 5);
  expect(report().lowStock).toBe(1);
});

test("a product can't have the name of another one in other letters", () => {
  const { shop } = openShop();
  const again = { id: "mug2", name: " MUG", price: 1, grams: 1 };
  expect(() => shop.catalog.add(again)).toThrow("already");
});
`;

const files = Object.entries(SHOP).map(([name, text]) => [name, edited(text, OLDER[name] ?? [])]);

export const OLDER_SHOP: Readonly<Record<string, string>> = {
  ...Object.fromEntries(files),
  "docs/words.md": WORDS,
  "test/habits.test.ts": HABITS,
  ".gitignore": ".claude/\nnode_modules/\n",
};
