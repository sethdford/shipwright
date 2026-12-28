import { describe, expect, test } from "bun:test";
import { detectSecretLeak } from "./loop-state";

const key = "a1B2c3D4".repeat(4);

describe("detectSecretLeak", () => {
  test.each([
    [`+const apiKey = "${key}";`, "api key leak"],
    [`+API_KEY=${key}`, "api key leak"],
    [`+  "api_key": "${key}",`, "api key leak"],
    [`+const k = "sk-ant-api03-${key}";`, "anthropic or openai key"],
    [`+TOKEN=github_pat_${key}`, "github token"],
    [`+TOKEN=ghp_${key}`, "github token"],
    ["+-----BEGIN PRIVATE KEY-----", "private key"],
  ])("finds the secret added by %s", (line, label) => {
    expect(detectSecretLeak(line)).toEqual([label]);
  });

  test.each([
    "+const apiKey = readHeader(req);",
    "+api_key = get_settings().key",
    "+const apiKey = process.env.SERVICE_V2_API_KEY;",
    '+const apiKey = "your-api-key-goes-here";',
    `-TOKEN=ghp_${key}`,
    ` TOKEN=ghp_${key}`,
    "+const task = makeTask('desk-lamp-with-a-very-long-product-name');",
  ])("accepts %s", (line) => {
    expect(detectSecretLeak(line)).toEqual([]);
  });
});

test("the access key of Amazon's documentation is no leak, and any other is", () => {
  const key = (rest: string) => detectSecretLeak(`+ id = "AKIA${rest}"`);
  expect(key("IOSFODNN7EXAMPLE")).toEqual([]);
  expect(key("IOSFODNN7EXAMPLX")).toEqual(["aws access key"]);
  expect(key("ABCDEFGHIJKLMNOP")).toEqual(["aws access key"]);
});
