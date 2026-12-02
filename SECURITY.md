# Security Policy & Authorized Use

## Authorized Scope & Intended Use

**SecDeck** is a local-first security research and penetration testing workbench built strictly for:

- Authorized penetration testing engagements with explicit written permission
- Capture The Flag (CTF) competitions and training ranges
- Isolated lab, sandbox, container, and self-hosted environments owned or controlled by the operator
- Authorized whitebox source code auditing and defensive verification

Using SecDeck against any target, host, or network without explicit authorization is strictly prohibited. Operators are solely responsible for ensuring compliance with applicable laws and engagement rules.

## Built-in Technical Safeguards

SecDeck enforces workspace-level technical guardrails:

1. **Scope Enforcement (`scope.json`)**:
   - Network commands executed via shell tools and requests issued via `http_inspect` are validated against the active workspace `scope.json` (`allowedDomains`, `allowedIPs`, `blockedTargets`, `strictMode`).
   - Destructive system commands and unsafe cross-boundary write patterns are blocked by the approval gateway (`server/approval-gateway.ts`).
2. **Human-in-the-Loop Approval Mode**:
   - Workspaces default to `supervised` approval mode so state-changing tool calls require operator confirmation unless explicitly switched to `auto`.
3. **Read-Only Target Source Mount**:
   - Target source directories (`target_source_dir`) are exposed solely via read-only tools (`source_list`, `source_read`, `source_grep`) and locked against editing in the built-in preview editor.
4. **Local Credential Isolation**:
   - Model API keys (`auth.json`), SQLite databases (`workbench.db`), workspace files (`data/`), and `.env` remain strictly local and gitignored.

## Reporting Security Issues

If you discover a security vulnerability in SecDeck itself (such as a scope bypass, path traversal in workspace/source tools, or XSS/injection in the UI), please open a private security advisory on GitHub or contact the repository maintainer before public disclosure.
