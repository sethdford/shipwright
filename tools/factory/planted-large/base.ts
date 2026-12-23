/** The project that the larger changes are made in: a small shop whose parts depend on each other. */
import { outside, tests } from "./base-api";

const core = {
  "package.json": `${JSON.stringify({ name: "shop", private: true, scripts: { test: "bun test" } })}\n`,
  "README.md": `# Shop

The back end of a small shop. \`src/api.ts\` answers requests, \`src/shop.ts\` holds what the shop knows.
Amounts are whole cents. Run the tests with \`bun test\`.
`,
  "src/money.ts": `/** Whole cents. */
export type Cents = number;

export const percentOf = (amount: Cents, percent: number): Cents =>
  Math.round((amount * percent) / 100);

export const format = (amount: Cents): string => (amount / 100).toFixed(2);
`,
  "src/errors.ts": `/** A request that can't be done. The API answers with its status and message. */
export class ShopError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
`,
  "src/catalog.ts": `import { ShopError } from "./errors";
import type { Cents } from "./money";

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly price: Cents;
  readonly grams: number;
}

export class Catalog {
  private readonly products = new Map<string, Product>();

  /** A product stays as it is once it was added, so its price never changes. */
  add(product: Product): void {
    if (this.products.has(product.id)) throw new Error(product.id + " is there already");
    this.products.set(product.id, product);
  }

  get(id: string): Product {
    const product = this.products.get(id);
    if (!product) throw new ShopError(404, "no product " + id);
    return product;
  }
}
`,
  "src/stock.ts": `import { ShopError } from "./errors";

export class Stock {
  private readonly counts = new Map<string, number>();

  set(productId: string, count: number): void {
    this.counts.set(productId, count);
  }

  available(productId: string): number {
    return this.counts.get(productId) ?? 0;
  }

  take(productId: string, quantity: number): void {
    const left = this.available(productId) - quantity;
    if (left < 0) throw new ShopError(409, "not enough of " + productId);
    this.counts.set(productId, left);
  }

  giveBack(productId: string, quantity: number): void {
    this.counts.set(productId, this.available(productId) + quantity);
  }
}
`,
  "src/shipping.ts": `import type { Cents } from "./money";

const FREE_FROM: Cents = 5_000;

export function shippingFor(items: Cents, grams: number): Cents {
  if (items >= FREE_FROM) return 0;
  return grams > 2_000 ? 900 : 400;
}
`,
  "src/pricing.ts": `import type { Catalog } from "./catalog";
import type { Cents } from "./money";
import { shippingFor } from "./shipping";

export interface Line {
  readonly productId: string;
  readonly quantity: number;
}

export interface Price {
  readonly items: Cents;
  readonly shipping: Cents;
  readonly total: Cents;
}

export function priceOf(lines: readonly Line[], catalog: Catalog): Price {
  let items = 0;
  let grams = 0;
  for (const line of lines) {
    const product = catalog.get(line.productId);
    items += product.price * line.quantity;
    grams += product.grams * line.quantity;
  }
  const shipping = shippingFor(items, grams);
  return { items, shipping, total: items + shipping };
}
`,
};

const orders = {
  "src/order.ts": `import type { Line, Price } from "./pricing";

export type OrderStatus = "placed" | "cancelled";

export interface Order {
  readonly id: string;
  readonly customer: string;
  readonly lines: readonly Line[];
  readonly price: Price;
  readonly status: OrderStatus;
  /** Milliseconds since 1970. */
  readonly placedAt: number;
}
`,
  "src/order-store.ts": `import { ShopError } from "./errors";
import type { Order } from "./order";

export class OrderStore {
  private readonly orders = new Map<string, Order>();
  private last = 0;

  /** "1", "2", "3" and so on. */
  nextId(): string {
    this.last += 1;
    return String(this.last);
  }

  save(order: Order): void {
    this.orders.set(order.id, order);
  }

  get(id: string): Order {
    const order = this.orders.get(id);
    if (!order) throw new ShopError(404, "no order " + id);
    return order;
  }

  /** In the order in which they were placed. */
  all(): readonly Order[] {
    return [...this.orders.values()];
  }
}
`,
  "src/events.ts": `export interface ShopEvent {
  readonly type: "order.placed" | "order.cancelled";
  readonly orderId: string;
}

export class Events {
  private readonly handlers: ((event: ShopEvent) => void)[] = [];

  on(handler: (event: ShopEvent) => void): void {
    this.handlers.push(handler);
  }

  emit(event: ShopEvent): void {
    for (const handler of this.handlers) handler(event);
  }
}
`,
  "src/shop.ts": `import { Catalog } from "./catalog";
import { Events } from "./events";
import { OrderStore } from "./order-store";
import { Stock } from "./stock";

export interface Shop {
  readonly catalog: Catalog;
  readonly stock: Stock;
  readonly orders: OrderStore;
  readonly events: Events;
  /** Milliseconds since 1970. */
  readonly now: () => number;
}

export function createShop(now: () => number = Date.now): Shop {
  return {
    catalog: new Catalog(),
    stock: new Stock(),
    orders: new OrderStore(),
    events: new Events(),
    now,
  };
}
`,
  "src/place-order.ts": `import type { Order } from "./order";
import { type Line, priceOf } from "./pricing";
import type { Shop } from "./shop";

/** Takes all lines from the stock, or none of them. */
function takeAll(shop: Shop, lines: readonly Line[]): void {
  const taken: Line[] = [];
  try {
    for (const line of lines) {
      shop.stock.take(line.productId, line.quantity);
      taken.push(line);
    }
  } catch (error) {
    for (const line of taken) shop.stock.giveBack(line.productId, line.quantity);
    throw error;
  }
}

export function placeOrder(shop: Shop, customer: string, lines: readonly Line[]): Order {
  const price = priceOf(lines, shop.catalog);
  takeAll(shop, lines);
  const order: Order = {
    id: shop.orders.nextId(),
    customer,
    lines,
    price,
    status: "placed",
    placedAt: shop.now(),
  };
  shop.orders.save(order);
  shop.events.emit({ type: "order.placed", orderId: order.id });
  return order;
}
`,
  "src/cancel-order.ts": `import { ShopError } from "./errors";
import type { Order } from "./order";
import type { Shop } from "./shop";

export function cancelOrder(shop: Shop, order: Order): Order {
  if (order.status !== "placed") {
    throw new ShopError(409, "order " + order.id + " is " + order.status);
  }
  for (const line of order.lines) shop.stock.giveBack(line.productId, line.quantity);
  const cancelled: Order = { ...order, status: "cancelled" };
  shop.orders.save(cancelled);
  shop.events.emit({ type: "order.cancelled", orderId: order.id });
  return cancelled;
}
`,
};

export const SHOP: Readonly<Record<string, string>> = { ...core, ...orders, ...outside, ...tests };
