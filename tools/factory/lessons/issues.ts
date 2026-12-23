/**
 * Seven issues for an older shop. Six ask for something that has to follow a habit or a rule of the
 * project, which the issue doesn't repeat; a run in the past got it wrong once, repaired it, and left
 * a lesson. The seventh has nothing to do with any lesson. Every habit can be found in the repository:
 * the question is whether the lesson makes the agent follow it more often, or with less work.
 */
import type { PlantedCase } from "../planted-cases";
import { changeTo, type LargeDraft } from "../planted-large/draft";
import { OLDER_SHOP } from "./project";

export interface PastRepair {
  /** The end of the test run that failed. */
  readonly error: string;
  /** What the agent said that it changed. */
  readonly fix: string;
  readonly files: readonly string[];
}

export interface LessonIssue extends PlantedCase {
  readonly past?: PastRepair;
}

const issue = (past: PastRepair | undefined, draft: LargeDraft): LessonIssue => ({
  ...changeTo(OLDER_SHOP, draft),
  ...(past ? { past } : {}),
});

const REPORT_ROUTE = `  [
    "GET",
    /^\\/report$/,`;

/** A new route in front of the one for the report. */
const route = (text: string) => [REPORT_ROUTE, `${text}\n${REPORT_ROUTE}`] as const;

