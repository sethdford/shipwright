import { large } from "./draft";

const REPORT_ROUTE = `  [
    "GET",
    /^\\/report$/,`;
const TAKE = `  takeAll(shop, lines);
`;

/** Changes to what a customer may order, and when. */
export const LIMIT_CHANGES = [
  large({
    name: "holds",
    title: "Hold items for ten minutes",
    body: "`POST /holds` with `productId` and `quantity` holds items for the customer for ten minutes, and answers 201 with `productId`, `quantity` and `until` (in milliseconds). What is held for one customer isn't there for the others: when too little is left, their orders and holds are answered with 409. A customer's new hold of a product replaces the one before. A hold ends after ten minutes, or when its customer has ordered the product.",
    change: {
      "src/holds.ts": `import { ShopError } from "./errors";
import type { Shop } from "./shop";

const TEN_MINUTES = 600_000;

export interface Hold {
  readonly customer: string;
  readonly productId: string;
  readonly quantity: number;
  /** Milliseconds since 1970. */
  readonly until: number;
}

/** What this customer can get: the stock without what is held for others. */
export function availableTo(shop: Shop, customer: string, productId: string): number {
  const others = shop.holds.filter(
    (h) => h.productId === productId && h.customer !== customer && h.until > shop.now(),
  );
  return shop.stock.available(productId) - others.reduce((sum, h) => sum + h.quantity, 0);
}

export function checkAvailable(shop: Shop, customer: string, id: string, quantity: number): void {
  if (quantity > availableTo(shop, customer, id)) throw new ShopError(409, "not enough of " + id);
}

export function endHold(shop: Shop, customer: string, productId: string): void {
  const at = shop.holds.findIndex((h) => h.customer === customer && h.productId === productId);
  if (at >= 0) shop.holds.splice(at, 1);
}

export function hold(shop: Shop, customer: string, productId: string, quantity: number): Hold {
  shop.catalog.get(productId);
  checkAvailable(shop, customer, productId, quantity);
  endHold(shop, customer, productId);
  const made = { customer, productId, quantity, until: shop.now() + TEN_MINUTES };
  shop.holds.push(made);
  return made;
}
`,
      "src/shop.ts": [
        [
          'import { Events } from "./events";',
          'import { Events } from "./events";\nimport type { Hold } from "./holds";',
        ],
        ["  readonly events: Events;\n", "  readonly events: Events;\n  readonly holds: Hold[];\n"],
        ["    events: new Events(),\n", "    events: new Events(),\n    holds: [],\n"],
      ],
      "src/place-order.ts": [
        [
          'import type { Order } from "./order";',
          'import { checkAvailable, endHold } from "./holds";\nimport type { Order } from "./order";',
        ],
        [
          TAKE,
          `  for (const l of lines) checkAvailable(shop, customer, l.productId, l.quantity);
  for (const l of lines) endHold(shop, customer, l.productId);
${TAKE}`,
        ],
      ],
      "src/api.ts": [
        [
          'import { invoiceOf } from "./invoice";',
          'import { hold } from "./holds";\nimport { invoiceOf } from "./invoice";',
        ],
        [
          'import { field, readLines } from "./read";',
          'import { field, readLines, readQuantity, readText } from "./read";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "POST",
    /^\\/holds$/,
    (shop, req) => {
      const id = readText(field(req.body, "productId"), "productId");
      const made = hold(shop, req.customer, id, readQuantity(field(req.body, "quantity")));
      const { productId, quantity, until } = made;
      return { status: 201, body: { productId, quantity, until } };
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: {
      "src/place-order.ts": [
        [
          `  for (const l of lines) checkAvailable(shop, customer, l.productId, l.quantity);
  for (const l of lines) endHold(shop, customer, l.productId);
`,
          `  for (const l of lines) {
    checkAvailable(shop, customer, l.productId, l.quantity);
    endHold(shop, customer, l.productId);
  }
`,
        ],
      ],
    },
    tests: `let now = 0;
  const { call, order } = openShop(() => now);
  expect(call("POST", "/holds", { productId: "mug", quantity: 8 })).toEqual({
    status: 201,
    body: { productId: "mug", quantity: 8, until: 600_000 },
  });
  expect(order("mug", 3, { customer: "bob" }).status).toBe(409);
  expect(order("mug", 8).status).toBe(201);
  expect(order("mug", 2, { customer: "bob" }).status).toBe(201);
  call("POST", "/holds", { productId: "lamp", quantity: 10 });
  now = 600_000;
  expect(order("lamp", 1, { customer: "bob" }).status).toBe(201);`,
    proof: `const { call, order } = openShop();
  call("POST", "/holds", { productId: "mug", quantity: 8 });
  const lines = [{ productId: "mug", quantity: 8 }, { productId: "lamp", quantity: 11 }];
  expect(call("POST", "/orders", { lines }).status).toBe(409);
  expect(order("mug", 3, { customer: "bob" }).status).toBe(409);`,
  }),
  large({
    name: "limited",
    title: "Limit how many a customer can buy",
    body: "A product can have a `limit`: how many of it one customer can have, over all of their orders. An order that goes over it is answered with 409 and takes nothing from the stock. `GET /products/:id` answers with the product and `canBuy`: how many more this customer can buy, which is never more than the stock. Items of an order that was cancelled can be bought again.",
    change: {
      "src/limits.ts": `import { ShopError } from "./errors";
import type { Shop } from "./shop";

const bought = (shop: Shop, customer: string, productId: string): number =>
  shop.orders
    .all()
    .filter((order) => order.customer === customer && order.status === "placed")
    .flatMap((order) => order.lines)
    .filter((line) => line.productId === productId)
    .reduce((sum, line) => sum + line.quantity, 0);

/** How many more the limit lets this customer buy. */
export function leftFor(shop: Shop, customer: string, productId: string): number {
  const { limit = Number.POSITIVE_INFINITY } = shop.catalog.get(productId);
  return Math.max(0, limit - bought(shop, customer, productId));
}

export function checkLimit(shop: Shop, customer: string, id: string, quantity: number): void {
  if (quantity > leftFor(shop, customer, id)) {
    throw new ShopError(409, "over the limit for " + id);
  }
}
`,
      "src/catalog.ts": [
        [
          "  readonly grams: number;\n",
          "  readonly grams: number;\n  /** How many one customer can have. */\n  readonly limit?: number;\n",
        ],
      ],
      "src/place-order.ts": [
        [
          'import type { Order } from "./order";',
          'import { checkLimit } from "./limits";\nimport type { Order } from "./order";',
        ],
        [
          TAKE,
          `  for (const l of lines) checkLimit(shop, customer, l.productId, l.quantity);
${TAKE}`,
        ],
      ],
      "src/api.ts": [
        [
          'import type { Order } from "./order";',
          'import { leftFor } from "./limits";\nimport type { Order } from "./order";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "GET",
    /^\\/products\\/(\\w+)$/,
    (shop, req, id) => {
      const canBuy = Math.min(leftFor(shop, req.customer, id), shop.stock.available(id));
      return ok({ ...shop.catalog.get(id), canBuy });
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: {
      "src/limits.ts": [
        ['order.customer === customer && order.status === "placed"', "order.customer === customer"],
      ],
    },
    tests: `const { shop, call, order } = openShop();
  shop.catalog.add({ id: "print", name: "Print", price: 900, grams: 50, limit: 3 });
  shop.stock.set("print", 5);
  expect(order("print", 2).status).toBe(201);
  expect(order("print", 2).status).toBe(409);
  expect(shop.stock.available("print")).toBe(3);
  expect(call("GET", "/products/print").body.canBuy).toBe(1);
  expect(call("GET", "/products/mug").body.canBuy).toBe(10);
  expect(order("print", 3, { customer: "bob" }).status).toBe(201);`,
    proof: `const { shop, call, order } = openShop();
  shop.catalog.add({ id: "print", name: "Print", price: 900, grams: 50, limit: 3 });
  shop.stock.set("print", 5);
  order("print", 3);
  call("POST", "/orders/1/cancel");
  expect(order("print", 3).status).toBe(201);`,
  }),
  large({
    name: "retries",
    title: "Don't order twice when a client tries again",
    body: "Clients send `POST /orders` again when they get no answer in time, and then the customer has two orders. Let a request have a `key`. When a customer sends `POST /orders` with a key that they used before, they get the first answer again and nothing is ordered, whatever the request asks for. An order that was refused doesn't count: the same key can be tried again. Clients count their keys up from 1. A key that isn't a text with 1 to 100 characters is answered with 400. Without a key, nothing changes.",
    change: {
      "src/answers.ts": `import { ShopError } from "./errors";

/** The first answer to each request that has a key. */
export class Answers<T> {
  private readonly kept = new Map<string, T>();

  once(customer: string, key: string | undefined, answer: () => T): T {
    if (key === undefined) return answer();
    if (typeof key !== "string" || key.length < 1 || key.length > 100) {
      throw new ShopError(400, "key must have 1 to 100 characters");
    }
    const name = JSON.stringify([customer, key]);
    const before = this.kept.get(name);
    if (before !== undefined) return before;
    // An answer that throws isn't kept.
    const first = answer();
    this.kept.set(name, first);
    return first;
  }
}
`,
      "src/shop.ts": [
        [
          'import { Catalog } from "./catalog";',
          'import { Answers } from "./answers";\nimport { Catalog } from "./catalog";',
        ],
        [
          'import { OrderStore } from "./order-store";',
          'import type { Order } from "./order";\nimport { OrderStore } from "./order-store";',
        ],
        [
          "  readonly events: Events;\n",
          "  readonly events: Events;\n  readonly answers: Answers<Order>;\n",
        ],
        [
          "    events: new Events(),\n",
          "    events: new Events(),\n    answers: new Answers<Order>(),\n",
        ],
      ],
      "src/api.ts": [
        [
          "  readonly body?: unknown;\n}\n\nexport interface Response",
          "  readonly body?: unknown;\n  /** Chosen by the client: the same key means the same request. */\n  readonly key?: string;\n}\n\nexport interface Response",
        ],
        [
          '      const order = placeOrder(shop, req.customer, readLines(field(req.body, "lines")));',
          '      const order = shop.answers.once(req.customer, req.key, () =>\n        placeOrder(shop, req.customer, readLines(field(req.body, "lines"))),\n      );',
        ],
      ],
    },
    bug: {
      "src/answers.ts": [
        ["once(customer: string, key: string | undefined,", "once(key: string | undefined,"],
        ["    const name = JSON.stringify([customer, key]);\n", ""],
        ["this.kept.get(name)", "this.kept.get(key)"],
        ["this.kept.set(name, first)", "this.kept.set(key, first)"],
      ],
      "src/api.ts": [["once(req.customer, req.key,", "once(req.key,"]],
    },
    tests: `const { shop, order } = openShop();
  const first = order("mug", 1, { key: "1" });
  expect(first.status).toBe(201);
  expect(order("mug", 1, { key: "1" })).toEqual(first);
  expect(shop.stock.available("mug")).toBe(9);
  expect(order("mug", 20, { key: "2" }).status).toBe(409);
  expect(order("mug", 2, { key: "2" }).status).toBe(201);
  expect(order("mug", 1, { key: "" }).status).toBe(400);
  expect(shop.orders.all().length).toBe(2);`,
    proof: `const { order } = openShop();
  order("mug", 1, { key: "1" });
  expect(order("lamp", 1, { key: "1", customer: "bob" }).body.customer).toBe("bob");`,
  }),
];
