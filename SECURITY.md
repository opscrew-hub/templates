# Security policy

## Reporting a vulnerability

Please report security problems in the OpsCrew templates catalog privately, through GitHub:
[Report a vulnerability](https://github.com/opscrew-hub/templates/security/advisories/new) (the
repository's **Security** tab, then **Report a vulnerability**). Don't open a public issue or pull
request for it.

Include what you found, how to reproduce it, and what it affects: a template (`template.yaml`, a
starter `Dockerfile`, an entrypoint, or a release script), the catalog schema and validator, or a
pinned upstream image digest. Leave out real tokens, passwords, server addresses, or anyone's
private data.

We confirm receipt, keep the report private while we fix it, and credit you in the advisory unless
you'd rather not be named.

## Supported versions

Fixes go into the `main` branch of the catalog, which the OpsCrew dashboard and its modules read.
Older catalog commits get no separate backports: update to the latest template revision.

## Fixes to generated files

A fix to a template's starter files (such as a generated `Dockerfile`, entrypoint, or release
script) reaches an existing deployment only when its repository is updated to the fixed template
revision. Each such fix gets a published advisory that names the affected templates and commits,
the fixed commit, and how to update a copy you already merged and check the result.
