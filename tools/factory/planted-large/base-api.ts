/** The outer part of the shop: what clients send and see, and the tests that it has. */

export const outside = {
  "src/report.ts": `import type { Cents } from "./money";
import type { Shop } from "./shop";

export interface Seller {
  readonly productId: string;
  readonly quantity: number;
  readonly income: Cents;
}

const sales = (shop: Shop) => shop.orders.all().filter((order) => order.status === "placed");

export const revenue = (shop: Shop): Cents =>
  sales(shop).reduce((sum, order) => sum + order.price.total, 0);

/** The products that were sold, the one with the highest income first. */
export function bestSellers(shop: Shop): readonly Seller[] {
  const sellers = new Map<string, Seller>();
  for (const { productId, quantity } of sales(shop).flatMap((order) => order.lines)) {
    const before = sellers.get(productId) ?? { productId, quantity: 0, income: 0 };
    sellers.set(productId, {
      productId,
      quantity: before.quantity + quantity,
      income: before.income + quantity * shop.catalog.get(productId).price,
    });
  }
  return [...sellers.values()].sort((a, b) => b.income - a.income);
}
`,
  "src/invoice.ts": `import { format } from "./money";
import type { Order } from "./order";
import type { Shop } from "./shop";

export function invoiceOf(shop: Shop, order: Order): string {
  const lines = order.lines.map(({ productId, quantity }) => {
    const { name, price } = shop.catalog.get(productId);
    return quantity + " x " + name + ": " + format(quantity * price);
  });
  return [
    "Order " + order.id,
    ...lines,
    "Shipping: " + format(order.price.shipping),
    "Total: " + format(order.price.total),
  ].join("\\n");
}
`,
  "src/read.ts": `import { ShopError } from "./errors";
import type { Line } from "./pricing";

/** Reads what clients send. Anything that isn't right is answered with 400. */
export const field = (body: unknown, name: string): unknown =>
  typeof body === "object" && body !== null ? Reflect.get(body, name) : undefined;

export function readText(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") throw new ShopError(400, name + " is missing");
  return value;
}

export function readQuantity(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new ShopError(400, "quantity must be a whole number from 1");
  }
  return value;
}

export function readLines(value: unknown): readonly Line[] {
  if (!Array.isArray(value) || value.length === 0) throw new ShopError(400, "lines are missing");
  const lines = value.map((line) => ({
    productId: readText(field(line, "productId"), "productId"),
    quantity: readQuantity(field(line, "quantity")),
  }));
  if (new Set(lines.map((line) => line.productId)).size < lines.length) {
    throw new ShopError(400, "a product is listed twice");
  }
  return lines;
}
`,
  "src/api.ts": `import { cancelOrder } from "./cancel-order";
import { ShopError } from "./errors";
import { invoiceOf } from "./invoice";
import type { Order } from "./order";
import { placeOrder } from "./place-order";
import { field, readLines } from "./read";
import { bestSellers, revenue } from "./report";
import type { Shop } from "./shop";

export interface Request {
  readonly method: string;
  readonly path: string;
  /** Who is signed in. "staff" is the shop itself. */
  readonly customer: string;
  readonly body?: unknown;
}

export interface Response {
  readonly status: number;
  readonly body: unknown;
}

type Handler = (shop: Shop, req: Request, id: string) => Response;

const ok = (body: unknown): Response => ({ status: 200, body });

function staffOnly(req: Request): void {
  if (req.customer !== "staff") throw new ShopError(403, "only for staff");
}

/** Someone else's order looks like one that isn't there. */
function ownOrder(shop: Shop, req: Request, id: string): Order {
  const order = shop.orders.get(id);
  if (order.customer !== req.customer) throw new ShopError(404, "no order " + id);
  return order;
}

const ROUTES: readonly (readonly [method: string, path: RegExp, handler: Handler])[] = [
  [
    "POST",
    /^\\/orders$/,
    (shop, req) => {
      const order = placeOrder(shop, req.customer, readLines(field(req.body, "lines")));
      return { status: 201, body: order };
    },
  ],
  ["GET", /^\\/orders\\/(\\w+)$/, (shop, req, id) => ok(ownOrder(shop, req, id))],
  ["GET", /^\\/orders\\/(\\w+)\\/invoice$/, (shop, req, id) => ok(invoiceOf(shop, ownOrder(shop, req, id)))],
  ["POST", /^\\/orders\\/(\\w+)\\/cancel$/, (shop, req, id) => ok(cancelOrder(shop, ownOrder(shop, req, id)))],
  [
    "GET",
    /^\\/report$/,
    (shop, req) => {
      staffOnly(req);
      return ok({ revenue: revenue(shop), bestSellers: bestSellers(shop) });
    },
  ],
];

export function handle(shop: Shop, req: Request): Response {
  try {
    for (const [method, path, handler] of ROUTES) {
      const match = method === req.method ? path.exec(req.path) : null;
      if (match) return handler(shop, req, match[1] ?? "");
    }
    throw new ShopError(404, "nothing at " + req.path);
  } catch (error) {
    if (error instanceof ShopError) return { status: error.status, body: { error: error.message } };
    throw error;
  }
}
`,
};

