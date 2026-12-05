# Database Design — ClinicOS V1–V16

## 1. Baseline và quy ước hiện hành

FIX-07A đối chiếu source `71b31d9b71bd3242a9aa7a09cdefd369ac6baa79`;
FR-01–FR-14 có implementation trong phạm vi source, không chứng nhận hoàn tất mọi acceptance criteria.
FR-03/FR-05 đã đóng các gap bằng FIX-07C/D như [FEATURE_SCOPE](../requirements/FEATURE_SCOPE.md);
S4-03 bổ sung catalog Backend, không chứng nhận full FR-16 Frontend integration.
SQL migrations là source of truth, Hibernate chỉ validate.
S4-03 bổ sung FR-16 Backend catalog. Inventory dưới đây mô tả schema sau V16, không tuyên bố production đã migrate.
Evidence D01/D02 giữ trong phụ lục lịch sử cuối tài liệu, không phải schema hiện tại.
[ERD D01](../../database/erd.mmd) là bản đề xuất cũ, chưa đồng bộ V14; không dùng để tạo DDL.

MySQL 8.4, InnoDB; table default utf8mb4 / utf8mb4_0900_ai_ci. Column override nằm trong bảng.
Mọi id PK là BIGINT signed NOT NULL AUTO_INCREMENT; FK cùng kiểu signed, DELETE/UPDATE RESTRICT.
DATETIME(6) là UTC theo application/JDBC contract, không tự mang timezone; work_date là ngày
Asia/Ho_Chi_Minh. `created_at`/`updated_at` do app cấp, không CURRENT_TIMESTAMP/ON UPDATE ngầm.
Column NULL không ghi DEFAULT có implicit default NULL; NOT NULL không ghi DEFAULT phải được cấp
(không tính AUTO_INCREMENT/generated). BOOLEAN là alias TINYINT(1).
Danh sách constraint/index dưới đây là khai báo tường minh trong migrations; MySQL còn tạo
supporting indexes cho FK nếu cần, không phải các business unique key mới.

## 2. Migration inventory

Không rename/repair/clean hoặc sửa migration đã áp dụng. Fresh V1→V16 và upgrade V13→V14→V15→V16
được test bằng QA isolated schemas, không dùng H2 thay MySQL.

| Version | File SQL                                                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| V1      | [V1__create_users.sql](../../backend/src/main/resources/db/migration/V1__create_users.sql)                                               |
| V2      | [V2__create_specialties_and_doctors.sql](../../backend/src/main/resources/db/migration/V2__create_specialties_and_doctors.sql)           |
| V3      | [V3__create_patients_and_profile_fields.sql](../../backend/src/main/resources/db/migration/V3__create_patients_and_profile_fields.sql)   |
| V4      | [V4__add_profile_contact_fields_to_users.sql](../../backend/src/main/resources/db/migration/V4__add_profile_contact_fields_to_users.sql) |
| V5      | [V5__create_doctor_schedules.sql](../../backend/src/main/resources/db/migration/V5__create_doctor_schedules.sql)                         |
| V6      | [V6__create_appointments.sql](../../backend/src/main/resources/db/migration/V6__create_appointments.sql)                                 |
| V7      | [V7__appointment_lifecycle.sql](../../backend/src/main/resources/db/migration/V7__appointment_lifecycle.sql)                             |
| V8      | [V8__appointment_reception_lifecycle.sql](../../backend/src/main/resources/db/migration/V8__appointment_reception_lifecycle.sql)         |
| V9      | [V9__create_medical_records.sql](../../backend/src/main/resources/db/migration/V9__create_medical_records.sql)                           |
| V10     | [V10__add_medical_record_release.sql](../../backend/src/main/resources/db/migration/V10__add_medical_record_release.sql)                 |
| V11     | [V11__create_prescriptions.sql](../../backend/src/main/resources/db/migration/V11__create_prescriptions.sql)                             |
| V12     | [V12__create_notifications.sql](../../backend/src/main/resources/db/migration/V12__create_notifications.sql)                             |
| V13     | [V13__create_audit_logs.sql](../../backend/src/main/resources/db/migration/V13__create_audit_logs.sql)                                   |
| V14     | [V14__add_google_oauth_to_users.sql](../../backend/src/main/resources/db/migration/V14__add_google_oauth_to_users.sql)                   |
| V15 | [V15__create_medical_services.sql](../../backend/src/main/resources/db/migration/V15__create_medical_services.sql) |

| V16 | [V16__appointment_checkout_metadata.sql](../../backend/src/main/resources/db/migration/V16__appointment_checkout_metadata.sql) |

## 3. Actual schema sau V16

Mỗi dòng giữ type/null/default/collation chính xác từ migration tương ứng; thứ tự nhóm theo version, không phải ordinal SQL.

### `medical_services` — V15 / S4-03

| Column | Type / null / default |
| --- | --- |
| id | BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY |
| code | VARCHAR(32) ASCII / ascii_bin NOT NULL UNIQUE |
| name | VARCHAR(120) NOT NULL |
| specialty_id | BIGINT NOT NULL, FK specialties(id), DELETE/UPDATE RESTRICT |
| price_vnd | BIGINT NOT NULL |
| deposit_vnd | BIGINT NOT NULL |
| slot_minutes | SMALLINT NOT NULL |
| is_active | BOOLEAN NOT NULL DEFAULT TRUE |
| version | BIGINT NOT NULL DEFAULT 0 |
| created_at | DATETIME(6) NOT NULL, UTC, application supplied |
| updated_at | DATETIME(6) NOT NULL, UTC, application supplied |

Code theo CatalogValues `[A-Z0-9][A-Z0-9_-]{0,31}`; name không blank.
CHECK: price≥0, 0≤deposit≤price, slot IN (15,30,60), active IN (0,1), version≥0.
UNIQUE `uk_medical_services_code`; index
`ix_medical_services_specialty_active_code_id(specialty_id,is_active,code,id)`.
Không unique name, không seed bảng giá. Một specialty có nhiều services.
Active-specialty invariant do transaction service giữ khóa specialty trước service;
`@Version` chống stale write. Không thể biểu diễn invariant liên bảng bằng row CHECK.

### `users`

| Column          | SQL type / thuộc tính                                                 | Nguồn |
| --------------- | --------------------------------------------------------------------- | ----- |
| `id`            | `BIGINT NOT NULL AUTO_INCREMENT`                                      | V1    |
| `email`         | `VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`     | V1    |
| `password_hash` | `VARCHAR(255) NOT NULL`                                               | V1    |
| `full_name`     | `VARCHAR(120) NOT NULL`                                               | V1    |
| `role`          | `VARCHAR(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL` | V1    |
| `status`        | `VARCHAR(16) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL` | V1    |
| `last_login_at` | `DATETIME(6) NULL`                                                    | V1    |
| `created_at`    | `DATETIME(6) NOT NULL`                                                | V1    |
| `updated_at`    | `DATETIME(6) NOT NULL`                                                | V1    |
| `phone`         | `VARCHAR(24) NULL`                                                    | V4    |
| `address`       | `VARCHAR(255) NULL`                                                   | V4    |
| `auth_provider` | `VARCHAR(16) NOT NULL DEFAULT 'LOCAL'`                                | V14   |
| `google_sub`    | `VARCHAR(255) NULL`                                                   | V14   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V1: `CONSTRAINT pk_users PRIMARY KEY (id)`
- V1: `CONSTRAINT uk_users_email UNIQUE (email)`
- V1: `CONSTRAINT chk_users_email_canonical CHECK ( CHAR_LENGTH(email) > 0 AND CAST(email AS BINARY) = CAST(LOWER(TRIM(email)) AS BINARY) )`
- V1: `CONSTRAINT chk_users_role CHECK ( role IN ('ADMIN', 'DOCTOR', 'RECEPTIONIST', 'PATIENT') )`
- V1: `CONSTRAINT chk_users_status CHECK ( status IN ('ACTIVE', 'DISABLED') )`
- V4: `CONSTRAINT chk_users_phone CHECK ( phone IS NULL OR ( CHAR_LENGTH(TRIM(phone)) > 0 AND CAST(phone AS BINARY) = CAST(TRIM(phone) AS BINARY) ) )`
- V4: `CONSTRAINT chk_users_address CHECK ( address IS NULL OR CHAR_LENGTH(address) <= 255 )`
- V14: `CONSTRAINT chk_users_auth_provider CHECK (auth_provider IN ('LOCAL', 'GOOGLE'))`
- V14: `CONSTRAINT uk_users_google_sub UNIQUE (google_sub)`

