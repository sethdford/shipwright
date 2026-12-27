import { expect, test } from "bun:test";
import { type ExpireHoursArg, readExpireHours } from "./checkpoint-args";

test.each<[string[], ExpireHoursArg]>([
  [[], { ok: true, hours: 24 }],
  [["--hours=0.5"], { ok: true, hours: 0.5 }],
  [["--hours"], { ok: false, value: "" }],
  [["--hours="], { ok: false, value: "" }],
  [["--hours", "Infinity"], { ok: false, value: "Infinity" }],
])("expire reads %j", (args, read) => {
  expect(readExpireHours(args)).toEqual(read);
});
