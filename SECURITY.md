# Security policy

pg-migrate changes production schemas. A vulnerability is a migration applied without the advisory
lock or the checks the README promises (an INVALID index, a skipped or changed migration), a name
or option that reaches SQL as text, a plan or drift check that reports clean for a schema that
differs, or a CLI argument or file that runs code or touches files outside the migrations folder.

## Reporting

Please report vulnerabilities privately through GitHub: the **Security** tab of this repository,
**Report a vulnerability** (a private security advisory). Do not open a public issue or pull request
for a migration path that skips a check or runs unintended SQL.

A useful report says which version, library or CLI, the drizzle-orm and Postgres versions, and the
smallest migrations folder that shows it. A scenario in the style of `repro/` is the fastest way to
show it.

## What to expect

- An acknowledgement within 7 days.
- A fix, or an explanation of why the behaviour is intended, within 30 days of the acknowledgement;
  a limit the README documents is not a vulnerability unless the report shows the documentation is
  wrong.
- A release with a CHANGELOG entry that credits the reporter, unless they ask not to be named, and a
  published advisory once the fixed version is on npm.

## Supported versions

Only the latest release on npm gets fixes. The package is pre-1.0, so a fix may come in a minor
version that changes the API; such a version has a **Migration** section in the CHANGELOG.
