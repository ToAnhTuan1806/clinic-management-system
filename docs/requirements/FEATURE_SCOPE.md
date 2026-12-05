# Phạm vi chức năng — Clinic Management System

Baseline tích hợp FIX-07C / FIX-07D (Backend & Frontend): `a5aceac2d878de5ba22539144232136434eaa3a8` (FIX-01–FIX-06, PR #59–#64; FIX-07A/B, PR #65–#66; FIX-07C Backend & Frontend, PR #67–#68; FIX-07D).
Một phòng khám, không đa chi nhánh. **FR-01–FR-14 IMPLEMENTED** trong phạm vi chi tiết dưới đây;
không có nghĩa mọi chức năng con dự kiến đã được triển khai. VERIFIED cần evidence theo môi trường;
production **PENDING PRODUCTION VERIFICATION**. API/source quyết định hành vi hiện tại.

ToAnhTuan1806 — Maintainer & Full-stack Developer (Backend-focused);
Trang2636 — Maintainer & Full-stack Developer (Frontend-focused).
Cả hai tham gia Backend, Frontend, Database, DevOps, QA, Security và Code Review theo task,
không phân chia cứng chuyên môn. Quynh181226 đóng góp giai đoạn đầu, hiện tạm ngừng tham gia;
giữ nguyên ghi nhận đóng góp, Git history, commit SHA và Pull Request. Kế hoạch Repository Migration/
History Rewrite đã hủy; không thay author/committer metadata hoặc lịch sử Contributors.

## Quy ước

- P0: bắt buộc cho luồng khám cơ bản; P1: cần cho quản trị/vận hành; P2: có thể làm sau các luồng chính.
- ADMIN: quản trị phòng khám; DOCTOR: bác sĩ; RECEPTIONIST: lễ tân; PATIENT: bệnh nhân.
- Vai trò là điều kiện đầu tiên. Mọi truy cập dữ liệu phải kiểm tra thêm chủ sở hữu/phân công;
  ADMIN không mặc nhiên được sửa nội dung chuyên môn của bác sĩ.
- Các mục IMPLEMENTED đối chiếu source hiện hành; PLANNED/gap cần phê duyệt riêng, không được dùng làm API đã có.
- Không xóa vật lý hồ sơ khám hoặc lịch đã phát sinh; ưu tiên trạng thái và audit.
- Thời điểm trao đổi qua API dùng ISO-8601 UTC; giao diện hiển thị theo `Asia/Ho_Chi_Minh`.

## FR-01 — Xác thực và phân quyền

- **Mục tiêu:** xác định đúng người dùng, giới hạn API và dữ liệu theo vai trò.
- **Vai trò:** bốn role với RBAC/ownership; public register chỉ PATIENT ACTIVE.
- **IMPLEMENTED:** LOCAL register/login/me, BCrypt cost 12, HS256 JWT 30 phút;
  kiểm tra user ACTIVE/role DB trên mỗi request. Logout chỉ xóa token client.
  Google Sign-In chỉ PATIENT ACTIVE: xác minh RS256, issuer, audience, required exp,
  email_verified và sub; sub là identity, email không tự liên kết LOCAL. Unknown sub +
  unlinked LOCAL email: 409 GOOGLE_ACCOUNT_LINK_REQUIRED; khác sub/email owner: 409
  GOOGLE_ACCOUNT_MISMATCH. Token sai 401 INVALID_GOOGLE_TOKEN; thiếu cấu hình 503
  GOOGLE_AUTH_NOT_CONFIGURED. Không có API chủ động linking; không sửa link lịch sử tự động.
- **PLANNED:** đổi mật khẩu, refresh/revoke, quản lý role/trạng thái tài khoản nhân viên qua API.
- **Security:** login/Google chung 10/60s/IP, register riêng 5/60s/IP; trusted proxy mặc định tắt,
  explicit IP allowlist và single-hop X-Real-IP, IPv4/IPv6 canonicalization, invalid fallback.
  Bounded 10.000 buckets per-instance, capacity đầy fail-closed; 429 Problem Details/no-store/
  Retry-After và security headers. Retry-After không bảo đảm request sau thành công.
- **Ưu tiên:** P0. Chi tiết token/error/proxy/Nginx khác Backend ở [API Contract](../API_CONTRACT.md).

## FR-02 — Hồ sơ cá nhân

- **Mục tiêu:** người dùng xem và cập nhật thông tin cá nhân hợp lệ.
- **Vai trò:** ADMIN, DOCTOR, RECEPTIONIST, PATIENT cho hồ sơ của mình.
- **Chức năng con:** xem hồ sơ; cập nhật tên, số điện thoại, thông tin liên hệ;
  hiển thị role/trạng thái chỉ đọc; không nhận mật khẩu qua API hồ sơ.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** dữ liệu bắt buộc và định dạng được kiểm tra; trường role/id/trạng thái
  không bị ghi đè qua payload; cập nhật không ảnh hưởng hồ sơ người khác.

## FR-03 — Bác sĩ

- **Mục tiêu:** quản lý danh sách bác sĩ phục vụ phân công và chọn lịch.
- **Vai trò:** ADMIN quản lý; RECEPTIONIST xem để điều phối; DOCTOR xem bản thân;
  PATIENT xem danh mục bác sĩ đang hoạt động sau đăng nhập.
- **Chức năng con:** tạo/cập nhật thông tin công tác; liên kết chuyên khoa và tài khoản DOCTOR;
  tìm kiếm, phân trang, bật/tắt nhận lịch; chỉ công khai trường phù hợp cho PATIENT.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** bác sĩ phải gắn chuyên khoa hợp lệ; bác sĩ ngừng hoạt động không nhận lịch mới;
  thao tác vô hiệu hóa không xóa lịch sử khám.
  **Đã đóng known gap FR-03 (FIX-07C Backend & Frontend PASS):** `DoctorService.patch` (`READ_COMMITTED`, lock order `specialty → user → doctor`, tương thích `patient → user → doctor` tại `AppointmentService`) từ chối vô hiệu hóa (`409 DOCTOR_HAS_ACTIVE_APPOINTMENTS`) khi bác sĩ còn lịch hẹn `CHECKED_IN`/`IN_PROGRESS` hoặc `PENDING`/`CONFIRMED` có `endAt > now`; Frontend map lỗi `DOCTOR_HAS_ACTIVE_APPOINTMENTS`, giữ nguyên trạng thái hoạt động và cho phép thử lại (DC16).

## FR-04 — Chuyên khoa

- **Mục tiêu:** có danh mục chuyên khoa thống nhất để lọc bác sĩ và lịch khám.
- **Vai trò:** ADMIN quản lý; các vai trò còn lại xem danh mục hoạt động.
- **Chức năng con:** tạo, sửa tên/mô tả; xem danh sách; vô hiệu hóa chuyên khoa.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** mã chuyên khoa duy nhất; không liên kết bác sĩ mới vào chuyên khoa bị khóa;
  vô hiệu hóa phải xử lý tham chiếu hiện có và không làm mất lịch sử.

## FR-05 — Bệnh nhân

- **Mục tiêu:** quản lý định danh bệnh nhân thống nhất cho đặt lịch và khám.
- **Vai trò:** RECEPTIONIST tạo/tìm/cập nhật thông tin hành chính; PATIENT xem bản thân;
  DOCTOR đọc dữ liệu lượt khám được phân công qua medical/history API, không có quyền GET patients trực tiếp;
  ADMIN quản lý thông tin hành chính và trạng thái.
- **Chức năng con:** tạo hồ sơ tại quầy; liên kết tài khoản PATIENT khi có;
  tìm kiếm theo mã/tên/điện thoại có phân trang; cập nhật thông tin cơ bản.
  **Đã triển khai cảnh báo trùng advisory (FIX-07D):** cảnh báo `409 POSSIBLE_DUPLICATE_PATIENT` (không tiết lộ PII) khi tạo hoặc cập nhật thông tin nhận dạng trùng đồng thời họ tên (trim/collapse whitespace/Unicode NFC/case-insensitive, giữ dấu tiếng Việt), ngày sinh (`LocalDate`) và SĐT (loại khoảng trắng/dấu phân cách thông thường, không suy diễn mã quốc gia) với hồ sơ khác (cả active/inactive); hỗ trợ xác nhận `acknowledgeDuplicate=true` không bypass hard conflicts/RBAC; PATCH chỉ kiểm tra khi bộ nhận dạng effective thay đổi và không gây partial mutation. Đây là advisory warning (không phải race-proof uniqueness constraint); đề xuất backlog thêm index `(date_of_birth, id)` ở migration tương lai.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** mã bệnh nhân duy nhất; ngày sinh hợp lệ; số điện thoại không bị coi là
  định danh duy nhất vì người thân có thể dùng chung; không trả danh sách toàn bộ bệnh nhân cho PATIENT.

## FR-06 — Lịch làm việc

- **Mục tiêu:** xác định thời gian bác sĩ nhận khám và các khung còn trống.
- **Vai trò:** ADMIN/RECEPTIONIST quản lý; DOCTOR xem lịch mình; PATIENT xem khung có thể đặt.
- **Chức năng con:** tạo ca, cập nhật ca tương lai, khóa ca; xem theo bác sĩ/ngày;
  liệt kê slot động 15/30/60 phút, trạng thái ca ACTIVE/BLOCKED; không bảng slot riêng.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** bắt đầu trước kết thúc; không chồng ca của cùng bác sĩ;
  không tạo ca trong quá khứ; ca có lịch hẹn không được âm thầm xóa/thu hẹp;
  lịch trống không tiết lộ danh tính bệnh nhân khác.

## FR-07 — Đặt / đổi / hủy lịch

- **Mục tiêu:** đặt lịch nhất quán, tránh hai người giữ cùng slot.
- **Vai trò:** PATIENT thao tác lịch của mình; RECEPTIONIST thao tác thay tại quầy;
  ADMIN giám sát; DOCTOR xem lịch được phân công.
- **Chức năng con:** tạo lịch; xem danh sách/chi tiết; đổi slot; hủy kèm lý do;
  lọc theo ngày, trạng thái và bác sĩ trong phạm vi được phép.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** kiểm tra bác sĩ/slot hoạt động, thời điểm tương lai và trạng thái lịch;
  hai yêu cầu đồng thời cho một slot chỉ một yêu cầu thành công, yêu cầu còn lại nhận 409;
  đổi slot phải atomic để lỗi không làm mất lịch cũ; không đổi/hủy lịch đã khám xong.
  Đổi/hủy chỉ PENDING/CONFIRMED trước start. Doctor row lock + refresh sau lock,
  READ_COMMITTED tại book/reschedule/cancel/schedule patch, @Version và active-slot unique
  chống stale write/double booking; requestKey theo actor có fingerprint bảo vệ retry.
  Same-slot PENDING/current-version no-op không tăng version/event; stale version vẫn 409.
  CONFIRMED cùng slot reset PENDING. Notification/audit cùng transaction, thất bại rollback.
  Thay đổi policy thời hạn/giới hạn đặt/đến muộn khác baseline cần phê duyệt mới.

## FR-08 — Xác nhận và check-in

- **Mục tiêu:** lễ tân kiểm soát danh sách đến khám và tình trạng tiếp nhận.
- **Vai trò:** RECEPTIONIST thực hiện; DOCTOR xem hàng đợi của mình;
  PATIENT xem trạng thái lịch của mình; ADMIN giám sát.
- **Chức năng con:** xác nhận lịch, check-in, đánh dấu vắng; ghi người và thời điểm thao tác.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** chuyển trạng thái theo sơ đồ được chấp thuận trong API contract;
  không check-in lịch hủy; check-in lặp không tạo lượt khám thứ hai;
  cập nhật đồng thời phát hiện xung đột thay vì ghi đè. Confirm trước start, check-in cùng ngày Việt Nam
  và trước end, no-show sau end. Check-in lặp với expectedVersion không lớn hơn version hiện tại là no-op; version tương lai vẫn 409.

## FR-09 — Hồ sơ khám

- **Mục tiêu:** ghi nhận nội dung khám gắn với một lượt tiếp nhận.
- **Vai trò:** DOCTOR được phân công tạo/sửa/hoàn tất/công bố; PATIENT đọc bản đã hoàn tất và công bố của mình;
  RECEPTIONIST chỉ xem trạng thái vận hành; ADMIN xem metadata phục vụ vận hành/audit.
- **Chức năng con:** tạo hồ sơ từ lịch đã check-in; lưu triệu chứng, chẩn đoán, ghi chú;
  lưu nháp và hoàn tất; liên kết bác sĩ, bệnh nhân và lịch hẹn.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** mỗi lịch hẹn tối đa một hồ sơ khám; không khám lịch của bác sĩ khác;
  bản hoàn tất không được sửa trực tiếp; điều chỉnh sau hoàn tất cần quy trình/audit riêng;
  payload phải kiểm tra độ dài và trường bắt buộc trước khi hoàn tất.

## FR-10 — Lịch sử khám

**Thay đổi policy D11 so với SRS/D10:** PATIENT chỉ đọc nội dung hồ sơ của mình sau
khi hồ sơ đã hoàn tất và được công bố riêng bởi DOCTOR được phân công. Hoàn tất
không tự công bố. Policy áp dụng cho cả GET hồ sơ, lookup theo appointment và lịch sử.
BE triển khai phạm vi bác sĩ chỉ xem lượt do chính mình được phân công. Công bố lặp
với version hiện tại trả kết quả đã công bố, version cũ trả 409. Hồ sơ cũ chưa có
metadata công bố không được PATIENT đọc. V10 của QA backfill riêng các hồ sơ D10
đã hoàn tất hợp lệ để bảo toàn quyền đọc cũ, dùng thời điểm/người hoàn tất làm metadata
công bố lịch sử và giữ version, nội dung, timestamps cũ. Các hồ sơ hoàn tất sau V10
vẫn phải được công bố riêng. Mapping công bố theo V10 do Database/QA sở hữu.

- **Mục tiêu:** tra cứu các lượt khám trước theo quyền truy cập.
- **Vai trò:** PATIENT xem lịch sử bản thân; DOCTOR chỉ xem các lượt chính mình được phân công; RECEPTIONIST/ADMIN xem metadata vận hành, không tự động xem nội dung lâm sàng.
- **Chức năng con:** danh sách theo thời gian, phân trang/lọc; xem chi tiết hồ sơ hoàn tất
  và đơn thuốc mô phỏng theo quyền; trả trường dữ liệu khác nhau theo vai trò.
- **Ưu tiên:** P0.
- **Hành vi / nghiệm thu hiện hành:** kết quả đúng bệnh nhân, thứ tự thời gian ổn định;
  không lộ bản nháp cho PATIENT; không thể đổi patientId để xem lịch sử người khác.

## FR-11 — Đơn thuốc mô phỏng

- **Mục tiêu:** mô phỏng ghi nhận chỉ định thuốc trong phạm vi đồ án.
- **Vai trò:** DOCTOR được phân công lập/sửa bản nháp; PATIENT xem đơn thuộc hồ sơ COMPLETED và đã công bố của mình.
- **Chức năng con:** thêm thuốc, liều, tần suất, số ngày và hướng dẫn;
  liên kết hồ sơ khám; khóa sửa khi hồ sơ hoàn tất; hiển thị nhãn mô phỏng.
- **Ưu tiên:** P1.
- **Hành vi / nghiệm thu hiện hành:** số lượng/số ngày hợp lệ; đơn phải thuộc lượt khám của bác sĩ;
  API không bán thuốc, không trừ kho, không phát hành đơn điện tử pháp lý;
  không có tư vấn kê đơn tự động.

## FR-12 — Dashboard

- **Mục tiêu:** cung cấp số liệu vận hành theo vai trò.
- **Vai trò:** ADMIN xem toàn phòng khám; RECEPTIONIST xem vận hành trong khoảng ngày được chọn;
  DOCTOR xem lịch/khám của mình; PATIENT dùng danh sách lịch riêng thay dashboard quản trị.
- **Chức năng con:** số lịch theo trạng thái; lượt check-in/hoàn tất; tổng bệnh nhân trong phạm vi;
  bộ lọc khoảng thời gian; không có doanh thu thanh toán trong phạm vi hiện tại.
- **Ưu tiên:** P1.
- **Hành vi / nghiệm thu hiện hành:** số đếm đối chiếu được với dữ liệu nguồn cùng múi giờ và khoảng thời gian;
  bác sĩ không xem số liệu của bác sĩ khác; không đưa thông tin nhạy cảm vào thẻ tổng hợp.

## FR-13 — Thông báo

- **Mục tiêu:** người dùng nhận biết các thay đổi quan trọng của lịch khám.
- **Vai trò:** PATIENT và DOCTOR nhận thông báo liên quan; RECEPTIONIST/ADMIN nhận theo nghiệp vụ.
  Baseline D13 chỉ tự phát cho PATIENT/DOCTOR hợp lệ có liên kết, chưa phát hàng loạt
  cho ADMIN/RECEPTIONIST khi chưa có quy tắc người nhận xác định.
- **Chức năng con:** thông báo trong ứng dụng khi tạo/đổi/hủy/xác nhận lịch;
  danh sách phân trang; đếm chưa đọc; đánh dấu đã đọc theo người nhận.
  Email/SMS/push và nhắc lịch theo giờ là mở rộng cần chốt kênh, chi phí và lịch chạy.
- **Ưu tiên:** P2.
- **Hành vi / nghiệm thu hiện hành:** chỉ người nhận đọc/cập nhật được thông báo; retry không tạo bản trùng;
  giao dịch đặt lịch thất bại không sinh thông báo thành công; không chứa chẩn đoán trong tiêu đề.

## FR-14 — Báo cáo và audit log

- **Mục tiêu:** tổng hợp hoạt động và truy vết thao tác quan trọng.
- **Vai trò:** ADMIN xem báo cáo/audit; RECEPTIONIST chỉ xem báo cáo tiếp nhận;
  DOCTOR xem thống kê cá nhân khi được cho phép; PATIENT không truy cập audit hệ thống.
- **Chức năng con:** báo cáo lượt khám theo ngày/chuyên khoa/bác sĩ/trạng thái;
  audit success hooks đăng ký LOCAL/Google, cập nhật profile, lịch, check-in, hoàn tất/công bố hồ sơ; lọc theo người/thời gian/hành động.
  DB hỗ trợ SUCCESS/DENIED/FAILED nhưng chưa tự audit mọi request lỗi hoặc failed login.
- **Ưu tiên:** P1.
- **Hành vi / nghiệm thu hiện hành:** audit ghi actor, thời điểm UTC, loại đối tượng, id, hành động và kết quả;
  không ghi mật khẩu, token, payload hồ sơ lâm sàng hoặc thông tin kết nối;
  audit không có API sửa/xóa cho người dùng; số liệu báo cáo khớp dashboard theo cùng bộ lọc.
  CSV/export và thời hạn lưu dữ liệu cần thống nhất riêng trước khi bổ sung.

## Mở rộng tương lai — FR-15: QR thanh toán

**Ngoài phạm vi D01–D15, không triển khai.** Chỉ ghi nhận ý tưởng tạo QR thanh toán,
đối soát và trạng thái thanh toán ở giai đoạn sau. Không tạo endpoint, bảng thanh toán,
tích hợp ngân hàng hoặc logic doanh thu trong D01. FR-15 không phải điều kiện nghiệm thu D01–D15.

## PLANNED và giới hạn bàn giao

FR-16 Backend catalog được triển khai tại S4-03; chưa nghiệm thu full Frontend integration. FR-15/17/18 đã được duyệt thiết kế; S4-04-A bổ sung checkout foundation, chưa có thanh toán/hoàn tiền/billing. FR-19–FR-26 vẫn chưa được phê duyệt/triển khai.
Correction hồ sơ hoàn tất, retention audit, CSV/export, email/SMS/push và nhắc lịch tự động còn PLANNED.
[SCHEMA_REVIEW_D01](../SCHEMA_REVIEW_D01.md) giữ review lịch sử; schema hiện hành là
[DATABASE_DESIGN V16](../database/DATABASE_DESIGN.md), payload/quyền/error/pagination là
[API_CONTRACT](../API_CONTRACT.md). Không dùng các câu hỏi cũ về JWT/slot/status làm blocker hiện tại.

Kết quả tích hợp **FIX-07C + FIX-07D (Backend & Frontend)** thực thi trên MySQL **8.4.13** cô lập (Backend/migrations không đổi từ `0a2f01f`): local Unit/H2 **464**, MySQL **318**,
Backend build **PASS**, Vitest **369**, default Playwright **12** (gồm `doctor-deactivation.mock.spec.ts` DC16 và `patients.mock.spec.ts` PD17–PD23), Google mock Playwright **20**,
Frontend lint/format/build **PASS** (0 fail, 0 skipped; counts theo lần chạy).
Remote CI (`ClinicOS — Continuous Integration`, 5 jobs: Backend — Unit & Integration Tests, Database — MySQL & Flyway Validation, Frontend — Quality & Build, E2E — Playwright Tests, Security — Secrets & Dependency Scanning) xác minh sau khi push; không thay remote count bằng local count và không suy ra branch protection đã bật.
Manual MG01–MG13 báo cáo PASS có giới hạn MG12; isolated Docker 4-tier E2E báo cáo PASS, không chứng nhận production.
FIX-05 = Trusted Proxy/Nginx/Rate Limiting/Bucket Capacity; FIX-06 = MySQL/Playwright CI; FIX-07C = Doctor Deactivation Protection; FIX-07D = Patient Duplicate Warning.

FIX-08 hoặc production-release gates: limiter in-memory theo instance, capacity fail-closed;
trusted loopback không chống local process không đáng tin; production bind/firewall chưa xác minh;
Google thật qua Nginx chưa xác minh; direct browser storage inspection MG12 và historical LOCAL
auto-link inventory chưa hoàn tất. Các giới hạn này không được đổi nhãn thành production VERIFIED.

## FR-16 — Medical Services & Pricing / S4-03 Backend

IMPLEMENTED trong phạm vi Backend: catalog code/name/specialty, giá và cọc VND,
slot 15/30/60, active flag, optimistic version. POST/PATCH ADMIN; GET bốn role,
DOCTOR/PATIENT active-only. Money string strict, deposit≤price, effective PATCH validation,
specialty active guard và deterministic MySQL concurrency tests. Targeted HTTP/H2/MySQL PASS.
Không seed giá giả; V15 thêm bảng độc lập, bảo toàn dữ liệu V1–V14.
Chưa triển khai Frontend trong package này, appointment snapshot, checkout, giữ chỗ thanh toán,
payOS/webhook, hoàn tiền, billing hoặc financial reporting. Không thay đổi booking baseline.
Production và historical account inventory vẫn PENDING.

## S4-04-A — Appointment checkout foundation (Backend/DB)

IMPLEMENTED: service checkout, immutable BIGINT VND snapshots, financial owner snapshot,
zero-deposit PENDING, positive-deposit AWAITING_PAYMENT hold 10 phút, exact-boundary expiration,
idempotent replay, slot reclaim, ownership và lifecycle/concurrency guards. V16 chỉ bổ sung
appointment metadata; không giả financial data cho legacy records.

`CLINICOS_CHECKOUT_ENABLED=false` mặc định giữ legacy booking. Bật rõ ràng trong development/QA
mới cho tạo checkout và chặn legacy booking mới; authorized legacy replay vẫn được phép.
Production/unknown profiles fail closed nếu cố bật; expiration vẫn chạy khi creation gate tắt.

Phạm vi này không triển khai Frontend, provider/payOS, webhook, settlement, refunds, billing,
financial reporting hoặc V17. Không phải full FR-15/16/17/18 acceptance và không production-ready.
Payment persistence thuộc S4-05 chưa triển khai. Các đoạn S4-03 phía trên mô tả giới hạn package
lịch sử; contract hiện hành xem [API](../API_CONTRACT.md#s4-04-a--appointment-checkout-foundation).
Production gates và historical account inventory vẫn PENDING.

## S4-05-A — Payment engine implementation scope

Assigned Backend/DB scope: V17 payment orders, immutable verified cash receipts, durable webhook inbox,
MOCK/PAYOS provider adapters, asynchronous leased operations and recovery, exact-deposit settlement,
snapshot financial-owner reads, ADMIN reconciliation and review queue. This supersedes historical
S4-04 statements that payment persistence is not implemented; it does not approve other roadmap work.

Payment PAID means an exact verified deposit applied before the original ten-minute cutoff; appointment
becomes PENDING. Wrong/partial/extra/late money remains receipt evidence and review metadata; no automatic
partial aggregation, refund, appointment revival or confirmation. Replays never extend a hold or change price.
Existing foundation holds have no backfilled order and cannot be used for payment. Financial ownership
and payment notification recipients remain tied to the original owner snapshot after patient relinking.

Mock is explicit DEV/QA/test only, uses synthetic non-bank QR text and no public credit endpoint.
Live payment defaults disabled. SDK/stub and isolated database tests do not constitute real bank or payOS
acceptance. Live payOS Acceptance **PENDING**; Production Acceptance **PENDING**; Frontend integration and
cross review require the assigned reviewer. Refund/Billing belong to S4-06 and are not implemented here.

## S4-06-A — Refund, billing and financial reports (Backend/DB)

Assigned extension implements V18 and the frozen S4-06 financial APIs: S4-V1 cancellation preview,
atomic cancellation/refund reservation, anchor-safe rescheduling, ADMIN approval/manual verified transfer
completion and REVIEW reservation; terminal SERVICE internal bills; immutable issuance, deposit allocation,
CASH/BANK_MANUAL balance collection; ADMIN financial reports with Vietnamese date boundaries and exact
money aggregation. This supersedes earlier refund/billing deferrals for this Backend/DB package only.

Financial ownership remains the booking snapshot after relinking. Legacy appointments and historical
cancellations without entitlement snapshots are not assigned fabricated charges/refunds. Reports separate
period cash flows/revenue from current held/pending/outstanding/reconciliation balances; MOCK is QA-only.
No automatic bank payout, official tax invoice, medication/insurance/discount/tax billing or S4-07 work.
Frontend integration/cross review belongs to Trang2636. Live payOS Acceptance and Production Acceptance
remain **PENDING**, including outstanding PAYFINAL01/PAYFINAL02 gates; automated evidence cannot close them.
See [financial contract](../API_CONTRACT.md#s4-06-a--refund-internal-billing-and-financial-reporting).
