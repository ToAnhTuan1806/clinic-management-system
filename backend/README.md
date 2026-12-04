# ClinicOS Backend — FIX-07C/D Integration

Source baseline tích hợp **FIX-01–FIX-06, FIX-07C & FIX-07D (Backend & Frontend)**: FR-01–FR-14 có implementation theo source
(không tự suy diễn mọi acceptance criterion ngoài phạm vi kiểm thử đã hoàn tất);
production **PENDING PRODUCTION VERIFICATION**.
**FR-03 (FIX-07C Backend & Frontend PASS):** chặn vô hiệu hóa bác sĩ (`409 DOCTOR_HAS_ACTIVE_APPOINTMENTS`) khi còn lịch
`CHECKED_IN`/`IN_PROGRESS` hoặc `PENDING`/`CONFIRMED` có `endAt > now`, kèm đồng bộ lock order
(`specialty → user → doctor` trong `DoctorService.patch`, tương thích `patient → user → doctor` trong `AppointmentService`, `READ_COMMITTED`);
**FR-05 (FIX-07D Backend & Frontend PASS):** cảnh báo advisory trùng bệnh nhân (`409 POSSIBLE_DUPLICATE_PATIENT`, optional `acknowledgeDuplicate=true`,
keyset scan theo `date_of_birth`, không PII, không bypass hard conflicts; backlog đề xuất index `(date_of_birth, id)` cho migration tương lai).
Chi tiết tại [FEATURE_SCOPE](../docs/requirements/FEATURE_SCOPE.md) và [API_CONTRACT](../docs/API_CONTRACT.md).

## Runtime và cấu trúc

Java **21**, Spring Boot **4.1.3**, Gradle Wrapper **9.8.1**, MySQL **8.4**.
[build.gradle](build.gradle), [wrapper](gradle/wrapper/gradle-wrapper.properties),
[application.yml](src/main/resources/application.yml) là nguồn cấu hình.
Package `com.clinicmanagement`: controller → DTO/validation → service → repository/entity;
security/config và exception xử lý JWT, RBAC, CORS, limiter và Problem Details.
Modules: Auth/Google OAuth, Profile, Specialties/Doctors, Patients, Doctor Schedules,
Appointments/lifecycle, Medical Records/release/history, Prescriptions (mô phỏng), Dashboard,
Notifications, Reports/Audit, Medical Services catalog (S4-03 Backend). Không có Payment/Billing/AI.

Flyway migrate **V1–V16** từ `classpath:db/migration` trước Hibernate `ddl-auto=validate`.
Không tự baseline, `clean-disabled=true`, SQL init tắt, open-in-view=false, JDBC timezone UTC.
Không sửa migration đã áp dụng hoặc dùng Hibernate update/create để thay migration.
Xem [schema hiện hành](../docs/database/DATABASE_DESIGN.md).

## Environment

Inject qua môi trường process/secret manager; main không tự đọc `.env.clinic.local`.
Không ghi credentials/token vào Git, command arguments hoặc log.

| Biến                           | Default / yêu cầu                                                               |
| ------------------------------ | ------------------------------------------------------------------------------- |
| DB_URL                         | Bắt buộc JDBC MySQL, đúng database của môi trường                               |
| DB_USERNAME, DB_PASSWORD       | Bắt buộc; tài khoản được cấp riêng, không dùng root ứng dụng                    |
| JWT_SECRET                     | Bắt buộc Base64 của ít nhất 32 byte ngẫu nhiên, không key mặc định              |
| JWT_ISSUER                     | `clinic-management`                                                             |
| CORS_ALLOWED_ORIGINS           | Rỗng; danh sách exact HTTP(S) origins phân cách dấu phẩy, không wildcard/path   |
| GOOGLE_CLIENT_ID               | Rỗng; thiếu thì POST auth/google trả 503 GOOGLE_AUTH_NOT_CONFIGURED             |
| RATE_LIMIT_ENABLED             | `true`                                                                          |
| RATE_LIMIT_LOGIN_MAX           | `10`, login/Google chung quota theo IP                                          |
| RATE_LIMIT_REGISTER_MAX        | `5`, register quota riêng                                                       |
| RATE_LIMIT_WINDOW_SECONDS      | `60`; số limiter được clamp tối thiểu 1                                         |
| TRUSTED_PROXY_ENABLED          | `false`                                                                         |
| TRUSTED_PROXY_ADDRESSES        | Rỗng; khi bật phải có explicit IPv4/IPv6 literals, không CIDR/hostname          |
| SERVER_PORT                    | `8080`                                                                          |
| MYSQL_TEST_MIGRATIONS_LOCATION | Test-only override; runner đặt `classpath:db/migration`, không cần cho app main |

