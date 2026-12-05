# Database, MySQL QA và CI — ClinicOS FIX-07A

S4-03 phát triển trên baseline `96a9ad07002b1fe5a88f48433349a23a1cd75e62`: V15 cung cấp Backend catalog; S4-04-A bổ sung **V16** checkout metadata (V1–V15 giữ nguyên),
12 bảng nghiệp vụ. MySQL **8.4**, InnoDB, utf8mb4/utf8mb4_0900_ai_ci, UTC.
Compose chỉ provision DB/user; backend Flyway mới migrate trước Hibernate validate.
Dev Compose và QA runner là hai môi trường riêng, không chạy test destructive vào dev/production.

- [Thiết kế, ràng buộc và bảo vệ dữ liệu](../docs/database/DATABASE_DESIGN.md)
- [ERD Mermaid D01](erd.mmd) — thiết kế lịch sử, chưa đồng bộ V14; dùng DATABASE_DESIGN/migrations cho schema hiện hành.
- [Kế hoạch QA và kết quả kiểm tra D01](../docs/qa/TEST_PLAN.md)
- [Docker Compose](../docker-compose.yml), [mẫu biến môi trường](../.env.example).

## 1. Chuẩn bị biến môi trường

Cần Docker Engine chạy Linux containers và Docker Compose hỗ trợ Compose Specification.
Chạy các lệnh từ thư mục gốc workspace, bằng PowerShell. Chỉ dùng dữ liệu giả.

```powershell
if (Test-Path -LiteralPath .env.clinic.local) {
    Write-Output '.env.clinic.local đã tồn tại; giữ nguyên và tự kiểm tra cấu hình Clinic.'
} else {
    Copy-Item -LiteralPath .env.example -Destination .env.clinic.local
}
```

Tự điền hai mật khẩu dev riêng biệt vào `.env.clinic.local`; không dùng lại mật khẩu
SmartExpense hoặc production. File đã được gitignore. Không ghi mật khẩu vào command
line, tài liệu hay ảnh chụp. Hai biến mật khẩu để trống trong mẫu và bắt buộc có giá trị
khi chạy Compose; đây là chủ ý để tránh khởi động với mật khẩu mặc định.

| Biến | Ý nghĩa |
| --- | --- |
| `CLINIC_MYSQL_ROOT_PASSWORD` | Mật khẩu quản trị, chỉ dùng cho dev/vận hành |
| `CLINIC_MYSQL_PASSWORD` | Mật khẩu tài khoản `clinic_app`, khác mật khẩu root |
| `CLINIC_MYSQL_PORT` | Cổng loopback host, mặc định `3307`; cổng container luôn `3306` |

Compose nhận biến từ shell với độ ưu tiên cao hơn file env. Kiểm tra cấu hình đúng
Clinic tại máy mình; không dùng `config` không có `--quiet` trong log dùng chung vì
có thể in mật khẩu đã nội suy. Tham khảo
[nội suy biến Compose](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/).

## 2. Cô lập khỏi SmartExpense

- Project cố định trong hướng dẫn: `clinic-management-d01`; luôn truyền `-p` và `-f`
  rõ ràng để tránh nhận `COMPOSE_PROJECT_NAME`/`COMPOSE_FILE` của dự án khác.
- Volume dự kiến: `clinic-management-d01_clinic_mysql_data`, network mặc định riêng
  của project. Không dùng external volume/network, bind mount data hay `container_name`.
- Không kết nối MySQL SmartExpense, không sửa file env của dự án khác. Không publish
  host port `3306`; cổng `3307` chỉ bind `127.0.0.1`. Nếu cổng đã bận, đổi biến Clinic,
  giữ nguyên dịch vụ đang chiếm cổng.
- Trước `up` lần đầu, kiểm tra project/volume cùng tên bên dưới. Nếu đã có tài nguyên
  không rõ nguồn gốc, dừng để xác minh; không chiếm dụng, thay thế hoặc xóa.

