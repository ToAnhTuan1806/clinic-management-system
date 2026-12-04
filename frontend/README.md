# ClinicOS Frontend

Ứng dụng web một trang (SPA) của **ClinicOS**, xây dựng bằng **React 19**, **TypeScript**, **Vite 8**, **Tailwind CSS v4**, **shadcn/ui**, **React Router**, **React Hook Form** và **Axios**.

Môi trường đã kiểm chứng trong CI và local: **Node.js 26.13.1**, **npm 11.20.0**.

---

## 1. Cấu trúc ứng dụng

```text
frontend/
├── .env.example                       # Mẫu biến môi trường (không chứa secrets)
├── package.json                       # Scripts và dependencies
├── vite.config.ts                     # Alias @/*, build (sourcemap: false), CSP/Security Headers, proxy /api
├── playwright.config.ts               # Default Playwright mock suite (cổng 5174, **/*.spec.ts)
├── playwright.google-auth.config.ts   # Google OAuth Playwright mock suite (cổng 5182, **/google-auth.google.ts)
├── src/
│   ├── app.tsx                        # Khai báo routes, lazy pages, ProtectedRoute/RoleGuard, RouteEffects
│   ├── main.tsx                       # Entrypoint & AppErrorBoundary
│   ├── auth/                          # AuthProvider, session-store (in-memory), guards, Axios interceptors, Google config
│   ├── lib/                           # api-client, navigation/role policy, theme-context, utils
│   ├── components/                    # Layout (MainLayout, Header, Sidebar, NotificationCenter), auth & shadcn/ui
│   ├── pages/                         # Các màn hình FR-01 → FR-14, login/register, forbidden, not-found
│   ├── directory/                     # Bác sĩ & Chuyên khoa (FR-03/FR-04)
│   ├── profile/                       # Hồ sơ cá nhân (FR-02)
│   ├── patient/                       # Quản lý bệnh nhân hành chính (FR-05)
│   ├── schedule/                      # Lịch làm việc bác sĩ & slot (FR-06)
│   ├── booking/                       # Đặt/đổi/hủy lịch & tiếp đón (FR-07/FR-08)
│   ├── examination/                   # Không gian khám bệnh (FR-09)
│   ├── history/                       # Lịch sử khám & công bố hồ sơ (FR-10)
│   ├── prescription/                  # Đơn thuốc mô phỏng (FR-11)
│   ├── operations/                    # Dashboard summary & Trung tâm thông báo (FR-12/FR-13)
│   ├── reports/                       # Báo cáo lượt khám & Nhật ký kiểm toán (FR-14)
│   └── testing/                       # Mock adapters/contracts chỉ dùng ở chế độ DEV/QA
├── tests/
│   ├── *.test.ts                      # Vitest unit, contract & mock tests (18 files)
│   ├── e2e/                           # Playwright mock specs (*.spec.ts, google-auth.google.ts) & historical real runners
│   └── runtime/                       # Host/fixture PowerShell helpers lịch sử cho QA
└── docs/                              # Design system, third-party notices & bằng chứng QA lịch sử
```

Alias `@/*` ánh xạ tới `src/*` đồng bộ giữa TypeScript và Vite. Khi triển khai production SPA cần cấu hình fallback về `index.html` (đã có trong [../deploy/nginx/clinicos.conf](../deploy/nginx/clinicos.conf)).

---

## 2. Routes & Phân quyền theo vai trò

Phân tuyến được điều phối thống nhất bởi `src/app.tsx` và `src/lib/navigation.ts`. Guard phía Frontend chỉ hỗ trợ điều hướng UX và **không thay thế** kiểm tra RBAC/ownership tại Backend.

### Public routes (`PublicAuthRoute`)

