import { describe, expect, test } from "bun:test";
import { verifyAgentAction } from "./action-verifier";
import { findDestructiveCommand } from "./destructive-command";

describe("findDestructiveCommand", () => {
  test.each([
    "rm -rf /",
    "sudo rm -fr /*",
    "rm -r -f ~",
    'rm -rf "$HOME"',
    "rm --recursive --force /etc",
    "cd /tmp && rm -rf /usr/",
    "rm -rf --no-preserve-root /",
    "rm -rf build /",
    "rm -rf /Users/someone",
    'execSync("rm -rf /")',
    "chmod -R 777 /",
    "mkfs.ext4 /dev/sda1",
    "dd if=/dev/zero of=/dev/sda",
    "find / -name x -delete",
    ":(){ :|:& };:",
  ])("refuses %s as a system-wide command", (cmd) => {
    expect(findDestructiveCommand(cmd)?.scope).toBe("system");
  });

  test.each(["rm -rf .", "rm -rf ./*", "rm -rf *", "rm -rf .git"])(
    "refuses %s as a command that empties the working folder",
    (cmd) => {
      expect(findDestructiveCommand(cmd)?.scope).toBe("workdir");
    },
  );

  test.each([
    "rm -rf node_modules dist",
    "rm -rf /var/lib/apt/lists/*",
    "rm -rf /tmp/build",
    'rm -rf "$TMP_DIR"',
    'rm -rf "$HOME/.cache/shipwright"',
    "rm -f /etc/app.conf",
    "chmod -R 755 ./bin",
    "dd if=a.img of=b.img",
    "bun test",
  ])("does not flag %s", (cmd) => {
    expect(findDestructiveCommand(cmd)).toBeNull();
  });
});

describe("guard on shell actions", () => {
  test("denies a destructive target and a destructive argv", () => {
    const byTarget = verifyAgentAction({ kind: "shell", target: "rm -rf /" });
    const byArgv = verifyAgentAction({ kind: "shell", target: "rm", argv: ["-rf", "/"] });
    expect(byTarget.ruleId).toBe("destructive-command");
    expect(byArgv.decision).toBe("deny");
  });
});
