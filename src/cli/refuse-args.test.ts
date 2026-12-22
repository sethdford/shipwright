import { describe, expect, test } from "bun:test";
import type { Command, CommandContext } from "./command";
import { refuseArgs } from "./refuse-args";

const command = (over: Partial<Command> = {}): Command => ({
  name: "publish",
  aliases: [],
  summary: "",
  usage: "shipwright publish [--dry-run] [--title TEXT] [--base <ref>]",
  run: async (args, ctx) => {
    if (args.includes("--help")) ctx.io.out("  --note <text>   Release note\n  --draft");
    return 0;
  },
  ...over,
});
const ctx = { io: { out() {}, err() {} } } as unknown as CommandContext;
const refuse = (args: string[], over?: Partial<Command>) => refuseArgs(command(over), args, ctx);

describe("refuseArgs", () => {
  test("refuses a mistyped flag instead of running without it", async () => {
    expect(await refuse(["--dry-rnu"])).toBe("unknown option --dry-rnu");
    expect(await refuse(["v1", "--dry-rnu=yes"])).toBe("unknown option --dry-rnu");
  });

  test("accepts what usage, moreFlags and --help document", async () => {
    expect(await refuse(["--dry-run", "--title", "x", "--base=main"])).toBeNull();
    expect(await refuse(["--note", "x", "--draft"])).toBeNull();
    expect(await refuse(["--quiet"], { moreFlags: ["--quiet"] })).toBeNull();
    expect(await refuse(["--quiet"])).toBe("unknown option --quiet");
  });

  test("does not mistake a flag's value for a flag, but checks what follows a switch", async () => {
    expect(await refuse(["--title", "--not-a-flag"])).toBeNull();
    expect(await refuse(["--title=x", "--bogus"])).toBe("unknown option --bogus");
    expect(await refuse(["--dry-run", "--bogus"])).toBe("unknown option --bogus");
  });

  test("leaves everything after -- and free text alone", async () => {
    expect(await refuse(["--", "--bogus"])).toBeNull();
    expect(await refuse(["fix the --bogus flag", "-x"])).toBeNull();
  });

  test("refuses an unknown first word only when the command lists its subcommands", async () => {
    expect(await refuse(["nope"])).toBeNull();
    expect(await refuse(["nope"], { subcommands: ["plan"] })).toBe("unknown argument nope");
    expect(await refuse(["plan"], { subcommands: ["plan"] })).toBeNull();
    expect(await refuse([], { subcommands: [] })).toBeNull();
  });

  test("leaves help requests and commands that refuse their own arguments alone", async () => {
    expect(await refuse(["--bogus", "--help"])).toBeNull();
    expect(await refuse(["--bogus"], { refusesOwnArgs: true })).toBeNull();
  });
});
