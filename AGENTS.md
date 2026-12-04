# AGENTS.md — ClinicOS Governance & Engineering Standards

Tài liệu quy chuẩn chung cho **Codex**, **Antigravity** và các tác nhân AI làm việc trên repository **ClinicOS**. Giữ tài liệu gọn, nhất quán và không trùng lặp chi tiết hướng dẫn cài đặt ([README.md](README.md)) hay hợp đồng API ([docs/API_CONTRACT.md](docs/API_CONTRACT.md)).

---

## 1. Project Identity

- **Project:** ClinicOS (Single-branch Clinic Management System).
- **Architecture:** Modular monolith — Spring Boot 4.1.3 / Java 21 Backend, React 19 / TypeScript / Vite 8 Frontend, MySQL 8.4 + Flyway (`V1`–`V14`).
- **RBAC:** Four roles — `ADMIN`, `RECEPTIONIST`, `DOCTOR`, `PATIENT` (enforce both role and resource ownership on Backend).
- **Repository Structure:**
  - `backend/` — Spring Boot application, JPA/Hibernate (`ddl-auto: validate`), Flyway migrations (`src/main/resources/db/migration/`), JUnit H2 & MySQL tests.
  - `frontend/` — React SPA, Tailwind CSS v4, shadcn/ui, Vitest unit/contract tests, Playwright E2E mock suites.
  - `database/` — Database docs & isolated QA Python runners (`database/qa/validate_s4_01b.py`).
  - `deploy/` — Production Nginx VPS reverse proxy template (`deploy/nginx/clinicos.conf`).
  - `.github/workflows/ci.yml` — Automated CI & security gates.
  - `docs/` — Functional scope, API contract, database design, QA plans & evidence.
- **Source of Truth Locations:**
  - Functional scope: [docs/requirements/FEATURE_SCOPE.md](docs/requirements/FEATURE_SCOPE.md)
  - API contract: [docs/API_CONTRACT.md](docs/API_CONTRACT.md)
  - Database design: [docs/database/DATABASE_DESIGN.md](docs/database/DATABASE_DESIGN.md)
  - Runtime & security config: [backend/src/main/resources/application.yml](backend/src/main/resources/application.yml), [deploy/nginx/clinicos.conf](deploy/nginx/clinicos.conf), [.github/workflows/ci.yml](.github/workflows/ci.yml)
  - Project & FE setup: [README.md](README.md), [frontend/README.md](frontend/README.md)

---

## 2. Team & Workspace

- **Repository Policy:** Keep the current ClinicOS repository, complete Git history, commit SHAs, Pull Requests, and contributor history intact. No repository migration or Git history rewrite.
- **Current Development Team:**
  - **ToAnhTuan1806** — Maintainer & Full-stack Developer (Backend-focused)
    - Branch: `feature/tuan`
    - Local workspace: `F:\RikkeiEdu\clinic-management-system`
  - **Trang2636** — Maintainer & Full-stack Developer (Frontend-focused)
    - Branch: `feature/trang`
    - Local workspace: `F:\RikkeiEdu\clinic-management-system-FE`
  - Both active members collaborate across **Backend, Frontend, Database, DevOps, QA, Security, and Code Review** based on task allocation. Do **not** treat Codex as Backend-only or Antigravity as Frontend-only.
  - _Maintainer_ reflects project responsibility, not an assertion of GitHub repository permission levels.
- **Historical Contributor:**
  - **Quynh181226** — Historical Contributor from the earlier development phase (currently paused participation; not part of the active implementation team).
  - Preserve all historical commits, PRs, and author/committer attribution. Never modify or operate on `feature/quynh` or the legacy QA worktree (`F:\RikkeiEdu\clinic-management-system-QA`) unless explicitly requested by the user.

---

## 3. AI Agent Responsibilities

- **ChatGPT:** Planning, business rule clarification, task decomposition, prompt design, architecture review, result review, and Git workflow guidance.
- **Codex & Antigravity:** Read source code and specs, implement strictly within assigned task scope, execute tests, perform self/cross reviews, and report verifiable evidence. Never expand scope autonomously. Both agents may swap implementer and reviewer roles across tasks.

