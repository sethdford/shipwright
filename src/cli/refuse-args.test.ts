import { describe, expect, test } from "bun:test";
import type { Command, CommandContext } from "./command";
import { envCommand } from "./commands/env";
import { routeCommand } from "./commands/route";
import { tournamentCommand } from "./commands/tournament";
import { checkArgs } from "./refuse-args";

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
const check = (args: string[], over?: Partial<Command>) => checkArgs(command(over), args, ctx);
const refuse = async (args: string[], over?: Partial<Command>) => {
  const checked = await check(args, over);
  return checked.ok ? null : checked.error;
};

describe("checkArgs", () => {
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

  test("refuses a value that is not a number where the help says N", async () => {
    const over = { usage: "shipwright publish [--lines N] [--rate <0..1>] [--samples N,N,...]" };
    expect(await refuse(["--lines", "abc"], over)).toBe('--lines needs a number, not "abc"');
    expect(await refuse(["--lines"], over)).toBe('--lines needs a number, not ""');
    expect(await refuse(["--rate=x"], over)).toBe('--rate needs a number, not "x"');
    expect(await refuse(["--lines", "3", "--rate", "0.5"], over)).toBeNull();
    expect(await refuse(["--samples", "1,2"], over)).toBeNull();
  });

  test.each([
    [routeCommand, ["decide", "--model", "opus", "--escalate-from", "sonnet"]],
    [tournamentCommand, ["--model", "opus", "--judge-model", "sonnet"]],
    [envCommand, ["init", "--model", "opus"]],
  ])("takes a model name where the real help says M (%#)", async (real, args) => {
    expect(await checkArgs(real, args, ctx)).toEqual({ ok: true, value: args });
  });

  test("knows a value that is documented as a range or a sample number", async () => {
    const over = { usage: "shipwright publish [--rate 0..100] [--rounds 3]" };
    expect(await refuse(["--rate", "90", "--rounds", "2"], over)).toBeNull();
    expect(await refuse(["--rate", "x"], over)).toBe('--rate needs a number, not "x"');
  });

  test("hands --flag=value to the command as two arguments, up to --", async () => {
    const args = ["v1", "--title=a=b", "--dry-run", "--note", "--base=x", "--", "--title=c"];
    expect(await check(args)).toEqual({
      ok: true,
      value: ["v1", "--title", "a=b", "--dry-run", "--note", "--base=x", "--", "--title=c"],
    });
  });

  test("refuses a value for a switch, unless the switch documents an optional one", async () => {
    expect(await refuse(["--dry-run=no"])).toBe("--dry-run takes no value");
    const over = { usage: "shipwright publish --worktree [=name]" };
    expect(await check(["--worktree=a"], over)).toEqual({ ok: true, value: ["--worktree=a"] });
  });

  test("refuses a subcommand without the input it answers from", async () => {
    const needs = { plan: ["--base|--title"], note: ["<id>", "<text>"] };
    expect(await refuse(["plan"], { needs })).toContain("plan needs --base or --title");
    expect(await refuse(["plan", "--base", "main"], { needs })).toBeNull();
    expect(await refuse(["note", "7"], { needs })).toContain("note needs <text>");
    expect(await refuse(["note", "7", "--title", "x"], { needs })).toContain("<text>");
    expect(await refuse(["note", "7", "done"], { needs })).toBeNull();
    expect(await refuse(["plan", "--help"], { needs })).toBeNull();
  });

  test("says that a subcommand is not built instead of pretending it ran", async () => {
    const notBuilt = { sync: "Use git." };
    expect(await refuse(["sync"], { notBuilt })).toBe(
      "sync is not built yet, so nothing was done. Use git",
    );
  });

  test("leaves commands that refuse their own arguments alone", async () => {
    expect(await refuse(["--bogus"], { refusesOwnArgs: true })).toBeNull();
  });

  test("runs only the help when --help or -h stands anywhere before --", async () => {
    const help = { ok: true, value: ["--help"] } as const;
    expect(await check(["forget", "--help"])).toEqual(help);
    expect(await check(["forget", "-h", "--bogus"])).toEqual(help);
    expect(await check(["forget", "--help"], { refusesOwnArgs: true })).toEqual(help);
    expect(await check(["run", "--", "--help"])).toEqual({
      ok: true,
      value: ["run", "--", "--help"],
    });
  });
});
