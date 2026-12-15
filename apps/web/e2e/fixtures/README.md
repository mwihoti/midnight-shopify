# Playwright upload fixtures (M2)

Two small files used by `e2e/m2-catalogue.spec.ts` to exercise the asset upload path described in
`docs/M2_DESIGN.md` §3.

| File                       | Bytes | What it is                                   | Used for                                                         |
| -------------------------- | ----: | -------------------------------------------- | ---------------------------------------------------------------- |
| `sample-product.pdf`       |   607 | A real, structurally valid PDF 1.4, one page | The happy path: upload, verify, publish                          |
| `disguised-executable.pdf` |   240 | An ELF header followed by ASCII filler       | The quarantine path: declared `application/pdf`, wrong signature |

`disguised-executable.pdf` is **not an executable program**. It is 240 bytes: a 32-byte ELF header
followed by a repeated ASCII line. It has no program headers, no sections, no entry point and no
executable bit, so it cannot run on any platform. `file(1)` reports it as an ELF binary precisely
because that is the point of the fixture — it proves that `POST …/assets/:assetId/complete` rejects a
file whose bytes contradict its declared content type, deletes the stored object and records a
`quarantined` row, rather than trusting the `.pdf` extension or the browser-supplied MIME type.

Both files are intentionally tiny. The sink used in local development and CI goes through the
`/api` bridge, which refuses a request body over 1 MiB (ADR-0010 decision 2), so an e2e fixture must
stay well under that.

Regenerating them is not necessary; if you ever need to, the generation is recorded in
`docs/M2_REPORT.md` §3 together with the SHA-256 of `sample-product.pdf`
(`defec04195b9ce9314190ea354231063569a541155b13ff751715893913f65e4`), which the API recomputes from
the stored bytes and persists in `product_assets.content_hash`.