| Route       | Mục đích                                                                           |
| :---------- | :--------------------------------------------------------------------------------- |
| `/login`    | Đăng nhập bằng Email/Mật khẩu và nút Google Sign-In (`PATIENT`, nếu bật)           |
| `/register` | Đăng ký tài khoản `PATIENT` (không có role picker) và nút Google Sign-In (nếu bật) |

### Điều hướng mặc định sau đăng nhập (`HomeRedirect` tại `/`)

- `PATIENT` → `/booking`
- `ADMIN`, `DOCTOR`, `RECEPTIONIST` → `/dashboard`

### Protected routes (`ProtectedRoute` + `RoleGuard`)

| Route                     | Vai trò được phép                            | Ghi chú                                                                |
| :------------------------ | :------------------------------------------- | :--------------------------------------------------------------------- |
| `/dashboard`              | `ADMIN`, `DOCTOR`, `RECEPTIONIST`            | Tổng quan vận hành (FR-12)                                             |
| `/doctors`                | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Danh mục & quản lý bác sĩ (FR-03; quyền ghi chỉ `ADMIN`)               |
| `/specialties`            | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Danh mục & quản lý chuyên khoa (FR-04; quyền ghi chỉ `ADMIN`)          |
| `/patients`               | `ADMIN`, `RECEPTIONIST`                      | Quản lý hồ sơ bệnh nhân hành chính (FR-05)                             |
| `/schedules`              | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Lịch làm việc bác sĩ & khung giờ (FR-06)                               |
| `/appointments`           | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Danh sách/chi tiết lịch hẹn theo phạm vi từng vai trò (FR-07)          |
| `/booking`                | `PATIENT`, `RECEPTIONIST`                    | Đặt lịch khám mới theo bác sĩ & khung giờ trống (FR-07)                |
| `/reception/appointments` | `RECEPTIONIST`                               | Bàn tiếp đón: xác nhận, check-in, đánh dấu vắng mặt (FR-08)            |
| `/medical-records`        | `DOCTOR`                                     | Không gian khám bệnh & kê đơn mô phỏng (FR-09/FR-11)                   |
| `/medical-history`        | `DOCTOR`, `PATIENT`                          | Lịch sử khám & công bố hồ sơ (FR-10; `PATIENT` chỉ xem bản đã công bố) |
| `/profile`                | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Hồ sơ cá nhân & hồ sơ bệnh nhân liên kết (FR-02/FR-05)                 |
| `/settings`               | `ADMIN`, `DOCTOR`, `RECEPTIONIST`, `PATIENT` | Tùy chỉnh giao diện (Light/Dark/System)                                |
| `/reports`                | `ADMIN`, `DOCTOR`, `RECEPTIONIST`            | Báo cáo lượt khám (FR-14)                                              |
| `/audit-logs`             | `ADMIN`                                      | Nhật ký kiểm toán chỉ đọc (FR-14)                                      |
| `/forbidden`, `*`         | Đã đăng nhập                                 | Màn hình không đủ quyền / 404                                          |

---