---

## 4. Task Lifecycle

Follow these steps in order:

1. Task assignment
2. Preflight
3. Read-only audit
4. Implementation
5. Targeted tests
6. Regression
7. Self review
8. Cross review
9. User-controlled commit
10. Final integration
11. User-controlled push
12. Remote CI
13. Pull Request
14. User-controlled merge

Do **not** move to the next task before the current task is accepted, unless explicitly instructed by the user.

---

## 5. Parallel Agent Safety

- **Single writer per workspace** at any time.
- **Never** let two agents edit the same file concurrently.
- **Never** parallelize tasks with direct dependencies lacking an agreed contract.
- Declare explicit **file ownership** before editing.
- Work only in the workspace and files explicitly assigned by the user. Read-only cross-review of another workspace is allowed when authorized; never edit it or switch branches/worktrees autonomously.
- If a file or Git conflict occurs, stop and report it immediately; never overwrite someone else's changes.

---

## 6. Git Safety Rules

**Forbidden without explicit user authorization:**

- `git add`, `git commit`, `git push`, `git pull`, `git merge`
- `git reset`, `git rebase`, `git stash`
- `git checkout` / `git switch`
- Deleting any branch or worktree
- Force push (`--force`, `--force-with-lease`) or rewriting Git history

**Commit & Hygiene Discipline (when user performs or authorizes commits):**

- Never use `git add .` in task commit workflows; stage **only** reviewed files within task scope.
- Never commit `.env`, secrets, tokens, private keys, database dumps, or personal/patient data.

---

## 7. Backend Coding Standards

- Preserve existing module boundaries and strict `Controller → Service → Repository` separation.
- Enforce Bean Validation on DTOs; keep `fail-on-unknown-properties: true` intact.
- Keep transaction boundaries explicit; **never** perform external network calls inside a database transaction unless backed by an explicitly approved design.
- Enforce both RBAC and resource ownership checks in Backend services/security config.
- Use optimistic locking and idempotency keys where state transitions or concurrent writes exist.
- Store timestamps in **UTC**; apply clinic business date/time rules in **`Asia/Ho_Chi_Minh`**.
- Return errors using **RFC 9457 Problem Details** with sanitized, non-leaking messages.
- Maintain Audit Log and Notification consistency with domain actions.
- Do not duplicate business logic.
- **Never** modify already-applied Flyway migrations (`V1`–`V14`).

---

## 8. Frontend Coding Standards

- Reuse existing components, hooks, and the established design system (`shadcn/ui`, Tailwind CSS v4).
- Do not duplicate Axios API clients or auth interceptors; use `src/lib/api-client.ts` and contract decoders aligned with [docs/API_CONTRACT.md](docs/API_CONTRACT.md).
- Implement complete **loading, error, and empty** states for async views.
- Maintain responsive layouts and accessibility (keyboard navigation, focus management, ARIA roles, reduced motion).
- Keep strict separation between **mock** (`DEV`-only opt-in) and **real API** modes; never enable mocks in production builds.
- Never persist tokens, credentials, or secrets to console, browser persistent storage, or evidence; current auth tokens belong only in JS memory.
- Do not make unsolicited UI/UX changes outside assigned task scope.

---

## 9. Database & DevOps

- Use strictly versioned Flyway migrations for schema changes; **never** edit historical migrations.
- **Never** point local development or QA tests at a production database.
- Run QA against isolated containers, dedicated schemas, and non-conflicting loopback ports (e.g., `database/qa/validate_s4_01b.py`).
- Clean up **only** Docker containers/volumes/networks owned by the current task; **never** run `docker system prune`.
- **Never** weaken or bypass CI security gates (`npm audit`, Gitleaks, Trivy, MySQL/Playwright checks) to turn a build green.
- **Never** alter live production deployments or collaborator permissions without explicit user authorization.

