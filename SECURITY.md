# Security Policy

wardql is an access control layer, so security reports are the most important
kind of report we receive.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's
[Report a vulnerability](https://github.com/saembit/wardql/security/advisories/new)
flow for the `saembit/wardql` repository. This creates a private security
advisory for coordinated discussion.

Do not open a public issue for a suspected vulnerability. Please include a
clear description, affected versions or commits, reproduction steps, impact,
and a proposed fix if you have one.

## Scope

Security reports include, but are not limited to:

- A query returning rows or fields the policy should deny
- A principal claim widening a filter instead of failing closed
- Tool descriptions or error messages leaking hidden fields or another
  tenant's data
- A token verification bypass in `principalFromJWT`
- SQL injection in an adapter
- Crashes caused by crafted input

## Known limitations and out of scope reports

The protocol's [known limitations](spec/SPEC.md#known-limitations) include
count differencing and entity existence disclosure. Those limitations are
documented design tradeoffs for wardql 0.1.

Host misconfiguration and issues in the host application's own token issuance
are out of scope. Hosts remain responsible for configuring wardql correctly
and issuing trustworthy tokens.

## Supported versions

wardql is pre-1.0. Security fixes are provided for the latest release only.

## What to expect

Saembit LLC maintains this as a small project. We aim to acknowledge reports
within a few days, work with reporters on coordinated disclosure, and credit
reporters in the advisory if they want credit.
