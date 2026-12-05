-- Extend identities only; existing receipts and appointment snapshots are not backfilled.
ALTER TABLE appointments
    ADD COLUMN cancellation_type VARCHAR(24) NULL,
    ADD COLUMN eligible_deposit_vnd BIGINT NULL,
    ADD COLUMN refund_entitlement_vnd BIGINT NULL,
    ADD COLUMN retained_deposit_vnd BIGINT NULL,
    ADD CONSTRAINT chk_appointment_financial_cancellation CHECK (
      (cancellation_type IS NULL AND eligible_deposit_vnd IS NULL AND refund_entitlement_vnd IS NULL AND retained_deposit_vnd IS NULL)
      OR (booking_mode='SERVICE' AND status='CANCELLED' AND cancellation_type IS NOT NULL AND cancellation_type IN ('PATIENT_REQUEST','CLINIC_INITIATED')
        AND eligible_deposit_vnd IS NOT NULL AND refund_entitlement_vnd IS NOT NULL AND retained_deposit_vnd IS NOT NULL
        AND eligible_deposit_vnd>=0 AND refund_entitlement_vnd>=0 AND retained_deposit_vnd>=0
        AND refund_entitlement_vnd<=eligible_deposit_vnd AND retained_deposit_vnd=eligible_deposit_vnd-refund_entitlement_vnd)
    );

