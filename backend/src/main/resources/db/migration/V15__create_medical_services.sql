-- FR-16 catalog only. Prices are integer VND; no seed data or payment state.
CREATE TABLE medical_services (
    id BIGINT NOT NULL AUTO_INCREMENT,
    code VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(120) NOT NULL,
    specialty_id BIGINT NOT NULL,
    price_vnd BIGINT NOT NULL,
    deposit_vnd BIGINT NOT NULL,
    slot_minutes SMALLINT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    version BIGINT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT pk_medical_services PRIMARY KEY (id),
    CONSTRAINT uk_medical_services_code UNIQUE (code),
    CONSTRAINT fk_medical_services_specialty FOREIGN KEY (specialty_id) REFERENCES specialties(id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_medical_services_code CHECK (CHAR_LENGTH(code) BETWEEN 1 AND 32 AND REGEXP_LIKE(code, '^[A-Z0-9]', 'c') AND NOT REGEXP_LIKE(code, '[^A-Z0-9_-]', 'c')),
    CONSTRAINT chk_medical_services_name CHECK (CHAR_LENGTH(TRIM(name)) > 0),
    CONSTRAINT chk_medical_services_price CHECK (price_vnd >= 0),
    CONSTRAINT chk_medical_services_deposit CHECK (deposit_vnd >= 0 AND deposit_vnd <= price_vnd),
    CONSTRAINT chk_medical_services_slot CHECK (slot_minutes IN (15,30,60)),
    CONSTRAINT chk_medical_services_active CHECK (is_active IN (0,1)),
    CONSTRAINT chk_medical_services_version CHECK (version >= 0),
    INDEX ix_medical_services_specialty_active_code_id (specialty_id,is_active,code,id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
