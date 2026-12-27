import { expect, test } from "bun:test";
import { renderCommandTable, withCommandTable } from "./gen-command-table";

const START = "{/* BEGIN generated command table: bun run docs:gen */}";
const END = "{/* END generated command table */}";

test("sorts the commands and escapes what MDX or a table would read as code", () => {
  const table = renderCommandTable([
    { name: "zk", summary: "Prove a | b" },
    { name: "a2a", summary: "Send <origin> {task}" },
  ]);
  expect(table.split("\n").slice(2)).toEqual([
    "| `a2a` | Send &lt;origin> &#123;task} |",
    "| `zk` | Prove a \\| b |",
  ]);
});

test("replaces only what is between the markers", () => {
  const page = `before\n${START}\nold\n${END}\nafter\n`;
  expect(withCommandTable(page, "new")).toBe(`before\n${START}\n\nnew\n\n${END}\nafter\n`);
});

test("refuses a page that lost its markers", () => {
  expect(withCommandTable("no markers", "new")).toBeUndefined();
});
