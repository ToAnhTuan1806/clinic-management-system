package com.clinicmanagement.entity;

import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import java.time.Instant;

@Entity
@Table(name = "appointments")
public class Appointment {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "appointment_code", nullable = false, unique = true, length = 32)
    private String appointmentCode;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "patient_id", nullable = false)
    private Patient patient;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "doctor_id", nullable = false)
    private Doctor doctor;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "schedule_id", nullable = false)
    private DoctorSchedule schedule;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "created_by", nullable = false)
    private User createdBy;

    @Column(name = "start_at_utc", nullable = false)
    private Instant startAt;

    @Column(name = "end_at_utc", nullable = false)
    private Instant endAt;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 16)
    private AppointmentStatus status;

    @Column(name = "reason", length = 500)
    private String reason;

    @Column(name = "cancelled_at")
    private Instant cancelledAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "cancelled_by")
    private User cancelledBy;

    @Column(name = "cancellation_reason", length = 255)
    private String cancellationReason;

    @Column(name = "rescheduled_at")
    private Instant rescheduledAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "rescheduled_by")
    private User rescheduledBy;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "previous_schedule_id")
    private DoctorSchedule previousSchedule;

    @Column(name = "previous_start_at_utc")
    private Instant previousStartAtUtc;

    @Column(name = "confirmed_at")
    private Instant confirmedAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "confirmed_by")
    private User confirmedBy;

    @Column(name = "checked_in_at")
    private Instant checkedInAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "checked_in_by")
    private User checkedInBy;

    @Column(name = "no_show_at")
    private Instant noShowAt;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "no_show_by")
    private User noShowBy;

    @Column(name = "request_key", nullable = false, length = 64)
    private String requestKey;

    @JdbcTypeCode(SqlTypes.CHAR)
    @Column(name = "request_fingerprint", nullable = false, length = 64)
    private String requestFingerprint;

    @Column(name = "active_slot_start_utc", insertable = false, updatable = false)
    private Instant activeSlotStartUtc;

    @Version
    @Column(name = "version", nullable = false)
    private Long version = 0L;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Column(name="booking_mode",nullable=false,length=16,updatable=false)
    private String bookingMode="LEGACY";
    @ManyToOne(fetch=FetchType.LAZY)
    @JoinColumn(name="medical_service_id",updatable=false) private MedicalService medicalService;
    @Column(name="service_code_snapshot",length=32,updatable=false) private String serviceCodeSnapshot;
    @Column(name="service_name_snapshot",length=120,updatable=false) private String serviceNameSnapshot;
    @Column(name="price_snapshot_vnd",updatable=false) private Long priceSnapshotVnd;
    @Column(name="deposit_snapshot_vnd",updatable=false) private Long depositSnapshotVnd;
    @Column(name="slot_minutes_snapshot",updatable=false) private Short slotMinutesSnapshot;
    @Column(name="refund_policy_version",length=32,updatable=false) private String refundPolicyVersion;
    @Column(name="refund_anchor_start_at") private Instant refundAnchorStartAt;
    @Column(name="cancellation_type",length=24) private String cancellationType;
    @Column(name="eligible_deposit_vnd") private Long eligibleDepositVnd;
    @Column(name="refund_entitlement_vnd") private Long refundEntitlementVnd;
    @Column(name="retained_deposit_vnd") private Long retainedDepositVnd;
    @Column(name="financial_owner_user_id",updatable=false) private Long financialOwnerUserId;
    @Column(name="hold_expires_at",updatable=false) private Instant holdExpiresAt;
    @Transient private Instant checkoutMutationTime;

    public void initializeCheckout(MedicalService service, Long owner, Instant now) {
        if(id!=null || isServiceBooking()) throw new IllegalStateException("Checkout snapshot already exists.");
        bookingMode="SERVICE"; medicalService=service;
        serviceCodeSnapshot=service.getCode();serviceNameSnapshot=service.getName();
        priceSnapshotVnd=service.getPriceVnd();depositSnapshotVnd=service.getDepositVnd();
        slotMinutesSnapshot=service.getSlotMinutes();refundPolicyVersion="S4-V1";
        refundAnchorStartAt=startAt;financialOwnerUserId=owner;
        holdExpiresAt=depositSnapshotVnd>0 ? now.plusSeconds(600) : null;
        status=holdExpiresAt==null ? AppointmentStatus.PENDING : AppointmentStatus.AWAITING_PAYMENT;
        createdAt=now;updatedAt=now;
    }
    public boolean isServiceBooking() { return "SERVICE".equals(bookingMode); }
    public void settleDeposit(Instant now) {
        if(status!=AppointmentStatus.AWAITING_PAYMENT || holdExpiresAt==null || !now.isBefore(holdExpiresAt))
            throw new IllegalStateException("Payment hold is not active.");
        status=AppointmentStatus.PENDING;checkoutMutationTime=now;
    }
    public MedicalService getMedicalService() { return medicalService; }
    public String getServiceCodeSnapshot() { return serviceCodeSnapshot; }
    public String getServiceNameSnapshot() { return serviceNameSnapshot; }
    public Long getPriceSnapshotVnd() { return priceSnapshotVnd; }
    public Long getDepositSnapshotVnd() { return depositSnapshotVnd; }
    public Short getSlotMinutesSnapshot() { return slotMinutesSnapshot; }
    public String getRefundPolicyVersion() { return refundPolicyVersion; }
    public Instant getRefundAnchorStartAt() { return refundAnchorStartAt; }
    public String getCancellationType() { return cancellationType; }
    public Long getEligibleDepositVnd() { return eligibleDepositVnd; }
    public Long getRefundEntitlementVnd() { return refundEntitlementVnd; }
    public Long getRetainedDepositVnd() { return retainedDepositVnd; }
    public void freezeCancellation(String type,long eligible,long refund,long retained) {
        if(cancellationType!=null) throw new IllegalStateException("Cancellation snapshot already exists.");
        cancellationType=type;eligibleDepositVnd=eligible;refundEntitlementVnd=refund;retainedDepositVnd=retained;
    }
    public void preserveRefundAnchor(Instant start,Instant now) {
        if(isServiceBooking() && start.isBefore(refundAnchorStartAt)) refundAnchorStartAt=start;
        rescheduledAt=now;checkoutMutationTime=now;
    }
    public Long getFinancialOwnerUserId() { return financialOwnerUserId; }
    public Instant getHoldExpiresAt() { return holdExpiresAt; }
    public void cancelCheckout(User actor,String reason,Instant now) {
        if(!isServiceBooking()) throw new IllegalStateException("Not a service booking.");
        cancel(actor,reason);cancelledAt=now;checkoutMutationTime=now;
    }
    public void expireHold(Instant now) {
        if(status!=AppointmentStatus.AWAITING_PAYMENT || holdExpiresAt==null || now.isBefore(holdExpiresAt))
            throw new IllegalStateException("Hold is not expired.");
        status=AppointmentStatus.CANCELLED;cancellationReason="PAYMENT_HOLD_EXPIRED";
        cancelledAt=now;cancelledBy=null;checkoutMutationTime=now;
    }

    public Appointment() {
    }

    public Appointment(String appointmentCode, Patient patient, Doctor doctor, DoctorSchedule schedule,
                       User createdBy, String requestKey, String requestFingerprint,
                       Instant startAt, Instant endAt, AppointmentStatus status, String reason) {
        this.appointmentCode = appointmentCode;
        this.patient = patient;
        this.doctor = doctor;
        this.schedule = schedule;
        this.createdBy = createdBy;
        this.requestKey = requestKey;
        this.requestFingerprint = requestFingerprint;
        this.startAt = startAt;
        this.endAt = endAt;
        this.status = status != null ? status : AppointmentStatus.PENDING;
        this.reason = reason;
        this.createdAt = Instant.now();
        this.updatedAt = Instant.now();
        this.version = 0L;
    }

    @PrePersist
    void prePersist() {
        if (createdAt == null) {
            createdAt = Instant.now();
        }
        if (updatedAt == null) {
            updatedAt = Instant.now();
        }
        if (status == null) {
            status = AppointmentStatus.PENDING;
        }
        if (version == null) {
            version = 0L;
        }
    }

    @PreUpdate
    void preUpdate() {
        updatedAt = checkoutMutationTime == null ? Instant.now() : checkoutMutationTime;
        checkoutMutationTime = null;
    }

    public Long getId() {
        return id;
    }

    public String getAppointmentCode() {
        return appointmentCode;
    }

    public Patient getPatient() {
        return patient;
    }

    public Doctor getDoctor() {
        return doctor;
    }

    public DoctorSchedule getSchedule() {
        return schedule;
    }

    public User getCreatedBy() {
        return createdBy;
    }

    public String getRequestKey() {
        return requestKey;
    }

    public String getRequestFingerprint() {
        return requestFingerprint;
    }

    public Instant getStartAt() {
        return startAt;
    }

    public Instant getEndAt() {
        return endAt;
    }

    public AppointmentStatus getStatus() {
        return status;
    }

    public String getReason() {
        return reason;
    }

    public Instant getCancelledAt() {
        return cancelledAt;
    }

    public User getCancelledBy() {
        return cancelledBy;
    }

    public String getCancellationReason() {
        return cancellationReason;
    }

    public Instant getRescheduledAt() {
        return rescheduledAt;
    }

    public User getRescheduledBy() {
        return rescheduledBy;
    }

    public DoctorSchedule getPreviousSchedule() {
        return previousSchedule;
    }

    public Instant getPreviousStartAtUtc() {
        return previousStartAtUtc;
    }

    public Instant getConfirmedAt() {
        return confirmedAt;
    }

    public User getConfirmedBy() {
        return confirmedBy;
    }

    public Instant getCheckedInAt() {
        return checkedInAt;
    }

    public User getCheckedInBy() {
        return checkedInBy;
    }

    public Instant getNoShowAt() {
        return noShowAt;
    }

    public User getNoShowBy() {
        return noShowBy;
    }

    public Instant getActiveSlotStartUtc() {
        return activeSlotStartUtc;
    }

    public Long getVersion() {
        return version;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public void cancel() {
        this.status = AppointmentStatus.CANCELLED;
        this.updatedAt = Instant.now();
    }

    public void cancel(String cancellationReason) {
        cancel(null, cancellationReason);
    }

    public void cancel(User actor, String cancellationReason) {
        this.status = AppointmentStatus.CANCELLED;
        if (cancellationReason != null && !cancellationReason.isBlank()) {
            this.cancellationReason = cancellationReason.trim();
        }
        this.cancelledAt = Instant.now();
        this.cancelledBy = actor;
        this.updatedAt = Instant.now();
    }

    public void reschedule(DoctorSchedule newSchedule, Instant newStartAt, Instant newEndAt) {
        reschedule(null, newSchedule, newStartAt, newEndAt);
    }

    public void reschedule(User actor, DoctorSchedule newSchedule, Instant newStartAt, Instant newEndAt) {
        this.rescheduledAt = Instant.now();
        this.rescheduledBy = actor;
        this.previousSchedule = this.schedule;
        this.previousStartAtUtc = this.startAt;
        this.schedule = newSchedule;
        this.startAt = newStartAt;
        this.endAt = newEndAt;
        this.status = AppointmentStatus.PENDING;
        this.confirmedAt = null;
        this.confirmedBy = null;
        this.updatedAt = Instant.now();
    }

    public void confirm(User actor) { confirm(actor,Instant.now()); }

    public void confirm(User actor,Instant now) {
        this.status = AppointmentStatus.CONFIRMED;
        this.confirmedAt = now;
        this.confirmedBy = actor;
        this.updatedAt = now;
        this.checkoutMutationTime = now;
    }

    public void checkIn(User actor) { checkIn(actor,Instant.now()); }

    public void checkIn(User actor,Instant now) {
        this.status = AppointmentStatus.CHECKED_IN;
        this.checkedInAt = now;
        this.checkedInBy = actor;
        this.updatedAt = now;
        this.checkoutMutationTime = now;
    }

    public void markNoShow(User actor) { markNoShow(actor,Instant.now()); }

    public void markNoShow(User actor,Instant now) {
        this.status = AppointmentStatus.NO_SHOW;
        this.noShowAt = now;
        this.noShowBy = actor;
        this.updatedAt = now;
        this.checkoutMutationTime = now;
    }

    public void startExamination() {
        transitionExamination(AppointmentStatus.CHECKED_IN, AppointmentStatus.IN_PROGRESS);
    }

    public void completeExamination() {
        transitionExamination(AppointmentStatus.IN_PROGRESS, AppointmentStatus.COMPLETED);
    }

    private void transitionExamination(AppointmentStatus from, AppointmentStatus to) {
        if (status != from) {
            throw new IllegalStateException("Invalid examination transition.");
        }
        status = to;
    }
}
