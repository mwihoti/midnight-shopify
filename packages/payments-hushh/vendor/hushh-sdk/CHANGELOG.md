# Changelog

All notable changes to `@nikku876/hushh-sdk`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/). Until 1.0, minor versions may change the API.

## 0.1.1 - Unreleased

### Changed

- Licensed under MIT (0.1.0 was published as UNLICENSED).
- Releases are built and published from GitHub Actions with npm provenance.
- Package metadata: homepage, issue tracker, author. `LICENSE` and this changelog ship in the package.

No code changes from 0.1.0.

## 0.1.0 - 2026-12-02

First preview.

- `HushhReader` (no wallet): `resolve`, `nameFor`, `scan`, `findLink`, ledger reads.
- `Hushh` (wallet session via `Hushh.connect`): `pay`, `payLink`, `claim`, `claimLink`.
- `@nikku876/hushh-sdk/names` and `@nikku876/hushh-sdk/attestation` entry points.
- Compiled Hushh vault and registry contracts with preprod deployment addresses.