```powershell
docker version
docker compose version
Get-NetTCPConnection -State Listen -LocalPort 3307 -ErrorAction SilentlyContinue
docker ps -a --filter 'label=com.docker.compose.project=clinic-management-d01'
docker volume ls --filter 'name=clinic-management-d01_clinic_mysql_data'
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local config --quiet
```

Không dùng `down -v`, volume prune, system prune, DROP DATABASE hay xóa thư mục data.
Các lệnh Docker dưới đây chỉ nhắm project Clinic. Việc cô lập được thiết kế trong
Compose; tài liệu không chứng nhận trạng thái runtime hiện tại của các project khác.

## 3. Khởi động và smoke test khi Engine khả dụng

```powershell
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local up -d --wait --wait-timeout 180 mysql
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local ps
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local exec mysql mysql --user=clinic_app --password --database=clinic_management_db --execute="SELECT VERSION(), DATABASE(), @@session.time_zone; SHOW TABLES;"
```

Nhập mật khẩu qua prompt. Mong đợi: service `healthy`, phiên bản `8.4.x`, database đúng,
timezone `+00:00`. Trên volume mới trước khi backend migrate, SHOW TABLES có thể rỗng; sau Flyway sẽ có bảng nghiệp vụ và history;
nếu volume đã có dữ liệu, chỉ kiểm tra, không xóa bảng để đạt kỳ vọng này.

Healthcheck dùng tài khoản ứng dụng thực thi `SELECT 1` qua TCP trên đúng database,
không chỉ kiểm tra process còn sống. `$$` giữ biến cho shell trong container nội suy.
Sai mật khẩu/tên database sẽ làm healthcheck thất bại. `MYSQL_PWD` chỉ được dùng nội bộ
cho healthcheck dev; người có quyền Docker vẫn có thể xem environment của container.
Production cần secret manager, TLS và quản trị quyền riêng.

Thông tin kết nối backend chạy trên host:

```text
JDBC URL: jdbc:mysql://127.0.0.1:<CLINIC_MYSQL_PORT>/clinic_management_db
Username: clinic_app
Password: lấy từ biến Clinic, không ghi trong repository
```

Backend chạy cùng Compose network sau này dùng `mysql:3306`, không dùng host port.
Không thêm tùy chọn tắt TLS hoặc đổi authentication plugin mặc định vào cấu hình production.

## 4. Persistent volume và thay đổi mật khẩu

