# Security policy

## Reporting a vulnerability

Email [team@hello.quod.bio](mailto:team@hello.quod.bio). **Do not open a public issue, pull request
or Discord message for a security bug.**

Please include:

- what is affected (CLI, page viewer, MCP server, Python library, standard or hosted service) and
  the version or commit;
- the steps or a small Quod that reproduces it;
- what an attacker could do with it.

Do not include real tokens or private data.

## What to expect

- We aim to acknowledge a report within 3 business days.
- We aim to give a first assessment within 10 business days, and to keep you informed until it is
  resolved.
- Please give us a reasonable time to release a fix before you disclose the problem. We will agree a
  disclosure date with you, and credit you if you wish.

## Supported versions

Quod is at v0.1. Fixes are made on `main` and released in the latest `0.1.x` version; older builds are
not patched.

## Security boundary

A Quod can come from anyone, and its graphs are code. This is what Quod is designed to guarantee. A
way around any of it is a vulnerability we want to hear about.

### Graphs run in a locked iframe

- Each graph runs in its own iframe with exactly `sandbox="allow-scripts"`, never
  `allow-same-origin`, so it has an opaque origin and cannot reach the page's DOM, cookies or storage.
- The iframe's Content Security Policy starts from `default-src 'none'` and sets
  `connect-src 'none'`. The curated libraries are bundled with the page; graphs load nothing from the
  network. WebRTC, which that policy does not cover, is removed from the frame.
- A graph that navigates its iframe away is stopped and removed.
- The page treats everything a graph sends back as untrusted. SVG exports are rebuilt from an allow
  list.
- The CLI, MCP server and Python library do not run graph code.

The exact rules are in [section 4.1 of the standard](spec/SPEC.md#41-sandbox-and-host).

### Parquet is decoded by the page, without WebAssembly

The host page decodes Parquet tables in plain JavaScript and passes the graph only rows. No
WebAssembly is used, so the Content Security Policy does not have to allow it.

### Tokens stay with their own host

Command line:

- `quod-bio login` saves the session in `~/.quod/credentials.json` (or `$QUOD_CONFIG_DIR`), readable
  only by you on macOS and Linux. A symbolic link in its place is refused.
- Tokens are sent only over HTTPS, or plain HTTP to your own machine, and redirects are not followed
  when they are.
- Publishing sends them to the addresses received at sign-in. `--url`, `--auth-url` and the
  `QUOD_*_URL` environment variables override those addresses, so point them only at hosts you trust.
- Files are uploaded to signed storage URLs, which never receive the session token.

Python library:

- `QUOD_TOKEN` and the saved login are sent only to quod.bio, or to the `base_url=` you give.
- A `token=` argument is sent only to the host of the Quod being opened.
- No token is sent to the hosts of external files or over plain HTTP (except to your own machine).
  The origin is checked again at every redirect, and HTTPS is never downgraded.