Local dev DB do Compose cung cấp tại loopback 3307, database `clinic_management_db`;
đây **không phải integration test database**. Hướng dẫn tạo env/Compose ở
[database README](../database/README.md). Dùng JDBC `connectionTimeZone=UTC`.
Production cần key ổn định từ secret manager, HTTPS, DB grants/backup và network restriction
đã review. `SERVER_ADDRESS=127.0.0.1` là Spring Boot environment binding cho single-hop
Nginx template, không phải default đã cấu hình tại application.yml; xác minh bind/firewall thực tế
trước release. Không tin mọi proxy hoặc bật allowlist loopback trên môi trường có local process không đáng tin.

## Chạy và kiểm thử

Từ `backend`, đã cài JDK 21 và inject các biến main khi chạy app:

```powershell
.\gradlew.bat --no-daemon bootRun
```

Linux/macOS tương ứng: `sh ./gradlew --no-daemon bootRun`.
`GET /api/v1/health` public trả `{"data":{"status":"UP"}}`: chỉ liveness HTTP, không DB readiness.
Startup main vẫn cần MySQL/Flyway/Hibernate thành công.
Profile `mysql-validation` chỉ Flyway validate thay migrate; không thu hồi quyền ghi của DB account.

Từ `backend` (PowerShell), Unit/H2 dùng fixtures riêng, không chứng minh MySQL migrations:

```powershell
.\gradlew.bat --no-daemon --rerun-tasks test
.\gradlew.bat --no-daemon build
```

Linux/macOS thay `.\gradlew.bat` bằng `sh ./gradlew`.
`build` chạy task test khi cần; lệnh test trên có `--rerun-tasks` để kiểm tra mới.
Gradle `mysqlTest` là suite riêng, không tự thuộc task build; dùng runner từ repository root:

```powershell
docker info
docker pull mysql:8.4
python database/qa/validate_s4_01b.py --task-id S4-01B-FIX-06 --cleanup
```

Linux dùng `python3`; runner tự chọn Wrapper Windows/POSIX, chạy test/mysqlTest/build -x test
với `--rerun-tasks`. Không trỏ mysqlTest vào DB dev/production. Runner quản lý đủ 15 QA schemas,
credentials và cleanup; modes/ownership/evidence xem [database README](../database/README.md).
Reports Gradle thông thường: `build/reports/tests/test/index.html`, `build/reports/tests/mysqlTest/index.html`;
runner lưu log và evidence JSON dưới `build/s4-01b-<suffix>/`.

## Security contract

Spring Security stateless OAuth2 Resource Server, JWT ứng dụng **HS256 / 30 phút**, kiểm tra
signature/issuer/sub/iat/exp và đọc user ACTIVE/role DB mỗi request. Basic/form/session/logout
server tắt; logout chỉ xóa token client, chưa refresh/revoke/change-password/staff-management API.
LOCAL register chỉ PATIENT ACTIVE, BCrypt cost 12; không tự tạo Patient profile.
Google ID token **RS256**, issuer/audience/required exp/email_verified/sub được xác minh trước DB transaction;
chỉ PATIENT ACTIVE, tạo profile khi Google account mới; không auto-link LOCAL qua email.
Xem request/status/error matrix và ownership tại [API_CONTRACT](../docs/API_CONTRACT.md).

Login/Google chung 10/60s/IP, register 5/60s/IP; limiter per-instance in-memory, tối đa 10.000
buckets, capacity đầy fail-closed. Trusted proxy mặc định tắt; explicit peer mới được tin đúng
một X-Real-IP hợp lệ, X-Forwarded-For không được dùng. Backend/Nginx có limiter độc lập.
429 Problem Details có RATE_LIMIT_EXCEEDED, no-store, security headers, Retry-After (không bảo đảm
request sau thành công). CORS expose Location, chưa expose Retry-After cross-origin.
Trusted Proxy/Nginx/Rate Limiting/Bucket Capacity thuộc FIX-05; MySQL/Playwright CI thuộc FIX-06.

