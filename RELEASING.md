# Releasing

Quod ships a release each month, and at milestones.

## Versions

The npm package (`package.json`) and the Python package (`python/pyproject.toml`) share one
[SemVer](https://semver.org) version, and `CHANGELOG.md` has an entry for it. While the version is `0.x`, a
minor release may break compatibility and a patch release may not. The Quod Standard is versioned separately by
its profile URI; see [`GOVERNANCE.md`](GOVERNANCE.md#versioning-policy).

```sh
npm run check:version   # fails if the three disagree
```

## Steps

1. On a branch, set the version in `package.json` (`npm version X.Y.Z --no-git-tag-version`) and
   `python/pyproject.toml`, and give the `CHANGELOG.md` entry its date.
2. Run `npm run check:version`, `npm run typecheck`, `npm run build`, `npm test` and
   `python -m pytest python/tests`. Open a pull request and merge it once it is reviewed and CI is green.
3. Label the merged pull requests since the last release (`standard`, `viewer`, `cli`, `python`,
   `documentation`, `bug`, or `skip-changelog`). [`.github/release.yml`](.github/release.yml) groups them by label.
4. On GitHub, open **Releases → Draft a new release**, create the tag `vX.Y.Z` on `main`, and title it for
   the milestone or month, such as `Quod Alpha — January 2027`.
5. Paste [`docs/releases/TEMPLATE.md`](docs/releases/TEMPLATE.md), write the highlights, drag in images, GIFs
   and videos, then press **Generate release notes** to add the pull request list underneath.
6. Publish the packages from the tagged commit (`npm publish`; `python -m build python` and
   `python -m twine upload python/dist/*`), then publish the release.
