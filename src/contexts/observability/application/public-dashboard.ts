/** `shipwright public-dashboard`: a page with the last runs, as a file or behind a link that ends. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { summarizeRuns } from "../../../shared/kernel/run-summary";
import { isPrivacy, PRIVACY_LEVELS, type Privacy, renderPublicPage } from "../domain/public-page";

export interface PublicDashboardIO {
  out(line: string): void;
  err(line: string): void;
}

interface PublicDashConfig {
  readonly privacy: Privacy;
  readonly domain: string;
  readonly expiry_hours: number;
}

/** The dashboard server reads this file too (`dashboard/services/shared-page.ts`). */
interface ShareLink {
  readonly token: string;
  readonly expires_at: number;
}

const DEFAULTS: PublicDashConfig = {
  privacy: "stages_only",
  domain: "localhost:8767",
  expiry_hours: 24,
};
const DEFAULT_TITLE = "Shipwright Status";

const HELP_TEXT = [
  "shipwright public-dashboard — Shareable static status dashboards and embeds",
  "",
  "USAGE: shipwright public-dashboard <command> [args]",
  "",
  "COMMANDS:",
  "  export [file] [title]       Write a page with the last runs",
  "  share [title]               Put that page behind a link on your dashboard server",
  "  embed <token> [format]      Print a share link as link, iframe or markdown",
  "  list                        List active share links",
  "  revoke <token>              End a share link now",
  "  cleanup                     Remove expired share links",
  "  config [key] [value]        View or set privacy, domain or expiry (hours)",
  "  help                        Show this help message",
  "",
  `PRIVACY: ${PRIVACY_LEVELS.join(", ")}`,
  "  stages_only shows no goals, costs or pull requests; anonymized hides issue numbers too.",
].join("\n");

const nowSeconds = (): number => Math.floor(Date.now() / 1000);
const pageUrl = (config: PublicDashConfig, token: string): string => {
  const scheme = /^(localhost|127\.0\.0\.1)(:|$)/.test(config.domain) ? "http" : "https";
  return `${scheme}://${config.domain}/public-dashboard/${token}`;
};

class SharedPages {
  private readonly dir: string;

  constructor(private readonly ws: WorkspaceStore) {
    this.dir = `${ws.home}/.shipwright`;
  }

  private async read<T>(file: string, fallback: T): Promise<T> {
    try {
      return JSON.parse((await this.ws.readText(`${this.dir}/${file}`)) ?? "") as T;
    } catch {
      return fallback;
    }
  }

  private write(file: string, value: unknown): Promise<void> {
    return this.ws.writeText(`${this.dir}/${file}`, `${JSON.stringify(value, null, 2)}\n`);
  }

  async config(): Promise<PublicDashConfig> {
    const stored = await this.read<Partial<PublicDashConfig>>("public-dashboard-config.json", {});
    const privacy = isPrivacy(stored.privacy ?? "") ? stored.privacy : DEFAULTS.privacy;
    return { ...DEFAULTS, ...stored, privacy: privacy ?? DEFAULTS.privacy };
  }

  saveConfig(config: PublicDashConfig): Promise<void> {
    return this.write("public-dashboard-config.json", config);
  }

  links(): Promise<readonly ShareLink[]> {
    return this.read<readonly ShareLink[]>("public-dashboard-links.json", []);
  }

  async page(title: string): Promise<string> {
    const { privacy } = await this.config();
    const at = new Date().toISOString();
    return renderPublicPage(summarizeRuns(await this.ws.runEvents()), { title, privacy, at });
  }

  async share(title: string): Promise<string> {
    const token = crypto.randomUUID().replaceAll("-", "");
    const { expiry_hours } = await this.config();
    const link = { token, expires_at: nowSeconds() + expiry_hours * 3600 };
    await this.ws.writeText(this.file(token), await this.page(title));
    await this.write("public-dashboard-links.json", [...(await this.links()), link]);
    return token;
  }

  /** Ends the links that are not kept, and says how many that were. */
  async keepOnly(keep: (link: ShareLink) => boolean): Promise<number> {
    const links = await this.links();
    const ended = links.filter((link) => !keep(link));
    if (ended.length > 0) await this.write("public-dashboard-links.json", links.filter(keep));
    for (const { token } of ended) await this.ws.remove(this.file(token));
    return ended.length;
  }