### `specialties`

| Column        | SQL type / thuộc tính                                        | Nguồn |
| ------------- | ------------------------------------------------------------ | ----- |
| `id`          | `BIGINT NOT NULL AUTO_INCREMENT`                             | V2    |
| `code`        | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V2    |
| `name`        | `VARCHAR(120) NOT NULL`                                      | V2    |
| `description` | `TEXT NULL`                                                  | V2    |
| `is_active`   | `BOOLEAN NOT NULL DEFAULT TRUE`                              | V2    |
| `created_at`  | `DATETIME(6) NOT NULL`                                       | V2    |
| `updated_at`  | `DATETIME(6) NOT NULL`                                       | V2    |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V2: `CONSTRAINT pk_specialties PRIMARY KEY (id)`
- V2: `CONSTRAINT uk_specialties_code UNIQUE (code)`
- V2: `CONSTRAINT uk_specialties_name UNIQUE (name)`
- V2: `CONSTRAINT chk_specialties_code CHECK ( CHAR_LENGTH(code) > 0 AND CAST(code AS BINARY) = CAST(UPPER(TRIM(code)) AS BINARY) )`
- V2: `CONSTRAINT chk_specialties_name CHECK ( CHAR_LENGTH(TRIM(name)) > 0 AND CAST(name AS BINARY) = CAST(TRIM(name) AS BINARY) )`
- V2: `CONSTRAINT chk_specialties_description CHECK (description IS NULL OR CHAR_LENGTH(description) <= 5000)`
- V2: `CONSTRAINT chk_specialties_active CHECK (is_active IN (0, 1))`
- V2: `INDEX ix_specialties_active_code_id (is_active, code, id)`

### `doctors`

