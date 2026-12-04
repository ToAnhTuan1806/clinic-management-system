-- Checkout foundation only: no payment persistence or settlement.
ALTER TABLE appointments
    ADD COLUMN booking_mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'LEGACY',
    ADD COLUMN medical_service_id BIGINT NULL,
    ADD COLUMN service_code_snapshot VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN service_name_snapshot VARCHAR(120) NULL,
    ADD COLUMN price_snapshot_vnd BIGINT NULL,
    ADD COLUMN deposit_snapshot_vnd BIGINT NULL,
    ADD COLUMN slot_minutes_snapshot SMALLINT NULL,
    ADD COLUMN refund_policy_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN refund_anchor_start_at DATETIME(6) NULL,
    ADD COLUMN financial_owner_user_id BIGINT NULL,
    ADD COLUMN hold_expires_at DATETIME(6) NULL,
    ADD CONSTRAINT fk_appointments_medical_service FOREIGN KEY (medical_service_id) REFERENCES medical_services(id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT fk_appointments_financial_owner FOREIGN KEY (financial_owner_user_id) REFERENCES users(id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,
    ADD CONSTRAINT chk_appointments_checkout CHECK (
        (booking_mode='LEGACY' AND medical_service_id IS NULL AND service_code_snapshot IS NULL
         AND service_name_snapshot IS NULL AND price_snapshot_vnd IS NULL AND deposit_snapshot_vnd IS NULL
         AND slot_minutes_snapshot IS NULL AND refund_policy_version IS NULL AND refund_anchor_start_at IS NULL
         AND financial_owner_user_id IS NULL AND hold_expires_at IS NULL)
        OR
        (booking_mode='SERVICE' AND medical_service_id IS NOT NULL AND service_code_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(service_code_snapshot))>0
         AND service_name_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(service_name_snapshot))>0
         AND price_snapshot_vnd IS NOT NULL AND price_snapshot_vnd>=0
         AND deposit_snapshot_vnd IS NOT NULL AND deposit_snapshot_vnd>=0 AND deposit_snapshot_vnd<=price_snapshot_vnd
         AND slot_minutes_snapshot IS NOT NULL AND slot_minutes_snapshot IN (15,30,60)
         AND end_at_utc=DATE_ADD(start_at_utc,INTERVAL slot_minutes_snapshot MINUTE)
         AND refund_policy_version IS NOT NULL AND refund_policy_version='S4-V1'
         AND refund_anchor_start_at IS NOT NULL
         AND ((deposit_snapshot_vnd=0 AND hold_expires_at IS NULL)
              OR (deposit_snapshot_vnd>0 AND hold_expires_at IS NOT NULL AND hold_expires_at=DATE_ADD(created_at,INTERVAL 10 MINUTE))))
    ),
    ADD CONSTRAINT chk_appointments_payment_hold CHECK (
        status<>'AWAITING_PAYMENT' OR
        (booking_mode='SERVICE' AND deposit_snapshot_vnd>0 AND hold_expires_at IS NOT NULL AND start_at_utc>=hold_expires_at)
    ),
    ADD INDEX ix_appointments_status_hold_id (status,hold_expires_at,id);
ALTER TABLE appointments DROP CHECK chk_appointments_status;
ALTER TABLE appointments ADD CONSTRAINT chk_appointments_status CHECK (
    status IN ('AWAITING_PAYMENT','PENDING','CONFIRMED','CHECKED_IN','IN_PROGRESS','COMPLETED','CANCELLED','NO_SHOW')
);
-- The V6 generated active-slot column and its UNIQUE constraint are intentionally unchanged.
