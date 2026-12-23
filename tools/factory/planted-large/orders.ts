import { large } from "./draft";

const ORDER_ROUTE =
  '      const order = placeOrder(shop, req.customer, readLines(field(req.body, "lines")));';
const REPORT_ROUTE = `  [
    "GET",
    /^\\/report$/,`;

/** Changes to how orders are placed, priced and undone. */
export const ORDER_CHANGES = [
  large({
    name: "coupons",
    title: "Accept coupons",
    body: "`POST /orders` accepts a `coupon`, which is a code. The shop keeps its codes in `shop.coupons`, a map from the code to a percentage: 10 is ten percent off the items, rounded to whole cents. An unknown code is answered with 400, and the order isn't placed. The price of an order gets a `discount`, which is 0 without a coupon, and the total is items minus discount plus shipping. Shipping is free when the customer still pays 50.00 or more for the items. The invoice shows the discount when there is one.",
    change: {
      "src/coupons.ts": `import { ShopError } from "./errors";
import type { Shop } from "./shop";

/** The percentage that a code takes off, and 0 without a code. */
export function percentOff(shop: Shop, code: unknown): number {
  if (code === undefined) return 0;
  const percent = typeof code === "string" ? shop.coupons.get(code) : undefined;
  if (percent === undefined) throw new ShopError(400, "unknown coupon");
  return percent;
}
`,
      "src/shop.ts": [
        [
          "  readonly events: Events;\n",
          "  readonly events: Events;\n  /** From a code to the percentage that it takes off. */\n  readonly coupons: Map<string, number>;\n",
        ],
        [
          "    events: new Events(),\n",
          "    events: new Events(),\n    coupons: new Map<string, number>(),\n",
        ],
      ],
      "src/pricing.ts": [
        [
          'import type { Cents } from "./money";',
          'import { type Cents, percentOf } from "./money";',
        ],
        ["  readonly items: Cents;\n", "  readonly items: Cents;\n  readonly discount: Cents;\n"],
        ["catalog: Catalog): Price", "catalog: Catalog, percent = 0): Price"],
        [
          "  const shipping = shippingFor(items, grams);\n",
          "  const discount = percentOf(items, percent);\n  const shipping = shippingFor(items - discount, grams);\n",
        ],
        [
          "{ items, shipping, total: items + shipping }",
          "{ items, discount, shipping, total: items - discount + shipping }",
        ],
      ],
      "src/place-order.ts": [
        [
          "export function placeOrder(shop: Shop, customer: string, lines: readonly Line[]): Order {\n  const price = priceOf(lines, shop.catalog);",
          "export function placeOrder(\n  shop: Shop,\n  customer: string,\n  lines: readonly Line[],\n  percent = 0,\n): Order {\n  const price = priceOf(lines, shop.catalog, percent);",
        ],
      ],
      "src/invoice.ts": [
        [
          "  return [\n",
          '  const { discount } = order.price;\n  const less = discount > 0 ? ["Discount: -" + format(discount)] : [];\n  return [\n',
        ],
        ["    ...lines,\n", "    ...lines,\n    ...less,\n"],
      ],
      "src/api.ts": [
        [
          'import { ShopError } from "./errors";',
          'import { percentOff } from "./coupons";\nimport { ShopError } from "./errors";',
        ],
        [
          ORDER_ROUTE,
          '      const percent = percentOff(shop, field(req.body, "coupon"));\n      const lines = readLines(field(req.body, "lines"));\n      const order = placeOrder(shop, req.customer, lines, percent);',
        ],
      ],
      "test/orders.test.ts": [
        ["{ items: 2_400, shipping: 400,", "{ items: 2_400, discount: 0, shipping: 400,"],
      ],
    },
    bug: {
      "src/pricing.ts": [["shippingFor(items - discount, grams)", "shippingFor(items, grams)"]],
    },
    tests: `const { shop, call } = openShop();
  shop.coupons.set("TEN", 10);
  const lines = [{ productId: "mug", quantity: 2 }];
  const { price } = call("POST", "/orders", { lines, coupon: "TEN" }).body;
  expect(price).toEqual({ items: 2_400, discount: 240, shipping: 400, total: 2_560 });
  expect(call("GET", "/orders/1/invoice").body).toContain("Discount: -2.40");
  expect(call("POST", "/orders", { lines, coupon: "NO" }).status).toBe(400);
  expect(shop.stock.available("mug")).toBe(8);`,
    proof: `const { shop, call } = openShop();
  shop.coupons.set("TEN", 10);
  const lines = [{ productId: "mug", quantity: 1 }, { productId: "lamp", quantity: 1 }];
  expect(call("POST", "/orders", { lines, coupon: "TEN" }).body.price.shipping).toBe(400);`,
  }),
  large({
    name: "returns",
    title: "Take back a part of an order",
    body: "`POST /orders/:id/returns` with `productId` and `quantity` takes back a part of the customer's own order, and answers with the order. The items go back into the stock, and `returned` in the order says how many of each product came back. No more can come back than was ordered, over all returns together: 409. Nothing can come back from a cancelled order: 409. An order with returns can still be cancelled. The report counts only what customers kept, in the revenue and in the best sellers; shipping isn't paid back for a return.",
    change: {
      "src/return-items.ts": `import { ShopError } from "./errors";
import { cameBack, kept, type Order } from "./order";
import type { Shop } from "./shop";

export function returnItems(shop: Shop, order: Order, productId: string, quantity: number): Order {
  if (order.status !== "placed") {
    throw new ShopError(409, "order " + order.id + " is " + order.status);
  }
  const left = kept(order).find((line) => line.productId === productId)?.quantity ?? 0;
  if (quantity > left) throw new ShopError(409, "only " + left + " of " + productId + " left");
  shop.stock.giveBack(productId, quantity);
  const before = cameBack(order, productId);
  const after: Order = {
    ...order,
    returned: { ...order.returned, [productId]: before + quantity },
  };
  shop.orders.save(after);
  return after;
}
`,
      "src/order.ts": [
        [
          "  readonly price: Price;\n",
          "  readonly price: Price;\n  /** How many of each product came back. */\n  readonly returned: Readonly<Record<string, number>>;\n",
        ],
        [
          "  readonly placedAt: number;\n}\n",
          "  readonly placedAt: number;\n}\n\nexport const cameBack = (order: Order, productId: string): number =>\n  Object.hasOwn(order.returned, productId) ? (order.returned[productId] ?? 0) : 0;\n\n/** The lines without what came back. */\nexport const kept = (order: Order): readonly Line[] =>\n  order.lines\n    .map((line) => ({\n      ...line,\n      quantity: line.quantity - cameBack(order, line.productId),\n    }))\n    .filter((line) => line.quantity > 0);\n",
        ],
      ],
      "src/place-order.ts": [["    price,\n", "    price,\n    returned: {},\n"]],
      "src/cancel-order.ts": [
        ['import type { Order } from "./order";', 'import { kept, type Order } from "./order";'],
        ["of order.lines)", "of kept(order))"],
      ],
      "src/report.ts": [
        [
          'import type { Shop } from "./shop";',
          'import { kept, type Order } from "./order";\nimport { priceOf } from "./pricing";\nimport type { Shop } from "./shop";',
        ],
        [
          "export const revenue",
          "const paid = (shop: Shop, order: Order): Cents =>\n  priceOf(kept(order), shop.catalog).items + order.price.shipping;\n\nexport const revenue",
        ],
        ["sum + order.price.total", "sum + paid(shop, order)"],
        ["flatMap((order) => order.lines)", "flatMap(kept)"],
      ],
      "src/api.ts": [
        [
          'import { field, readLines } from "./read";',
          'import { field, readLines, readQuantity, readText } from "./read";',
        ],
        [
          'import type { Shop } from "./shop";',
          'import { returnItems } from "./return-items";\nimport type { Shop } from "./shop";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "POST",
    /^\\/orders\\/(\\w+)\\/returns$/,
    (shop, req, id) => {
      const productId = readText(field(req.body, "productId"), "productId");
      const quantity = readQuantity(field(req.body, "quantity"));
      return ok(returnItems(shop, ownOrder(shop, req, id), productId, quantity));
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: { "src/cancel-order.ts": "forgotten" },
    tests: `const { shop, call, order, report } = openShop();
  order("mug", 3);
  const back = (quantity: number) =>
    call("POST", "/orders/1/returns", { productId: "mug", quantity });
  expect(back(2).body.returned).toEqual({ mug: 2 });
  expect(back(2).status).toBe(409);
  expect(shop.stock.available("mug")).toBe(9);
  expect(report()).toEqual({
    revenue: 1_600,
    bestSellers: [{ productId: "mug", quantity: 1, income: 1_200 }],
  });`,
    proof: `const { shop, call, order } = openShop();
  order("mug", 3);
  call("POST", "/orders/1/returns", { productId: "mug", quantity: 2 });
  expect(call("POST", "/orders/1/cancel").status).toBe(200);
  expect(shop.stock.available("mug")).toBe(10);`,
  }),
  large({
    name: "shipped",
    title: "Mark orders as shipped",
    body: "Staff marks an order as shipped with `POST /orders/:id/ship`, which answers with the order. Its status becomes `shipped`, and the event `order.shipped` is sent. Only a placed order can be shipped, otherwise the answer is 409. A shipped order can't be cancelled any more: 409. For customers the route answers 403. Apart from that, a shipped order is a sale like any other.",
    change: {
      "src/ship-order.ts": `import { ShopError } from "./errors";
import type { Order } from "./order";
import type { Shop } from "./shop";

export function shipOrder(shop: Shop, order: Order): Order {
  if (order.status !== "placed") {
    throw new ShopError(409, "order " + order.id + " is " + order.status);
  }
  const shipped: Order = { ...order, status: "shipped" };
  shop.orders.save(shipped);
  shop.events.emit({ type: "order.shipped", orderId: order.id });
  return shipped;
}
`,
      "src/order.ts": [['"placed" | "cancelled"', '"placed" | "shipped" | "cancelled"']],
      "src/events.ts": [
        [
          '"order.placed" | "order.cancelled"',
          '"order.placed" | "order.shipped" | "order.cancelled"',
        ],
      ],
      "src/report.ts": [['order.status === "placed"', 'order.status !== "cancelled"']],
      "src/api.ts": [
        [
          'import type { Shop } from "./shop";',
          'import { shipOrder } from "./ship-order";\nimport type { Shop } from "./shop";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "POST",
    /^\\/orders\\/(\\w+)\\/ship$/,
    (shop, req, id) => {
      staffOnly(req);
      return ok(shipOrder(shop, shop.orders.get(id)));
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: { "src/report.ts": "forgotten" },
    tests: `const { shop, call, order } = openShop();
  order("mug", 1);
  const seen: string[] = [];
  shop.events.on((event) => seen.push(event.type));
  const ship = (customer: string) => call("POST", "/orders/1/ship", undefined, { customer });
  expect(ship("ann").status).toBe(403);
  expect(ship("staff").body.status).toBe("shipped");
  expect(ship("staff").status).toBe(409);
  expect(call("POST", "/orders/1/cancel").status).toBe(409);
  expect(seen).toEqual(["order.shipped"]);`,
    proof: `const { call, order, report } = openShop();
  order("desk", 1);
  call("POST", "/orders/1/ship", undefined, { customer: "staff" });
  expect(report().revenue).toBe(20_000);`,
  }),
];
