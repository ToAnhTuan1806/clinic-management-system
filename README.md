# ClinicOS — Clinic Management System

Hệ thống quản lý phòng khám đơn chi nhánh (**ClinicOS**), xây dựng theo kiến trúc **modular monolith** (Spring Boot Backend, React/TypeScript Frontend, MySQL 8.4 + Flyway), hỗ trợ các luồng vận hành phòng khám trong baseline hiện tại với phân quyền 4 vai trò (`ADMIN`, `RECEPTIONIST`, `DOCTOR`, `PATIENT`), bảo mật đa tầng và kiểm thử/CI tự động.

---

## 1. Tổng quan dự án

### 1.1. Vai trò trong hệ thống

- **`ADMIN`** — Quản trị danh mục chuyên khoa/bác sĩ, quản lý bệnh nhân, lịch làm việc, theo dõi tổng quan, báo cáo lượt khám và nhật ký kiểm toán.
- **`RECEPTIONIST`** — Quản lý hồ sơ bệnh nhân hành chính, lập lịch làm việc, đặt/đổi/hủy lịch tại quầy, xác nhận lịch, check-in và đánh dấu vắng mặt.
- **`DOCTOR`** — Xem lịch phân công, thực hiện khám bệnh, kê đơn thuốc mô phỏng, hoàn tất và công bố hồ sơ khám cho bệnh nhân, xem lịch sử khám trong phạm vi phân công.
- **`PATIENT`** — Đăng ký/đăng nhập (Local hoặc Google Sign-In), quản lý hồ sơ cá nhân, đặt/đổi/hủy lịch khám của mình, xem thông báo và tra cứu lịch sử khám đã được công bố.

### 1.2. Phạm vi đã triển khai (Baseline hiện tại)

- **Nghiệp vụ cốt lõi (FR-01 → FR-14):**
  - **FR-01 / FR-02:** Xác thực JWT stateless (`HS256`, lưu trong JS memory ở Frontend, không dùng cookie/`localStorage`; Backend kiểm tra trạng thái `ACTIVE` từ DB mỗi request), phân quyền 4 vai trò và quản lý hồ sơ cá nhân (`/api/v1/auth/*`, `/api/v1/me/profile`).
  - **FR-03 / FR-04:** Quản lý Chuyên khoa & Bác sĩ (`/api/v1/specialties`, `/api/v1/doctors`, `/api/v1/doctors/eligible-users`).
  - **FR-05:** Quản lý Bệnh nhân hành chính & hồ sơ liên kết (`/api/v1/patients`, `/api/v1/me/patient-profile`).
  - **FR-06:** Lịch làm việc bác sĩ & sinh khung giờ trống theo ca (`/api/v1/doctor-schedules`, `/api/v1/doctors/{id}/schedule-slots`).
  - **FR-07:** Đặt lịch, đổi giờ nguyên tử và hủy lịch (`/api/v1/appointments`, `PATCH /slot`, `POST /cancellation`).
  - **FR-08:** Tiếp đón tại quầy: xác nhận lịch, check-in đúng ngày khám theo giờ Việt Nam (`Asia/Ho_Chi_Minh`, idempotent), đánh dấu vắng mặt (`/confirmation`, `/check-in`, `/no-show`).
  - **FR-09 / FR-10:** Hồ sơ khám (tạo từ lịch `CHECKED_IN`, lưu nháp, hoàn tất, công bố có kiểm soát cho bệnh nhân) & lịch sử khám phân trang theo quyền (`/api/v1/medical-records/*`, `/api/v1/patients/{id}/medical-history`).
  - **FR-11:** Đơn thuốc mô phỏng (`simulation: true`) gắn 1-1 với hồ sơ khám, khóa sửa sau khi hoàn tất (`/api/v1/medical-records/{id}/prescription`).
  - **FR-12 / FR-13:** Dashboard vận hành theo vai trò (`GET /api/v1/dashboard/summary`) & Trung tâm thông báo trong ứng dụng (`GET /api/v1/notifications`, `PATCH /api/v1/notifications/{id}/read`).
  - **FR-14:** Báo cáo lượt khám tổng hợp tại DB theo ngày/bác sĩ/chuyên khoa/trạng thái (`GET /api/v1/reports/visits`) & Nhật ký kiểm toán append-only chỉ đọc cho `ADMIN` (`GET /api/v1/audit-logs`).