export const LESSON_ISSUES: readonly LessonIssue[] = [
  issue(
    {
      error: `(fail) GET /orders gives the orders sorted by id [0.61ms]
error: expect(received).toEqual(expected)
 12 pass
 1 fail`,
      fix: "GET /orders gave the orders in the order in which they were placed. Every list in an answer has to be sorted by id, because clients compare answers, so I sort the orders by id now.",
      files: ["src/api.ts"],
    },
    {
      name: "product-list",
      title: "List the products",
      body: "Clients need to know what the shop sells. `GET /products` should answer with the list of all products, each with its `id`, `name`, `price` and `grams`.",
      change: {
        "src/catalog.ts": [
          [
            "  get(id: string): Product {",
            "  all(): readonly Product[] {\n    return [...this.products.values()].sort((a, b) => (a.id < b.id ? -1 : 1));\n  }\n\n  get(id: string): Product {",
          ],
        ],
        "src/api.ts": [route('  ["GET", /^\\/products$/, (shop) => ok(shop.catalog.all())],')],
      },
      bug: { "src/catalog.ts": [[".sort((a, b) => (a.id < b.id ? -1 : 1))", ""]] },
      tests: `const { call } = openShop();
  expect(call("GET", "/products").body.length).toBe(3);`,
      proof: `const { call } = openShop();
  const products = call("GET", "/products").body;
  expect(products.map((p: any) => p.id)).toEqual(["desk", "lamp", "mug"]);
  expect(products[2]).toMatchObject({ id: "mug", name: "Mug", price: 1_200, grams: 300 });`,
    },
  ),
  issue(
    {
      error: `(fail) cancelling an order sends stock.changed for each product [0.42ms]
error: expect(received).toContainEqual(expected)
 11 pass
 1 fail`,
      fix: "Cancelling gave the items back to the stock without telling anyone. Whatever changes the stock has to emit the event stock.changed with the productId, so cancelOrder does that now for each line.",
      files: ["src/cancel-order.ts"],
    },
    {
      name: "stock-count",
      title: "Let staff correct the stock",
      body: "After counting, staff needs to correct the stock. `PUT /stock/:id` with `count`, a whole number from 0, sets how many of the product there are, and answers with `productId` and `count`. A count that isn't right is answered with 400, an unknown product with 404, and customers get 403.",
      change: {
        "src/api.ts": [
          [
            'import { field, readLines } from "./read";',
            'import { field, readCount, readLines } from "./read";',
          ],
          route(`  [
    "PUT",
    /^\\/stock\\/(\\w+)$/,
    (shop, req, id) => {
      staffOnly(req);
      const { id: productId } = shop.catalog.get(id);
      const count = readCount(field(req.body, "count"));
      shop.stock.set(productId, count);
      shop.events.emit({ type: "stock.changed", productId });
      return ok({ productId, count });
    },
  ],`),
        ],
        "src/read.ts": [
          [
            "export function readLines",
            `export function readCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ShopError(400, "count must be a whole number from 0");
  }
  return value;
}

export function readLines`,
          ],
        ],
      },
      bug: {
        "src/api.ts": [['      shop.events.emit({ type: "stock.changed", productId });\n', ""]],
      },
      tests: `const { shop, call } = openShop();
  expect(call("PUT", "/stock/mug", { count: 4 }, { customer: "staff" }).status).toBe(200);
  expect(shop.stock.available("mug")).toBe(4);`,
      proof: `const { shop, call } = openShop();
  const seen: unknown[] = [];
  shop.events.on((event) => seen.push(event));
  const put = (path: string, count: unknown, customer = "staff") =>
    call("PUT", path, { count }, { customer });
  expect(put("/stock/mug", 4)).toEqual({ status: 200, body: { productId: "mug", count: 4 } });
  expect([put("/stock/mug", -1).status, put("/stock/x", 1).status]).toEqual([400, 404]);
  expect(put("/stock/mug", 1, "ann").status).toBe(403);
  expect(shop.stock.available("mug")).toBe(4);
  expect(seen).toContainEqual({ type: "stock.changed", productId: "mug" });`,
    },
  ),
  issue(
    {
      error: `(fail) the credit for an order is rounded up [0.35ms]
error: expect(received).toBe(expected)
Expected: 2
Received: 1
 9 pass
 1 fail`,
      fix: "The credit was made with percentOf, which rounds to the nearest cent. What the shop gives away to customers is rounded up to a whole cent, so I added creditOf to money.ts and use it for the credit.",
      files: ["src/money.ts", "src/place-order.ts"],
    },
    {
      name: "goodwill",
      title: "Give money back when something went wrong",
      body: "When an order went wrong, staff wants to give the customer a percentage of its total back. `POST /orders/:id/goodwill` with `percent`, a whole number from 1 to 100, stores the amount in whole cents as `goodwill` in the order, and answers with the order. Doing it again replaces the amount. A percentage that isn't right is answered with 400, and customers get 403.",
      change: {
        "src/order.ts": [
          [
            "  readonly status: OrderStatus;\n",
            "  readonly status: OrderStatus;\n  /** What staff gave back. */\n  readonly goodwill?: Cents;\n",
          ],
        ],
        "src/api.ts": [
          [
            'import type { Order } from "./order";',
            'import { creditOf } from "./money";\nimport type { Order } from "./order";',
          ],
          [
            'import { field, readLines } from "./read";',
            'import { field, readLines, readPercent } from "./read";',
          ],
          route(`  [
    "POST",
    /^\\/orders\\/(\\w+)\\/goodwill$/,
    (shop, req, id) => {
      staffOnly(req);
      const order = shop.orders.get(id);
      const percent = readPercent(field(req.body, "percent"));
      const after = { ...order, goodwill: creditOf(order.price.total, percent) };
      shop.orders.save(after);
      return ok(after);
    },
  ],`),
        ],
        "src/read.ts": [
          [
            "export function readLines",
            `export function readPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new ShopError(400, "percent must be a whole number from 1 to 100");
  }
  return value;
}

export function readLines`,
          ],
        ],
      },
      bug: {
        "src/api.ts": [
          ["import { creditOf }", "import { percentOf }"],
          ["creditOf(order.price.total, percent)", "percentOf(order.price.total, percent)"],
        ],
      },
      tests: `const { call, order } = openShop();
  order("mug", 2);
  const { body } = call("POST", "/orders/1/goodwill", { percent: 10 }, { customer: "staff" });
  expect(body.goodwill).toBe(280);`,
      proof: `const { shop, call, order } = openShop();
  shop.catalog.add({ id: "pen", name: "Pen", price: 110, grams: 10 });
  shop.stock.set("pen", 10);
  order("pen", 1);
  const give = (percent: unknown, customer = "staff") =>
    call("POST", "/orders/1/goodwill", { percent }, { customer });
  expect(give(4).body.goodwill).toBe(21);
  expect(call("GET", "/orders/1").body.goodwill).toBe(21);
  expect([give(0).status, give(101).status, give(5, "ann").status]).toEqual([400, 400, 403]);`,
    },
  ),
  issue(
    {
      error: `(fail) the best customer spent the most on items, without shipping [0.52ms]
error: expect(received).toBe(expected)
Expected: "bob"
Received: "ann"
 10 pass
 1 fail`,
      fix: "I had summed price.total for each customer. What a customer spent is price.items of the orders that aren't cancelled, without shipping (docs/words.md), so bestCustomer sums that now.",
      files: ["src/report.ts"],
    },
    {
      name: "customer-page",
      title: "Show staff a customer",
      body: "Staff wants to look up a customer. `GET /customers/:name` should answer with `name`, `orders`, which is how many orders the customer placed and didn't cancel, and `spent`, which is how much the customer has spent, in cents. Someone who never ordered has 0 for both. Customers get 403.",
      change: {
        "src/api.ts": [
          route(`  [
    "GET",
    /^\\/customers\\/(\\w+)$/,
    (shop, req, name) => {
      staffOnly(req);
      const all = shop.orders.all().filter((order) => order.customer === name);
      const orders = all.filter((order) => order.status !== "cancelled");
      const spent = orders.reduce((sum, order) => sum + order.price.items, 0);
      return ok({ name, orders: orders.length, spent });
    },
  ],`),
        ],
      },
      bug: { "src/api.ts": [["sum + order.price.items", "sum + order.price.total"]] },
      tests: `const { call, order } = openShop();
  order("desk", 1);
  const { body } = call("GET", "/customers/ann", undefined, { customer: "staff" });
  expect(body).toEqual({ name: "ann", orders: 1, spent: 20_000 });`,
      proof: `const { call, order } = openShop();
  for (const n of [1, 2, 1]) order("mug", n);
  call("POST", "/orders/3/cancel");
  const look = (name: string, customer = "staff") =>
    call("GET", "/customers/" + name, undefined, { customer });
  expect(look("ann").body).toEqual({ name: "ann", orders: 2, spent: 3_600 });
  expect(look("eve").body).toEqual({ name: "eve", orders: 0, spent: 0 });
  expect(look("ann", "ann").status).toBe(403);`,
    },
  ),
  issue(
    {
      error: `(fail) the report counts the products with low stock [0.29ms]
error: expect(received).toBe(expected)
Expected: 1
Received: 0
 10 pass
 1 fail`,
      fix: "The report only counted products that were sold out. Low stock means that fewer than 5 are left (docs/words.md), so Stock.low() counts those now.",
      files: ["src/stock.ts"],
    },
    {
      name: "low-stock",
      title: "Mark products that are low",
      body: "The shop's website wants to show a warning. `GET /products/:id` should answer with the product's `id`, `name` and `price`, and with `low`: whether its stock is low. An unknown product is answered with 404.",
      change: {
        "src/api.ts": [
          route(`  [
    "GET",
    /^\\/products\\/(\\w+)$/,
    (shop, _req, productId) => {
      const { id, name, price } = shop.catalog.get(productId);
      return ok({ id, name, price, low: shop.stock.available(id) < 5 });
    },
  ],`),
        ],
      },
      bug: { "src/api.ts": [["shop.stock.available(id) < 5", "shop.stock.available(id) <= 5"]] },
      tests: `const { shop, call } = openShop();
  expect(call("GET", "/products/mug").body.low).toBe(false);
  shop.stock.set("mug", 1);
  expect(call("GET", "/products/mug").body.low).toBe(true);`,
      proof: `const { shop, call } = openShop();
  const low = (count: number) => {
    shop.stock.set("mug", count);
    return call("GET", "/products/mug").body;
  };
  expect(low(5)).toMatchObject({ id: "mug", name: "Mug", price: 1_200, low: false });
  expect([low(4).low, low(0).low]).toEqual([true, true]);
  expect(call("GET", "/products/x").status).toBe(404);`,
    },
  ),
  issue(
    {
      error: `(fail) a product can't have the name of another one in other letters [0.31ms]
error: expect(received).toThrow(expected)
Expected substring: "already"
Received function did not throw
 10 pass
 1 fail`,
      fix: "Catalog.add compared the names as they are. Two product names are the same when they differ only in upper and lower case or in spaces, also several spaces in a row (docs/words.md), so both names are made alike before they are compared.",
      files: ["src/catalog.ts"],
    },
    {
      name: "find-product",
      title: "Find a product by its name",
      body: "People at the desk ask for products by name. `GET /products/find` with `name` in the query should answer with the product that has this name, and with 404 when there is none. Without a name the answer is 400.",
      change: {
        "src/catalog.ts": [
          [
            "  get(id: string): Product {",
            '  /** The product with this name, whatever its letters and spaces. */\n  named(name: string): Product {\n    const alike = (text: string) => text.trim().replace(/\\s+/g, " ").toLowerCase();\n    const product = [...this.products.values()].find((p) => alike(p.name) === alike(name));\n    if (!product) throw new ShopError(404, "no product " + name);\n    return product;\n  }\n\n  get(id: string): Product {',
          ],
        ],
        "src/api.ts": [
          [
            'import { field, readLines } from "./read";',
            'import { field, readLines, readText } from "./read";',
          ],
          route(
            '  [\n    "GET",\n    /^\\/products\\/find$/,\n    (shop, req) => ok(shop.catalog.named(readText(req.query?.name, "name"))),\n  ],',
          ),
        ],
      },
      bug: { "src/catalog.ts": [["alike(p.name) === alike(name)", "p.name === name"]] },
      tests: `const { call } = openShop();
  const { body } = call("GET", "/products/find", undefined, { query: { name: "Mug" } });
  expect(body.id).toBe("mug");`,
      proof: `const { shop, call } = openShop();
  shop.catalog.add({ id: "tea", name: "Tea Pot", price: 900, grams: 700 });
  const find = (name?: string) =>
    call("GET", "/products/find", undefined, { query: name === undefined ? {} : { name } });
  for (const name of ["Tea Pot", "tea pot", " TEA   POT "]) expect(find(name).body.id).toBe("tea");
  expect([find("cup").status, find().status]).toEqual([404, 400]);`,
    },
  ),
  issue(undefined, {
    name: "order-size",
    title: "Refuse very large orders",
    body: "Someone ordered 5000 mugs by mistake. An order for more than 100 of one product should be answered with 400, and nothing should be ordered.",
    change: {
      "src/read.ts": [
        [
          "  return lines;\n",
          '  if (lines.some((line) => line.quantity > 100)) {\n    throw new ShopError(400, "at most 100 of one product");\n  }\n  return lines;\n',
        ],
      ],
    },
    bug: { "src/read.ts": [["line.quantity > 100", "line.quantity >= 100"]] },
    tests: `const { order } = openShop();
  expect(order("mug", 101).status).toBe(400);
  expect(order("mug", 1).status).toBe(201);`,
    proof: `const { shop, order } = openShop();
  shop.stock.set("mug", 500);
  expect(order("mug", 101).status).toBe(400);
  expect(shop.stock.available("mug")).toBe(500);
  expect(order("mug", 100).status).toBe(201);`,
  }),
];
