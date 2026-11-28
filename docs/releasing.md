# Releasing

Releases go to npm as `boat-mcp`. CI cuts them; nobody publishes by hand after the first version.

1. Merge pull requests to `main` with Conventional Commit titles (`feat: ...`, `fix: ...`).
2. A merge with a `feat:` or `fix:` commit releases with no manual step. release-please opens a release PR with the version bump and changelog, the release workflow merges it, tags `vX.Y.Z`, and creates the GitHub release. `chore:`, `ci:`, and `docs:` do not release.
3. The `npm` job in `.github/workflows/release.yml` checks out the tag, runs `pnpm check`, builds, packs, installs the tarball in a clean folder, smoke-tests it, and publishes with provenance through npm trusted publishing. No npm token is stored.

The `npm` job runs only when the repository variable `NPM_PUBLISH` is `true`. To retry a failed publish:

```sh
gh workflow run release.yml --repo amitray007/boat-mcp -f tag=vX.Y.Z
```

0.1.0 was published by hand on 2026-11-28, then the trusted publisher was added with `npm trust github boat-mcp --file release.yml --repo amitray007/boat-mcp --allow-publish --yes`.

The formatter ignores `CHANGELOG.md` and `.release-please-manifest.json`, which release-please writes in its own format. Before that, 0.1.1 was tagged but never reached npm; 0.1.2 is the next published version.
