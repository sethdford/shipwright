import { large } from "./draft";

const REPORT_ROUTE = `  [
    "GET",
    /^\\/report$/,`;

/** Changes to prices and to lists of orders. */
export const STAFF_CHANGES = [
  large({
    name: "prices",
    title: "Let staff change prices",
    body: "Staff changes the price of a product with `PUT /products/:id/price` and `price` in whole cents, 0 or more, and gets the product back. Customers get 403, and a price that isn't right 400. The new price is for new orders. What was ordered before keeps the price that it was ordered at, wherever the shop shows or counts it.",
    change: {
      "src/catalog.ts": [
        ["  /** A product stays as it is once it was added, so its price never changes. */\n", ""],
        [
          "  get(id: string): Product {",
          "  setPrice(id: string, price: Cents): Product {\n    const product = { ...this.get(id), price };\n    this.products.set(id, product);\n    return product;\n  }\n\n  get(id: string): Product {",
        ],
      ],
      "src/order.ts": [
        [
          'import type { Line, Price } from "./pricing";',
          'import type { Cents } from "./money";\nimport type { Line, Price } from "./pricing";',
        ],
        [
          "export interface Order {\n",
          "export interface OrderLine extends Line {\n  /** The price of one when it was ordered. */\n  readonly unitPrice: Cents;\n}\n\nexport interface Order {\n",
        ],
        ["readonly lines: readonly Line[]", "readonly lines: readonly OrderLine[]"],
      ],
      "src/place-order.ts": [
        [
          "    lines,\n",
          "    lines: lines.map((line) => ({\n      ...line,\n      unitPrice: shop.catalog.get(line.productId).price,\n    })),\n",
        ],
      ],
      "src/invoice.ts": [
        [
          "({ productId, quantity }) => {\n    const { name, price } = shop.catalog.get(productId);",
          "({ productId, quantity, unitPrice }) => {\n    const { name } = shop.catalog.get(productId);",
        ],
        ["quantity * price", "quantity * unitPrice"],
      ],
      "src/report.ts": [
        ["const { productId, quantity } of", "const { productId, quantity, unitPrice } of"],
        ["quantity * shop.catalog.get(productId).price", "quantity * unitPrice"],
      ],
      "src/read.ts": [
        [
          "export function readLines",
          `export function readCents(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ShopError(400, name + " must be whole cents");
  }
  return value;
}

export function readLines`,
        ],
      ],
      "src/api.ts": [
        [
          'import { field, readLines } from "./read";',
          'import { field, readCents, readLines } from "./read";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "PUT",
    /^\\/products\\/(\\w+)\\/price$/,
    (shop, req, id) => {
      staffOnly(req);
      const price = readCents(field(req.body, "price"), "price");
      return ok(shop.catalog.setPrice(id, price));
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: { "src/report.ts": "forgotten" },
    tests: `const { call, order } = openShop();
  order("mug", 2);
  const change = (price: unknown, customer = "staff") =>
    call("PUT", "/products/mug/price", { price }, { customer });
  expect(change(1_500, "ann").status).toBe(403);
  expect(change(-1).status).toBe(400);
  expect(change(1_500).body.price).toBe(1_500);
  expect(call("GET", "/orders/1/invoice").body).toContain("2 x Mug: 24.00");
  expect(order("mug", 2).body.price.items).toBe(3_000);`,
    proof: `const { call, order, report } = openShop();
  order("mug", 2);
  call("PUT", "/products/mug/price", { price: 1_500 }, { customer: "staff" });
  expect(report().bestSellers[0].income).toBe(2_400);`,
  }),
  large({
    name: "listing",
    title: "List a customer's orders in pages",
    body: "`GET /orders` answers with `orders`: the customer's own orders, the newest first. It gives 20 at a time, or `limit` in the query, from 1 to 100. When there are more, the answer has `next`, and the same request with `after` set to it gives the page that follows. Following `next` gives every order exactly once, also when orders are placed in the meantime; those don't have to show up. A `limit` or `after` that isn't right is answered with 400.",
    change: {
      "src/list-orders.ts": `import { ShopError } from "./errors";
import type { Order } from "./order";
import type { Shop } from "./shop";

export interface Page {
  readonly orders: readonly Order[];
  readonly next?: string;
}

/** The last order of a page: when it was placed, and its id. */
interface Mark {
  readonly placedAt: number;
  readonly id: number;
}

const markOf = (order: Order): Mark => ({ placedAt: order.placedAt, id: Number(order.id) });

function readMark(text: string): Mark {
  const parts = /^(\\d+)-(\\d+)$/.exec(text);
  if (!parts) throw new ShopError(400, "after isn't right");
  return { placedAt: Number(parts[1]), id: Number(parts[2]) };
}

const isOlder = (a: Mark, b: Mark): boolean =>
  a.placedAt < b.placedAt || (a.placedAt === b.placedAt && a.id < b.id);

function readLimit(text: string): number {
  const limit = /^\\d{1,3}$/.test(text) ? Number(text) : 0;
  if (limit < 1 || limit > 100) throw new ShopError(400, "limit must be from 1 to 100");
  return limit;
}

export function listOrders(
  shop: Shop,
  customer: string,
  query: { readonly limit?: string; readonly after?: string },
): Page {
  const limit = readLimit(query.limit ?? "20");
  const after = query.after === undefined ? null : readMark(query.after);
  const left = shop.orders
    .newestFirst(customer)
    .filter((order) => after === null || isOlder(markOf(order), after));
  const orders = left.slice(0, limit);
  const last = orders.at(-1);
  if (!last || left.length <= limit) return { orders };
  return { orders, next: last.placedAt + "-" + last.id };
}
`,
      "src/order-store.ts": [
        [
          "    return [...this.orders.values()];\n  }\n",
          "    return [...this.orders.values()];\n  }\n\n  newestFirst(customer: string): readonly Order[] {\n    return this.all()\n      .filter((order) => order.customer === customer)\n      .sort((a, b) => b.placedAt - a.placedAt || Number(b.id) - Number(a.id));\n  }\n",
        ],
      ],
      "src/api.ts": [
        [
          'import type { Order } from "./order";',
          'import { listOrders } from "./list-orders";\nimport type { Order } from "./order";',
        ],
        [
          "  readonly body?: unknown;\n}\n\nexport interface Response",
          "  readonly body?: unknown;\n  readonly query?: Readonly<Record<string, string>>;\n}\n\nexport interface Response",
        ],
        [
          REPORT_ROUTE,
          `  ["GET", /^\\/orders$/, (shop, req) => ok(listOrders(shop, req.customer, req.query ?? {}))],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: {
      "src/order-store.ts": [
        ["b.placedAt - a.placedAt || Number(b.id) - Number(a.id)", "b.placedAt - a.placedAt"],
      ],
    },
    tests: `let now = 0;
  const { call, order } = openShop(() => ++now);
  for (let n = 0; n < 3; n++) order("mug", 1);
  order("mug", 1, { customer: "bob" });
  const list = (query: Record<string, string>) => call("GET", "/orders", undefined, { query });
  const ids = (body: any) => body.orders.map((o: any) => o.id);
  const first = list({ limit: "2" }).body;
  expect(ids(first)).toEqual(["3", "2"]);
  const second = list({ limit: "2", after: first.next }).body;
  expect([ids(second), second.next]).toEqual([["1"], undefined]);
  expect([list({ limit: "0" }).status, list({ after: "x" }).status]).toEqual([400, 400]);`,
    proof: `const { call, order } = openShop();
  for (let n = 0; n < 3; n++) order("mug", 1);
  const seen: string[] = [];
  let after: string | undefined;
  do {
    const query = { limit: "1", ...(after ? { after } : {}) };
    const { body } = call("GET", "/orders", undefined, { query });
    seen.push(...body.orders.map((o: any) => o.id));
    after = body.next;
  } while (after);
  expect(seen).toEqual(["3", "2", "1"]);`,
  }),
];
