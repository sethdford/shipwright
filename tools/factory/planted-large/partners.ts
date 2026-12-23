import { large } from "./draft";

const REPORT_ROUTE = `  [
    "GET",
    /^\\/report$/,`;

/** Changes to what comes in from staff, and goes out to partners. */
export const PARTNER_CHANGES = [
  large({
    name: "stock-import",
    title: "Import stock counts",
    body: "Staff sends the counts of the stock with `POST /stock/import` and `text`: one `product,count` on each line, with empty lines and spaces around the parts allowed. Each count replaces the one in the stock. When a product has several lines, the last one counts. The answer has `products`: how many products got a count. A line with an unknown product, or with a count that isn't a whole number from 0, is answered with 400 and an `error` that has the line's number, counted from 1. Staff then fixes the text and sends it again, so an import is done completely or not at all. After an import, the event `stock.imported` is sent. Customers get 403.",
    change: {
      "src/import-stock.ts": `import { ShopError } from "./errors";
import type { Shop } from "./shop";

/** Reads one line, such as "mug,12". */
function readCount(shop: Shop, line: string, number: number): readonly [string, number] {
  const [id = "", count = "", ...more] = line.split(",").map((part) => part.trim());
  const whole = /^\\d+$/.test(count) && Number.isSafeInteger(Number(count));
  const right = whole && more.length === 0 && shop.catalog.has(id);
  if (!right) throw new ShopError(400, "line " + number + " isn't right");
  return [id, Number(count)];
}

/** Gives the number of products that got a count. */
export function importStock(shop: Shop, text: string): number {
  const counts = new Map<string, number>();
  for (const [index, line] of text.split(/\\r?\\n/).entries()) {
    if (line.trim() === "") continue;
    const [id, count] = readCount(shop, line, index + 1);
    counts.set(id, count);
  }
  for (const [id, count] of counts) shop.stock.set(id, count);
  shop.events.emit({ type: "stock.imported" });
  return counts.size;
}
`,
      "src/catalog.ts": [
        [
          "  get(id: string): Product {",
          "  has(id: string): boolean {\n    return this.products.has(id);\n  }\n\n  get(id: string): Product {",
        ],
      ],
      "src/events.ts": [
        [
          'export interface ShopEvent {\n  readonly type: "order.placed" | "order.cancelled";\n  readonly orderId: string;\n}',
          'export type ShopEvent =\n  | { readonly type: "order.placed" | "order.cancelled"; readonly orderId: string }\n  | { readonly type: "stock.imported" };',
        ],
      ],
      "src/api.ts": [
        [
          'import { invoiceOf } from "./invoice";',
          'import { importStock } from "./import-stock";\nimport { invoiceOf } from "./invoice";',
        ],
        [
          'import { field, readLines } from "./read";',
          'import { field, readLines, readText } from "./read";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "POST",
    /^\\/stock\\/import$/,
    (shop, req) => {
      staffOnly(req);
      return ok({ products: importStock(shop, readText(field(req.body, "text"), "text")) });
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
    },
    bug: {
      "src/import-stock.ts": [
        ["  const counts = new Map<string, number>();", "  const products = new Set<string>();"],
        ["    counts.set(id, count);\n", "    shop.stock.set(id, count);\n    products.add(id);\n"],
        ["  for (const [id, count] of counts) shop.stock.set(id, count);\n", ""],
        ["counts.size", "products.size"],
      ],
    },
    tests: `const { shop, call } = openShop();
  const seen: string[] = [];
  shop.events.on((event) => seen.push(event.type));
  const send = (text: string, customer = "staff") =>
    call("POST", "/stock/import", { text }, { customer });
  expect(send("mug,4", "ann").status).toBe(403);
  expect(send("mug,4\\n\\n lamp , 0\\nmug,5").body).toEqual({ products: 2 });
  expect([shop.stock.available("mug"), shop.stock.available("lamp")]).toEqual([5, 0]);
  expect(send("chair,4").body.error).toContain("1");
  expect(send("mug,-4").status).toBe(400);
  expect(seen).toEqual(["stock.imported"]);`,
    proof: `const { shop, call } = openShop();
  const text = "mug,4\\nchair,4";
  expect(call("POST", "/stock/import", { text }, { customer: "staff" }).status).toBe(400);
  expect(shop.stock.available("mug")).toBe(10);`,
  }),
  large({
    name: "webhooks",
    title: "Tell partners about orders",
    body: "Staff adds a partner with `POST /webhooks` and its `url`, which has to start with `https://` (otherwise 400), and gets 201. Adding it twice changes nothing. Customers get 403. From then on every event of the shop waits for the partner until `sendWaiting(shop)` in webhooks.ts sends it with `shop.send(url, event)`, which resolves to whether the partner took it. What a partner doesn't take, or what fails, stays for the next `sendWaiting`; after 5 tries it is dropped. An event that happens while `sendWaiting` is at work can wait for the next one. Partners rebuild their own list of orders from the events, so they need them in the order in which they happened. One partner that is down doesn't hold up the others.",
    change: {
      "src/webhooks.ts": `import type { ShopEvent } from "./events";
import type { Shop } from "./shop";

const MAX_TRIES = 5;

export interface Webhook {
  readonly url: string;
  readonly waiting: { readonly event: ShopEvent; tries: number }[];
  /** Set while events are being sent, so that none is sent twice. */
  busy: boolean;
}

export function addWebhook(shop: Shop, url: string): void {
  if (shop.webhooks.some((hook) => hook.url === url)) return;
  const hook: Webhook = { url, waiting: [], busy: false };
  shop.webhooks.push(hook);
  shop.events.on((event) => hook.waiting.push({ event, tries: 0 }));
}

async function took(shop: Shop, url: string, event: ShopEvent): Promise<boolean> {
  try {
    return await shop.send(url, event);
  } catch {
    return false;
  }
}

async function sendTo(shop: Shop, hook: Webhook): Promise<void> {
  if (hook.busy) return;
  hook.busy = true;
  for (const next of [...hook.waiting]) {
    next.tries += 1;
    const done = await took(shop, hook.url, next.event);
    if (!done && next.tries < MAX_TRIES) break;
    hook.waiting.splice(hook.waiting.indexOf(next), 1);
  }
  hook.busy = false;
}

export async function sendWaiting(shop: Shop): Promise<void> {
  await Promise.all(shop.webhooks.map((hook) => sendTo(shop, hook)));
}
`,
      "src/shop.ts": [
        [
          'import { Events } from "./events";',
          'import { Events, type ShopEvent } from "./events";',
        ],
        [
          'import { Stock } from "./stock";\n',
          'import { Stock } from "./stock";\nimport type { Webhook } from "./webhooks";\n\n/** Resolves to whether the partner took the event. */\nexport type Send = (url: string, event: ShopEvent) => Promise<boolean>;\n\nconst post: Send = async (url, event) =>\n  (await fetch(url, { method: "POST", body: JSON.stringify(event) })).ok;\n',
        ],
        [
          "  readonly events: Events;\n",
          "  readonly events: Events;\n  readonly webhooks: Webhook[];\n  readonly send: Send;\n",
        ],
        [
          "createShop(now: () => number = Date.now): Shop",
          "createShop(now: () => number = Date.now, send: Send = post): Shop",
        ],
        [
          "    events: new Events(),\n",
          "    events: new Events(),\n    webhooks: [],\n    send,\n",
        ],
      ],
      "src/read.ts": [
        [
          "export function readQuantity",
          `export function readUrl(value: unknown): string {
  const url = readText(value, "url");
  if (!url.startsWith("https://") || !URL.canParse(url)) {
    throw new ShopError(400, "url must start with https://");
  }
  return url;
}

export function readQuantity`,
        ],
      ],
      "src/api.ts": [
        [
          'import { field, readLines } from "./read";',
          'import { field, readLines, readUrl } from "./read";',
        ],
        [
          'import type { Shop } from "./shop";',
          'import type { Shop } from "./shop";\nimport { addWebhook } from "./webhooks";',
        ],
        [
          REPORT_ROUTE,
          `  [
    "POST",
    /^\\/webhooks$/,
    (shop, req) => {
      staffOnly(req);
      const url = readUrl(field(req.body, "url"));
      addWebhook(shop, url);
      return { status: 201, body: { url } };
    },
  ],
${REPORT_ROUTE}`,
        ],
      ],
      "test/open-shop.ts": [
        [
          'import { createShop } from "../src/shop";',
          'import { createShop, type Send } from "../src/shop";',
        ],
        [
          "openShop(now: () => number = () => 1_000) {\n  const shop = createShop(now);",
          "openShop(\n  now: () => number = () => 1_000,\n  send: Send = async () => true,\n) {\n  const shop = createShop(now, send);",
        ],
      ],
    },
    bug: {
      "src/webhooks.ts": [["next.tries < MAX_TRIES) break;", "next.tries < MAX_TRIES) continue;"]],
    },
    tests: `const got: string[] = [];
  let down = true;
  const { shop, call, order } = openShop(undefined, async (url, event) => {
    if (down && url.includes("slow")) throw new Error("down");
    got.push(url + " " + event.type);
    return true;
  });
  const add = (url: string, customer = "staff") => call("POST", "/webhooks", { url }, { customer });
  expect([add("https://a.example", "ann").status, add("http://a.example").status]).toEqual([403, 400]);
  for (const url of ["https://slow.example", "https://b.example", "https://b.example"]) add(url);
  order("mug", 1);
  await sendWaiting(shop);
  expect(got).toEqual(["https://b.example order.placed"]);
  down = false;
  await sendWaiting(shop);
  expect(got.at(-1)).toBe("https://slow.example order.placed");`,
    proof: `const got: string[] = [];
  let calls = 0;
  const { shop, call, order } = openShop(undefined, async (_url, event) => {
    calls += 1;
    if (calls === 1) return false;
    got.push(event.type);
    return true;
  });
  call("POST", "/webhooks", { url: "https://a.example" }, { customer: "staff" });
  order("mug", 1);
  call("POST", "/orders/1/cancel");
  await sendWaiting(shop);
  await sendWaiting(shop);
  expect(got).toEqual(["order.placed", "order.cancelled"]);`,
    imports: 'import { sendWaiting } from "../src/webhooks";',
  }),
];