## Evidence và handoff

Kết quả tích hợp **FIX-07C + FIX-07D (Backend & Frontend)** thực thi thực tế (MySQL **8.4.13** cô lập, Backend/migrations không đổi từ `0a2f01f`): local Unit/H2 **464**,
MySQL **318**, Backend build **PASS**, Vitest **369**, default Playwright **12**, Google mock **20**
(0 fail, 0 skipped; counts theo lần chạy, không cố định).
Remote CI (`ClinicOS — Continuous Integration`) xác minh sau khi push; không thay remote count bằng local count.
Manual MG01–MG13 báo cáo PASS có giới hạn MG12; isolated Docker 4-tier E2E báo cáo PASS, không chứng nhận production.

FIX-08/release gates: production bind/firewall, Google thật qua Nginx, direct browser storage inspection
MG12 và historical LOCAL auto-link inventory chưa hoàn tất. In-memory/multi-instance và local-process
trust limits vẫn áp dụng. Backup/restore production chưa được chứng minh bằng các kết quả QA này.

Lịch sử: [D01](../docs/D01_BE_TEST_RESULTS.md), [D02](../docs/D02_BE_TEST_RESULTS.md).
D03 từng ghi 110 H2/89 MySQL, là evidence thời điểm cũ; các init-script/output path D02 không phải
setup hiện hành. [FEATURE_SCOPE](../docs/requirements/FEATURE_SCOPE.md) phân biệt implemented/planned.

## S4-03 — Medical Services & Pricing

FR-16 Backend catalog đã triển khai; targeted HTTP/H2 và MySQL PASS, chưa nghiệm thu
Frontend integration/production. API ADMIN tạo/sửa, bốn role đọc với active-only cho DOCTOR/PATIENT.
Money dùng canonical VND string và signed BIGINT, price/deposit effective validation;
PATCH required expectedVersion, stale kể cả no-op trả VERSION_CONFLICT.
Lock specialty IDs tăng dần → service, READ_COMMITTED; specialty deactivation giữ doctor guard
trước service guard. Không sửa booking hoặc thêm Payment/Billing.

Targeted: `./gradlew test --tests com.clinicmanagement.MedicalServiceHttpTest`.
MySQL dùng runner cô lập hiện có; full verification bằng
`python database/qa/validate_s4_01b.py --cleanup` từ repository root.
Xem [contract](../docs/API_CONTRACT.md) và [V15 schema](../docs/database/DATABASE_DESIGN.md).

Final regression S4-03 (MySQL 8.4.13 cô lập): Unit/H2 **481 PASS**, MySQL **346 PASS**,
Backend build **PASS**, 0 fail/error/skipped. Trong đó catalog HTTP/H2 **17**, catalog MySQL
**28**; không cộng targeted lượt trước vào full-suite totals. Fresh V1–V15, checkpoints
V13→V14 và V14→V15/data preservation, Hibernate validate PASS. V1–V14 SHA-256 giữ nguyên
so với baseline `96a9ad0`. Nguồn local: JUnit XML trong build/test-results và runner evidence
`build/s4-01b-a8877a78bdfc/evidence.json` (ignored; label runner lịch sử S4-01B-FIX-01).
Không thay kết quả local bằng remote CI; remote S4-03 chưa chạy. Owned container/volume đã dọn.

## S4-04-A — Checkout foundation / V16

