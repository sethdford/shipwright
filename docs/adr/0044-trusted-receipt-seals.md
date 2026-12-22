# 0044. Receipts are verified against a trusted key

Status: accepted
Date: 2026-12-22
Extends: [ADR-0021](0021-signed-proof-attestations-and-trust-gate.md), [ADR-0026](0026-multi-model-mcp-sigstore-microvm.md), [ADR-0040](0040-v15-closed-loop-lean4-cic-cet-hermetic-receipts.md), [ADR-0041](0041-v16-universal-control-plane-enterprise-packs.md). Replaces the `hybrid_pq_v1` receipt of [ADR-0033](0033-shipwright-v8-beyond-2026-frontier.md).

## Context

Machine, supply-chain, compliance, disclosure, A2A handoff, enclave-quote and autopilot receipts carried a WOTS signature made
with a one-time key that was generated for that receipt and stored inside it. Verifying proved that
the file was intact. It could not say who made it, so anyone could write a receipt with any claims and
`verify` passed it. Other receipts had related faults:

- The pipeline's `hybrid_pq_v1` receipt derived its key from the public run id, and its "Ed25519"
  signature was a hash that was checked only for length.
- Sigstore bundles were accepted on their own word: the certificate was never parsed, and the signer's
  identity was read from plain text fields. By default any GitHub workflow in the world was accepted.
- `enclave verify-quote` took the measurement to expect from the quote itself.
- `comply bundle` signed hard-coded control results, and `supply-chain attest` signed invented package
  digests and "0 CVEs" without looking at an advisory.

## Decision

1. **One seal for every receipt.** `src/shared/kernel/receipt-seal.ts` defines `ReceiptSeal` and the
   `ReceiptKeyring` port. `src/adapters/delivery/receipt-keyring.ts` implements it with a long-lived key
   per machine in `~/.shipwright/keys/receipts.priv.pem` (mode 0600). The signature is Ed25519 plus
   ML-DSA-65 (FIPS 204) when the runtime has it. The key id covers both keys, so the post-quantum
   signature cannot be dropped. The seal also covers the receipt kind and issue time.
2. **Verify means intact and sealed by a trusted key.** Trusted keys are this machine's own and the
   `.pem` files in `~/.shipwright/trusted-keys`. Nothing inside a receipt can add trust. With no
   keyring, no seal or an unknown signer, verification fails.
3. **Only evidence is sealed.** Sample data is never sealed. `comply bundle` needs `--evidence`;
   `supply-chain attest` reads the real lockfile and says `cveScan: "not run"` without `--advisories`;
   `prove attest` names the full commit, with `-dirty` when there were local edits.
4. **Sigstore identity comes from the certificate**, which must chain to the pinned Fulcio authority
   (`SHIPWRIGHT_FULCIO_CHAIN` for a private one). `--expected-subject` is required. Log inclusion is not
   checked, and the result says so.
5. **Enclave quotes need `--expected-measurement`** from the operator and a trusted seal. The hardware vendor's
   signature is not checked, and the result says so.

## Consequences

- Receipts written before this change no longer verify. Make them again.
- To verify another machine's receipts, copy its `receipts.pub.pem` into `~/.shipwright/trusted-keys/`.
- A seal shows which machine made a claim. It does not make the claim true: someone who controls the
  machine or its key can still seal a false one. Agent sandboxes cannot read the key, because the policy
  hides the home folder from them.
- For compliance evidence, Shipwright hashes the named files. Whether a file satisfies its control is the
  operator's judgment.
- The WOTS chains stay as an integrity check. They are no longer described as proof of origin.