export const tests = {
  "test/open-shop.ts": `import { handle, type Request } from "../src/api";
import { createShop } from "../src/shop";

/** A shop with ten of each product. \`call\` signs in as "ann" unless told otherwise. */
export function openShop(now: () => number = () => 1_000) {
  const shop = createShop(now);
  shop.catalog.add({ id: "mug", name: "Mug", price: 1_200, grams: 300 });
  shop.catalog.add({ id: "lamp", name: "Lamp", price: 4_000, grams: 1_500 });
  shop.catalog.add({ id: "desk", name: "Desk", price: 20_000, grams: 9_000 });
  for (const id of ["mug", "lamp", "desk"]) shop.stock.set(id, 10);
  const call = (method: string, path: string, body?: unknown, more: Partial<Request> = {}) => {
    const { status, body: answer } = handle(shop, { method, path, customer: "ann", body, ...more });
    return { status, body: answer as any };
  };
  const order = (productId: string, quantity: number, more: Partial<Request> = {}) =>
    call("POST", "/orders", { lines: [{ productId, quantity }] }, more);
  const report = () => call("GET", "/report", undefined, { customer: "staff" }).body;
  return { shop, call, order, report };
}
`,
  "test/orders.test.ts": `import { expect, test } from "bun:test";
import { openShop } from "./open-shop";

test("an order takes from the stock, and cancelling gives it back", () => {
  const { shop, call, order } = openShop();
  expect(order("mug", 2).body.price).toEqual({ items: 2_400, shipping: 400, total: 2_800 });
  expect(shop.stock.available("mug")).toBe(8);
  expect(call("POST", "/orders/1/cancel").body.status).toBe("cancelled");
  expect(shop.stock.available("mug")).toBe(10);
  expect(call("POST", "/orders/1/cancel").status).toBe(409);
});

test("an order that can't be filled takes nothing", () => {
  const { shop, call } = openShop();
  const lines = [
    { productId: "mug", quantity: 2 },
    { productId: "lamp", quantity: 11 },
  ];
  expect(call("POST", "/orders", { lines }).status).toBe(409);
  expect(shop.stock.available("mug")).toBe(10);
});

test("the report is for staff, and the invoice for the customer", () => {
  const { call, order, report } = openShop();
  order("desk", 1);
  expect(call("GET", "/report").status).toBe(403);
  expect(report().revenue).toBe(20_000);
  expect(call("GET", "/orders/1/invoice").body).toContain("1 x Desk: 200.00");
  expect(call("GET", "/orders/1", undefined, { customer: "bob" }).status).toBe(404);
});
`,
};