Backend/DB development/QA only: [checkout contract](../docs/API_CONTRACT.md#s4-04-a--appointment-checkout-foundation),
[V16 design](../docs/database/DATABASE_DESIGN.md#s4-04-a--v16-appointment-checkout-metadata).
POST/GET `/api/v1/appointment-checkouts` cung cấp snapshot và hold; không payment provider,
webhook, refund, billing hoặc V17. Chưa production-ready/full financial acceptance.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| CLINICOS_CHECKOUT_ENABLED | false | New checkout; true chỉ với explicit dev/qa/test/mysql-integration profiles |
| CLINICOS_HOLD_SCHEDULER_ENABLED | true | Expire existing holds, độc lập creation gate |
| CLINICOS_HOLD_EXPIRATION_DELAY_MS | 30000 | Fixed delay và initial delay scheduler, milliseconds |
| CLINICOS_HOLD_EXPIRATION_BATCH_SIZE | 100 | 1–500 rows mỗi batch, mỗi row transaction riêng |

QA opt-in: `SPRING_PROFILES_ACTIVE=qa` cùng `CLINICOS_CHECKOUT_ENABLED=true`; không bật trên
production. Khi tắt, legacy booking giữ nguyên; khi bật, legacy new booking 409, authorized
legacy replay được bảo toàn. Không gọi provider hay giữ lock qua network. Scheduler failure
chỉ log exception class, tiếp tục row sau; GET/competing booking có thể reclaim expired holds.

Full backend/MySQL/build regression dùng runner từ repository root:

```powershell
python database/qa/validate_s4_01b.py --cleanup
```

Runner label FIX-01 được giữ nguyên; không thay shared runner chỉ để đổi tên task.

## S4-05-A — Payment engine / V17

See the current [payment contract](../docs/API_CONTRACT.md#s4-05-a--payment-engine-backend-developmentqa)
and [database design](../docs/database/DATABASE_DESIGN.md#s4-05-a--v17-payment-infrastructure).
The historical S4-04 section above describes the foundation checkpoint before payment persistence.

| Environment variable | Default / behavior |
| --- | --- |
| CLINICOS_PAYMENT_PROVIDER | DISABLED; explicit MOCK or PAYOS required for positive-deposit checkout |
| CLINICOS_PAYMENT_LIVE_ENABLED | false; PAYOS fails startup unless explicitly enabled |
| PAYOS_CLIENT_ID / PAYOS_API_KEY / PAYOS_CHECKSUM_KEY | Required only for PAYOS; environment only, never expose to FE or logs |
| CLINICOS_PAYMENT_RETURN_URL / CLINICOS_PAYMENT_CANCEL_URL | Backend-controlled HTTPS URLs for PAYOS; redirect is not payment proof |
| CLINICOS_PAYMENT_WORKER_ENABLED | true; durable DB polling, not an in-memory queue |
| CLINICOS_PAYMENT_WORKER_DELAY_MS | 5000 |

For synthetic QA: explicit `qa` profile, `CLINICOS_CHECKOUT_ENABLED=true`,
`CLINICOS_PAYMENT_PROVIDER=MOCK`. Mock startup rejects production, mixed or unknown profiles.
Existing checkout creation profile restriction remains intact; production rollout is not enabled here.
Use a dedicated stable payOS merchant channel; changing channel credentials does not transfer ownership
of existing orders. Live payOS Acceptance **PENDING**; Production Acceptance **PENDING**.

Pinned `vn.payos:payos-java:2.0.1` targets Java 8+, compatible with this Java 21 build. Official sources:
[SDK guide](https://payos.vn/docs/sdks/back-end/java/), [SDK repository](https://github.com/payOSHQ/payos-lib-java),
[API](https://payos.vn/docs/api/), [signature algorithm](https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/).
The guide contains differing Maven/Gradle versions; the pinned published 2.0.1 source was inspected and
tested against a local HTTP stub. No sandbox or live test capability is assumed.

Create/get/cancel use signed SDK operations. SDK automatic retries are disabled (default upstream is 2);
transport reconnect retries are also disabled, timeout/call deadline is 10 seconds, logs NONE.
HTTP 429 carries Retry-After (seconds or HTTP date) into the durable next-attempt deadline; absent or
malformed hints use a conservative 300-second delay. Provider orderCode is capped at 2^53−1, positive amount at Int32 as a
conservative adapter limit, description is `ClinicOS` (8 ASCII characters; API documents a 9-character
limit for certain bank channels), expiredAt is positive Unix seconds Int32. No rounding/truncation occurs.
Merchant-specific higher limits and production timestamp interpretation require live acceptance.
SDK transaction local timestamps are interpreted in Asia/Ho_Chi_Minh and stored UTC.

Short claim transaction → SDK outside transaction → fenced result/settlement transaction. Timeout is
UNKNOWN, recovery queries original orderCode before any create retry; bounded exponential backoff
5–300 seconds and eight automatic attempts, then review. A confirmed missing lookup may retry the same
code only when the adapter can prove absence (MOCK). Unsigned payOS 404/error bodies never authorize a
second create; ambiguous absent results remain UNKNOWN and eventually review. Expired/cancelled holds
hide QR immediately; best-effort cancellation never discards later receipts.
Signed webhook ACK is after inbox commit; receipt evidence also requires signed channel lookup and exact
reference matching. Notification/audit is atomic with settlement. Refund/Billing remain S4-06.

Verification from repository root:

```powershell
python database/qa/validate_s4_01b.py --task-id S4-05-A --cleanup
```

## S4-06-A — Refund / billing / financial reports

V18 adds durable refunds, internal bills and receipt allocations. See the
[financial API and DTOs](../docs/API_CONTRACT.md#s4-06-a--refund-internal-billing-and-financial-reporting)
and [schema/invariants](../docs/database/DATABASE_DESIGN.md#s4-06-a--v18-refund-and-billing-infrastructure).
No extra dependency or live payment setting is required. Existing S4-05 payment DTO/reconciliation stays.

SERVICE cancellation must submit the current quote amounts/type and expectedVersion. S4-V1 uses the
earliest refund anchor (100% ≥24h, floor 50% ≥2h, 0% <2h/NO_SHOW; clinic 100%). Cancellation reserves
refund money atomically. ADMIN verifies a transfer externally before recording completion; unknown
outcome moves to REVIEW and keeps the reservation, never instructing an automatic repeat transfer.
PAID remains PAID. Issued internal bills freeze snapshots and allocate only available deposit; staff
collects positive remaining balance with CASH/BANK_MANUAL (bank reference required). No tax invoice claim.

ADMIN reports distinguish period receipt/refund cash flow and issued revenue from current balances,
using Asia/Ho_Chi_Minh dates and arbitrary precision aggregates. Production excludes MOCK money.
No new notification types; all financial mutations are audited. Financial DOCTOR access is denied.

```powershell
python database/qa/validate_s4_01b.py --task-id S4-06-A --cleanup
```

The runner uses the approved dependency-429-only Gradle retry helper. Targeted suites:
FinancialHttpTest, RefundPolicyTest, FinancialReportServiceTest, MySqlFinancialTest, MySqlMigrationTest.
Live payOS / production acceptance and PAYFINAL01/PAYFINAL02 remain PENDING; S4-07 is out of scope.

## S4-07-A — Price confirmation and private payment QA harness

New checkouts require expectedPriceVnd/expectedDepositVnd strings matching catalog state after locks.
409 CHECKOUT_PRICE_CHANGED requires catalog refresh and user confirmation of a new intent; unknown
mutation outcomes retain the original key/payload. Historical replay/fingerprint and financial history
are preserved. See [current contract](../docs/API_CONTRACT.md#s4-07-a--durable-checkout-price-confirmation).
Before rollout, inventory existing SERVICE AWAITING_PAYMENT holds (IDs, created_at, snapshot amounts,
hold_expires_at only); they are historical, not proof of S4-07 confirmation. Do not backfill or rewrite them.

`MySqlBrowserAcceptanceHarnessTest` lives only in src/test, uses the isolated QA runner, a real loopback
Spring Boot server, MySQL 8.4/Flyway V1–V18 and Backend MockPaymentProvider. `TestPaymentDriver` feeds the
provider fixture and signed inbox, then invokes the actual verification/settlement worker. No SQL writes
PAID, APPLIED receipts or COMPLETED refunds; no HTTP simulation/controller/backdoor is added. The default
Python child exercises real authentication, checkout/payment, refund REVIEW/completion, cancellation,
billing/manual collection, reports and clinical completion through HTTP. **This is a driver smoke, not
Chromium/Frontend acceptance.** Existing signed payOS SDK/local HTTP stub tests are separate from live payOS.

Run the default smoke from repository root:

```powershell
python -B database/qa/validate_s4_01b.py --task-id S4-07-A --mysql-only --test-class com.clinicmanagement.MySqlBrowserAcceptanceHarnessTest --cleanup
```

After Backend merge, Antigravity can supply its real Playwright child argv using
`--mysql-only --browser-command-json '["node","/absolute/path/to/driver.mjs"]'` (POSIX shell).
On Windows PowerShell, avoid native JSON quote mangling by calling the same runner function:

```powershell
@'
import sys
sys.path.insert(0, 'database/qa')
from validate_s4_01b import main
main(task_id='S4-07-A', mysql_only=True, cleanup=True,
     browser_command=['node', r'F:\absolute\path\driver.mjs'])
'@ | python -B -
```

The explicit browser argv selects only the harness class; invalid/empty argv, wrong test target or non-MySQL
execution is rejected. It is executed directly, never interpolated into a shell. Child environment excludes
DB/PAYOS/JWT credentials; stderr is discarded and private frames are never logged. Driver executable,
Playwright package and Chromium must already be installed in the FE workspace. Child owns and cleans its
Vite/browser processes. The harness also forcibly terminates its remaining child descendants on exit.

**Private protocol v1** (newline-delimited UTF-8 JSON over process stdin/stdout, one command at a time):

1. JVM writes one bootstrap frame to child's stdin: `protocol:1`, `baseUrl` (loopback origin, no /api/v1),
   `serverNow` UTC, `accounts` keyed ADMIN/RECEPTIONIST/DOCTOR/PATIENT with synthetic email/password,
   `slots` array of `{scheduleId,startAt}`, medicalServiceId, zeroDepositServiceId, patientId, doctorId.
   Services start at price "300000", deposits "50000" / "0", duration 30 minutes. No JWT is in this frame.
2. Child reads bootstrap privately, starts real FE at **http://localhost:5173** (the test CORS origin), sets
   VITE_API_BASE_URL=baseUrl, VITE_CHECKOUT_ENABLED/VITE_PAYMENT_ENABLED/VITE_FINANCE_ENABLED=true,
   VITE_AUTH_MOCK/VITE_CHECKOUT_MOCK/VITE_PAYMENT_MOCK/VITE_FINANCE_MOCK=false. Authenticate normally;
   keep JWTs in memory. Do not log credentials/auth bodies, record storage, traces, screenshots or videos
   containing authentication data. Do not use page.route or FE gateway mocks for final acceptance.
3. Child writes command frames to stdout; stdout is **protocol only**. JVM replies on stdin with
   `{id:<same>,ok:true,data:<result>}`. Use distinct string IDs. No concurrent outstanding commands.

| op | Required command fields besides id/op | Result / semantics |
| --- | --- | --- |
| prepare | appointmentId string | Drives PaymentWorker to create/recover MOCK link. Call after checkout before UI QR polling or clock expiry |
| transfer | appointmentId, amountVnd positive canonical BIGINT string, reference matching synthetic-[A-Za-z0-9_-]{1,100} | Adds provider fixture and processes its signed event through real verification; duplicate-safe |
| await | appointmentId, paymentStatus=PENDING\|PAID, appointmentStatus | Waits up to 5 seconds for authoritative state |
| advance | seconds integer 0–604800 | Advances the test Clock only, expires due holds via HoldExpirationService, returns serverNow; re-login after JWT expiration |
| gate | enabled boolean | Toggles creation gate only, for mismatch/lifecycle acceptance |

prepare/transfer/await results contain paymentId, paymentStatus, appointmentStatus, receiptIds[],
appliedCount and reviewCount, all from authoritative persisted state. Every read/write of financial domain
data outside these fixture controls must use the actual HTTP API. For late payment: checkout → prepare →
advance beyond hold → transfer; fixture links cannot be fabricated after an expired NEW order.
Parent allows 240 seconds total, at most 1000 commands, max 16 KiB per command. Child exits zero only after
all browser assertions pass; nonzero exit, malformed frame, command failure or timeout fails the JUnit test.
On success close stdout and exit; never print a human-readable summary to stdout. All accounts/data are
synthetic and task-owned MySQL resources are removed by --cleanup. No real merchant or bank is contacted.

Financial concurrency/gate regression remains in MySqlPaymentTest/MySqlFinancialTest; price races in
MySqlPriceConfirmationTest. Full development Backend quality gate:

```powershell
python -B database/qa/validate_s4_01b.py --task-id S4-07-A --cleanup
```

Real Chromium/FE final acceptance remains PENDING until the FE driver actually executes and supplies
evidence. Live payOS and production remain PENDING. No S4-08/Sprint 5 deployment is performed here.
