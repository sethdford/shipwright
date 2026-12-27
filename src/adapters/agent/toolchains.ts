/**
 * Where this machine keeps its compilers, packages and build caches.
 *
 * Tools that are not in their usual place are found through these variables: many container images and
 * managed laptops set them. An agent without them has `cargo` or `go` in its PATH and cannot use it.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** Also in scripts/lib/agent-exec.sh. None of these holds a credential itself; see `toolchainSecrets`. */
export const TOOLCHAIN_VARS = [
  "CARGO_HOME",
  "COREPACK_HOME",
  "GOCACHE",
  "GOMODCACHE",
  "GOPATH",
  "GOTOOLCHAIN",
  "GRADLE_USER_HOME",
  "JAVA_HOME",
  "MAVEN_HOME",
  "PIP_CACHE_DIR",
  "PNPM_HOME",
  "RUSTUP_HOME",
  "RUSTUP_TOOLCHAIN",
  "UV_CACHE_DIR",
  "UV_PYTHON_INSTALL_DIR",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
] as const;

/**
 * What a Gradle build writes below its home folder, and it does not start when one is closed.
 * Not `init.d` or `gradle.properties`: those run in, or sign in for, every other build of this person.
 * Also in scripts/lib/test-sandbox.sh.
 */
export const GRADLE_FOLDERS = [
  ".tmp",
  "build-scan-data",
  "caches",
  "daemon",
  "native",
  "notifications",
  "workers",
  "wrapper/dists",
] as const;

/** The folders `names` below the folder that `variable` names, or that folder itself. */
function below(env: Env, variable: string, ...names: readonly string[]): readonly string[] {
  const root = env[variable];
  if (!root?.startsWith(sep)) return [];
  const paths = names.length > 0 ? names.map((n) => join(root, n)) : [resolve(root)];
  // A variable that points at the home folder, or above it, must not open that to the agent.
  const home = resolve(env.HOME ?? sep);
  return paths.filter((p) => p !== sep && p !== home && !home.startsWith(p + sep));
}

/** What building a project writes: compiled code and unpacked packages. The test jail allows the same. */
function buildCaches(env: Env): readonly string[] {
  const go = below(env, "GOCACHE");
  return [
    ...(go.length > 0 ? go : below(env, "XDG_CACHE_HOME", "go-build")),
    ...below(env, "GRADLE_USER_HOME", ...GRADLE_FOLDERS),
  ];
}

/** Folders of tools and packages. Each is one that its tool never keeps a sign-in in. */
function toolFolders(env: Env): readonly string[] {
  return [
    ...below(env, "CARGO_HOME", "bin", "git", "registry"),
    ...below(env, "GOPATH", "bin", "pkg"),
    ...below(env, "GRADLE_USER_HOME", "wrapper"),
    ...["COREPACK_HOME", "GOMODCACHE", "JAVA_HOME", "MAVEN_HOME", "PIP_CACHE_DIR"].flatMap((v) =>
      below(env, v),
    ),
    ...["PNPM_HOME", "RUSTUP_HOME", "UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR"].flatMap((v) =>
      below(env, v),
    ),
  ];
}

/** Files beside those folders where the tools keep passwords and tokens. */
function toolchainSecrets(env: Env): readonly string[] {
  return [
    ...below(env, "CARGO_HOME", "credentials", "credentials.toml"),
    ...below(env, "GRADLE_USER_HOME", "gradle.properties", "init.d"),
    ...below(env, "XDG_DATA_HOME", "uv/credentials"),
  ];
}

export interface ToolchainAccess {
  readonly allowRead: readonly string[];
  readonly allowWrite: readonly string[];
  readonly denyRead: readonly string[];
}

/** What the agent's sandbox adds for tools that are not in their usual place. */
export function toolchainAccess(env: Env): ToolchainAccess {
  const allowWrite = buildCaches(env);
  return {
    allowRead: [...toolFolders(env), ...allowWrite],
    allowWrite,
    denyRead: toolchainSecrets(env),
  };
}

/** The sandbox opens only folders that exist, and Go and Gradle do not run without theirs. */
export function makeBuildCaches(env: Env, project: string, platform = process.platform): void {
  makeGoCache(env, project, platform);
  if (!["gradlew", "build.gradle", "build.gradle.kts"].some((f) => existsSync(join(project, f)))) {
    return;
  }
  const home = env.HOME ? { GRADLE_USER_HOME: join(env.HOME, ".gradle"), HOME: env.HOME } : {};
  const folders = below(env.GRADLE_USER_HOME ? env : home, "GRADLE_USER_HOME", ...GRADLE_FOLDERS);
  for (const folder of folders) makeFolder(folder);
}

function makeFolder(folder: string): void {
  try {
    mkdirSync(folder, { recursive: true });
  } catch {
    // The build tool names the folder itself when it cannot use it.
  }
}

function makeGoCache(env: Env, project: string, platform: string): void {
  if (!env.GOCACHE && !existsSync(join(project, "go.mod"))) return;
  const usual = platform === "darwin" ? "Library/Caches/go-build" : ".cache/go-build";
  const fallback = env.HOME ? [join(env.HOME, usual)] : [];
  const [cache] = [
    ...below(env, "GOCACHE"),
    ...below(env, "XDG_CACHE_HOME", "go-build"),
    ...fallback,
  ];
  if (cache) makeFolder(cache);
}
