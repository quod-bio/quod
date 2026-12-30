# cli

Source for the `quod-bio` command line tool (TypeScript). Licensed under [Apache-2.0](../LICENSE).

## Signing in

`quod-bio login` opens the sign-in page, which sends the login back to a short-lived server on
`127.0.0.1`. Over SSH, on a cluster, or in a browser that blocks localhost, use:

```sh
quod-bio login --paste
```

Open the printed URL in any browser, approve the sign-in, and paste the one-time code (valid for 5
minutes) into the terminal. `--host <url>` signs in to a self-hosted server. The code is read from
stdin, so it can also be piped.