---

## 10. Testing & Evidence

- Strictly distinguish outcomes: **`PASS`**, **`FAIL`**, **`SKIPPED`**, **`PENDING`**, **`BLOCKED`**.
- Report current-verification `PASS` only for checks actually executed; label inherited/reported evidence separately.
- Never cite cached or historical test outputs as fresh execution evidence. Historical PASS may be quoted only with its source/environment and an explicit statement that it was not rerun; local counts must never substitute unavailable remote counts.
- Never substitute mock tests for real Google OAuth or production VPS verification.
- Never double-count targeted tests into full-suite totals.
- Avoid creating unnecessary Markdown reports, screenshots, or video artifacts.
- Never store raw authentication payloads, JWTs, passwords, or secrets in test artifacts or reports.

---

## 11. Mandatory Agent Report

Every task completion or handoff report **must** include:

1. Task ID
2. Agent
3. Owner / Reviewer
4. Workspace
5. Branch & HEAD
6. Git status
7. Files changed
8. Implementation summary
9. Business / architecture decisions
10. Executed tests (exact commands/suites)
11. Outcome breakdown (`PASS` / `FAIL` / `SKIPPED` / `PENDING` / `BLOCKED`)
12. Root cause (if any failure occurred)
13. Risks
14. Blockers
15. Docker resources (created / running / cleaned up)
16. Remaining work
17. Final status — must be one of:
    - `READY FOR REVIEW`
    - `READY FOR COMMIT`
    - `PENDING INTEGRATION`
    - `PENDING REMOTE CI`
    - `BLOCKED`

---

## 12. Security & Privacy

- Apply **least privilege** across roles, endpoints, database accounts, and CI permissions.
- Never disclose credentials, tokens, or secrets in code, logs, or reports.
- Never log patient PII or clinical content in application logs, console output, or QA evidence.
- Use **synthetic data only** in all test fixtures and screenshots.
- Never weaken JWT validation, password hashing (`BCrypt(12)`), or Google ID Token verification.
- Never auto-link accounts across auth providers based solely on email address.
- Never trust forwarded IP headers (`X-Real-IP`, `X-Forwarded-For`, `Forwarded`) outside an explicit trusted proxy allowlist (`TRUSTED_PROXY_ENABLED` + `TRUSTED_PROXY_ADDRESSES`).
- Never execute security stress testing or fuzzing against production infrastructure.

---

## 13. Future Feature Discipline

- FIX-ID mapping: **FIX-05** = Trusted Proxy / Nginx / Rate Limiting / Bucket Capacity; **FIX-06** = MySQL & Playwright CI; **FIX-07C** = FR-03 Doctor Deactivation Protection & Lock-Order Alignment; **FIX-07D** = FR-05 Advisory Patient Duplicate Warning.
- FR-03 doctor deactivation active-appointment protection (**FIX-07C Backend & Frontend**: `409 DOCTOR_HAS_ACTIVE_APPOINTMENTS`, lock-order alignment, DC16 UI conflict handling & retry) and FR-05 advisory patient duplicate warning (**FIX-07D Backend & Frontend**: `409 POSSIBLE_DUPLICATE_PATIENT`, optional `acknowledgeDuplicate`, PD17–PD23) are implemented and verified in integration regression (known gaps FR-03 and FR-05 closed). This still does not imply every other unverified acceptance criterion is complete; route existence or a placeholder is not full feature delivery.
- Keep production verification, real Google OAuth through Nginx, historical LOCAL auto-link inventory, and direct browser storage inspection MG12 **PENDING** until evidence closes each item. Do not silently perform FIX-08.
- **QR Payment / Revenue (FR-15)**, **AI Assistant / Chatbot**, and other roadmap extensions are **not** part of the current baseline.
- FR-16–FR-26 remain unapproved/unimplemented; documentation cannot approve them.
- Implement future features **only** when assigned via an approved task with finalized business rules and contracts.
- Never add unrequested features, speculative endpoints, or out-of-scope abstractions.