Volume giữ dữ liệu qua restart/recreate container. Chỉ trên data directory mới,
entrypoint của image mới tạo database/user từ biến môi trường. Sửa `.env.clinic.local`
không tự đổi mật khẩu trong volume cũ. Nếu lệch mật khẩu, giữ volume, dùng quy trình
đổi credential đã xác minh với người quản trị; không xóa volume để khởi tạo lại.
Chi tiết: [MySQL official image](https://github.com/docker-library/docs/blob/master/mysql/README.md).

Có thể dừng riêng service, không xóa dữ liệu:

```powershell
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local stop mysql
```

Tag `mysql:8.4` cho phép cập nhật patch. Khi Backend chốt phiên bản, pin patch/digest
đã kiểm thử và ghi lại phiên bản backup. Không downgrade hay đổi image major trên volume cũ.

## 5. Flyway hiện hành

[Migration directory](../backend/src/main/resources/db/migration) chứa V1–V16,
tên đầy đủ và schema/constraints trong [DATABASE_DESIGN](../docs/database/DATABASE_DESIGN.md).
Không V001 placeholder. Main bật classpath:db/migration, ddl-auto=validate,
clean-disabled=true, baseline-on-migrate=false; SQL init tắt. Startup migrate rồi validate JPA.
Không sửa SQL đã áp dụng, không tự repair/clean/baseline hoặc Hibernate update/create.
Profile mysql-validation dùng Flyway validate thay migrate, không đổi grants DB account.
Backup và phê duyệt rollout production vẫn phải thực hiện riêng.

## 6. Backup/restore an toàn

Backup/restore production chưa được xác minh trong FIX-07A. Quy trình cần kiểm tra trên dữ liệu giả:

1. Xác minh instance, database nguồn Clinic, phiên bản MySQL và quyền của người vận hành;
   tạo file backup mới, tên duy nhất, tại `database/backups/` đã được ignore.
2. Dùng tài khoản backup riêng và `mysqldump --single-transaction --quick --no-tablespaces`
   cho InnoDB, không dùng `--all-databases`; lấy mật khẩu qua prompt hoặc secret file được
   bảo vệ. Không chạy DDL trong lúc dump; thêm flags cho routines/events nếu sau này có.
3. Mã hóa file, checksum, lưu ngoài máy với quyền hạn hẹp. Ghi phiên bản server/schema,
   thời điểm UTC và lịch sử Flyway; không đưa dump vào Git hoặc CI artifact công khai.
4. Restore vào **instance/volume mới, project restore riêng, port riêng**. Xem lại nội
   dung dump để bảo đảm không có lệnh chuyển sang database nguồn ngoài ý muốn.
   Không import đè Clinic đang dùng hoặc SmartExpense.
5. Đối chiếu số dòng, FK, dữ liệu mẫu, quyền truy cập và Flyway validate; chạy smoke test.
   Đo RPO/RTO để nhóm chốt mục tiêu. Chỉ chuyển kết nối sau khi được xác nhận theo quy trình vận hành.

## 7. Evidence lịch sử D01 — không phải baseline hiện hành

Kết quả tại thời điểm D01 ở **mục 5** của [TEST_PLAN.md](../docs/qa/TEST_PLAN.md): Engine và MySQL
8.4.11 healthy; SQL có xác thực qua host 3307 đã pass. Persistence pass trên project/volume
thử nghiệm riêng ở host 13307; container thử nghiệm đã dừng, volume còn được giữ. Clinic
hiện có và SmartExpense không bị restart/recreate hoặc thay mount trong kiểm tra.

Schema nghiệp vụ vẫn chưa áp dụng; rà soát ERD/UNIQUE/FK mới ở mức thiết kế. Chưa có nguồn
đặc tả FR-01–FR-14 để xác nhận traceability; không tạo migration V1 trước Backend phê duyệt.
Mục 4 QA giữ lịch sử blocker Engine lần đầu, không mô tả trạng thái runtime mới nhất.

## 8. MySQL QA runner hiện hành

[validate_s4_01b.py](qa/validate_s4_01b.py) tái sử dụng guards/naming/report reader hiện có.
Từ repository root, cần Python 3, JDK 21/Wrapper, Docker Engine Linux containers và image có sẵn:

```powershell
docker info
docker pull mysql:8.4
python database/qa/validate_s4_01b.py --task-id S4-01B-FIX-06 --cleanup
```

Linux thay python bằng python3. Không chạy ví dụ để tác động production.
Task ID hỗ trợ: `S4-01B-FIX-01` (default), `S4-01B-FIX-03`, `S4-01B-FIX-03-INTEGRATION`,
`S4-01B-FIX-06`, `S4-01B-FIX-06-CI`; không có FIX-07 ID.

| Mode               | Thực thi                                                            |
| ------------------ | ------------------------------------------------------------------- |
| Default full       | Gradle test, mysqlTest, build -x test, --no-daemon --rerun-tasks    |
| --concurrency-only | MySqlAppointmentConcurrencyTest ba lần, không full regression/build |
| --mysql-only       | Toàn bộ discovery/execution mysqlTest một lần, không Unit/H2/build  |
| --cleanup          | Sau kiểm thử dừng/xóa đúng container và volume do lần chạy tạo      |

Hai mode selection loại trừ nhau. Không --cleanup: dừng container, giữ container/volume để inspect.
Runner dùng UUID suffix, từ chối container/volume đã tồn tại, verify owner label volume,
cleanup bằng ID container vừa tạo và volume thuộc lần chạy; không prune/down -v/drop DB môi trường khác.
`CLINIC_QA_OWNER` có thể đặt bởi CI; job dùng run ID/attempt để phân biệt ownership.

Port host random bind **127.0.0.1**, assert không 3306/3307. 15 schemas `clinic_d02_be_it_s4_<0..14>_<suffix>`
cho DB_URL và D10/D11/D12/D13/D14/S4 fresh/upgrade fixtures; generated JDBC URLs thay môi trường kế thừa.
Không lấy database dev/production. Root/app passwords ngẫu nhiên, truyền environment và redact logs.
MySQL readiness xác minh 8.4.x, +00:00, utf8mb4_0900_ai_ci; không sửa volume dev.
Người có quyền Docker vẫn đọc được env container, vì vậy chỉ dữ liệu giả và quyền máy QA tin cậy.

Evidence tại `backend/build/s4-01b-<suffix>/evidence.json` và task logs: HEAD, resource names,
version, counts, trạng thái, SHA-256 migrations trước/sau. Không coi count baseline là discovery cố định.
Full MySQL suite gồm startup 13-column users, fresh V1–V16, upgrade V13→V14→V15→V16/backfill/constraints/
null/default/quan hệ và data preservation, Flyway validate, Hibernate validate và regression nâng cấp cũ.
Gradle failure, failed/skipped JUnit, migration hash đổi hoặc cleanup lỗi làm gate fail;
exception gốc được giữ khi cleanup cũng lỗi. Thiếu Docker/image là BLOCKED, không silently skip.
Evidence giữ cả khi lỗi; GITHUB_STEP_SUMMARY chỉ summary an toàn, không credentials/artifacts.
Hard kill/mất Docker có thể ngăn finally cleanup; kiểm tra owner label trước thao tác tay,
không tự xóa tài nguyên chỉ vì tên gần giống.

Commands selection/harness (repository root):

```powershell
python database/qa/validate_s4_01b.py --task-id S4-01B-FIX-03 --concurrency-only --cleanup
python database/qa/validate_s4_01b.py --task-id S4-01B-FIX-06-CI --mysql-only --cleanup
python -B -m unittest discover -s database/qa -p test_validate_s4_01b.py -v
```

## 9. CI và evidence policy — FIX-06

FIX-06 là MySQL/Playwright CI; Trusted Proxy/Nginx/Rate Limiting/Bucket Capacity thuộc FIX-05.
Các quality gates không chứng nhận hoàn tất mọi acceptance criteria. Trạng thái FR-03 (FIX-07C Backend & Frontend PASS)
và FR-05 (FIX-07D Backend & Frontend PASS) theo [FEATURE_SCOPE](../docs/requirements/FEATURE_SCOPE.md).

[.github/workflows/ci.yml](../.github/workflows/ci.yml): `ClinicOS — Continuous Integration`, ubuntu-latest;
push dev/main/feature/**, pull_request target dev/main. Concurrency cancel-in-progress=true.

| Job (ID)                                                      | Required commands/gates trong workflow                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Backend — Unit & Integration Tests (`backend`)                | Temurin 21, Gradle test và build                                                        |
| Database — MySQL & Flyway Validation (`mysql-integration`)    | Pull image, Python harness, --mysql-only --cleanup, always owner-label cleanup fallback |
| Frontend — Quality & Build (`frontend`)                       | npm ci, lint, test (Vitest), build, format:check, npm audit --audit-level=moderate      |
| E2E — Playwright Tests (`playwright`)                         | Locked Chromium install, discovery và execution cả default và Google config             |
| Security — Secrets & Dependency Scanning (`security`)         | Gitleaks 8.30.1 git scan --redact; Trivy fs HIGH/CRITICAL exit-code 1                   |

Không continue-on-error cho các gates này; điều kiện !cancelled/install success bảo vệ bước phụ thuộc,
không phải chứng minh bước đã chạy. Default/Google mock không phải Google OAuth thật. Không khẳng định
branch protection đã bật. Cancellation cleanup cần quan sát lần cancel thực tế, không suy ra từ YAML.

Theo báo cáo Final Integration bàn giao: local Unit/H2 434, MySQL 269, Vitest 364,
default Playwright 10, Google mock 20, Python harness 5 PASS, tổng 1.102 lượt;
counts chỉ baseline theo lần chạy. GitHub-hosted CI báo cáo 5/5 jobs SUCCESS,
**remote Unit/H2 count chưa xuất logs**, không thay bằng local count. Manual browser MG01–MG13
báo cáo PASS có giới hạn MG12; isolated Docker 4-tier E2E báo cáo PASS. FIX-07A không chạy lại
các suite, không kết nối production. Runtime/cancellation/resource state hiện tại chưa được kiểm tra lại.

Production bind/firewall, Google OAuth thật qua Nginx, direct browser storage inspection MG12,
historical LOCAL auto-link inventory còn pending FIX-08/release gates; backup/restore cần kiểm chứng riêng.
Limiter per-instance/capacity fail-closed, trusted loopback/local process là giới hạn thiết kế,
không được lấy QA PASS để tuyên bố production VERIFIED.

## S4-03 / V15 acceptance

[V15](../backend/src/main/resources/db/migration/V15__create_medical_services.sql) chỉ tạo
medical_services; không seed, không đổi V1–V14 hoặc appointment. FR-16 Backend catalog đã triển khai,
chưa full Frontend integration. Targeted MySQL service tests đã PASS.

MySqlMigrationTest giữ checkpoint V13→V14/LOCAL backfill, rồi snapshot toàn bộ dữ liệu nghiệp vụ
V14 trước khi áp dụng V15. Fresh schema kiểm chứng V14 rồi V15; re-migrate áp dụng 0 migrations.
Hibernate application contexts validate trên V15; D11 upgrade giữ checkpoints V9→V10→V12.
Runner không thay đổi: vẫn dùng 15 isolated schemas (tên biến S4_V14_* là tên checkpoint lịch sử),
fail-closed, random loopback port và owner cleanup. CLI task label lịch sử được giữ nguyên;
không cần sửa runner để đổi tên S4-03. Production release gates vẫn PENDING.

## S4-04-A / V16 checkout foundation

[V16](../backend/src/main/resources/db/migration/V16__appointment_checkout_metadata.sql) thêm
11 appointment columns, hai RESTRICT FKs, snapshot/hold CHECKs và expiration index; giữ nguyên
active-slot generated UNIQUE. Không có bảng payment hoặc V17. Xem [schema](../docs/database/DATABASE_DESIGN.md#s4-04-a--v16-appointment-checkout-metadata)
và [API](../docs/API_CONTRACT.md#s4-04-a--appointment-checkout-foundation).

Migration tests giữ checkpoints V9→V10→V12, V13→V14 và V14→V15; bổ sung V15→V16 so sánh toàn bộ
legacy business rows, metadata NULL/LEGACY, Flyway validate và re-migrate 0. Fresh V1–V16 và
Hibernate validate chạy trên MySQL QA riêng. H2 fixtures mô phỏng schema, không thay evidence MySQL.

Chạy `python database/qa/validate_s4_01b.py --cleanup` từ root: full Unit/H2, full mysqlTest và
Backend build; runner tạo schemas/container/volume riêng, loopback port ngẫu nhiên, kiểm tra
ownership trước cleanup. Không trỏ vào dev/production, không thay shared runner. Checkout HTTP
và deterministic MySQL races nằm trong suites tự discovery; không cần bật creation gate cho
mọi context. Gate mặc định false, expiry độc lập; opt-in configuration xem [Backend README](../backend/README.md#s4-04-a--checkout-foundation--v16).
Production migration/payment readiness và full financial acceptance vẫn PENDING.

## S4-05-A / V17 verification

V17 adds three payment tables and extends the notification event constraint without financial backfill.
Existing V16 appointment rows and all historical migration bytes must be preserved. Old QA holds without
an order expire normally; no artificial receipt/order or PAID state is seeded. Refund/Billing are S4-06.
See [V17 design](../docs/database/DATABASE_DESIGN.md#s4-05-a--v17-payment-infrastructure).

Run `python database/qa/validate_s4_01b.py --task-id S4-05-A --cleanup` from the repository root.
The existing runner supplies isolated MySQL 8.4 schemas on a random loopback port, strips live payment
environment overrides, runs full Unit/H2, full mysqlTest and build, compares migration hashes, and removes
only resources with its ownership label. Historical checkpoints remain V9→V10→V12, V13→V14→V15→V16;
the upgrade suite adds V16→V17 row preservation, empty financial tables, fresh V1–V17 and Hibernate validate.
JDBC financial tables are checked through Flyway/schema/HTTP tests, not mapped JPA entities.
MySQL payment races use latches and explicit parent-lock gates, never random sleeps.
Live payOS and production acceptance remain **PENDING**; automated fixtures never contact live payOS.

## S4-06-A / V18 verification

V18 extends immutable receipt metadata and adds refunds, bills and receipt_allocations without backfill.
All financial FKs RESTRICT; request/reference identities survive restarts. Receipt conservation includes
REQUESTED/APPROVED/REVIEW reservation and COMPLETED money exactly once; issued bill allocation is capped.
See [V18 design](../docs/database/DATABASE_DESIGN.md#s4-06-a--v18-refund-and-billing-infrastructure).

Run `python database/qa/validate_s4_01b.py --task-id S4-06-A --cleanup` for full Unit/H2, MySQL and build.
The runner retains isolation/ownership guards and delegates Gradle through the existing 429 retry helper.
Historical checkpoints now include fresh V1–V18 and V17→V18 row/receipt identity preservation with no
fabricated financial rows. MySqlFinancialTest uses latch-driven lock races and a concurrent consistent
report snapshot test. H2 fixture mirrors V18 constraints; real MySQL remains the concurrency/schema gate.
Only this run's labeled container/volume are cleaned up. No production DB or actual bank transfer.
Live payOS / Production Acceptance and S4-07 gates remain PENDING.

## S4-07-A — Final Backend QA

No migration changes or V19. Run `python -B database/qa/validate_s4_01b.py --task-id S4-07-A --cleanup`
for full H2, MySQL, fresh V1–V18/checkpoints/Hibernate and build using the existing dependency-429-only
retry helper. Existing five CI jobs remain intact; the full mysqlTest discovers new price races, private
process driver smoke and bounded ledger assessment. See [harness protocol and execution](../backend/README.md#s4-07-a--price-confirmation-and-private-payment-qa-harness).

Price races use catalog locks/latches, not random sleeps. Original booking fingerprints, snapshots and
provider receipt identities are preserved; missing quote fields are accepted only for existing replay.
Inventory historical active SERVICE holds before rollout without inventing price confirmation history.

`MySqlLedgerReadinessTest` measures 50/200 synthetic completed SERVICE history records with actual HTTP
bills/issuance and 25/100 CASH receipts/allocations; clinical history is explicitly a fixture, not browser
workflow evidence. No PAID/APPLIED receipt/COMPLETED refund is written directly in SQL. Measurements go
to ignored `backend/build/s407-ledger-readiness.json`: MySQL Questions delta includes authentication,
transaction control and possible QA background traffic; latency is wall time, heap is sampled JVM used
memory (not retained/peak memory). Initial targeted environment: MySQL 8.4.13, Windows 11, Java 21.0.10,
512 MiB test heap. Bill list page sizes 5 and 20 both required 69 statements at 50 bills and 219 at 200;
observed list latency 77–209 ms, report 31–45 ms / 23 statements. Report reads all ledger rows with a
bounded date series; bill/refund lists load all matching rows before paging, and bill DTO allocation
queries grow with all bills rather than returned page size. Memory therefore grows with ledger size;
GC makes these samples unsuitable for a linear memory/capacity claim.

No disruption was observed for this bounded dataset. This does **not** establish production capacity or
safety for larger staging ledgers: O(N) reads and N+1 bill aggregation remain a known limit. Keep demo data
within the tested scale; measure larger datasets and move filtering/paging/aggregation into bounded SQL
before a larger rollout. No reporting architecture rewrite is included without evidence requiring it.
Real browser full-stack, live payOS and production acceptance remain PENDING.
