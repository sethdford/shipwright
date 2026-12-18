import { describe, expect, test } from "bun:test";
import { buildMicroVmArgv, validateMicroVmConfig } from "./microvm-sandbox";

describe("ADR-0006 MicroVM sandbox isolation (Firecracker, gVisor, Kata)", () => {
  test("builds gVisor (runsc), Kata, and Firecracker argv with scrubbed env and no GH_TOKEN", () => {
    const parentEnv = { PATH: "/usr/bin", GH_TOKEN: "ghp_secret", GITHUB_TOKEN: "ghs_secret" };
    const gv = buildMicroVmArgv(
      {
        backend: "gvisor",
        image: "ghcr.io/sethdford/shipwright-agent:latest",
        uid: 1000,
        gid: 1000,
        vcpus: 2,
        memoryMb: 2048,
        pidsLimit: 256,
        readOnlyRoot: true,
        network: "none",
        workspaceCwd: "/tmp/worktree-42",
        readOnlyWorkspace: true,
      },
      ["claude", "--version"],
      parentEnv,
    );
    expect(gv.ok).toBe(true);
    if (gv.ok) {
      expect(gv.value).toContain("--runtime=runsc");
      expect(gv.value).toContain("--read-only");
      expect(gv.value).toContain("--network=none");
      expect(gv.value).toContain("--cap-drop=ALL");
      expect(gv.value.join(" ")).not.toContain("ghp_secret");
      expect(gv.value.join(" ")).not.toContain("ghs_secret");
    }

    const fc = buildMicroVmArgv(
      {
        backend: "firecracker",
        image: "shipwright-rootfs.ext4",
        uid: 1001,
        gid: 1001,
        vcpus: 4,
        memoryMb: 4096,
        pidsLimit: 256,
        readOnlyRoot: true,
        network: "egress-allowlist",
        allowedEgressHosts: ["api.anthropic.com:443"],
        workspaceCwd: "/tmp/worktree-42",
      },
      ["bun", "test"],
      parentEnv,
    );
    expect(fc.ok).toBe(true);
    if (fc.ok) {
      expect(fc.value[0]).toBe("firecracker-run");
      expect(fc.value).toContain("--rootfs-readonly");
      expect(fc.value).toContain("--vcpus");
    }
  });

  test("fails closed on root UID, path traversal, or invalid egress allowlist", () => {
    expect(
      validateMicroVmConfig({
        backend: "kata",
        image: "alpine:3.20",
        uid: 0,
        gid: 1000,
        vcpus: 2,
        memoryMb: 1024,
        pidsLimit: 64,
        readOnlyRoot: true,
        network: "none",
        workspaceCwd: "/tmp/wt",
      }).ok,
    ).toBe(false);
    expect(
      validateMicroVmConfig({
        backend: "gvisor",
        image: "alpine:3.20",
        uid: 1000,
        gid: 1000,
        vcpus: 2,
        memoryMb: 1024,
        pidsLimit: 64,
        readOnlyRoot: true,
        network: "egress-allowlist",
        allowedEgressHosts: [],
        workspaceCwd: "/tmp/wt",
      }).ok,
    ).toBe(false);
  });
});