CREATE TABLE bills (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    appointment_id BIGINT NOT NULL,
    bill_code VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status VARCHAR(8) NOT NULL DEFAULT 'DRAFT',
    charge_type VARCHAR(24) NOT NULL,
    medical_service_id BIGINT NOT NULL,
    service_name VARCHAR(120) NOT NULL,
    amount_vnd BIGINT NOT NULL,
    is_mock BOOLEAN NOT NULL,
    created_by BIGINT NOT NULL,
    request_key VARCHAR(64) COLLATE utf8mb4_0900_bin NOT NULL,
    request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    issued_by BIGINT NULL,
    issued_at DATETIME(6) NULL,
    created_at DATETIME(6) NOT NULL,
    version BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT uk_bill_appointment UNIQUE (appointment_id),
    CONSTRAINT uk_bill_code UNIQUE (bill_code),
    CONSTRAINT uk_bill_request UNIQUE (created_by,request_key),
    CONSTRAINT fk_bill_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_bill_service FOREIGN KEY (medical_service_id) REFERENCES medical_services(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_bill_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_bill_issuer FOREIGN KEY (issued_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_bill_amount CHECK (amount_vnd>=0 AND version>=0),
    CONSTRAINT chk_bill_status CHECK (status IN ('DRAFT','ISSUED')),
    CONSTRAINT chk_bill_charge CHECK (charge_type IN ('SERVICE','CANCELLATION_FEE','NO_SHOW_FEE')),
    CONSTRAINT chk_bill_issue CHECK ((status='DRAFT' AND issued_at IS NULL AND issued_by IS NULL) OR (status='ISSUED' AND issued_at IS NOT NULL AND issued_by IS NOT NULL)),
    INDEX ix_bill_created (created_at,id),
    INDEX ix_bill_issued (issued_at,id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

ALTER TABLE cash_receipts DROP CHECK chk_receipt_provider;
ALTER TABLE cash_receipts
    MODIFY COLUMN provider VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    MODIFY COLUMN order_code BIGINT NULL,
    MODIFY COLUMN payment_link_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN origin_bill_id BIGINT NULL,
    ADD COLUMN created_by BIGINT NULL,
    ADD COLUMN request_key VARCHAR(64) COLLATE utf8mb4_0900_bin NULL,
    ADD COLUMN request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD CONSTRAINT fk_receipt_origin_bill FOREIGN KEY (origin_bill_id) REFERENCES bills(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT fk_receipt_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT uk_manual_receipt_request UNIQUE (created_by,request_key),
    ADD CONSTRAINT chk_receipt_provider CHECK (provider IN ('MOCK','PAYOS','CASH','BANK_MANUAL')),
    ADD CONSTRAINT chk_receipt_identity CHECK (
      (provider IN ('MOCK','PAYOS') AND order_code IS NOT NULL AND payment_link_id IS NOT NULL
        AND origin_bill_id IS NULL AND created_by IS NULL AND request_key IS NULL AND request_fingerprint IS NULL)
      OR (provider IN ('CASH','BANK_MANUAL') AND payment_order_id IS NULL AND order_code IS NULL AND payment_link_id IS NULL
        AND origin_bill_id IS NOT NULL AND created_by IS NOT NULL AND request_key IS NOT NULL AND request_fingerprint IS NOT NULL)
    );

CREATE TABLE refunds (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    receipt_id BIGINT NOT NULL,
    payment_order_id BIGINT NULL,
    appointment_id BIGINT NULL,
    amount_vnd BIGINT NOT NULL,
    eligible_amount_vnd BIGINT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'REQUESTED',
    reason VARCHAR(32) NOT NULL,
    policy_version VARCHAR(32) NULL,
    policy_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NULL,
    review_reason VARCHAR(32) NULL,
    created_by BIGINT NOT NULL,
    request_key VARCHAR(64) COLLATE utf8mb4_0900_bin NULL,
    request_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    requested_at DATETIME(6) NOT NULL,
    approved_by BIGINT NULL,
    approved_at DATETIME(6) NULL,
    completed_by BIGINT NULL,
    completed_at DATETIME(6) NULL,
    transfer_reference VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
    completion_request_key VARCHAR(64) COLLATE utf8mb4_0900_bin NULL,
    completion_fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    created_at DATETIME(6) NOT NULL,
    version BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT uk_refund_policy UNIQUE (policy_key),
    CONSTRAINT uk_refund_request UNIQUE (created_by,request_key),
    CONSTRAINT uk_refund_transfer UNIQUE (transfer_reference),
    CONSTRAINT uk_refund_completion_request UNIQUE (completed_by,completion_request_key),
    CONSTRAINT fk_refund_receipt FOREIGN KEY (receipt_id) REFERENCES cash_receipts(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_refund_payment FOREIGN KEY (payment_order_id) REFERENCES payment_orders(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_refund_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_refund_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_refund_approver FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_refund_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_refund_amount CHECK (amount_vnd>0 AND eligible_amount_vnd>=amount_vnd AND version>=0),
    CONSTRAINT chk_refund_status CHECK (status IN ('REQUESTED','APPROVED','COMPLETED','REVIEW')),
    CONSTRAINT chk_refund_reason CHECK (reason IN ('PATIENT_CANCELLATION','CLINIC_CANCELLATION','LATE_PAYMENT','AMOUNT_MISMATCH','OVERPAYMENT')),
    CONSTRAINT chk_refund_completion CHECK ((status='COMPLETED' AND completed_at IS NOT NULL AND completed_by IS NOT NULL
      AND transfer_reference IS NOT NULL AND completion_request_key IS NOT NULL AND completion_fingerprint IS NOT NULL)
      OR (status<>'COMPLETED' AND completed_at IS NULL AND completed_by IS NULL AND transfer_reference IS NULL
        AND completion_request_key IS NULL AND completion_fingerprint IS NULL)),
    CONSTRAINT chk_refund_approval CHECK ((status='REQUESTED' AND approved_at IS NULL AND approved_by IS NULL)
      OR (status<>'REQUESTED' AND approved_at IS NOT NULL AND approved_by IS NOT NULL)),
    INDEX ix_refund_receipt (receipt_id,id),
    INDEX ix_refund_appointment (appointment_id,id),
    INDEX ix_refund_created (created_at,id),
    INDEX ix_refund_completed (completed_at,id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE TABLE receipt_allocations (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    receipt_id BIGINT NOT NULL,
    bill_id BIGINT NOT NULL,
    amount_vnd BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    CONSTRAINT uk_allocation_receipt UNIQUE (receipt_id),
    CONSTRAINT fk_allocation_receipt FOREIGN KEY (receipt_id) REFERENCES cash_receipts(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT fk_allocation_bill FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT chk_allocation_amount CHECK (amount_vnd>0),
    INDEX ix_allocation_bill (bill_id,id)
) ENGINE=InnoDB;
