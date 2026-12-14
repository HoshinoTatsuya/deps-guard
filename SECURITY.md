# Security policy

deps-guard is a supply-chain control, so a way around it is a vulnerability even when the code does
what the README says: a dependency change that a rule should refuse and that passes (a new
dependency without a reason, an install script without a decision, a package from a registry that
is not allowed or without integrity, a look-alike name, a banned package), or any way for a checked
package or lock file to make deps-guard run its code.

## Reporting

Please report vulnerabilities privately through GitHub: the **Security** tab of this repository,
**Report a vulnerability** (a private security advisory). Do not open a public issue or pull request
for a dependency change that gets through or code that runs.

A useful report says which version, which lock file format and package manager version, the
smallest lock file and config that get through, and what deps-guard reported.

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
