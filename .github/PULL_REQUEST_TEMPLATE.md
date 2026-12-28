## Summary

<!-- What changes, and why. Link the issue or Spec RFC if there is one. -->

## Verification

<!-- What you ran and what you saw. -->

- [ ] `npm run typecheck`, `npm run build` and `npm test`
- [ ] `python -m pytest python/tests`, if `python/` or the standard changed

## Checklist

- [ ] I have the right to contribute this under the [licence of each directory](../CONTRIBUTING.md#what-lives-here-and-licensing), and it holds no secrets or private data.
- [ ] Naming follows [`AGENTS.md`](../AGENTS.md): generic role terms, and the artifact is "a Quod".
- [ ] The graph sandbox is unchanged: `sandbox="allow-scripts"` only and `connect-src 'none'`.