- **Google OAuth (`PATIENT`-only):** Đăng nhập/đăng ký nhanh bằng Google Identity Services (`POST /api/v1/auth/google`, Flyway `V14`), xác thực ID Token `RS256` qua Google JWKS tại Backend, không tự động liên kết email trùng tài khoản `LOCAL` chưa liên kết.
- **Bảo vệ đồng thời khi đặt/đổi/hủy lịch (Appointment Concurrency Protection):** Chống double-booking đa tầng, idempotency qua `requestKey`, khóa/kiểm soát xung đột đồng thời và trả lỗi chuẩn `409 Conflict` khi slot đã bị chiếm hoặc trạng thái đổi đồng thời.
- **Security Hardening:**
  - `BCryptPasswordEncoder(12)` + dummy-hash equalization chống timing attack; tắt stacktrace và SQL bind/error logs; phản hồi lỗi chuẩn RFC 9457 Problem Details; chống IDOR/BOLA theo vai trò và quyền sở hữu.
  - `AuthRateLimitFilter` giới hạn tốc độ cố định theo cửa sổ cho `POST /api/v1/auth/login`, `POST /api/v1/auth/google` và `POST /api/v1/auth/register` với cơ chế fail-closed có giới hạn bucket (`10,000` buckets), trả `429 Too Many Requests` + `Retry-After`.
  - Cơ chế trusted proxy theo allowlist tường minh (`ClientIpResolver`, mặc định tắt `TRUSTED_PROXY_ENABLED=false`, không tin forwarded headers ngoài allowlist).
  - Security Headers & CSP theo từng bề mặt (API và giao diện có policy khác nhau) tại Backend (`SecurityConfig`), Frontend (`vite.config.ts`) và mẫu Nginx VPS (`deploy/nginx/clinicos.conf`).
- **Automated QA & CI:** Pipeline GitHub Actions 5 job (`.github/workflows/ci.yml`) gồm Backend unit/H2, MySQL 8.4 integration & Flyway `V1`–`V14` fresh/upgrade (`database/qa/validate_s4_01b.py`), Frontend lint/format/Vitest/build/`npm audit`, Playwright Chromium (default mock + Google OAuth mock) và Security Scans (Gitleaks, Trivy).

