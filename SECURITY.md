# Security Policy

## Supported versions

Security fixes are shipped in the latest [GitHub release](https://github.com/mustafaulker/lattice/releases/latest) of Lattice Git and Lattice Database. Older releases are not maintained.

## Reporting a vulnerability

Please do not report security vulnerabilities through public GitHub issues, discussions or pull requests.

Report them privately through GitHub Security Advisories:

1. Open https://github.com/mustafaulker/lattice/security/advisories/new (requires a GitHub account).
2. Describe the affected extension and version, the impact and reproduction steps.
3. Avoid attaching real credentials or production connection strings; redact secrets in screenshots and logs.

You can expect an acknowledgement within 5 business days. Confirmed issues are fixed in a new automated release and disclosed in the advisory and changelog after users have had a reasonable path to update.

## Scope

In scope: the extension host code, webviews, shared `protocol` and `ui` packages, build and release tooling in this repository, and the bundled VSIX artifacts.

Out of scope: vulnerabilities in VS Code, Cursor or other editors, in PostgreSQL, Redis or third-party servers connected to by the extensions, and issues that require a compromised local machine or editor profile.

## Handling credentials

Database passwords are kept in the editor's SecretStorage and are not written to repository files or settings. Never include real passwords, tokens or production connection details in issues, advisories or test fixtures.