Cross-review `src/app.tsx` và `src/lib/navigation.ts`: cả 14 navigation routes trên đều
map tới page cụ thể; không route hiện hành nào rơi vào `ModulePlaceholder`. Component này
chỉ là fallback, không phải bằng chứng một màn hình mới đã triển khai đầy đủ.
Hai known gaps trước đây đã được đóng đầy đủ (Backend & Frontend PASS): **FR-03 (FIX-07C)** bảo vệ vô hiệu hóa bác sĩ
(`409 DOCTOR_HAS_ACTIVE_APPOINTMENTS`, Frontend giữ trạng thái đang hoạt động và cho phép thử lại — DC16); **FR-05 (FIX-07D)**
cảnh báo advisory trùng bệnh nhân (`409 POSSIBLE_DUPLICATE_PATIENT`, hộp thoại xác nhận replay payload với `acknowledgeDuplicate=true`,
không tiết lộ PII, vô hiệu hóa khi đổi draft/hồ sơ/session — PD17–PD23).
Xem chi tiết phạm vi và evidence policy tại [root README](../README.md#12-phạm-vi-đã-triển-khai-baseline-hiện-tại).

## 3. Thiết kế phiên xác thực (Auth Session Design)

- **Lưu trữ hoàn toàn trong JS memory:** `AuthProvider` (`src/auth/provider.tsx`) và `session-store.ts` giữ `accessToken` và thông tin `user` trong bộ nhớ tiến trình tab; **không** lưu JWT hoặc dữ liệu người dùng vào `localStorage`, `sessionStorage` hay cookie. Storage chỉ lưu tùy chọn giao diện `clinic-theme`. Khi tải lại trang, phiên bị xóa và người dùng đăng nhập lại.
- **Xác minh danh tính trước khi mở phiên:** Cả đăng nhập Local (`POST /api/v1/auth/login`) và đăng nhập Google (`POST /api/v1/auth/google`) đều gọi `GET /api/v1/auth/me` với header `Authorization: Bearer <token>` để xác nhận trạng thái `ACTIVE` và chuẩn hóa thông tin người dùng trước khi thiết lập phiên.
- **Axios Interceptors (`src/auth/http.ts` & `src/lib/api-client.ts`):**
  - Chặn mọi request nếu `VITE_API_BASE_URL` chưa được cấu hình (trừ chế độ `VITE_AUTH_MOCK=true` ở DEV).
  - Bắt buộc target cùng origin với `baseURL` và pathname bắt đầu bằng `/api/v1/`.
  - Tự động gắn `Authorization: Bearer <token>` cho các request được bảo vệ (trừ `authMode: 'public'`).
  - Gắn `authSessionVersion` cho mỗi request: lỗi `401` chỉ xóa phiên khi trùng version hiện tại (ngăn phản hồi `401` cũ xóa phiên mới); lỗi `403` đánh dấu thiếu quyền.
- **Logout:** Hủy request xác thực đang chờ (`AbortController`) và xóa trạng thái phiên ở client.

---

## 4. Cấu hình API & Biến môi trường (`VITE_*`)

Sao chép `.env.example` thành `.env` (không ghi đè file `.env` hiện có). **Không bao giờ đưa secrets, mật khẩu hoặc Client Secret vào bất kỳ biến `VITE_*` nào** vì các giá trị này được nhúng vào bundle trình duyệt.

### Danh sách biến `VITE_*` thực tế trong mã nguồn

| Biến                     | Giá trị mặc định / Khuyến nghị  | Tác dụng thực tế                                                                                                                             |
| :----------------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`      | `http://localhost:8080` (local) | Origin Backend (không kèm `/api/v1`). Bắt buộc đặt tường minh ở chế độ API thật.                                                             |
| `VITE_GOOGLE_CLIENT_ID`  | _(rỗng)_                        | Google OAuth Web Client ID công khai. Nút Google Sign-In chỉ hiện khi Client ID khác rỗng và mock auth không hoạt động (`isAuthMock=false`). |
| `VITE_D13_API_READY`     | `true` (bật khi bỏ trống)       | Điều khiển adapter Dashboard/Notifications (D13). Chỉ đặt `false` khi bảo trì; không có mock adapter đi kèm.                                 |
| `VITE_AUTH_MOCK`         | `false`                         | Chỉ hoạt động khi `import.meta.env.DEV` là `true`. Bật mock auth cho kiểm thử DEV/Playwright; luôn bị tắt ở production build.                |
| `VITE_DIRECTORY_MOCK`    | `false`                         | DEV-only: synthetic adapter cho Bác sĩ & Chuyên khoa (`src/directory/gateway.ts`).                                                           |
| `VITE_SCHEDULE_MOCK`     | `false`                         | DEV-only: synthetic adapter cho Lịch làm việc (`src/schedule/gateway.ts`).                                                                   |
| `VITE_BOOKING_MOCK`      | `false`                         | DEV-only: synthetic adapter cho Đặt lịch/Lịch hẹn (`src/booking/gateway.ts`).                                                                |
| `VITE_PROFILE_MOCK`      | `false`                         | DEV-only: synthetic adapter cho Hồ sơ cá nhân (`src/profile/gateway.ts`).                                                                    |
| `VITE_PATIENT_MOCK`      | `false`                         | DEV-only: synthetic adapter cho Bệnh nhân (`src/patient/gateway.ts`).                                                                        |
| `VITE_EXAMINATION_MOCK`  | `false`                         | DEV-only (cần `VITE_AUTH_MOCK=true`): preview khám bệnh (`src/pages/examinations.tsx`).                                                      |
| `VITE_HISTORY_MOCK`      | `false`                         | DEV-only (cần `VITE_AUTH_MOCK=true`): synthetic adapter lịch sử khám (`src/history/gateway.ts`).                                             |
| `VITE_PRESCRIPTION_MOCK` | `false`                         | DEV-only: khi `DEV && VITE_AUTH_MOCK=true`, mock đơn thuốc bật nếu biến khác `'false'` (`src/prescription/gateway.ts`).                      |

> Lưu ý: `frontend/.env.example` liệt kê tập biến thường dùng; 4 cờ DEV-only (`VITE_SCHEDULE_MOCK`, `VITE_BOOKING_MOCK`, `VITE_PROFILE_MOCK`, `VITE_PATIENT_MOCK`) cũng được đọc trực tiếp trong `src/*/gateway.ts` và `playwright.config.ts`.

### Vite Proxy & Security Headers (`vite.config.ts`)

- `build.sourcemap` đặt `false`.
- Vite `server` và `preview` proxy `/api` tới `http://127.0.0.1:8080`.
- Thiết lập đầy đủ Security Headers (`Content-Security-Policy` hỗ trợ `https://accounts.google.com/gsi/*`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`).

---

## 5. Chế độ API thật (Real API Mode) & Chế độ Mock (Mock Mode)

### 5.1. Real API Mode (Mặc định cho phát triển & production)

Trong `frontend/.env`:

```dotenv
VITE_API_BASE_URL=http://localhost:8080
VITE_AUTH_MOCK=false
VITE_DIRECTORY_MOCK=false
VITE_SCHEDULE_MOCK=false
VITE_BOOKING_MOCK=false
VITE_PROFILE_MOCK=false
VITE_PATIENT_MOCK=false
VITE_EXAMINATION_MOCK=false
VITE_HISTORY_MOCK=false
VITE_PRESCRIPTION_MOCK=false
VITE_D13_API_READY=true
```

Đảm bảo Backend cấu hình `CORS_ALLOWED_ORIGINS` khớp chính xác origin của Frontend (ví dụ `http://localhost:5173,http://127.0.0.1:5173`).

### 5.2. Mock Mode (Chỉ dùng cho DEV & Playwright UI QA)

- Chế độ mock chỉ được opt-in ở môi trường development (`import.meta.env.DEV`) bằng các cờ module tương ứng; một số adapter như history/examination/prescription còn cần `VITE_AUTH_MOCK=true`. Trong production build (`npm run build`), các cờ mock không có hiệu lực.
- Kết quả chạy ở chế độ mock **không thay thế** kiểm thử tích hợp Backend/MySQL thật hoặc kiểm thử Google OAuth thật.
- **Lưu ý đã biết (đang chờ FIX-08):** Khi chạy chế độ mock mà không có Backend lắng nghe ở `127.0.0.1:8080` (ví dụ `npm run test:e2e:mock`), `NotificationCenter` và `Dashboard` vẫn gọi `/api/v1/notifications` và `/api/v1/dashboard/summary` (vì D13 không có mock adapter và `VITE_D13_API_READY` mặc định bật), dẫn tới cảnh báo proxy của Vite trên console. Vấn đề này đã được ghi nhận để xử lý trong **FIX-08**.

---

## 6. Cấu hình Google OAuth trên Frontend

Để bật đăng nhập Google cho vai trò `PATIENT` ở chế độ API thật:

```dotenv
VITE_API_BASE_URL=http://localhost:8080
VITE_AUTH_MOCK=false
VITE_GOOGLE_CLIENT_ID=YOUR_GOOGLE_WEB_CLIENT_ID
```

- `VITE_GOOGLE_CLIENT_ID` phải **trùng khớp** với `GOOGLE_CLIENT_ID` của Backend và là **Web application Client ID** đã khai báo Authorized JavaScript origins (`http://localhost:5173` / `http://127.0.0.1:5173` cho local).
- **Không** đưa Google Client Secret vào Frontend.
- Component `GoogleSignInButton` (`src/components/auth/google-sign-in-button.tsx`) tự tải `https://accounts.google.com/gsi/client`, hiển thị nút trên `/login` và `/register`, và gửi `idToken` về `POST /api/v1/auth/google`.
- Xem thêm quy tắc bảo mật và trạng thái kiểm chứng Google OAuth tại [../README.md](../README.md#5-cấu-hình-google-oauth-patient-sign-in).

---

## 7. Lệnh phát triển, build và kiểm thử

Chạy các lệnh sau từ thư mục `frontend/` (PowerShell; nếu chính sách thực thi chặn `npm.ps1`, thay bằng `npm.cmd` / `npx.cmd`):

```powershell
# Cài đặt dependencies đúng lockfile
npm ci

# Khởi chạy development server (mặc định http://localhost:5173)
npm run dev

# Chạy toàn bộ unit/contract/mock tests (Vitest — 18 files)
npm run test

# Kiểm tra lint (Oxlint)
npm run lint

# Kiểm tra định dạng code (Prettier)
npm run format:check

# Build production (tsc -b && vite build)
npm run build

# Cài Chromium và OS dependencies cho Playwright (Linux có thể cần quyền cài package)
npx --no-install playwright install --with-deps chromium

# Chạy Playwright default mock suite (playwright.config.ts — cổng 5174)
npm run test:e2e:mock

# Chạy Playwright Google OAuth mock suite (playwright.google-auth.config.ts — cổng 5182)
npx --no-install playwright test -c playwright.google-auth.config.ts
```

Các script bổ trợ trong `package.json`: `npm run preview` (chạy bản build production cục bộ), `npm run format` (tự động format bằng Prettier), `npm run test:mock` (chạy riêng `tests/auth.mock.test.ts`).

### Phân biệt hai cấu hình Playwright

1. **Default mock suite (`playwright.config.ts` → `npm run test:e2e:mock`):**
   - Khởi chạy Vite ở `http://127.0.0.1:5174` với các cờ `VITE_*_MOCK=true`, chạy toàn bộ 11 file `tests/e2e/*.spec.ts` (gồm `patients.mock.spec.ts` cho luồng cảnh báo trùng bệnh nhân FR-05).
   - Tắt `trace`, `video`, `screenshot` để không lưu payload xác thực ra đĩa.
2. **Google OAuth mock suite (`playwright.google-auth.config.ts` → `npx --no-install playwright test -c playwright.google-auth.config.ts`):**
   - Khởi chạy Vite ở `http://127.0.0.1:5182` với `VITE_AUTH_MOCK=false`, `VITE_API_BASE_URL=http://127.0.0.1:5182`, `VITE_GOOGLE_CLIENT_ID=mock-client.apps.googleusercontent.com`.
   - Chạy `tests/e2e/google-auth.google.ts` (giả lập script GSI và phản hồi `/api/v1/auth/google`, kiểm tra xử lý lỗi `GOOGLE_ACCOUNT_LINK_REQUIRED`, `GOOGLE_ACCOUNT_MISMATCH`, `GOOGLE_ACCOUNT_CONFLICT` và đảm bảo không rò rỉ token vào storage). Đây là kiểm thử mock tự động cho CI, không thay thế kiểm thử Google OAuth thật.

---

## 8. Bằng chứng kiểm thử & Tài liệu lịch sử (Archived)

> **Lưu ý:** Các tài liệu và báo cáo dưới đây là **bằng chứng lịch sử của các mốc phát triển trước** (Sprint 1–3: D01, D02, D03, D05, D10, D11). Chúng được giữ lại để đối chiếu tiến trình phát triển và **không đại diện cho toàn bộ trạng thái hiện tại của ClinicOS** (hiện có implementation FR-01 → FR-14 trong phạm vi source, còn known gaps, Flyway `V1`–`V14`, Google OAuth và security hardening FIX-01 → FIX-06).

- **Tài liệu nền tảng & thiết kế:**
  - [Design system](docs/design-system.md)
  - [Giấy phép component bên thứ ba](docs/third-party-notices.md)
  - [Báo cáo scaffold D01](docs/CL-D01-FE.md)
  - [Báo cáo Auth D02](docs/CL-D02-FE.md) và [Trạng thái auth contract D02](docs/auth-contract-status.md)
- **Tóm tắt bằng chứng QA lịch sử đã lưu trong repository:**
  - **D02 Auth (Mock & Real):** [docs/qa/d02/README.md](docs/qa/d02/README.md), [docs/qa/d02/mock-results.json](docs/qa/d02/mock-results.json), [docs/qa/d02-real/results.json](docs/qa/d02-real/results.json), [docs/qa/d02-real/staff/results.json](docs/qa/d02-real/staff/results.json).
  - **D03 Directory (Mock & Real):** [docs/qa/d03-results.json](docs/qa/d03-results.json), runner `tests/e2e/d03-real-acceptance-runner.mjs`, helper `tests/runtime/D03-Acceptance-Host.ps1`.
  - **D05 Sprint 1 Integration QA (D02–D04):** runner `tests/e2e/sprint1-real-runner.mjs`, helper `tests/runtime/D05-Acceptance-Host.ps1` (49 nhóm real HTTP/MySQL + 1 nhóm cold-route error boundary).
  - **D10 Examination (FR-09):** runner `tests/e2e/examination-real-runner.mjs`, helper `tests/runtime/D10-Acceptance-Host.ps1` (7 nhóm real HTTP/MySQL V9, lookup `/api/v1/medical-records/by-appointment/{id}`).
  - **D11 Medical History (FR-10):** runner `tests/e2e/history-real-runner.mjs`, helper `tests/runtime/D11-Acceptance-Host.ps1`, fixture `tests/runtime/D11-Synthetic-Fixture.ps1`, ảnh kiểm chứng synthetic tại [desktop real](docs/qa/d11/history-desktop-real.jpg), [mobile real](docs/qa/d11/history-mobile-real.jpg), [desktop mock](docs/qa/d11/history-desktop-mock.jpg), [mobile mock](docs/qa/d11/history-mobile-mock.jpg).
  - **Tổng hợp ảnh giao diện QA lịch sử:** [docs/qa/README.md](docs/qa/README.md).

## 9. Cross-review FIX-07B và trạng thái verification

**FIX-05**: Trusted Proxy, Nginx, Rate Limiting, Bucket Capacity.
**FIX-06**: MySQL & Playwright CI (hai suites mock độc lập). Không hoán đổi số hiệu.
Counts và phân biệt local/remote/manual/Docker evidence tại
[root README](../README.md#evidence-và-các-mục-còn-pending); count local không thay remote count chưa xuất logs.
Production verification, Google thật qua Nginx, historical LOCAL account inventory và direct
browser storage inspection MG12 vẫn **PENDING**; kiểm tra source memory-only không thay manual storage inspection.
Không triển khai FIX-08 trong task documentation này.