  private file(token: string): string {
    return `${this.dir}/public-dashboard/${token}.html`;
  }
}

type Run = (args: readonly string[], pages: SharedPages, io: PublicDashboardIO) => Promise<number>;

function fail(io: PublicDashboardIO, message: string): number {
  io.err(message);
  return 1;
}

const active = (link: ShareLink): boolean => link.expires_at > nowSeconds();

const embed: Run = async ([token = "", format = "link"], pages, io) => {
  if (!token) return fail(io, "Token required.");
  const link = (await pages.links()).find((l) => l.token === token);
  if (!link || !active(link)) return fail(io, `No active share link: ${token}`);
  const url = pageUrl(await pages.config(), token);
  const formats: Readonly<Record<string, string>> = {
    link: url,
    iframe: `<iframe src="${url}" width="100%" height="600" frameborder="0"></iframe>`,
    markdown: `[Pipeline status](${url})`,
  };
  const text = formats[format];
  if (!text) return fail(io, `Unknown format: ${format} (use ${Object.keys(formats).join(", ")})`);
  io.out(text);
  return 0;
};

const config: Run = async ([key, value], pages, io) => {
  const now = await pages.config();
  if (!key) {
    io.out(JSON.stringify(now, null, 2));
    return 0;
  }
  if (!["privacy", "domain", "expiry"].includes(key)) return fail(io, `Unknown config key: ${key}`);
  if (!value) return fail(io, `config ${key} needs a value`);
  if (key === "privacy") {
    if (!isPrivacy(value)) return fail(io, `privacy is one of ${PRIVACY_LEVELS.join(", ")}`);
    await pages.saveConfig({ ...now, privacy: value });
  } else if (key === "domain") {
    if (!/^[\w.-]+(:\d+)?$/.test(value)) return fail(io, "domain is a host name, without https://");
    await pages.saveConfig({ ...now, domain: value });
  } else {
    const hours = Number(value);
    if (!(hours > 0 && hours <= 8760)) return fail(io, "expiry is a number of hours up to 8760");
    await pages.saveConfig({ ...now, expiry_hours: hours });
  }
  io.out(`${key} set to: ${value}`);
  return 0;
};

const list: Run = async (_args, pages, io) => {
  const links = (await pages.links()).filter(active);
  io.out("Active share links:");
  if (links.length === 0) io.out("  (none)");
  for (const { token, expires_at } of links) {
    io.out(`  ${token}  until ${new Date(expires_at * 1000).toISOString()}`);
  }
  return 0;
};

const revoke: Run = async ([token = ""], pages, io) => {
  if (!token) return fail(io, "Token required.");
  const ended = await pages.keepOnly((link) => link.token !== token);
  if (ended === 0) return fail(io, `No share link: ${token}`);
  io.out(`Revoked token: ${token}`);
  return 0;
};

const cleanup: Run = async (_args, pages, io) => {
  const ended = await pages.keepOnly(active);
  io.out(ended === 0 ? "No expired links found." : `Removed ${ended} expired link(s).`);
  return 0;
};

const share: Run = async ([title = DEFAULT_TITLE], pages, io) => {
  const token = await pages.share(title);
  const settings = await pages.config();
  io.out(`Shared for ${settings.expiry_hours} h (privacy: ${settings.privacy}), token ${token}`);
  io.out(pageUrl(settings, token));
  io.out("The link works while `shipwright dashboard` runs there. Anyone who has it can open it.");
  return 0;
};

const COMMANDS: Readonly<Record<string, Run>> = { config, list, cleanup, revoke, embed, share };

export async function runPublicDashboard(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PublicDashboardIO,
): Promise<number> {
  const [cmd = "help", ...rest] = args;
  if (["help", "--help", "-h"].includes(cmd)) {
    io.out(HELP_TEXT);
    return 0;
  }
  const pages = new SharedPages(ws);
  if (cmd === "export") {
    const [path = `${ws.home}/.shipwright/public-dashboard.html`, title = DEFAULT_TITLE] = rest;
    await ws.writeText(path, await pages.page(title));
    io.out(`Exported public dashboard to ${path}`);
    return 0;
  }
  const run = COMMANDS[cmd];
  return run ? run(rest, pages, io) : fail(io, `Unknown command: ${cmd}`);
}
