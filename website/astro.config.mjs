import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLinksValidator from "starlight-links-validator";

// Expressive Code gives the copy button only a title. This sets an explicit aria-label,
// which screen readers announce before the title fallback.
const copyButtonLabel = {
  name: "copy-button-label",
  hooks: {
    postprocessRenderedBlock: ({ renderData }) => {
      labelCopyButtons(renderData.blockAst);
    },
  },
};

function labelCopyButtons(node) {
  if (node?.type === "element" && node.properties?.className?.includes("copy")) {
    for (const child of node.children) {
      if (child.type === "element" && child.tagName === "button") {
        child.properties.ariaLabel = "Copy code to clipboard";
      }
    }
  }
  for (const child of node?.children ?? []) labelCopyButtons(child);
}

export default defineConfig({
  site: "https://sethdford.github.io",
  base: "/shipwright",
  integrations: [
    starlight({
      components: {
        Footer: "./src/components/Footer.astro",
      },
      // Fails the build on broken internal links (missing /shipwright base, dead pages,
      // bad #anchors). Content links only; external URLs are never fetched.
      plugins: [starlightLinksValidator({ exclude: ["/shipwright/"] })],
      title: "Shipwright",
      description:
        "An open source control plane for autonomous agents. Claude Code agents do the work, and Shipwright checks it before it gets out.",
      logo: {
        src: "./src/assets/mark.svg",
        replacesTitle: false,
      },
      social: [
        { icon: "github", label: "GitHub", href: "https://github.com/sethdford/shipwright" },
      ],
      customCss: ["./src/styles/custom.css"],
      expressiveCode: { plugins: [copyButtonLabel] },
      sidebar: [
        {
          label: "Getting Started",
          items: [
            { label: "Quick Start", link: "/quick-start/" },
            { label: "Upgrading", link: "/upgrading/" },
            { label: "Compare", link: "/compare/" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Delivery Pipeline", link: "/guides/pipeline/" },
            { label: "Autonomous Daemon", link: "/guides/daemon/" },
            { label: "Repo Preparation", link: "/guides/prep/" },
            { label: "Continuous Loop", link: "/guides/loop/" },
            { label: "Fleet Management", link: "/guides/fleet/" },
            { label: "Bulk Fix", link: "/guides/fix/" },
            { label: "Cost Intelligence", link: "/guides/cost/" },
            { label: "Dashboard", link: "/guides/dashboard/" },
            { label: "Issue Tracking", link: "/guides/tracking/" },
            { label: "Persistent Memory", link: "/guides/memory/" },
            { label: "Intelligence Layer", link: "/guides/intelligence/" },
            { label: "Code Factory", link: "/guides/code-factory/" },
            { label: "A2A v1.0, MCP & Model ROI", link: "/guides/a2a-protocol/" },
          ],
        },
        {
          label: "Proof & Safety",
          items: [
            { label: "Merge Record", link: "/record/" },
            { label: "Proof Engine", link: "/guides/proof/" },
            { label: "How a Change Earns Its PR", link: "/guides/verification/" },
            { label: "Lessons and Governance", link: "/guides/governance/" },
            { label: "Trust Boundary", link: "/guides/trust-boundary/" },
            { label: "Trust & Attestations", link: "/guides/trust-and-attestations/" },
            { label: "Formal Verification & 10-CVE Z3", link: "/guides/formal-verification/" },
            { label: "Verification Frontier (DST)", link: "/guides/verification-frontier/" },
            { label: "Exploit-Gated Redteam", link: "/guides/adversarial-redteam/" },
          ],
        },
        {
          label: "What Each Release Added",
          items: [
            { label: "Removed Commands", link: "/guides/removed-commands/" },
            { label: "What v19 and v20 Added", link: "/guides/v19-v20-frontier-engines/" },
            { label: "What v10 to v15 Added", link: "/guides/v10-v15-verified-autonomy/" },
            { label: "v14 & v15 Machine-Verified TCB", link: "/guides/v14-v15-machine-verified-tcb/" },
          ],
        },
        {
          // Their commands are gone. The pages stay for links from outside.
          label: "Earlier Releases (Removed)",
          collapsed: true,
          items: [
            { label: "v18.0 k-Induction, ZK Circuits, Enclave & Autopilot", link: "/guides/v18-inductive-zk-enclave-autopilot/" },
            { label: "v17.0 Distributed BMC, ZK, Runtime & Mesh", link: "/guides/v17-distributed-zk-runtime-mesh/" },
            { label: "v16.0 Universal Control Plane (6 Packs)", link: "/guides/v16-universal-control-plane/" },
            { label: "v9.0 Post-Late-2026-Frontier", link: "/guides/v9-post-frontier/" },
            { label: "v8.0 Beyond-Frontier & Hybrid PQ", link: "/guides/v8-beyond-frontier/" },
            { label: "v7.0 Zero-Human-Review & PCC Kernel", link: "/guides/v7-zero-human-review/" },
            { label: "v6.0 Safeguards, Twins & BOED", link: "/guides/v6-safeguards/" },
            { label: "Self-Evolving Factory & SAGE", link: "/guides/self-evolving-factory/" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "CLI Reference", link: "/reference/cli/" },
            { label: "Team Templates", link: "/reference/templates/" },
            { label: "Configuration", link: "/reference/configuration/" },
            { label: "Wave Patterns", link: "/reference/patterns/" },
            { label: "Advanced Features", link: "/reference/advanced/" },
          ],
        },
        {
          label: "Help",
          items: [
            { label: "Troubleshooting", link: "/troubleshooting/" },
            { label: "FAQ", link: "/faq/" },
          ],
        },
      ],
    }),
  ],
});
