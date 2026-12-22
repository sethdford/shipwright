import { describe, expect, test } from "bun:test";
import { surveySources } from "./source-survey";

const functionsIn = (path: string, ...lines: string[]) =>
  surveySources([{ path, text: `${lines.join("\n")}\n` }]);

describe("counting functions without running them", () => {
  test("knows how each language starts one", () => {
    const script = [
      "export default async function  main() {",
      "  function inner() {}",
      "export const add = (a: number, b: number): number => a + b;",
      "const twice = async n => n * 2;",
      "  const inside = () => 1;",
      "const total = (1 + 2) * 3;",
      "const list = items;",
      "// function ghost",
    ];
    expect(functionsIn("a.ts", ...script)).toMatchObject({ lines: 8, functions: 4 });
    expect(functionsIn("a.sh", "run() {", "function  go ( ) {", "echo hi").functions).toBe(2);
    expect(functionsIn("a.py", "async def a():", "    def b(self):", "define = 1").functions).toBe(
      2,
    );
    expect(functionsIn("a.go", "func (s *Server) Run() {", "func main() {").functions).toBe(2);
    expect(functionsIn("a.rs", "pub(crate) async fn a() {", "fn b() {}").functions).toBe(2);
    expect(functionsIn("a.rb", "  def self.make", "def go").functions).toBe(2);
    expect(functionsIn("a.md", "function no() {").functions).toBe(0);
  });

  test("a last line counts with and without its line break", () => {
    expect(surveySources([{ path: "a.ts", text: "a\nb" }]).lines).toBe(2);
    expect(surveySources([{ path: "a.ts", text: "a\nb\n" }]).lines).toBe(2);
    expect(surveySources([{ path: "a.ts", text: "" }]).lines).toBe(0);
  });
});
