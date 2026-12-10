import { expect, test } from "bun:test";
import { adrIndexProblems, parseAdrStatus } from "./check-adr-index";

const README = `## Index

| # | Decision | Status | Area |
|---|---|---|---|
| [0001](0001-first.md) | First | accepted | Platform |
| 0002 | Not used | n/a | |
| [0003](0003-third.md) | Third | proposed | Safety |
`;

const ARCH = `# Architecture

## Decisions

- [0001 First](adr/0001-first.md)
- [0003 Third (proposed)](adr/0003-third.md)
`;

test("parseAdrStatus extracts the leading status token from both header formats", () => {
  expect(parseAdrStatus("# 0001. A\n\nStatus: accepted · Date: 2026-10-13\n")).toBe("accepted");
  expect(parseAdrStatus("# 0017. B\n\nStatus: accepted\nDate: 2026-11-26\n")).toBe("accepted");
  expect(parseAdrStatus("# 0009. C\n\nStatus: proposed (draft PR #1) · Date: 2026-10-15\n")).toBe(
    "proposed",
  );
  expect(parseAdrStatus("# 0000. None\n")).toBeUndefined();
});

test("adrIndexProblems passes when README and architecture.md match all ADRs", () => {
  const adrs = [
    { file: "0001-first.md", number: "0001", status: "accepted" },
    { file: "0003-third.md", number: "0003", status: "proposed" },
  ];
  expect(adrIndexProblems(adrs, README, ARCH)).toEqual([]);
});

test("adrIndexProblems flags missing ADRs, status drift and broken links", () => {
  const adrs = [
    { file: "0001-first.md", number: "0001", status: "superseded" },
    { file: "0004-fourth.md", number: "0004", status: "accepted" },
  ];
  expect(adrIndexProblems(adrs, README, ARCH)).toEqual([
    "docs/adr/README.md lists 0001-first.md as 'accepted' but the ADR header says 'superseded'.",
    "docs/adr/README.md is missing 0004-fourth.md.",
    "docs/architecture.md Decisions section is missing 0004-fourth.md.",
    "docs/adr/README.md links missing ADR file 0003-third.md.",
    "docs/architecture.md Decisions section links missing ADR file 0003-third.md.",
  ]);
});