| Column           | SQL type / thuộc tính                                         | Nguồn |
| ---------------- | ------------------------------------------------------------- | ----- |
| `id`             | `BIGINT NOT NULL AUTO_INCREMENT`                              | V2    |
| `user_id`        | `BIGINT NOT NULL`                                             | V2    |
| `specialty_id`   | `BIGINT NOT NULL`                                             | V2    |
| `doctor_code`    | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`  | V2    |
| `license_number` | `VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL` | V2    |
| `biography`      | `TEXT NULL`                                                   | V2    |
| `is_active`      | `BOOLEAN NOT NULL DEFAULT TRUE`                               | V2    |
| `created_at`     | `DATETIME(6) NOT NULL`                                        | V2    |
| `updated_at`     | `DATETIME(6) NOT NULL`                                        | V2    |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V2: `CONSTRAINT pk_doctors PRIMARY KEY (id)`
- V2: `CONSTRAINT uk_doctors_user UNIQUE (user_id)`
- V2: `CONSTRAINT uk_doctors_code UNIQUE (doctor_code)`
- V2: `CONSTRAINT uk_doctors_license UNIQUE (license_number)`
- V2: `CONSTRAINT fk_doctors_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V2: `CONSTRAINT fk_doctors_specialty FOREIGN KEY (specialty_id) REFERENCES specialties (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V2: `CONSTRAINT chk_doctors_code CHECK ( CHAR_LENGTH(doctor_code) > 0 AND CAST(doctor_code AS BINARY) = CAST(UPPER(TRIM(doctor_code)) AS BINARY) )`
- V2: `CONSTRAINT chk_doctors_license CHECK ( license_number IS NULL OR ( CHAR_LENGTH(license_number) > 0 AND CAST(license_number AS BINARY) = CAST(UPPER(TRIM(license_number)) AS BINARY) ) )`
- V2: `CONSTRAINT chk_doctors_biography CHECK (biography IS NULL OR CHAR_LENGTH(biography) <= 5000)`
- V2: `CONSTRAINT chk_doctors_active CHECK (is_active IN (0, 1))`
- V2: `INDEX ix_doctors_specialty_active_id (specialty_id, is_active, id)`

### `patients`

| Column          | SQL type / thuộc tính                                             | Nguồn |
| --------------- | ----------------------------------------------------------------- | ----- |
| `id`            | `BIGINT NOT NULL AUTO_INCREMENT`                                  | V3    |
| `user_id`       | `BIGINT NULL`                                                     | V3    |
| `patient_code`  | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`      | V3    |
| `full_name`     | `VARCHAR(120) NOT NULL`                                           | V3    |
| `date_of_birth` | `DATE NULL`                                                       | V3    |
| `sex`           | `VARCHAR(16) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NULL` | V3    |
| `phone`         | `VARCHAR(24) NULL`                                                | V3    |
| `address`       | `VARCHAR(255) NULL`                                               | V3    |
| `is_active`     | `BOOLEAN NOT NULL DEFAULT TRUE`                                   | V3    |
| `created_at`    | `DATETIME(6) NOT NULL`                                            | V3    |
| `updated_at`    | `DATETIME(6) NOT NULL`                                            | V3    |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V3: `CONSTRAINT pk_patients PRIMARY KEY (id)`
- V3: `CONSTRAINT uk_patients_user UNIQUE (user_id)`
- V3: `CONSTRAINT uk_patients_code UNIQUE (patient_code)`
- V3: `CONSTRAINT fk_patients_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V3: `CONSTRAINT chk_patients_code CHECK ( CHAR_LENGTH(patient_code) > 0 AND CAST(patient_code AS BINARY) = CAST(UPPER(TRIM(patient_code)) AS BINARY) )`
- V3: `CONSTRAINT chk_patients_full_name CHECK ( CHAR_LENGTH(TRIM(full_name)) > 0 AND CAST(full_name AS BINARY) = CAST(TRIM(full_name) AS BINARY) )`
- V3: `CONSTRAINT chk_patients_sex CHECK ( sex IS NULL OR sex IN ('FEMALE', 'MALE', 'OTHER', 'UNKNOWN') )`
- V3: `CONSTRAINT chk_patients_phone CHECK ( phone IS NULL OR ( CHAR_LENGTH(TRIM(phone)) > 0 AND CAST(phone AS BINARY) = CAST(TRIM(phone) AS BINARY) ) )`
- V3: `CONSTRAINT chk_patients_address CHECK (address IS NULL OR CHAR_LENGTH(address) <= 255)`
- V3: `CONSTRAINT chk_patients_active CHECK (is_active IN (0, 1))`
- V3: `INDEX ix_patients_active_name_id (is_active, full_name, id)`
- V3: `INDEX ix_patients_phone (phone)`

### `doctor_schedules`

| Column         | SQL type / thuộc tính                                                                  | Nguồn |
| -------------- | -------------------------------------------------------------------------------------- | ----- |
| `id`           | `BIGINT NOT NULL AUTO_INCREMENT`                                                       | V5    |
| `doctor_id`    | `BIGINT NOT NULL`                                                                      | V5    |
| `work_date`    | `DATE NOT NULL`                                                                        | V5    |
| `start_at_utc` | `DATETIME(6) NOT NULL`                                                                 | V5    |
| `end_at_utc`   | `DATETIME(6) NOT NULL`                                                                 | V5    |
| `slot_minutes` | `SMALLINT NOT NULL DEFAULT 30`                                                         | V5    |
| `status`       | `VARCHAR(16) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL DEFAULT 'ACTIVE'` | V5    |
| `version`      | `BIGINT NOT NULL DEFAULT 0`                                                            | V5    |
| `created_at`   | `DATETIME(6) NOT NULL`                                                                 | V5    |
| `updated_at`   | `DATETIME(6) NOT NULL`                                                                 | V5    |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V5: `CONSTRAINT pk_doctor_schedules PRIMARY KEY (id)`
- V5: `CONSTRAINT fk_doctor_schedules_doctor FOREIGN KEY (doctor_id) REFERENCES doctors (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V5: `CONSTRAINT chk_doctor_schedules_time_range CHECK (start_at_utc < end_at_utc)`
- V5: `CONSTRAINT chk_doctor_schedules_slot_minutes CHECK (slot_minutes IN (15, 30, 60))`
- V5: `CONSTRAINT chk_doctor_schedules_status CHECK (status IN ('ACTIVE', 'BLOCKED'))`
- V5: `CONSTRAINT chk_doctor_schedules_version CHECK (version >= 0)`
- V5: `INDEX ix_doctor_schedules_doctor_date_status (doctor_id, work_date, status)`
- V5: `INDEX ix_doctor_schedules_doctor_start (doctor_id, start_at_utc)`
- V6: `CONSTRAINT uk_doctor_schedules_id_doctor UNIQUE (id, doctor_id)`

### `appointments`

| Column                  | SQL type / thuộc tính                                                                                        | Nguồn |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ | ----- |
| `id`                    | `BIGINT NOT NULL AUTO_INCREMENT`                                                                             | V6    |
| `appointment_code`      | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`                                                 | V6    |
| `patient_id`            | `BIGINT NOT NULL`                                                                                            | V6    |
| `doctor_id`             | `BIGINT NOT NULL`                                                                                            | V6    |
| `schedule_id`           | `BIGINT NOT NULL`                                                                                            | V6    |
| `created_by`            | `BIGINT NOT NULL`                                                                                            | V6    |
| `start_at_utc`          | `DATETIME(6) NOT NULL`                                                                                       | V6    |
| `end_at_utc`            | `DATETIME(6) NOT NULL`                                                                                       | V6    |
| `status`                | `VARCHAR(16) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin NOT NULL DEFAULT 'PENDING'`                      | V6    |
| `reason`                | `VARCHAR(500) NULL`                                                                                          | V6    |
| `request_key`           | `VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`                                                 | V6    |
| `request_fingerprint`   | `CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`                                                    | V6    |
| `active_slot_start_utc` | `DATETIME(6) GENERATED ALWAYS AS ( CASE WHEN status != 'CANCELLED' THEN start_at_utc ELSE NULL END ) STORED` | V6    |
| `version`               | `BIGINT NOT NULL DEFAULT 0`                                                                                  | V6    |
| `created_at`            | `DATETIME(6) NOT NULL`                                                                                       | V6    |
| `updated_at`            | `DATETIME(6) NOT NULL`                                                                                       | V6    |
| `cancelled_at`          | `DATETIME(6) NULL`                                                                                           | V7    |
| `cancelled_by`          | `BIGINT NULL`                                                                                                | V7    |
| `cancellation_reason`   | `VARCHAR(255) NULL`                                                                                          | V7    |
| `rescheduled_at`        | `DATETIME(6) NULL`                                                                                           | V7    |
| `rescheduled_by`        | `BIGINT NULL`                                                                                                | V7    |
| `previous_schedule_id`  | `BIGINT NULL`                                                                                                | V7    |
| `previous_start_at_utc` | `DATETIME(6) NULL`                                                                                           | V7    |
| `confirmed_at`          | `DATETIME(6) NULL`                                                                                           | V8    |
| `confirmed_by`          | `BIGINT NULL`                                                                                                | V8    |
| `checked_in_at`         | `DATETIME(6) NULL`                                                                                           | V8    |
| `checked_in_by`         | `BIGINT NULL`                                                                                                | V8    |
| `no_show_at`            | `DATETIME(6) NULL`                                                                                           | V8    |
| `no_show_by`            | `BIGINT NULL`                                                                                                | V8    |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V6: `CONSTRAINT pk_appointments PRIMARY KEY (id)`
- V6: `CONSTRAINT uk_appointments_code UNIQUE (appointment_code)`
- V6: `CONSTRAINT uk_appointments_created_by_request_key UNIQUE (created_by, request_key)`
- V6: `CONSTRAINT uk_appointments_doctor_active_slot UNIQUE (doctor_id, active_slot_start_utc)`
- V6: `CONSTRAINT fk_appointments_patient FOREIGN KEY (patient_id) REFERENCES patients (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V6: `CONSTRAINT fk_appointments_doctor FOREIGN KEY (doctor_id) REFERENCES doctors (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V6: `CONSTRAINT fk_appointments_schedule FOREIGN KEY (schedule_id) REFERENCES doctor_schedules (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V6: `CONSTRAINT fk_appointments_schedule_doctor FOREIGN KEY (schedule_id, doctor_id) REFERENCES doctor_schedules (id, doctor_id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V6: `CONSTRAINT fk_appointments_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V6: `CONSTRAINT chk_appointments_code CHECK ( CHAR_LENGTH(appointment_code) > 0 AND CAST(appointment_code AS BINARY) = CAST(UPPER(TRIM(appointment_code)) AS BINARY) )`
- V6: `CONSTRAINT chk_appointments_time_range CHECK (start_at_utc < end_at_utc)`
- V6: `CONSTRAINT chk_appointments_status CHECK ( status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW') )`
- V6: `CONSTRAINT chk_appointments_reason CHECK (reason IS NULL OR CHAR_LENGTH(reason) <= 500)`
- V6: `CONSTRAINT chk_appointments_request_key CHECK ( CHAR_LENGTH(TRIM(request_key)) > 0 AND CAST(request_key AS BINARY) = CAST(TRIM(request_key) AS BINARY) )`
- V6: `CONSTRAINT chk_appointments_request_fingerprint CHECK ( CHAR_LENGTH(request_fingerprint) = 64 AND CAST(request_fingerprint AS BINARY) = CAST(LOWER(TRIM(request_fingerprint)) AS BINARY) )`
- V6: `CONSTRAINT chk_appointments_version CHECK (version >= 0)`
- V6: `INDEX ix_appointments_doctor_time_status (doctor_id, start_at_utc, end_at_utc, status)`
- V6: `INDEX ix_appointments_patient_start_id (patient_id, start_at_utc, id)`
- V6: `INDEX ix_appointments_status_start_id (status, start_at_utc, id)`
- V7: `CONSTRAINT fk_appointments_cancelled_by FOREIGN KEY (cancelled_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V7: `CONSTRAINT fk_appointments_rescheduled_by FOREIGN KEY (rescheduled_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V7: `CONSTRAINT fk_appointments_previous_schedule FOREIGN KEY (previous_schedule_id) REFERENCES doctor_schedules (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V7: `CONSTRAINT chk_appointments_cancellation_reason CHECK ( cancellation_reason IS NULL OR CHAR_LENGTH(cancellation_reason) <= 255 )`
- V7: `CONSTRAINT chk_appointments_cancelled_at CHECK ( cancelled_at IS NULL OR cancelled_at >= created_at )`
- V7: `CONSTRAINT chk_appointments_rescheduled_at CHECK ( rescheduled_at IS NULL OR rescheduled_at >= created_at )`
- V7: `INDEX ix_appointments_cancelled_at (cancelled_at)`
- V7: `INDEX ix_appointments_rescheduled_at (rescheduled_at)`
- V8: `CONSTRAINT fk_appointments_confirmed_by FOREIGN KEY (confirmed_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V8: `CONSTRAINT fk_appointments_checked_in_by FOREIGN KEY (checked_in_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V8: `CONSTRAINT fk_appointments_no_show_by FOREIGN KEY (no_show_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V8: `CONSTRAINT chk_appointments_confirmed_at CHECK ( confirmed_at IS NULL OR confirmed_at >= created_at )`
- V8: `CONSTRAINT chk_appointments_checked_in_at CHECK ( checked_in_at IS NULL OR checked_in_at >= created_at )`
- V8: `CONSTRAINT chk_appointments_no_show_at CHECK ( no_show_at IS NULL OR no_show_at >= created_at )`
- V8: `INDEX ix_appointments_confirmed_at (confirmed_at)`
- V8: `INDEX ix_appointments_checked_in_at (checked_in_at)`
- V8: `INDEX ix_appointments_no_show_at (no_show_at)`

### `medical_records`

| Column           | SQL type / thuộc tính            | Nguồn |
| ---------------- | -------------------------------- | ----- |
| `id`             | `BIGINT NOT NULL AUTO_INCREMENT` | V9    |
| `appointment_id` | `BIGINT NOT NULL`                | V9    |
| `symptoms`       | `TEXT NULL`                      | V9    |
| `diagnosis`      | `TEXT NULL`                      | V9    |
| `notes`          | `TEXT NULL`                      | V9    |
| `conclusion`     | `TEXT NULL`                      | V9    |
| `created_by`     | `BIGINT NOT NULL`                | V9    |
| `completed_at`   | `DATETIME(6) NULL`               | V9    |
| `completed_by`   | `BIGINT NULL`                    | V9    |
| `version`        | `BIGINT NOT NULL DEFAULT 0`      | V9    |
| `created_at`     | `DATETIME(6) NOT NULL`           | V9    |
| `updated_at`     | `DATETIME(6) NOT NULL`           | V9    |
| `released_at`    | `DATETIME(6) NULL`               | V10   |
| `released_by`    | `BIGINT NULL`                    | V10   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V9: `CONSTRAINT pk_medical_records PRIMARY KEY (id)`
- V9: `CONSTRAINT uk_medical_records_appointment UNIQUE (appointment_id)`
- V9: `CONSTRAINT fk_medical_records_appointment FOREIGN KEY (appointment_id) REFERENCES appointments (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V9: `CONSTRAINT fk_medical_records_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V9: `CONSTRAINT fk_medical_records_completed_by FOREIGN KEY (completed_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V9: `CONSTRAINT chk_medical_records_version CHECK (version >= 0)`
- V9: `CONSTRAINT chk_medical_records_completion CHECK ( (completed_at IS NULL AND completed_by IS NULL) OR (completed_at IS NOT NULL AND completed_by IS NOT NULL AND completed_at >= created_at) )`
- V9: `INDEX ix_medical_records_created_by (created_by)`
- V9: `INDEX ix_medical_records_completed_by (completed_by)`
- V10: `CONSTRAINT fk_medical_records_released_by FOREIGN KEY (released_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V10: `CONSTRAINT chk_medical_records_release CHECK ( (released_at IS NULL AND released_by IS NULL) OR ( released_at IS NOT NULL AND released_by IS NOT NULL AND completed_at IS NOT NULL AND completed_by IS NOT NULL AND released_at >= completed_at ) )`
- V10: `INDEX ix_medical_records_released_by (released_by)`

### `prescriptions`

| Column              | SQL type / thuộc tính            | Nguồn |
| ------------------- | -------------------------------- | ----- |
| `id`                | `BIGINT NOT NULL AUTO_INCREMENT` | V11   |
| `medical_record_id` | `BIGINT NOT NULL`                | V11   |
| `created_by`        | `BIGINT NOT NULL`                | V11   |
| `created_at`        | `DATETIME(6) NOT NULL`           | V11   |
| `updated_at`        | `DATETIME(6) NOT NULL`           | V11   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V11: `CONSTRAINT pk_prescriptions PRIMARY KEY (id)`
- V11: `CONSTRAINT uk_prescriptions_medical_record UNIQUE (medical_record_id)`
- V11: `CONSTRAINT fk_prescriptions_medical_record FOREIGN KEY (medical_record_id) REFERENCES medical_records (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V11: `CONSTRAINT fk_prescriptions_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V11: `INDEX ix_prescriptions_created_by (created_by)`

### `prescription_items`

| Column            | SQL type / thuộc tính            | Nguồn |
| ----------------- | -------------------------------- | ----- |
| `id`              | `BIGINT NOT NULL AUTO_INCREMENT` | V11   |
| `prescription_id` | `BIGINT NOT NULL`                | V11   |
| `medication_name` | `VARCHAR(200) NOT NULL`          | V11   |
| `quantity`        | `INT NOT NULL`                   | V11   |
| `dosage`          | `VARCHAR(100) NOT NULL`          | V11   |
| `frequency`       | `VARCHAR(100) NOT NULL`          | V11   |
| `duration_days`   | `INT NOT NULL`                   | V11   |
| `instructions`    | `VARCHAR(1000) NULL`             | V11   |
| `sort_order`      | `INT NOT NULL`                   | V11   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V11: `CONSTRAINT pk_prescription_items PRIMARY KEY (id)`
- V11: `CONSTRAINT uk_prescription_items_prescription_sort UNIQUE (prescription_id, sort_order)`
- V11: `CONSTRAINT fk_prescription_items_prescription FOREIGN KEY (prescription_id) REFERENCES prescriptions (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V11: `CONSTRAINT chk_prescription_items_quantity CHECK (quantity >= 1 AND quantity <= 10000)`
- V11: `CONSTRAINT chk_prescription_items_duration_days CHECK (duration_days >= 1 AND duration_days <= 365)`
- V11: `CONSTRAINT chk_prescription_items_sort_order CHECK (sort_order >= 0)`

### `notifications`

| Column              | SQL type / thuộc tính                                         | Nguồn |
| ------------------- | ------------------------------------------------------------- | ----- |
| `id`                | `BIGINT NOT NULL AUTO_INCREMENT`                              | V12   |
| `recipient_user_id` | `BIGINT NOT NULL`                                             | V12   |
| `appointment_id`    | `BIGINT NOT NULL`                                             | V12   |
| `event_type`        | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`  | V12   |
| `event_key`         | `VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V12   |
| `title`             | `VARCHAR(160) NOT NULL`                                       | V12   |
| `body`              | `VARCHAR(500) NULL`                                           | V12   |
| `created_at`        | `DATETIME(6) NOT NULL`                                        | V12   |
| `read_at`           | `DATETIME(6) NULL`                                            | V12   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V12: `CONSTRAINT pk_notifications PRIMARY KEY (id)`
- V12: `CONSTRAINT uk_notifications_recipient_event UNIQUE (recipient_user_id, event_key)`
- V12: `CONSTRAINT fk_notifications_recipient FOREIGN KEY (recipient_user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V12: `CONSTRAINT fk_notifications_appointment FOREIGN KEY (appointment_id) REFERENCES appointments (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V12: `CONSTRAINT chk_notifications_event_type CHECK (event_type IN ( 'APPOINTMENT_CREATED', 'APPOINTMENT_RESCHEDULED', 'APPOINTMENT_CANCELLED', 'APPOINTMENT_CONFIRMED' ))`
- V12: `CONSTRAINT chk_notifications_event_key CHECK ( CHAR_LENGTH(TRIM(event_key)) > 0 AND CAST(event_key AS BINARY) = CAST(TRIM(event_key) AS BINARY) )`
- V12: `CONSTRAINT chk_notifications_title CHECK (CHAR_LENGTH(TRIM(title)) > 0)`
- V12: `CONSTRAINT chk_notifications_read_at CHECK (read_at IS NULL OR read_at >= created_at)`
- V12: `INDEX ix_notifications_recipient_created_id (recipient_user_id, created_at, id)`
- V12: `INDEX ix_notifications_appointment (appointment_id)`

### `audit_logs`

| Column           | SQL type / thuộc tính                                        | Nguồn |
| ---------------- | ------------------------------------------------------------ | ----- |
| `id`             | `BIGINT NOT NULL AUTO_INCREMENT`                             | V13   |
| `actor_user_id`  | `BIGINT NULL`                                                | V13   |
| `actor_role`     | `VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V13   |
| `action`         | `VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V13   |
| `entity_type`    | `VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V13   |
| `entity_id`      | `BIGINT NULL`                                                | V13   |
| `result`         | `VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL` | V13   |
| `event_key`      | `VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL`    | V13   |
| `correlation_id` | `VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL`     | V13   |
| `metadata`       | `VARCHAR(500) NULL`                                          | V13   |
| `occurred_at`    | `DATETIME(6) NOT NULL`                                       | V13   |

PK / FK / UNIQUE / CHECK / indexes (khai báo SQL):

- V13: `CONSTRAINT pk_audit_logs PRIMARY KEY (id)`
- V13: `CONSTRAINT fk_audit_logs_actor FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT`
- V13: `CONSTRAINT uk_audit_logs_event_key UNIQUE (event_key)`
- V13: `CONSTRAINT chk_audit_logs_actor_role CHECK (actor_role IN ( 'ADMIN', 'DOCTOR', 'RECEPTIONIST', 'PATIENT', 'SYSTEM' ))`
- V13: `CONSTRAINT chk_audit_logs_result CHECK (result IN ('SUCCESS', 'DENIED', 'FAILED'))`
- V13: `CONSTRAINT chk_audit_logs_action CHECK ( CHAR_LENGTH(TRIM(action)) > 0 AND CAST(action AS BINARY) = CAST(TRIM(action) AS BINARY) )`
- V13: `CONSTRAINT chk_audit_logs_entity_type CHECK ( CHAR_LENGTH(TRIM(entity_type)) > 0 AND CAST(entity_type AS BINARY) = CAST(TRIM(entity_type) AS BINARY) )`
- V13: `INDEX ix_audit_logs_occurred_id (occurred_at, id)`
- V13: `INDEX ix_audit_logs_actor_occurred_id (actor_user_id, occurred_at, id)`
- V13: `INDEX ix_audit_logs_action_occurred_id (action, occurred_at, id)`
- V13: `INDEX ix_audit_logs_entity (entity_type, entity_id)`

## 4. DB constraints và service validations

- **Users/V14:** 13 cột; user cũ backfill auth_provider LOCAL, google_sub NULL.
  UK google_sub cho phép nhiều NULL, non-NULL phải unique theo collation kế thừa
  utf8mb4_0900_ai_ci; không khẳng định Google Sub binary/case-sensitive.
  CHECK provider chỉ LOCAL/GOOGLE (theo collation hiện hành), không có CHECK ràng buộc
  provider với role hoặc bắt buộc google_sub. ACTIVE/PATIENT, token verification, không auto-link
  theo email là policy AuthService, không phải DB constraint. LOCAL có Sub lịch sử được giữ nguyên.
- **Catalog/patients:** canonical code/email và unique ở DB; eligible user role/ACTIVE,
  quyền liên kết, chuyên khoa hoạt động, DOB không tương lai là service validation.
  phone/name/DOB không unique, không tự ghép Patient theo các giá trị này.
- **Schedules:** không có unique doctor/start/end hay exclusion constraint. Service khóa Doctor
  để chống overlap ACTIVE, kiểm tra cùng ngày Việt Nam, grid/duration và tương lai.
- **Appointments:** active_slot_start_utc là generated STORED, chỉ CANCELLED trả NULL;
  NO_SHOW/COMPLETED vẫn giữ slot lịch sử. UNIQUE doctor+active_slot bảo vệ slot bằng start,
  không tự chống mọi khoảng thời gian overlap tùy ý. Composite FK schedule+doctor bảo vệ
  ownership schedule, ngoài FK schedule đơn. request_fingerprint CHECK độ dài/lowercase-trim,
  không kiểm tra đầy đủ hex SHA-256. Service tính fingerprint và so replay theo actor/requestKey.
  Cancel/reschedule metadata có CHECK thời gian/độ dài, không có DB CHECK bắt buộc cặp actor/time.
- **Concurrency:** Appointment và DoctorSchedule có @Version; book/reschedule/cancel và schedule
  patch dùng method READ_COMMITTED và khóa Doctor; AppointmentService refresh entity liên quan sau khóa,
  schedule patch đọc lại active appointments sau khóa.
  Version stale, state/time/ownership, containment/grid, inactive user/profile do service kiểm tra.
  Same-slot PENDING/current-version là no-op; CONFIRMED vẫn reset PENDING, stale vẫn 409.
- **Medical records:** một record/appointment; không có status DRAFT/FINAL column.
  DTO status suy ra appointment. Completion/release có cặp timestamp/actor CHECK;
  chỉ assigned Doctor sửa nháp/hoàn tất/công bố. Patient chỉ đọc COMPLETED đã released.
  V10 backfill các record joined appointment COMPLETED có completed_at/by, lấy metadata completion
  làm historical release, giữ content/version/old timestamps; completion mới không auto-release.
- **Prescriptions:** một prescription/record, nhiều items theo sort_order; không status/notes/
  is_simulation/version column riêng trong prescriptions. Nhãn simulation ở API; @Version qua
  medical_records dùng khi thay toàn bộ đơn. Không kho thuốc/đơn pháp lý/tư vấn tự động.
- **Notifications:** recipient_user_id và appointment_id đều NOT NULL/FK. Bốn event_type
  APPOINTMENT_CREATED/RESCHEDULED/CANCELLED/CONFIRMED; không RECORD_RELEASED.
  Event key `appointment:{id}:version:{postChangeVersion}:event:{eventType}`;
  unique recipient+key chống trùng. Chỉ phát cho PATIENT/DOCTOR ACTIVE có liên kết phù hợp;
  không broadcast staff/email/SMS. Flush appointment rồi ghi notification cùng transaction.
- **Audit:** event_key nullable UNIQUE; appointment key `appointment:{id}:v{version}:{ACTION}`
  (BOOKED/RESCHEDULED/CANCELLED/CONFIRMED/CHECKED_IN/NO_SHOW), user key `user:{id}:REGISTERED`
  hoặc GOOGLE_REGISTERED; medical key `medical_record:{id}:v{version}:COMPLETED`/RELEASED.
  Profile update ghi event_key NULL. Đây là key khác notification. metadata VARCHAR(500) chứa allowlisted text/JSON string, không SQL JSON.
  entity_id là logical reference, không polymorphic FK. DB cho phép SUCCESS/DENIED/FAILED,
  nhưng hook hiện hành recordSuccess không có nghĩa mọi request lỗi/login thất bại đều được audit.
  Không API sửa/xóa audit; DB account vẫn cần least privilege/retention policy riêng.

Chi tiết payload, pagination, ownership, status/error code:
[API_CONTRACT](../API_CONTRACT.md). Không để FK/CHECK thay authorization của service.

## 5. Verification, rollout và giới hạn

Theo báo cáo Final Integration được bàn giao: MySQL 269 PASS, fresh V1–V14,
upgrade V13→V14/LOCAL backfill/unique/CHECK/null/default/data preservation,
Flyway validate/migration integrity và Hibernate validate PASS trên QA cô lập.
Đây là evidence được báo cáo trước task documentation, không chạy lại tại FIX-07A và không chứng nhận production.
[Runner và evidence policy](../../database/README.md) mô tả hash V1–V14 và cleanup.
H2 không kiểm tra MySQL dialect/generated column/collation. Không suy ra count remote Unit/H2 từ local.

Backup/restore/RPO/RTO, production rollout/bind/firewall, historical LOCAL auto-link inventory
và migration trên DB production vẫn là release gates. FR-15 QR Payment PLANNED;
FR-16 Backend catalog đã triển khai bằng V15; chưa full FE integration. FR-15/17/18 đã duyệt thiết kế nhưng chưa có Payment/Refund/Billing tables; AI và FR-19–FR-26 chưa được triển khai.

## Phụ lục lịch sử D01/D02 — không dùng làm schema hiện hành

Các mục 11–13 dưới đây được giữ nguyên để bảo toàn evidence tại thời điểm đó. Những chữ
PROPOSED/PENDING, số cột/count, tên cột/status và tham chiếu mục cũ chỉ có ý nghĩa lịch sử;
source/schema/quyết định hiện hành nằm ở mục 1–5 phía trên. Không dùng danh sách UNIQUE/FK
đề xuất D01 hoặc câu “chưa có backend” của D02 để mô tả baseline V14.

## 11. Rà soát ERD/UNIQUE/FK sau kiểm thử runtime

Ngày 2026-11-20: kiểm tra cấu trúc ERD xác nhận 11 entity, mọi PK/FK được khai báo BIGINT.
Đây là **review thiết kế**, không phải chứng nhận constraint đã tồn tại trong database.
SELECT metadata trên Clinic hiện có trả về 0 bảng và 0 constraint trong clinic_management_db;
đúng với việc chưa áp dụng migration nghiệp vụ. Không tạo V1/V001 trong lần kiểm tra này.

### Danh mục UNIQUE cần Backend xác nhận

Ngoài 11 PRIMARY KEY, có **15 UNIQUE key đề xuất**:

| Bảng | UNIQUE đề xuất | Mục đích / lưu ý review |
| --- | --- | --- |
| users | (email) | Sau canonicalization, không tái sử dụng email tài khoản đã disabled |
| specialties | (code), (name) | Cần chốt so sánh dấu/hoa thường cho name |
| doctors | (user_id), (doctor_code), (license_number) | License nullable; không dùng tên bác sĩ làm unique |
| patients | (user_id), (patient_code) | user_id nullable cho bệnh nhân vãng lai; không unique phone/name |
| doctor_schedules | (doctor_id, starts_at, ends_at), (id, doctor_id) | Key thứ nhất chỉ chặn khoảng trùng hẳn; key thứ hai phục vụ composite FK |
| appointments | (appointment_code), (created_by, request_key) | Idempotency theo actor, cần so fingerprint trước khi trả kết quả cũ |
| medical_records | (appointment_id) | Tối đa một hồ sơ cho một lượt hẹn |
| prescriptions | (medical_record_id) | Tối đa một đơn mô phỏng cho một hồ sơ theo giả định D01 |
| prescription_items | (prescription_id, line_no) | Không trùng số dòng trong một đơn |

### Danh mục FOREIGN KEY cần Backend xác nhận

Có **15 FK đề xuất** (composite FK tính là một constraint). Tất cả dùng cùng BIGINT
signed và RESTRICT khi DELETE/UPDATE như quy ước mục 2:

| Bảng con | Cột FK → bảng/cột cha |
| --- | --- |
| doctors | user_id → users.id; specialty_id → specialties.id |
| patients | user_id nullable → users.id |
| doctor_schedules | doctor_id → doctors.id |
| appointments | patient_id → patients.id; doctor_id → doctors.id; (schedule_id, doctor_id) → doctor_schedules.(id, doctor_id); created_by → users.id; checked_in_by nullable → users.id |
| medical_records | appointment_id → appointments.id |
| prescriptions | medical_record_id → medical_records.id |
| prescription_items | prescription_id → prescriptions.id |
| notifications | user_id → users.id; appointment_id nullable → appointments.id |
| audit_logs | actor_user_id nullable → users.id |

Không có FK đa hình cho audit_logs.entity_id. Không thêm patient_id/doctor_id trùng
lặp vào medical_records/prescriptions; suy ra từ appointment. Cardinality trên ERD
phù hợp các key nói trên, kể cả patient chưa có user và đơn DRAFT chưa có item.

### Kết luận review và giới hạn

- Không phát hiện mâu thuẫn PK/FK/UNIQUE trong bản đề xuất hiện tại; vẫn phải Backend
  phê duyệt cardinality và kiểm thử constraint thật sau khi có migration được duyệt.
- UNIQUE lịch làm việc/giờ bắt đầu không thay được giao thức khóa chống overlap.
  Mục 6 và các case SCH/APT là bắt buộc trước khi xác nhận đặt lịch an toàn.
- FK không kiểm tra role/ownership, containment thời gian, ít nhất một item khi FINAL,
  hoặc tính bất biến bệnh án. Các luật đó phải được service kiểm tra trong transaction.
- Giới hạn cần chốt: một role/user, một specialty/doctor, một record/appointment,
  một prescription/record; chưa thể xác nhận các giả định này phù hợp FR khi chưa có đặc tả.
- Chưa kiểm thử ghi dữ liệu nghiệp vụ, quyền API, migration hay backup/restore; bảng probe
  persistence chỉ nằm ở instance thử nghiệm riêng, không phải schema Clinic được duyệt.

## 12. Đối chiếu FR-01–FR-14 sau đồng bộ đầu vào D02

Đã có và đọc [FEATURE_SCOPE](../requirements/FEATURE_SCOPE.md),
[API_CONTRACT](../API_CONTRACT.md), [SCHEMA_REVIEW_D01](../SCHEMA_REVIEW_D01.md).
Blocker thiếu nguồn của D01 đã được giải quyết. Mapping dưới đây là review phạm vi,
**không phải kết quả kiểm thử API hoặc phê duyệt toàn bộ 11 bảng**.

| FR | Nội dung | Nền dữ liệu / QA | Trạng thái và gap |
| --- | --- | --- | --- |
| FR-01 | Xác thực/phân quyền | users; V1; 46 DB/Flyway checks; Postman AUTH-D02 | DB users tested; Auth API/role/ownership/JWT PENDING |
| FR-02 | Hồ sơ cá nhân | users.full_name; AUTH-D02-13/14, AUTH-02 | Chưa có profile API; contact/phone mở rộng chưa có trong V1 |
| FR-03 | Bác sĩ | doctors.user_id UNIQUE/FK, specialty_id; CRUD-02 | D03/D04, chưa tạo bảng/profile |
| FR-04 | Chuyên khoa | specialties.code/name UNIQUE; CRUD-01 | PROPOSED, chưa migration |
| FR-05 | Bệnh nhân | patients.code/user_id UNIQUE, nullable login; CRUD-03, ACL | D03/D04; không tự liên kết email/phone |
| FR-06 | Lịch làm việc | doctor_schedules; SCH-01/02 | PROPOSED; cần chốt slot tính động, thời lượng và payload |
| FR-07 | Đặt/đổi/hủy | appointments, khóa bác sĩ; APT-01–07 | PROPOSED; BOOKED vs PENDING/CONFIRMED, slotId và conflict code còn mở |
| FR-08 | Xác nhận/check-in | appointments.checked_in_by/at; CHK-01/02 | PROPOSED; bổ sung/duyệt bước confirmation và quyền actor trước migration |
| FR-09 | Hồ sơ khám | medical_records.appointment_id UNIQUE; MED-01/02 | PROPOSED; tạo từ CHECKED_IN vs IN_PROGRESS và release cần chốt |
| FR-10 | Lịch sử khám | record → appointment → patient/doctor; ACL-01–04 | PROPOSED; phạm vi bác sĩ đọc lịch sử khác bác sĩ và release còn mở |
| FR-11 | Đơn mô phỏng | prescriptions + items, simulation CHECK; MED-03 | PROPOSED; không kê đơn pháp lý/bán thuốc/tồn kho |
| FR-12 | Dashboard | Aggregate appointments/patients theo quyền và UTC | Chưa triển khai; cần thêm test đối soát số đếm, không có doanh thu |
| FR-13 | Thông báo | notifications owner; ACL/APT | PROPOSED; cần chốt dedup event key trước rollout, không gửi clinical payload |
| FR-14 | Báo cáo/audit | audit_logs + aggregate, ACL-04 | PROPOSED; append-only, retention và export cần chốt; V1 chưa có audit table |

FR-15 thanh toán/QR vẫn ngoài D01–D15. Các khác biệt lịch khám/bệnh án được ghi trong
SCHEMA_REVIEW_D01 không bị tự giải quyết bằng V1 users.

## 13. CL-D02-DB — V1 users, kết quả thực tế và BE handoff

### Phê chuẩn phạm vi D02 và version

Yêu cầu CL-D02-DB cho phép Database/QA chuẩn bị duy nhất
[V1__create_users.sql](../../backend/src/main/resources/db/migration/V1__create_users.sql)
và chạy trên database thử nghiệm riêng. Quyết định này thay thế điều kiện chưa được tạo
V1 trong tài liệu D01 **riêng cho users**; không phải phê duyệt chạy trên Clinic dùng chung.
Không có V001, bảng profile, payment/QR, seed admin hay tài khoản mật khẩu mặc định.

### Schema đã được xác minh trên instance QA

| Cột | Kiểu thực tế | Null/default | Ghi chú |
| --- | --- | --- | --- |
| id | BIGINT signed | NOT NULL AUTO_INCREMENT | PRIMARY KEY |
| email | VARCHAR(254), utf8mb4_bin | NOT NULL, không default | uk_users_email UNIQUE, chk_users_email_canonical |
| password_hash | VARCHAR(255) | NOT NULL, không default | BE hash; DB không tự kiểm chứng thuật toán hash |
| full_name | VARCHAR(120) | NOT NULL, không default | Unicode utf8mb4; @NotBlank/độ dài do BE validate |
| role | VARCHAR(20), utf8mb4_0900_bin | NOT NULL, không default | chk_users_role: ADMIN/DOCTOR/RECEPTIONIST/PATIENT |
| status | VARCHAR(16), utf8mb4_0900_bin | NOT NULL, không default | chk_users_status: ACTIVE/DISABLED |
| last_login_at | DATETIME(6) | NULL, mặc định NULL | Cập nhật sau login thành công bởi BE |
| created_at | DATETIME(6) | NOT NULL, không default | BE cấp UTC |
| updated_at | DATETIME(6) | NOT NULL, không default | BE cấp UTC; không có ON UPDATE ngầm |

InnoDB; table charset utf8mb4, collation utf8mb4_0900_ai_ci. Ba CHECK đều ENFORCED.
role/status dùng binary NO PAD để không nhận lowercase hoặc khoảng trắng thừa.
Email binary + CHECK so byte với LOWER(TRIM(email)) chặn uppercase, khoảng trắng đầu/cuối
và chuỗi rỗng; UNIQUE bảo vệ giá trị canonical. BE phải canonicalize trước lookup/insert
(trim + lowercase Locale.ROOT cho miền email được hỗ trợ) và bắt duplicate race thành 409.
Không dùng mặc định accent-insensitive của bảng để gộp hai địa chỉ khác dấu.
Policy Unicode/IDN email và giới hạn password cần BE chốt; kiểm thử canonical hiện có
ASCII và ký tự Unicode của full_name, không tuyên bố mọi Unicode case-fold tương đương Java.

CHECK email không thay validation định dạng email; NOT NULL không thay @NotBlank;
DB cho phép ADMIN để provision nội bộ sau review, public API phải ép role PATIENT.
Password hash/timestamps không được ghi bằng giá trị mặc định. D02 chưa có FK nghiệp vụ.

### Evidence thực tế

Nguồn máy đọc được: [CL-D02-DB.json](../qa/evidence/CL-D02-DB.json).
Project QA `clinic-d02-db-f5df4c1242`, host port `63493`, volume riêng
`clinic-d02-db-f5df4c1242_clinic_mysql_data`; đã dừng container sau test và giữ volume.
Shared Clinic trước/sau vẫn 0 bảng/0 constraint, metadata container không đổi.
Không kết nối database SmartExpense; không xóa database/volume.

- Boot JAR build thành công, dùng đúng BOM BE: Flyway core/mysql **12.4.0**, Java 21.
- **46/46 PASS** trên MySQL 8.4: schema 9 cột, signed BIGINT/PK/auto increment,
  UNIQUE, 3 CHECK enforced, NOT NULL, UTC/DATETIME(6), Unicode roundtrip, không seed/FK.
- Flyway lần đầu applied **1**, version **1**; lần hai applied **0**, validate thành công,
  một history row SQL, script/checksum không đổi. Flyway checksum **1116148885**.
- SHA-256 V1: `27043f2c2669b8b666d4c17f9be12d14cc40a7e96451ad10b2a99f3b07955edf`.
  Không sửa migration sau khi đã áp dụng ở instance QA.
- Test fixture đều synthetic, rollback về users 0 hàng; không seed tài khoản đăng nhập.
- Postman/Newman **5 request / 15 assertion PASS** cho scaffold; **14 ca Auth PENDING**.
  401 denyAll không phải bằng chứng register/login/JWT/role đã hoạt động.

### Điều kiện bàn giao BE và phạm vi chưa triển khai

Chưa có User Entity, Auth Service/Controller/DTO trong source đã đồng bộ; compatibility
JPA với User Entity là **PENDING**, không suy ra từ việc app không có entity boot được.
Không sửa Service/Controller/Entity của BE. BE cần:

1. Mapping Long signed BIGINT + IDENTITY, field lengths/naming như bảng; enum STRING
   đúng bốn role/hai status; datetime precision 6 và UTC, lastLoginAt nullable.
2. DTO không trả passwordHash; register chỉ PATIENT/ACTIVE; không nhận role/status/id/hash
   hoặc tự tạo/link Doctor/Patient profile. Lookup email cùng canonicalization như insert.
3. Hash password, giới hạn/validation DTO, xử lý 1062 an toàn; quản lý createdAt/updatedAt;
   disabled không đăng nhập; lastLoginAt chỉ khi thành công.
4. Chốt JWT transport, response/token field, expiry, CSRF/CORS và API status; provision
   fixture disabled/token sai chữ ký/hết hạn và hai account để chạy 14 ca Postman.
5. Review V1 trước bất kỳ default startup/migrate nào vào shared Clinic. Giữ
   ddl-auto=validate, clean-disabled=true, baseline-on-migrate=false; không repair/clean
   hoặc sửa V1 đã áp dụng. Rollout/backup shared DB vẫn chưa được chạy trong D02.

Quan hệ Doctor/Patient trong ERD giữ nguyên cho D03/D04; 10 bảng ngoài users và các
FK/booking/concurrency/medical authorization/audit/backup-restore vẫn chưa triển khai.

## S4-04-A — V16 appointment checkout metadata

Foundation development/QA; không tạo payment/refund/billing tables hoặc V17. V1–V15 giữ nguyên.
Existing appointments được DEFAULT LEGACY, giữ ID/status/version và toàn bộ dữ liệu cũ;
không backfill service, giá, cọc hoặc financial owner giả.

| appointments column | Type / null / default |
| --- | --- |
| booking_mode | VARCHAR(16) ASCII/ascii_bin NOT NULL DEFAULT 'LEGACY' |
| medical_service_id | BIGINT NULL, FK medical_services(id), DELETE/UPDATE RESTRICT |
| service_code_snapshot | VARCHAR(32) ASCII/ascii_bin NULL |
| service_name_snapshot | VARCHAR(120) NULL, table utf8mb4 collation |
| price_snapshot_vnd | BIGINT NULL |
| deposit_snapshot_vnd | BIGINT NULL |
| slot_minutes_snapshot | SMALLINT NULL |
| refund_policy_version | VARCHAR(32) ASCII/ascii_bin NULL |
| refund_anchor_start_at | DATETIME(6) NULL, UTC |
| financial_owner_user_id | BIGINT NULL, FK users(id), DELETE/UPDATE RESTRICT |
| hold_expires_at | DATETIME(6) NULL, UTC |

CHECK `chk_appointments_checkout`: LEGACY yêu cầu mọi metadata còn lại NULL; SERVICE yêu cầu
service/code/name/price/deposit/duration/policy/anchor đầy đủ; code/name không blank, price ≥ 0,
0 ≤ deposit ≤ price, slot 15/30/60, endAt = startAt + duration, policy `S4-V1`.
Financial owner nullable cho walk-in, được snapshot tại booking, không chuyển khi relink.
Zero deposit yêu cầu deadline NULL; positive deposit yêu cầu deadline = created_at + 10 phút.
CHECK `chk_appointments_payment_hold`: AWAITING_PAYMENT chỉ SERVICE/cọc dương và startAt ≥ deadline.
Status CHECK bổ sung AWAITING_PAYMENT; index `ix_appointments_status_hold_id(status,hold_expires_at,id)`.
Generated active-slot column và UNIQUE V6 giữ nguyên: hold chiếm slot, CANCELLED giải phóng slot.
Snapshot không update qua entity; hold expired giữ deadline/anchor và cancellation reason
`PAYMENT_HOLD_EXPIRED`, không sửa PAID history vì chưa có payment persistence.

Lock order: Specialty → MedicalService → Patient → Users tăng dần ID → Doctor → Schedule →
Appointment → Notification/Audit. Expiry bỏ qua catalog, bắt đầu từ Patient. READ_COMMITTED
cho checkout/expiry và appointment writers cần recheck; refresh state sau lock. Khi phát hiện
expired slot thuộc patient khác, rollback checkout trước khi expire riêng rồi retry để không
lấy ngược patient lock. Legacy reclaim cũng hoàn tất trước booking transaction. Không network I/O.
Không tuyên bố deadlock-free tuyệt đối; FK/flush và transaction khác vẫn cần regression khi mở S4-05.

## S4-05-A — V17 payment infrastructure

V17 adds `payment_orders`, `cash_receipts`, `payment_webhook_events`; it does not rewrite V1–V16,
backfill legacy/foundation appointments, alter old snapshots, or seed financial data. It extends the
notification event CHECK with PAYMENT_RECEIVED. Refunds, bills and receipt_allocations are deferred to V18/S4-06.

| Table | Identity / constraints / durable metadata |
| --- | --- |
| payment_orders | One UNIQUE appointment FK (RESTRICT); globally unique positive safe-integer order_code (appointment ID); provider+channel+payment_link_id UNIQUE; positive BIGINT amount; PENDING/PAID; NEW/IN_FLIGHT/READY/UNKNOWN/FAILED; original hold deadline; paid_at iff PAID; review_reason; attempts, next_attempt_at, lease_token/lease_until, reconciliation_requested, cancel_completed; optimistic version; UTC DATETIME(6) created/updated |
| cash_receipts | Append-only positive BIGINT VND; UNIQUE(provider,channel,transaction_reference); original order_code/link identity/time; nullable RESTRICT payment_order FK for unmatched money; APPLIED/REVIEW and review_reason; UTC DATETIME(6) created_at |
| payment_webhook_events | UNIQUE SHA-256 normalized deduplication key; provider/channel/order/link/reference/amount/currency/time only; RECEIVED/PROCESSED/REVIEW; retry schedule and processing metadata; no raw payload/PII |

ASCII binary collation protects provider/channel/reference identities. Work, payment-history and review
indexes are defined in the migration. No financial FK cascades delete/update. Receipt amount is immutable;
conflicting references produce review without overwriting history. Aggregate totals use BigInteger, not SQL
signed BIGINT SUM or floating point. Tables use explicit JDBC repository SQL in the same datasource and
transaction manager as appointment JPA; Flyway/schema integration tests validate these tables directly.
Hibernate validate continues to validate all mapped appointment/domain entities.

Checkout flushes appointment before inserting its order, within the same transaction. Workers claim only
payment-row leases in short transactions, release all locks before SDK calls, and fence persistence with
the lease token and expiry. Settlement locks Patient → ordered Users (including financial owner snapshot)
→ Doctor → Schedule → Appointment → PaymentOrder → receipts → notification/audit. It skips catalog locks
because it does not mutate catalog. Recheck uses refreshed appointment state after locking. Expiration
and patient cancellation keep the existing parent order and never acquire payment first.

Verified receipts, payment PAID, appointment PENDING, version increments, owner notification and audit
commit atomically. At or after hold deadline, even an earlier received webhook cannot revive the hold.
Provider create/get/cancel and webhook proof lookup are outside DB transactions. Recovery looks up the
same orderCode; no additional order is created. Cancellation is best effort and does not prove no future
transfer can arrive. Reconciliation requests invalidate any prior lease so a stale worker cannot clear them.

## S4-06-A — V18 refund and billing infrastructure

V18 preserves V1–V17 bytes, rows, provider receipt uniqueness and history; no monetary backfill or seeds.
It adds nullable SERVICE cancellation entitlement/retained snapshots to appointments, guarded by a CHECK
requiring CANCELLED state, nonnegative amounts and retained = eligible − refund. Historical rows stay null.

| Table | Constraints / durable identity |
| --- | --- |
| refunds | RESTRICT receipt FK, nullable payment/appointment FKs, positive BIGINT amount ≤ eligible snapshot; REQUESTED/APPROVED/COMPLETED/REVIEW; policy/reason; approval/completion actors/times; UNIQUE automatic cancellation policy key; creator/requestKey/fingerprint; globally UNIQUE transfer reference; completer/requestKey/fingerprint; version; state CHECKs require approval and completion metadata |
| bills | UNIQUE appointment, UNIQUE code, creator/requestKey/fingerprint; DRAFT/ISSUED; SERVICE/CANCELLATION_FEE/NO_SHOW_FEE; service ID/name and nonnegative amount snapshot; mock provenance; issuer/time iff ISSUED; version; RESTRICT appointment/service/actor FKs |
| receipt_allocations | Positive BIGINT amount, RESTRICT receipt and bill FKs; UNIQUE receipt (one receipt belongs to one appointment/bill); UTC created_at |
| cash_receipts extension | Provider widened to MOCK/PAYOS/CASH/BANK_MANUAL; nullable original order/link for manual receipts only; origin_bill/creator/requestKey/fingerprint with RESTRICT FKs and UNIQUE creator/key. Identity CHECK requires original provider identity without manual metadata, or manual identity without provider order. Existing UNIQUE(provider,channel,transaction_reference), amount/reconciliation constraints and immutable values remain |

All new financial FKs RESTRICT update/delete; timestamp precision is UTC microseconds. Issued bill
snapshots and provider receipts have no mutation API. Individual money uses BIGINT; cross-row sums use
Java BigInteger. Row CHECKs do not replace cross-row conservation: services recheck allocations + all
reserved/completed refund amounts ≤ receipt, allocations ≤ bill, under ordered database locks.
REVIEW retains its reservation; completion changes its classification without consuming money twice.

Financial writes acquire Specialty/Service → Patient → Users ordered (including immutable owner and
actor) → Doctor → Schedule → Appointment → PaymentOrder → Receipts ordered → Refunds → Bill →
Allocations → audit/notification. Parent locks serialize concurrent settlement, cancellation, reschedule,
billing and collection. Unlinked receipts lock actor then receipt/refunds without inventing appointment
ownership. JPA appointment flush precedes refund inserts; FK parents/actors are already locked before
JDBC writes in the same transaction. Provider calls remain outside transactions. Reports use a single
REPEATABLE_READ snapshot, not independent summaries that can observe different financial states.

Fresh V1–V18 and V17→V18 tests preserve old values (including a verified synthetic V17 receipt), validate
Flyway/Hibernate, assert empty new money tables and retain receipt uniqueness/positive amount/FK checks.
See [current financial API](../API_CONTRACT.md#s4-06-a--refund-internal-billing-and-financial-reporting).