**Giới hạn phạm vi & FIX-07C/D:** FR-01–FR-14 có implementation theo source (không tự suy diễn mọi acceptance criterion ngoài phạm vi kiểm thử đã hoàn tất). Hai known gaps trước đây đã được đóng qua FIX-07C và FIX-07D:
- **FR-03 (FIX-07C — Doctor Deactivation Protection):** **Backend & Frontend đã triển khai và xác minh (`PASS`, PR #67 & PR #68)** — chặn vô hiệu hóa bác sĩ (`409 DOCTOR_HAS_ACTIVE_APPOINTMENTS`) khi còn lịch hẹn `CHECKED_IN`/`IN_PROGRESS` hoặc `PENDING`/`CONFIRMED` có `endAt > now`; đồng bộ lock order (`specialty → user → doctor` tại `DoctorService.patch`, tương thích `patient → user → doctor` tại `AppointmentService`, `READ_COMMITTED`); Frontend map lỗi `DOCTOR_HAS_ACTIVE_APPOINTMENTS`, giữ nguyên trạng thái đang hoạt động và cho phép thử lại sau khi xử lý lịch hẹn (DC16).
- **FR-05 (FIX-07D — Advisory Patient Duplicate Warning):** **Backend & Frontend đã triển khai và xác minh** — cảnh báo `409 POSSIBLE_DUPLICATE_PATIENT` (không tiết lộ PII) khi tạo/cập nhật thông tin nhận dạng trùng đồng thời tên (trim/collapse whitespace/Unicode NFC/case-insensitive, giữ dấu tiếng Việt), ngày sinh (`LocalDate`) và SĐT (bỏ khoảng trắng/dấu phân cách, không suy diễn mã quốc gia) với hồ sơ khác (gồm active/inactive); hỗ trợ tùy chọn `acknowledgeDuplicate=true` không bypass hard conflicts/RBAC. Đây là **advisory warning**, không phải race-proof uniqueness protection; đề xuất backlog bổ sung index `(date_of_birth, id)` ở migration tương lai khi dữ liệu lớn.

Đối chiếu `src/app.tsx` và navigation: 14 protected navigation routes hiện đều có page cụ thể;
`ModulePlaceholder` còn là fallback, không được coi là chức năng triển khai nếu route mới rơi vào đó.

**FIX-ID:** **FIX-05** = Trusted Proxy, Nginx, Rate Limiting và Bucket Capacity;
**FIX-06** = MySQL & Playwright CI; **FIX-07C** = FR-03 Doctor Deactivation Protection; **FIX-07D** = FR-05 Patient Duplicate Warning. Không gộp các phạm vi thành cùng một FIX.

### 1.3. Kế hoạch mở rộng (Chưa triển khai)

Các tính năng dưới đây **chưa thuộc baseline hiện tại** và không được triển khai trong phiên bản này:

- **Thanh toán QR / Doanh thu (FR-15):** PLANNED, chưa triển khai. FR-16–FR-26 chưa được phê duyệt/triển khai.
- **AI Assistant / Chatbot hỗ trợ khám hoặc tư vấn:** Chưa triển khai.
- **Đa chi nhánh / tích hợp thanh toán hoặc bảo hiểm bên thứ ba:** Chưa triển khai.

---

## 2. Công nghệ sử dụng

Phiên bản đối chiếu trực tiếp từ mã nguồn và cấu hình dự án:

| Thành phần               | Công nghệ & Phiên bản                                                                                                                                                                                                                                                                                                      |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Backend**              | Java **21**, Spring Boot **4.1.3**, Gradle Wrapper **9.8.1** (xác thực SHA-256), Spring Security & OAuth2 Resource Server (JWT `HS256` + Nimbus `RS256` cho Google ID Token), Spring Data JPA / Hibernate (`ddl-auto: validate`, `open-in-view: false`), Bean Validation, RFC 9457 Problem Details                         |
| **Database & Migration** | MySQL **8.4** (`utf8mb4_0900_ai_ci`, timezone `UTC`), Flyway (**`V1`–`V14`**, `baseline-on-migrate: false`, `clean-disabled: true`)                                                                                                                                                                                        |
| **Frontend**             | Node.js **26.13.1** / npm **11.20.0**, React **19** (`^19.3.1`), TypeScript (`~7.0.2`), Vite **8** (`^8.3.6`, `sourcemap: false`), Tailwind CSS **v4** (`^4.3.5`), shadcn/ui (`^4.23.0`), Radix UI, Lucide React (`^1.77.0`), Motion (`^14.14.0`), React Router (`^8.5.2`), React Hook Form (`^7.92.0`), Axios (`^1.21.1`) |
| **Testing & Quality**    | JUnit 5 (H2 + MySQL integration tag `mysql`), Vitest (`^5.1.1`), Playwright (`^1.65.1`, Chromium), Oxlint (`^1.90.0`), Prettier (`^3.10.1`), Python QA Runner (`database/qa/validate_s4_01b.py`)                                                                                                                           |
| **Infra, Deploy & CI**   | Docker & Docker Compose (`mysql:8.4`), Nginx VPS reverse proxy template (`deploy/nginx/clinicos.conf`), GitHub Actions (`.github/workflows/ci.yml`, `npm audit --audit-level=moderate`, Gitleaks `v8.30.1`, Trivy Action `v0.36.0`)                                                                                        |

---

## 3. Nhóm phát triển & Ghi nhận đóng góp

### Nhóm phát triển hiện tại

- **ToAnhTuan1806** — Maintainer & Full-stack Developer (Backend-focused)
- **Trang2636** — Maintainer & Full-stack Developer (Frontend-focused)

> Cả hai thành viên cùng tham gia phát triển và review trên toàn bộ các mảng **Backend, Frontend, Database, DevOps, QA, Security và Code Review** theo phân công từng task, không phân vai cứng một chiều. Chức danh _Maintainer_ thể hiện trách nhiệm duy trì dự án, không suy diễn cấp quyền trên GitHub.

### Ghi nhận đóng góp lịch sử (Acknowledgements)

- **Quynh181226** — **Historical Contributor**, thành viên đóng góp trong giai đoạn phát triển ban đầu của dự án (hiện tạm ngừng tham gia). Toàn bộ lịch sử Git, commit, Pull Request và ghi nhận đóng góp trước đó được giữ nguyên.

---

## 4. Hướng dẫn khởi chạy Local

### Yêu cầu môi trường

- **Docker Desktop** (chế độ Linux containers) để chạy **MySQL 8.4**.
- **Java 21** (JDK 21) — Gradle chạy qua **Gradle Wrapper 9.8.1** có sẵn trong `backend/`.
- **Node.js 26.13.1** và **npm 11.20.0** (phiên bản kiểm chứng trong CI và local).

> **Lưu ý an toàn:** Không ghi đè các file `.env` / `.env.clinic.local` đang tồn tại, không commit mật khẩu/token thật vào Git, và **không bao giờ** dùng cơ sở dữ liệu production để phát triển hoặc chạy QA.

Mỗi ví dụ bên dưới bắt đầu từ repository root trước khi `cd backend` hoặc `cd frontend`; nếu đã đổi thư mục ở bước trước, trở về root trước khi chạy khối tiếp theo.

### 4.1. Khởi động MySQL 8.4 bằng Docker Compose

Sao chép `.env.example` thành `.env.clinic.local` (chỉ tạo mới nếu chưa có) và điền mật khẩu local cho `CLINIC_MYSQL_ROOT_PASSWORD` và `CLINIC_MYSQL_PASSWORD`:

**Windows PowerShell:**

```powershell
if (-not (Test-Path .env.clinic.local)) { Copy-Item .env.example .env.clinic.local }
# Mở .env.clinic.local để điền mật khẩu local (không commit vào Git)
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local up -d --wait --wait-timeout 180 mysql
```

**Linux / Git Bash:**

```bash
[ -f .env.clinic.local ] || cp .env.example .env.clinic.local
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local up -d --wait --wait-timeout 180 mysql
```

Trước khi chạy, kiểm tra project/volume/port theo [database README](database/README.md); nếu tài nguyên không rõ ownership hoặc port bận, dừng xác minh, không thay thế/xóa.

MySQL lắng nghe trên loopback `127.0.0.1:3307` (database **`clinic_management_db`**, user **`clinic_app`**, timezone `UTC`, collation `utf8mb4_0900_ai_ci`).

### 4.2. Khởi chạy Backend (Spring Boot — cổng `8080`)

Spring Boot không tự đọc file `.env`; truyền biến môi trường trực tiếp từ phiên shell hiện tại.

**Windows PowerShell:**

```powershell
cd backend
$env:DB_URL = "jdbc:mysql://127.0.0.1:3307/clinic_management_db?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC"
$env:DB_USERNAME = "clinic_app"
$env:DB_PASSWORD = "<YOUR_LOCAL_MYSQL_PASSWORD>"
$b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); $env:JWT_SECRET = [Convert]::ToBase64String($b)
$env:JWT_ISSUER = "clinic-management"
$env:CORS_ALLOWED_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
# Tùy chọn nếu bật Google Sign-In local (xem Mục 5):
# $env:GOOGLE_CLIENT_ID = "YOUR_GOOGLE_WEB_CLIENT_ID"
.\gradlew.bat bootRun
```

**Linux / Git Bash** (cần OpenSSL để sinh key dev):

```bash
cd backend
export DB_URL="jdbc:mysql://127.0.0.1:3307/clinic_management_db?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC"
export DB_USERNAME="clinic_app"
export DB_PASSWORD="<YOUR_LOCAL_MYSQL_PASSWORD>"
export JWT_SECRET="$(openssl rand -base64 32)"
export JWT_ISSUER="clinic-management"
export CORS_ALLOWED_ORIGINS="http://localhost:5173,http://127.0.0.1:5173"
sh ./gradlew bootRun
```

Khi khởi động, Flyway tự động chạy migration **`V1`–`V14`** và Hibernate xác thực schema (`ddl-auto: validate`).

Kiểm tra trạng thái Backend qua **Health endpoint**:

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8080/api/v1/health"
# Kết quả kỳ vọng: {"data":{"status":"UP"}}
```

### 4.3. Khởi chạy Frontend (React + Vite — cổng `5173`)

Sao chép `frontend/.env.example` thành `frontend/.env` (không ghi đè file hiện có), cấu hình `VITE_API_BASE_URL=http://localhost:8080`, `VITE_D13_API_READY=true` và các cờ `*_MOCK=false`:

```powershell
cd frontend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# Kiểm tra và cấu hình frontend/.env trước khi chạy
npm ci
npm run dev
```

Mở trình duyệt tại **`http://localhost:5173`**. (Nếu PowerShell chặn thực thi `npm.ps1`, dùng `npm.cmd` / `npx.cmd`.)

### 4.4. Tạo nhanh 4 tài khoản demo (chỉ dùng trên local)

Vì lý do bảo mật (_không hardcode default credentials_), Flyway không tự chèn tài khoản mẫu vào database và API công khai `POST /api/v1/auth/register` chỉ tạo vai trò `PATIENT`. Để thiết lập bộ 4 tài khoản thử nghiệm trên máy local:

| Vai trò                     | Email gợi ý                | Họ tên                 |
| :-------------------------- | :------------------------- | :--------------------- |
| **`ADMIN`** (Quản trị viên) | `admin@clinicos.local`     | Quản trị viên ClinicOS |
| **`RECEPTIONIST`** (Lễ tân) | `reception@clinicos.local` | Lễ tân Nguyễn Lan      |
| **`DOCTOR`** (Bác sĩ)       | `doctor@clinicos.local`    | BS. Trần Minh Khoa     |
| **`PATIENT`** (Bệnh nhân)   | `patient@clinicos.local`   | Nguyễn Văn An          |

1. Đăng ký 4 tài khoản trên tại **`http://localhost:5173/register`** (mật khẩu cục bộ tự chọn từ 12–72 ký tự và tối đa 72 byte UTF-8).
2. Phân quyền 3 tài khoản nhân sự trong MySQL local:

```powershell
# Chỉ local synthetic DB đã xác minh; nhập password qua prompt, không qua command argument.
docker compose -p clinic-management-d01 -f docker-compose.yml --env-file .env.clinic.local exec mysql mysql --user=clinic_app --password --database=clinic_management_db
```

Trong MySQL prompt, chỉ đổi role các tài khoản demo vừa tạo; không dùng trên production:

```sql
UPDATE users SET role='ADMIN' WHERE email='admin@clinicos.local';
UPDATE users SET role='RECEPTIONIST' WHERE email='reception@clinicos.local';
UPDATE users SET role='DOCTOR' WHERE email='doctor@clinicos.local';
exit
```

3. Đăng nhập `admin@clinicos.local` để tạo chuyên khoa, liên kết hồ sơ bác sĩ (`doctor@clinicos.local`), liên kết hồ sơ bệnh nhân (`patient@clinicos.local`) và tạo lịch làm việc trước khi chạy kịch bản demo ở Mục 8.

---

## 5. Cấu hình Google OAuth (PATIENT Sign-In)

ClinicOS hỗ trợ đăng nhập/đăng ký bằng **Google Identity Services** (luồng ID Token xác thực phía Backend qua Google JWKS).

### 5.1. Thiết lập trên Google Cloud Console

1. Tạo hoặc chọn project trên **Google Cloud Console** → **APIs & Services** → **Credentials**.
2. Tạo **OAuth 2.0 Client ID** với loại ứng dụng **Web application**.
3. Khai báo **Authorized JavaScript origins**:
   - Local development: `http://localhost:5173` và/hoặc `http://127.0.0.1:5173`.
   - Production: domain HTTPS thực tế của ứng dụng (ví dụ `https://clinic.example.com`).
4. Lấy **Client ID** công khai (dạng `*.apps.googleusercontent.com`).

> **Không bao giờ** đưa Google Client Secret vào Frontend hoặc bất kỳ biến `VITE_*` nào. Luồng Google Identity Services chỉ sử dụng **Web Client ID** công khai.

### 5.2. Cấu hình biến môi trường (Backend & Frontend)

**Yêu cầu bắt buộc:** `GOOGLE_CLIENT_ID` ở Backend và `VITE_GOOGLE_CLIENT_ID` ở Frontend **phải trùng khớp tuyệt đối** (để claim `aud` trong Google ID Token khớp với cấu hình Backend).

**Backend (Windows PowerShell):**

```powershell
$env:GOOGLE_CLIENT_ID = "YOUR_GOOGLE_WEB_CLIENT_ID"
```

> Lưu ý: Biến `$env:...` trong PowerShell **chỉ tồn tại trong phiên terminal hiện tại và các tiến trình con** (như `.\gradlew.bat bootRun` chạy từ cùng phiên đó). Mở cửa sổ PowerShell mới sẽ cần thiết lập lại.

**Frontend (`frontend/.env`):**

```dotenv
VITE_API_BASE_URL=http://localhost:8080
VITE_AUTH_MOCK=false
VITE_GOOGLE_CLIENT_ID=YOUR_GOOGLE_WEB_CLIENT_ID
```

Nếu `VITE_GOOGLE_CLIENT_ID` để trống hoặc mock auth đang hoạt động (`DEV && VITE_AUTH_MOCK=true`), nút đăng nhập Google sẽ tự động ẩn trên giao diện. Nếu Backend chưa đặt `GOOGLE_CLIENT_ID`, endpoint `POST /api/v1/auth/google` trả `503 GOOGLE_AUTH_NOT_CONFIGURED`.

### 5.3. Quy tắc nghiệp vụ & Trạng thái kiểm chứng

- **Chỉ dành cho `PATIENT`:** Tài khoản vai trò nhân sự (`ADMIN`, `DOCTOR`, `RECEPTIONIST`) bị từ chối với `403 GOOGLE_LOGIN_NOT_ALLOWED`.
- **Không tự động liên kết theo email:** Nếu email Google trùng với một tài khoản `LOCAL` đã tồn tại nhưng chưa liên kết `google_sub`, Backend **không** tự động liên kết mà từ chối với `409 GOOGLE_ACCOUNT_LINK_REQUIRED` để ngăn chiếm đoạt tài khoản.
- **Trạng thái kiểm chứng:** Luồng Google OAuth thật đã được kiểm thử trong **môi trường QA**; luồng **production qua HTTPS + Nginx** hiện ở trạng thái **chờ xác minh (pending verification)** khi triển khai trên VPS thực tế.

---

## 6. Kiểm thử tự động & CI

### Backend

- **Unit & H2 Integration** (không cần MySQL; bao gồm `AuthRateLimitAndHeadersIntegrationTest` và Google OAuth unit/HTTP tests):
  ```powershell
  cd backend
  .\gradlew.bat --no-daemon test build
  ```
- **MySQL 8.4 Integration & Flyway `V1`–`V14` Fresh/Upgrade (cô lập hoàn toàn qua QA Runner):**
  ```powershell
  # Từ repository root, sau khi Docker Linux containers sẵn sàng:
  docker info
  docker pull mysql:8.4
  python database/qa/validate_s4_01b.py --task-id S4-01B-FIX-06-CI --mysql-only --cleanup
  ```
  Runner tự tạo container + volume MySQL 8.4 mới trên port loopback ngẫu nhiên với 15 schema `clinic_d02_be_it_*` tách biệt, chạy `gradlew mysqlTest` và chỉ dọn dẹp tài nguyên do chính nó sở hữu. Không chạy `mysqlTest` trỏ vào `clinic_management_db` hoặc DB production.

### Frontend

```powershell
cd frontend
npm ci
npm run lint
npm run format:check
npm run test
npm run build
npm audit --audit-level=moderate
npx --no-install playwright install --with-deps chromium
npm run test:e2e:mock
npx --no-install playwright test -c playwright.google-auth.config.ts
```

Chi tiết kiến trúc Frontend, các cờ `VITE_*` và phân biệt kiểm thử mock/real xem tại [frontend/README.md](frontend/README.md).

### GitHub Actions CI — `ClinicOS — Continuous Integration` (`.github/workflows/ci.yml`)

Chạy tự động trên `pull_request` (`dev`, `main`) và `push` (`dev`, `main`, `feature/**`) với 5 job:

1. `backend` (*Backend — Unit & Integration Tests*) — Java 21 unit & H2 integration + build.
2. `mysql-integration` (*Database — MySQL & Flyway Validation*) — MySQL 8.4 runner self-checks + full `mysqlTest` & Flyway `V1`–`V14` fresh/upgrade.
3. `frontend` (*Frontend — Quality & Build*) — Node 26.13.1 `npm ci`, `lint`, `test`, `build`, `format:check`, `npm audit --audit-level=moderate`.
4. `playwright` (*E2E — Playwright Tests*) — Chromium default mock suite (`npm run test:e2e:mock`) + Google OAuth mock suite (`playwright.google-auth.config.ts`).
5. `security` (*Security — Secrets & Dependency Scanning*) — Gitleaks (`v8.30.1`, toàn bộ Git history) + Trivy filesystem scan (`HIGH,CRITICAL`).

---

## 7. Triển khai Production (VPS + Nginx) — Hướng dẫn & Pending Verification

> **Trạng thái xác minh:** Mục này là **hướng dẫn triển khai mục tiêu (deployment instruction)** đối chiếu từ [deploy/nginx/clinicos.conf](deploy/nginx/clinicos.conf) và [backend/src/main/resources/application.yml](backend/src/main/resources/application.yml). **Chưa có bằng chứng runtime trên VPS thực tế — trạng thái: PENDING VERIFICATION** (bao gồm TLS/HTTPS, trusted proxy thực tế và Google OAuth qua Nginx). Không coi môi trường Docker bridge QA là cấu hình production.

### 7.1. Topology mục tiêu (cùng một VPS)

```text
Client (HTTPS :443) ──▶ Nginx Reverse Proxy ──▶ Spring Boot (127.0.0.1:8080) ──▶ MySQL 8.4
```

- **Cô lập cổng Backend:** Backend chỉ lắng nghe trên loopback `127.0.0.1:8080` và chặn hoàn toàn cổng `8080` khỏi mọi network interface công cộng bằng firewall.
- **Biến `SERVER_ADDRESS`:** Trong `application.yml`, chỉ khai báo `server.port: ${SERVER_PORT:8080}` và không hardcode `server.address`; Spring Boot tự động bind biến môi trường `SERVER_ADDRESS` vào thuộc tính `server.address` theo cơ chế relaxed binding. Do đó, triển khai production **bắt buộc** đặt `SERVER_ADDRESS=127.0.0.1` trong môi trường dịch vụ (nếu bỏ trống, Tomcat sẽ lắng nghe trên mọi interface).
- **Explicit Trusted Proxy Allowlist:**
  - Trong `application.yml`, `TRUSTED_PROXY_ENABLED` mặc định là **`false`** và `TRUSTED_PROXY_ADDRESSES` mặc định **trống** (Backend chỉ dùng `remoteAddr` trực tiếp và bỏ qua mọi forwarded header).
  - Khi chạy sau Nginx trên cùng VPS, bật tường minh `TRUSTED_PROXY_ENABLED=true` và `TRUSTED_PROXY_ADDRESSES=127.0.0.1` (chỉ thêm `::1` nếu Nginx kết nối qua IPv6 loopback; `ClientIpResolver` chỉ chấp nhận danh sách IPv4/IPv6 literal, từ chối wildcard `*` hoặc CIDR `/`).
  - Nếu về sau bổ sung CDN/Cloudflare/Load Balancer phía trước Nginx, cần thiết kế chính sách `set_real_ip_from` riêng thay vì giữ nguyên cấu hình single-hop.

### 7.2. Ví dụ biến môi trường Backend mục tiêu (cùng VPS)

```dotenv
SERVER_ADDRESS=127.0.0.1
SERVER_PORT=8080
TRUSTED_PROXY_ENABLED=true
TRUSTED_PROXY_ADDRESSES=127.0.0.1
```

Kèm các biến bắt buộc của ứng dụng (cấp qua secret manager hoặc service environment an toàn, không lưu trong Git): `DB_URL`, `DB_USERNAME`, `DB_PASSWORD`, `JWT_SECRET` (Base64 >= 32 bytes ngẫu nhiên), `JWT_ISSUER`, `CORS_ALLOWED_ORIGINS` (domain HTTPS thực tế) và `GOOGLE_CLIENT_ID` (nếu bật Google Sign-In).

### 7.3. Cấu hình Nginx & Bảo mật (`deploy/nginx/clinicos.conf`)

- **TLS & Redirect:** Chuyển hướng HTTP `:80` → HTTPS `:443`, dùng chứng chỉ TLS (ví dụ Certbot / Let's Encrypt), `TLSv1.2` / `TLSv1.3`, `server_tokens off`, `Strict-Transport-Security`.
- **Single-hop IP Overwrite:** Nginx ghi đè `X-Real-IP $remote_addr` và `X-Forwarded-For $remote_addr`, đồng thời xóa rỗng `Forwarded` và `X-Forwarded-Host` do client gửi lên để chống giả mạo IP.
- **Google CSP & Security Headers:**
  - `Content-Security-Policy` cho phép tải Google Identity Services (`script-src 'self' https://accounts.google.com/gsi/client`, `style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style`, `img-src 'self' data: https://*.googleusercontent.com`, `connect-src 'self' https://accounts.google.com/gsi/`, `frame-src https://accounts.google.com/gsi/`, `object-src 'none'`, `frame-ancestors 'none'`).
  - Đầy đủ `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`, chặn dotfiles (trừ `.well-known`) và file `.map`.
- **Rate Limiting hai tầng & HTTP 429:**
  - **Nginx:** `clinicos_auth` (`10r/m`, `burst=5 nodelay`) cho `/api/v1/auth/(login|register|google)(/|$)` và `clinicos_api` (`60r/m`, `burst=30 nodelay`) cho `/api/`. Khi chạm ngưỡng, Nginx trả `429` theo định dạng `application/problem+json` qua `@rate_limited_auth` (`Retry-After: 6`) và `@rate_limited_api` (`Retry-After: 1`) kèm đầy đủ security headers. `proxy_intercept_errors` giữ ở mặc định (`off`) để các phản hồi `429` từ Backend đi thẳng tới client không bị ghi đè.
  - **Backend (`AuthRateLimitFilter`):** Bảo vệ `POST /api/v1/auth/login`, `/api/v1/auth/google` (mặc định `RATE_LIMIT_LOGIN_MAX=10`, quota chung login/Google) và `/api/v1/auth/register` (`RATE_LIMIT_REGISTER_MAX=5`) trong cửa sổ `RATE_LIMIT_WINDOW_SECONDS=60`, trả `429 Too Many Requests` + `Retry-After` + RFC 9457 Problem Details.

---

## 8. Kịch bản Demo (4 vai trò)

1. **ADMIN — Quản trị danh mục & lịch làm việc:** Đăng nhập `ADMIN` → xem **Tổng quan** (`/dashboard`), quản lý **Chuyên khoa** (`/specialties`), **Bác sĩ** (`/doctors`) và tạo **Lịch làm việc** (`/schedules`).
2. **PATIENT — Đặt lịch khám:** Đăng ký/đăng nhập `PATIENT` (Local hoặc Google Sign-In) → kiểm tra **Hồ sơ cá nhân** (`/profile`) → vào **Đặt lịch khám** (`/booking`) chọn bác sĩ & khung giờ trống → đặt lịch thành công (`/appointments`, trạng thái `PENDING`).
3. **RECEPTIONIST — Tiếp đón & Check-in:** Đăng nhập `RECEPTIONIST` → mở **Tiếp đón** (`/reception/appointments`) → xác nhận lịch (`PENDING` → `CONFIRMED`) → check-in (`CONFIRMED` → `CHECKED_IN`) và kiểm tra trạng thái lịch. Notification tự phát chỉ gửi tới PATIENT/DOCTOR ACTIVE có liên kết, không broadcast lễ tân/admin.
4. **DOCTOR — Khám bệnh, kê đơn mô phỏng & công bố:** Đăng nhập `DOCTOR` → mở **Khám bệnh** (`/medical-records`) → tạo hồ sơ từ lịch `CHECKED_IN` (`IN_PROGRESS`) → nhập thông tin lâm sàng → kê **Đơn thuốc mô phỏng** (`simulation: true`) → **Hoàn tất hồ sơ** (`COMPLETED`, khóa sửa đơn thuốc) → **Công bố hồ sơ** (`release`).
5. **PATIENT — Tra cứu lịch sử sau công bố:** Quay lại `PATIENT` → mở **Lịch sử khám** (`/medical-history`) → xem hồ sơ và đơn thuốc mô phỏng đã công bố (bản nháp chưa công bố không hiển thị).
6. **ADMIN — Báo cáo & Nhật ký kiểm toán:** Mở **Báo cáo** (`/reports`) đối chiếu số liệu theo ngày/bác sĩ/chuyên khoa/trạng thái; mở **Nhật ký kiểm toán** (`/audit-logs`) truy vết chuỗi sự kiện chỉ đọc, không lộ dữ liệu nhạy cảm.

---

### Evidence và các mục còn pending

Kết quả tích hợp **FIX-07C + FIX-07D (Backend & Frontend)** thực thi trên baseline tích hợp `a5aceac` (MySQL **8.4.13** cô lập, Backend/migrations không đổi từ `0a2f01f`):
local Unit/H2 **464**, MySQL **318**, Backend build **PASS**, Vitest **369**,
default Playwright **12** (gồm `doctor-deactivation.mock.spec.ts` DC16 và `patients.mock.spec.ts` PD17–PD23), Google mock Playwright **20**, Frontend lint/format/build **PASS**
(0 fail, 0 skipped; counts theo lần chạy, không cố định).
Remote CI (`ClinicOS — Continuous Integration`) cần xác minh sau khi push;
remote Unit/H2 count không được thay bằng local count. Manual MG01–MG13 báo cáo PASS có giới hạn MG12;
isolated Docker 4-tier E2E báo cáo PASS, không chứng nhận production.

**PENDING:** production bind/firewall/TLS, Google OAuth thật qua Nginx, historical LOCAL account
(auto-link) inventory và direct browser storage inspection MG12. Cần FIX-08/release verification riêng.
Limiter in-memory theo instance, MAX_BUCKETS 10.000 và fail-closed khi capacity đầy;
trust loopback không chống local process không đáng tin. Retry-After chỉ gợi ý thời gian chờ,
không bảo đảm lần tiếp theo thành công; CORS Backend chưa expose header này cross-origin.
Không suy ra branch protection hoặc cancellation cleanup đã được xác minh từ workflow YAML.

## 9. Tài liệu liên quan

- Quy chuẩn vận hành & AI Agents: [AGENTS.md](AGENTS.md)
- Phạm vi chức năng: [docs/requirements/FEATURE_SCOPE.md](docs/requirements/FEATURE_SCOPE.md)
- Hợp đồng API: [docs/API_CONTRACT.md](docs/API_CONTRACT.md)
- Thiết kế cơ sở dữ liệu: [docs/database/DATABASE_DESIGN.md](docs/database/DATABASE_DESIGN.md)
- Hướng dẫn Backend: [backend/README.md](backend/README.md)
- Hướng dẫn Frontend: [frontend/README.md](frontend/README.md)
- Kiểm thử & QA Database: [database/README.md](database/README.md)
- Mẫu cấu hình Nginx VPS: [deploy/nginx/clinicos.conf](deploy/nginx/clinicos.conf)
