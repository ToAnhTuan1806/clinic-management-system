package com.clinicmanagement.service;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.security.AuthenticatedUser;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Optional;

@Service
@Transactional(readOnly = true)
public class AppointmentService {
    public static final ZoneId ZONE_VN = ZoneId.of("Asia/Ho_Chi_Minh");
    private final AppointmentRepository appointmentRepository;
    private final DoctorScheduleRepository scheduleRepository;
    private final DoctorRepository doctorRepository;
    private final PatientRepository patientRepository;
    private final UserRepository userRepository;
    private final NotificationService notifications;
    private final AuditLogService auditLogs;
    @PersistenceContext
    private final EntityManager entityManager;
    private final com.clinicmanagement.config.CheckoutConfiguration checkout;
    private final HoldExpirationService holds;
    private final java.time.Clock clock;
    private final FinancialService financial;
    private final org.springframework.transaction.support.TransactionTemplate bookingTransaction;
    private final SecureRandom random = new SecureRandom();

    public AppointmentService(AppointmentRepository appointmentRepository,
                              DoctorScheduleRepository scheduleRepository,
                              DoctorRepository doctorRepository,
                              PatientRepository patientRepository,
                              UserRepository userRepository,
                              EntityManager entityManager, NotificationService notifications,
                              AuditLogService auditLogs, com.clinicmanagement.config.CheckoutConfiguration checkout, HoldExpirationService holds, java.time.Clock clock, org.springframework.transaction.PlatformTransactionManager tm,FinancialService financial) {
        this.appointmentRepository = appointmentRepository;
        this.scheduleRepository = scheduleRepository;
        this.doctorRepository = doctorRepository;
        this.patientRepository = patientRepository;
        this.userRepository = userRepository;
        this.entityManager = entityManager;
        this.notifications = notifications;
        this.auditLogs = auditLogs;
        this.checkout=checkout; this.holds=holds; this.clock=clock;
        this.financial=financial;
        bookingTransaction=new org.springframework.transaction.support.TransactionTemplate(tm);
        bookingTransaction.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_READ_COMMITTED);
    }

    // The idempotency re-check after the doctor lock must see the preceding booking's commit.
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.NOT_SUPPORTED)
    @PreAuthorize("hasAnyRole('RECEPTIONIST', 'PATIENT')")
    public AppointmentBookingResult bookAppointment(AuthenticatedUser actor, AppointmentBookRequest request) {
        if(request==null) throw new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Request body is required.");
        if(checkout.enabled()) return bookingTransaction.execute(status -> authorizedLegacyReplay(actor,request));
        if(request.startAt()!=null) holds.expireSlot(parsePositiveLong(request.scheduleId(),"Schedule ID must be a positive integer."),request.startAt());
        return bookingTransaction.execute(status -> bookLegacy(actor,request));
    }

    private AppointmentBookingResult bookLegacy(AuthenticatedUser actor, AppointmentBookRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }

        Long scheduleId = parsePositiveLong(request.scheduleId(), "Schedule ID must be a positive integer.");
        Instant startAt = request.startAt();
        if (startAt == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Start time is required.");
        }
        if (!startAt.isAfter(Instant.now())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment start time must be in the future.");
        }

        String requestKey = request.requestKey() != null ? request.requestKey().trim() : "";
        if (requestKey.isEmpty() || requestKey.length() > 64) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request key must be between 1 and 64 characters.");
        }

        String reason = request.reason() != null ? request.reason().trim() : null;
        if (reason != null && reason.length() > 500) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Reason cannot exceed 500 characters.");
        }

        // Determine target patient based on actor role
        Patient targetPatient;
        if (actor.role() == Role.PATIENT) {
            if (request.hasPatientId()) {
                throw new ManagementException(HttpStatus.FORBIDDEN, "ACCESS_DENIED", "Patients cannot specify patientId. Booking is restricted to linked patient profile.");
            }
            targetPatient = patientRepository.findByUserId(actor.id())
                    .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "No linked patient profile found for patient user."));
        } else if (actor.role() == Role.RECEPTIONIST) {
            if (!request.hasPatientId()) {
                throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "patientId is required for receptionist booking.");
            }
            Long patientId = parsePositiveLong(request.patientId(), "Patient ID must be a positive integer.");
            targetPatient = patientRepository.findById(patientId)
                    .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "Patient not found."));
        } else {
            throw new ManagementException(HttpStatus.FORBIDDEN, "ACCESS_DENIED", "Only patients and receptionists can book appointments.");
        }

        if (!targetPatient.isActive()) {
            throw new ManagementException(HttpStatus.CONFLICT, "PATIENT_INACTIVE", "Patient profile is inactive.");
        }

        DoctorSchedule schedule = scheduleRepository.findById(scheduleId)
                .orElseThrow(ManagementException::missing);

        // Validate the refreshed schedule only after preceding slot/schedule writers commit.
        lockAppointmentParents(targetPatient.getId(), schedule.getDoctor().getId(), actor.id());
        if (actor.role() == Role.PATIENT && (targetPatient.getUser() == null
                || !actor.id().equals(targetPatient.getUser().getId()))) {
            throw ManagementException.missing();
        }
        if (!targetPatient.isActive()) {
            throw new ManagementException(HttpStatus.CONFLICT, "PATIENT_INACTIVE", "Patient profile is inactive.");
        }
        entityManager.refresh(schedule);

        if (schedule.getStatus() != ScheduleStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "SCHEDULE_BLOCKED", "Doctor schedule is blocked and cannot accept appointments.");
        }

        Doctor doctor = schedule.getDoctor();
        if (!doctor.isActive()) {
            throw new ManagementException(HttpStatus.CONFLICT, "DOCTOR_INACTIVE", "Doctor is inactive.");
        }
        if (doctor.getUser().getStatus() != UserStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "USER_NOT_ACTIVE", "Doctor account is not active.");
        }

        // Slot grid and time range validation
        int slotMinutes = schedule.getSlotMinutes();
        Duration slotDuration = Duration.ofMinutes(slotMinutes);
        Instant calculatedEndAt = startAt.plus(slotDuration);

        if (startAt.isBefore(schedule.getStartAt()) || calculatedEndAt.isAfter(schedule.getEndAt())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment time must be within doctor schedule hours.");
        }

        long minutesFromStart = Duration.between(schedule.getStartAt(), startAt).toMinutes();
        if (minutesFromStart % slotMinutes != 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment start time must align with the schedule slot grid.");
        }

        String computedFingerprint = computeFingerprint(targetPatient.getId(), doctor.getId(), schedule.getId(), startAt, calculatedEndAt, reason);

        // Check idempotency against the committed booking under the doctor lock.
        Optional<Appointment> existingOpt = appointmentRepository.findByCreatedByIdAndRequestKey(actor.id(), requestKey);
        if (existingOpt.isPresent()) {
            Appointment existing = existingOpt.get();
            if (existing.getRequestFingerprint().equals(computedFingerprint)) {
                return new AppointmentBookingResult(AppointmentResponse.from(existing), true);
            } else {
                throw new ManagementException(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT", "Request key has already been used with a different booking request.");
            }
        }

        // Re-check idempotency under lock
        existingOpt = appointmentRepository.findByCreatedByIdAndRequestKey(actor.id(), requestKey);
        if (existingOpt.isPresent()) {
            Appointment existing = existingOpt.get();
            if (existing.getRequestFingerprint().equals(computedFingerprint)) {
                return new AppointmentBookingResult(AppointmentResponse.from(existing), true);
            } else {
                throw new ManagementException(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT", "Request key has already been used with a different booking request.");
            }
        }

        // Re-verify schedule is still active under lock
        DoctorSchedule freshSchedule = scheduleRepository.findById(schedule.getId()).orElseThrow(ManagementException::missing);
        if (freshSchedule.getStatus() != ScheduleStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "SCHEDULE_BLOCKED", "Doctor schedule is blocked and cannot accept appointments.");
        }

        // Check if slot is already occupied
        boolean slotTaken = appointmentRepository.existsByDoctorIdAndStartAtAndStatusNot(
                doctor.getId(), startAt, AppointmentStatus.CANCELLED);
        if (slotTaken) {
            throw new ManagementException(HttpStatus.CONFLICT, "SLOT_ALREADY_BOOKED", "Selected appointment slot is already booked.");
        }

        User creator = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        String appointmentCode = generateAppointmentCode();

        Appointment appointment = new Appointment(
                appointmentCode,
                targetPatient,
                doctor,
                freshSchedule,
                creator,
                requestKey,
                computedFingerprint,
                startAt,
                calculatedEndAt,
                AppointmentStatus.PENDING,
                reason
        );

        try {
            Appointment saved = appointmentRepository.saveAndFlush(appointment);
            notifications.appointmentChanged(saved, NotificationType.APPOINTMENT_CREATED, null);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_BOOKED,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v0:BOOKED",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return new AppointmentBookingResult(AppointmentResponse.from(saved), false);
        } catch (DataIntegrityViolationException ex) {
            String msg = ex.getMessage() != null ? ex.getMessage() : "";
            if (msg.contains("uk_appointments_doctor_active_slot") || msg.contains("uk_appointments_doctor_start")) {
                throw new ManagementException(HttpStatus.CONFLICT, "SLOT_ALREADY_BOOKED", "Selected appointment slot is already booked.");
            }
            if (msg.contains("uk_appointments_created_by_request_key")) {
                Optional<Appointment> concurrent = appointmentRepository.findByCreatedByIdAndRequestKey(actor.id(), requestKey);
                if (concurrent.isPresent() && concurrent.get().getRequestFingerprint().equals(computedFingerprint)) {
                    return new AppointmentBookingResult(AppointmentResponse.from(concurrent.get()), true);
                }
                throw new ManagementException(HttpStatus.CONFLICT, "IDEMPOTENCY_CONFLICT", "Request key has already been used with a different booking request.");
            }
            throw new ManagementException(HttpStatus.CONFLICT, "APPOINTMENT_CONFLICT", "Data conflict while creating appointment.");
        }
    }

    @PreAuthorize("hasAnyRole('ADMIN', 'RECEPTIONIST', 'DOCTOR', 'PATIENT')")
    public PageResponse<AppointmentResponse> listAppointments(
            AuthenticatedUser viewer,
            Long doctorId,
            Long patientId,
            LocalDate date,
            AppointmentStatus status,
            Pageable pageable) {

        Specification<Appointment> spec = (root, query, cb) -> cb.conjunction();

        if (viewer.role() == Role.DOCTOR) {
            Doctor myDoctor = doctorRepository.findByUserId(viewer.id())
                    .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "Doctor profile not found for user."));
            spec = spec.and((root, query, cb) -> cb.equal(root.get("doctor").get("id"), myDoctor.getId()));
        } else if (viewer.role() == Role.PATIENT) {
            Patient myPatient = patientRepository.findByUserId(viewer.id())
                    .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "Patient profile not found for user."));
            spec = spec.and((root, query, cb) -> cb.equal(root.get("patient").get("id"), myPatient.getId()));
        } else {
            // ADMIN / RECEPTIONIST can filter freely
            if (doctorId != null) {
                spec = spec.and((root, query, cb) -> cb.equal(root.get("doctor").get("id"), doctorId));
            }
            if (patientId != null) {
                spec = spec.and((root, query, cb) -> cb.equal(root.get("patient").get("id"), patientId));
            }
        }

        if (status != null) {
            spec = spec.and((root, query, cb) -> cb.equal(root.get("status"), status));
        }

        if (date != null) {
            Instant dayStart = date.atStartOfDay(DoctorScheduleService.ZONE_VN).toInstant();
            Instant dayEnd = date.plusDays(1).atStartOfDay(DoctorScheduleService.ZONE_VN).toInstant();
            spec = spec.and((root, query, cb) -> cb.greaterThanOrEqualTo(root.get("startAt"), dayStart));
            spec = spec.and((root, query, cb) -> cb.lessThan(root.get("startAt"), dayEnd));
        }

        Sort defaultSort = Sort.by(Sort.Order.asc("startAt"), Sort.Order.asc("id"));
        Pageable effectivePageable = PageRequest.of(pageable.getPageNumber(), pageable.getPageSize(), defaultSort);

        Page<Appointment> page = appointmentRepository.findAll(spec, effectivePageable);
        return PageResponse.from(page.map(AppointmentResponse::from));
    }

    @PreAuthorize("hasAnyRole('ADMIN', 'RECEPTIONIST', 'DOCTOR', 'PATIENT')")
    public AppointmentResponse getAppointment(AuthenticatedUser viewer, Long id) {
        Appointment appointment = appointmentRepository.findById(id)
                .orElseThrow(ManagementException::missing);

        if (viewer.role() == Role.DOCTOR) {
            if (!appointment.getDoctor().getUser().getId().equals(viewer.id())) {
                throw ManagementException.missing();
            }
        } else if (viewer.role() == Role.PATIENT) {
            if (appointment.getPatient().getUser() == null || !appointment.getPatient().getUser().getId().equals(viewer.id())) {
                throw ManagementException.missing();
            }
        }

        return AppointmentResponse.from(appointment);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasAnyRole('RECEPTIONIST', 'PATIENT')")
    public AppointmentResponse rescheduleAppointment(AuthenticatedUser actor, Long appointmentId, AppointmentRescheduleRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }

        Long newScheduleId = parsePositiveLong(request.scheduleId(), "Schedule ID must be a positive integer.");
        Instant startAt = request.startAt();
        if (startAt == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Start time is required.");
        }
        if (!startAt.isAfter(clock.instant())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment start time must be in the future.");
        }

        if (request.expectedVersion() == null || request.expectedVersion() < 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Expected version must be a non-negative integer.");
        }

        Appointment appointment = appointmentRepository.findById(appointmentId)
                .orElseThrow(ManagementException::missing);
        lockAppointmentParents(appointment.getPatient().getId(), appointment.getDoctor().getId(), actor.id());
        // findById reuses the managed entity; refresh before all validations and no-op returns.
        entityManager.refresh(appointment);

        if (actor.role() == Role.PATIENT) {
            if (appointment.isServiceBooking()) {
                if (!actor.id().equals(appointment.getFinancialOwnerUserId())) throw ManagementException.missing();
            } else {
                patientRepository.findByUserId(actor.id()).orElseThrow(ManagementException::missing);
                if (appointment.getPatient().getUser() == null || !appointment.getPatient().getUser().getId().equals(actor.id())) throw ManagementException.missing();
            }
            if (!appointment.getPatient().isActive()) {
                throw new ManagementException(HttpStatus.CONFLICT, "PATIENT_INACTIVE", "Patient profile is inactive.");
            }
        }

        if (!appointment.getVersion().equals(request.expectedVersion())) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                    "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + appointment.getVersion());
        }

        if(appointment.isServiceBooking() && (clock.instant().isAfter(appointment.getRefundAnchorStartAt().minusSeconds(7200)) || startAt.isBefore(clock.instant().plusSeconds(7200))))
            throw ManagementException.conflict("INVALID_STATE_TRANSITION","Rescheduling requires at least two hours before the refund anchor and new slot.");
        requireNoPaymentHold(appointment);
        if (appointment.getStatus() != AppointmentStatus.PENDING && appointment.getStatus() != AppointmentStatus.CONFIRMED) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Only PENDING or CONFIRMED appointments can be rescheduled. Current status: " + appointment.getStatus());
        }

        if (!appointment.getStartAt().isAfter(clock.instant())) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot reschedule an appointment that has already started or passed.");
        }

        DoctorSchedule targetSchedule = scheduleRepository.findById(newScheduleId)
                .orElseThrow(ManagementException::missing);
        entityManager.refresh(targetSchedule);

        if (!targetSchedule.getDoctor().getId().equals(appointment.getDoctor().getId())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Rescheduled slot must belong to the same doctor.");
        }

        if(appointment.isServiceBooking() && targetSchedule.getSlotMinutes()!=appointment.getSlotMinutesSnapshot())
            throw ManagementException.conflict("SERVICE_DURATION_MISMATCH","Schedule must preserve the snapshotted duration.");
        if (targetSchedule.getStatus() != ScheduleStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "SCHEDULE_BLOCKED", "Doctor schedule is blocked and cannot accept appointments.");
        }

        Doctor doctor = targetSchedule.getDoctor();
        if (!doctor.isActive()) {
            throw new ManagementException(HttpStatus.CONFLICT, "DOCTOR_INACTIVE", "Doctor is inactive.");
        }
        if (doctor.getUser().getStatus() != UserStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "USER_NOT_ACTIVE", "Doctor account is not active.");
        }

        int slotMinutes = targetSchedule.getSlotMinutes();
        Duration slotDuration = Duration.ofMinutes(slotMinutes);
        Instant calculatedEndAt = startAt.plus(slotDuration);

        if (startAt.isBefore(targetSchedule.getStartAt()) || calculatedEndAt.isAfter(targetSchedule.getEndAt())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment time must be within doctor schedule hours.");
        }

        long minutesFromStart = Duration.between(targetSchedule.getStartAt(), startAt).toMinutes();
        if (minutesFromStart % slotMinutes != 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Appointment start time must align with the schedule slot grid.");
        }

        Appointment freshAppointment = appointment;

        DoctorSchedule freshSchedule = scheduleRepository.findById(targetSchedule.getId())
                .orElseThrow(ManagementException::missing);
        if (freshSchedule.getStatus() != ScheduleStatus.ACTIVE) {
            throw new ManagementException(HttpStatus.CONFLICT, "SCHEDULE_BLOCKED", "Doctor schedule is blocked and cannot accept appointments.");
        }

        boolean slotTaken = appointmentRepository.existsByDoctorIdAndStartAtAndStatusNotAndIdNot(
                doctor.getId(), startAt, AppointmentStatus.CANCELLED, freshAppointment.getId());
        if (slotTaken) {
            throw new ManagementException(HttpStatus.CONFLICT, "SLOT_ALREADY_BOOKED", "Selected appointment slot is already booked.");
        }

        User actorUser = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        if (freshAppointment.getStatus() == AppointmentStatus.PENDING
                && freshAppointment.getSchedule().getId().equals(freshSchedule.getId())
                && freshAppointment.getStartAt().equals(startAt) && freshAppointment.getEndAt().equals(calculatedEndAt)) {
            return AppointmentResponse.from(freshAppointment);
        }
        User previousDoctor = freshAppointment.getDoctor().getUser();
        freshAppointment.reschedule(actorUser, freshSchedule, startAt, calculatedEndAt);
        if(freshAppointment.isServiceBooking()) freshAppointment.preserveRefundAnchor(startAt,clock.instant());

        try {
            Appointment saved = appointmentRepository.saveAndFlush(freshAppointment);
            notifications.appointmentChanged(saved, NotificationType.APPOINTMENT_RESCHEDULED, previousDoctor);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_RESCHEDULED,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v" + saved.getVersion() + ":RESCHEDULED",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return AppointmentResponse.from(saved);
        } catch (org.springframework.orm.ObjectOptimisticLockingFailureException | jakarta.persistence.OptimisticLockException ex) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "Appointment has been modified by another concurrent transaction.");
        } catch (DataIntegrityViolationException ex) {
            String msg = ex.getMessage() != null ? ex.getMessage() : "";
            if (msg.contains("uk_appointments_doctor_active_slot") || msg.contains("uk_appointments_doctor_start")) {
                throw new ManagementException(HttpStatus.CONFLICT, "SLOT_ALREADY_BOOKED", "Selected appointment slot is already booked.");
            }
            throw new ManagementException(HttpStatus.CONFLICT, "APPOINTMENT_CONFLICT", "Data conflict while rescheduling appointment.");
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasAnyRole('RECEPTIONIST', 'PATIENT')")
    public AppointmentResponse cancelAppointment(AuthenticatedUser actor, Long appointmentId, AppointmentCancelRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }

        String reason = request.reason() != null ? request.reason().trim() : "";
        if (reason.isEmpty()) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Cancellation reason is required.");
        }
        if (reason.length() > 255) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Reason cannot exceed 255 characters.");
        }

        if (request.expectedVersion() == null || request.expectedVersion() < 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Expected version must be a non-negative integer.");
        }

        Appointment appointment = appointmentRepository.findById(appointmentId)
                .orElseThrow(ManagementException::missing);
        if(appointment.isServiceBooking()) return financial.cancel(actor,appointmentId,request);
        lockAppointmentParents(appointment.getPatient().getId(), appointment.getDoctor().getId(), actor.id());
        entityManager.refresh(appointment);

        if (actor.role() == Role.PATIENT) {
            if(appointment.isServiceBooking() && !actor.id().equals(appointment.getFinancialOwnerUserId())) throw ManagementException.missing();
            Patient actorPatient = patientRepository.findByUserId(actor.id())
                    .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "No linked patient profile found for patient user."));
            if (appointment.getPatient().getUser() == null || !appointment.getPatient().getUser().getId().equals(actor.id())) {
                throw ManagementException.missing();
            }
            if (!appointment.getPatient().isActive()) {
                throw new ManagementException(HttpStatus.CONFLICT, "PATIENT_INACTIVE", "Patient profile is inactive.");
            }
        }

        if (!appointment.getVersion().equals(request.expectedVersion())) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                    "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + appointment.getVersion());
        }

        if (appointment.getStatus() == AppointmentStatus.CANCELLED) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION", "Appointment is already cancelled.");
        }

        if (appointment.getStatus() != AppointmentStatus.AWAITING_PAYMENT && appointment.getStatus() != AppointmentStatus.PENDING && appointment.getStatus() != AppointmentStatus.CONFIRMED) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Only PENDING or CONFIRMED appointments can be cancelled. Current status: " + appointment.getStatus());
        }

        if (!appointment.getStartAt().isAfter(Instant.now())) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot cancel an appointment that has already started or passed.");
        }

        Appointment freshAppointment = appointment;

        User actorUser = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        if(freshAppointment.isServiceBooking()) freshAppointment.cancelCheckout(actorUser,reason,clock.instant());
        else freshAppointment.cancel(actorUser, reason);
        try {
            Appointment saved = appointmentRepository.saveAndFlush(freshAppointment);
            notifications.appointmentChanged(saved, NotificationType.APPOINTMENT_CANCELLED, null);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_CANCELLED,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v" + saved.getVersion() + ":CANCELLED",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return AppointmentResponse.from(saved);
        } catch (org.springframework.orm.ObjectOptimisticLockingFailureException | jakarta.persistence.OptimisticLockException ex) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "Appointment has been modified by another concurrent transaction.");
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('RECEPTIONIST')")
    public AppointmentResponse confirmAppointment(AuthenticatedUser actor, Long appointmentId, AppointmentTransitionRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }
        if (request.expectedVersion() == null || request.expectedVersion() < 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Expected version must be a non-negative integer.");
        }

        Appointment appointment = appointmentRepository.findById(appointmentId)
                .orElseThrow(ManagementException::missing);

        lockAppointmentParents(appointment.getPatient().getId(), appointment.getDoctor().getId(), actor.id());
        entityManager.refresh(appointment);
        Appointment fresh = appointment;

        if (!fresh.getVersion().equals(request.expectedVersion())) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                    "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + fresh.getVersion());
        }

        requireNoPaymentHold(fresh);
        if (fresh.getStatus() != AppointmentStatus.PENDING) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Only PENDING appointments can be confirmed. Current status: " + fresh.getStatus());
        }

        if (!fresh.getStartAt().isAfter(clock.instant())) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot confirm an appointment that has already started or passed.");
        }

        User actorUser = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        fresh.confirm(actorUser,clock.instant());

        try {
            Appointment saved = appointmentRepository.saveAndFlush(fresh);
            notifications.appointmentChanged(saved, NotificationType.APPOINTMENT_CONFIRMED, null);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_CONFIRMED,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v" + saved.getVersion() + ":CONFIRMED",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return AppointmentResponse.from(saved);
        } catch (org.springframework.orm.ObjectOptimisticLockingFailureException | jakarta.persistence.OptimisticLockException ex) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "Appointment has been modified by another concurrent transaction.");
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('RECEPTIONIST')")
    public AppointmentResponse checkInAppointment(AuthenticatedUser actor, Long appointmentId, AppointmentTransitionRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }
        if (request.expectedVersion() == null || request.expectedVersion() < 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Expected version must be a non-negative integer.");
        }

        Appointment appointment = appointmentRepository.findById(appointmentId)
                .orElseThrow(ManagementException::missing);

        lockAppointmentParents(appointment.getPatient().getId(), appointment.getDoctor().getId(), actor.id());
        entityManager.refresh(appointment);
        Appointment fresh = appointment;

        // Check-in lặp: nếu đã CHECKED_IN, trả lịch hiện tại không ghi nhận thêm hoặc tăng version
        if (fresh.getStatus() == AppointmentStatus.CHECKED_IN) {
            if (request.expectedVersion() > fresh.getVersion()) {
                throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                        "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + fresh.getVersion());
            }
            return AppointmentResponse.from(fresh);
        }

        if (!fresh.getVersion().equals(request.expectedVersion())) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                    "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + fresh.getVersion());
        }

        if (fresh.getStatus() == AppointmentStatus.PENDING) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot check in an appointment with status: PENDING. Appointment must be CONFIRMED first.");
        }

        requireNoPaymentHold(fresh);
        if (fresh.getStatus() != AppointmentStatus.CONFIRMED) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Only CONFIRMED appointments can be checked in. Current status: " + fresh.getStatus());
        }

        Instant freshNow = clock.instant();
        LocalDate freshTodayVn = freshNow.atZone(ZONE_VN).toLocalDate();
        LocalDate freshAppointmentDateVn = fresh.getStartAt().atZone(ZONE_VN).toLocalDate();

        if (!freshTodayVn.equals(freshAppointmentDateVn)) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Check-in is only allowed on the scheduled appointment date in Asia/Ho_Chi_Minh.");
        }

        if (!freshNow.isBefore(fresh.getEndAt())) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot check in after appointment slot has ended.");
        }

        User actorUser = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        fresh.checkIn(actorUser,clock.instant());

        try {
            Appointment saved = appointmentRepository.saveAndFlush(fresh);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_CHECKED_IN,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v" + saved.getVersion() + ":CHECKED_IN",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return AppointmentResponse.from(saved);
        } catch (org.springframework.orm.ObjectOptimisticLockingFailureException | jakarta.persistence.OptimisticLockException ex) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "Appointment has been modified by another concurrent transaction.");
        }
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('RECEPTIONIST')")
    public AppointmentResponse markNoShow(AuthenticatedUser actor, Long appointmentId, AppointmentTransitionRequest request) {
        if (request == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Request body is required.");
        }
        if (request.expectedVersion() == null || request.expectedVersion() < 0) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Expected version must be a non-negative integer.");
        }

        Appointment appointment = appointmentRepository.findById(appointmentId)
                .orElseThrow(ManagementException::missing);

        lockAppointmentParents(appointment.getPatient().getId(), appointment.getDoctor().getId(), actor.id());
        entityManager.refresh(appointment);
        Appointment fresh = appointment;

        if (!fresh.getVersion().equals(request.expectedVersion())) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT",
                    "Appointment version mismatch. Expected: " + request.expectedVersion() + ", actual: " + fresh.getVersion());
        }

        requireNoPaymentHold(fresh);
        if (fresh.getStatus() == AppointmentStatus.NO_SHOW) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION", "Appointment is already marked as NO_SHOW.");
        }

        if (fresh.getStatus() != AppointmentStatus.CONFIRMED) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Only CONFIRMED appointments can be marked as NO_SHOW. Current status: " + fresh.getStatus());
        }

        if (!clock.instant().isAfter(fresh.getEndAt())) {
            throw new ManagementException(HttpStatus.CONFLICT, "INVALID_STATE_TRANSITION",
                    "Cannot mark appointment as NO_SHOW before the appointment slot has ended.");
        }

        User actorUser = userRepository.findById(actor.id())
                .orElseThrow(() -> new ManagementException(HttpStatus.NOT_FOUND, "RESOURCE_NOT_FOUND", "User not found."));

        fresh.markNoShow(actorUser,clock.instant());

        try {
            Appointment saved = appointmentRepository.saveAndFlush(fresh);
            auditLogs.recordSuccess(actor.id(), actor.role(), AuditLogService.ACTION_APPOINTMENT_NO_SHOW,
                    AuditLogService.ENTITY_APPOINTMENT, saved.getId(),
                    "appointment:" + saved.getId() + ":v" + saved.getVersion() + ":NO_SHOW",
                    "{\"appointmentCode\":\"" + saved.getAppointmentCode() + "\"}");
            return AppointmentResponse.from(saved);
        } catch (org.springframework.orm.ObjectOptimisticLockingFailureException | jakarta.persistence.OptimisticLockException ex) {
            throw new ManagementException(HttpStatus.CONFLICT, "VERSION_CONFLICT", "Appointment has been modified by another concurrent transaction.");
        }
    }

    private void lockAppointmentParents(Long patientId, Long doctorId,Long actorId) {
        AppointmentParentLocks.lock(entityManager,patientRepository,userRepository,doctorRepository,patientId,doctorId,actorId);
    }

    private AppointmentBookingResult authorizedLegacyReplay(AuthenticatedUser actor,AppointmentBookRequest r) {
        String key=r.requestKey()==null?"":r.requestKey().trim();
        var a=appointmentRepository.findByCreatedByIdAndRequestKey(actor.id(),key).orElse(null);
        if(a==null || a.isServiceBooking()) throw ManagementException.conflict("BOOKING_FLOW_CHANGED","New bookings must use appointment-checkouts.");
        if(actor.role()==Role.PATIENT && (r.hasPatientId() || a.getPatient().getUser()==null || !actor.id().equals(a.getPatient().getUser().getId()))) throw ManagementException.missing();
        if(actor.role()==Role.RECEPTIONIST && (!r.hasPatientId() || !a.getPatient().getId().equals(parsePositiveLong(r.patientId(),"Invalid patient ID."))))
            throw ManagementException.conflict("IDEMPOTENCY_CONFLICT","Request key was used with different booking data.");
        var schedule=scheduleRepository.findById(parsePositiveLong(r.scheduleId(),"Invalid schedule ID.")).orElseThrow(ManagementException::missing);
        String hash=computeFingerprint(a.getPatient().getId(),schedule.getDoctor().getId(),schedule.getId(),r.startAt(),r.startAt().plusSeconds(schedule.getSlotMinutes()*60L),r.reason());
        if(!hash.equals(a.getRequestFingerprint())) throw ManagementException.conflict("IDEMPOTENCY_CONFLICT","Request key was used with different booking data.");
        return new AppointmentBookingResult(AppointmentResponse.from(a),true);
    }
    private void requireNoPaymentHold(Appointment a) {
        if(a.getStatus()==AppointmentStatus.AWAITING_PAYMENT) {
            boolean expired=!clock.instant().isBefore(a.getHoldExpiresAt());
            throw ManagementException.conflict(expired?"PAYMENT_HOLD_EXPIRED":"PAYMENT_REQUIRED",expired?"Payment hold has expired.":"Payment is required before this transition.");
        }
    }

    private Long parsePositiveLong(String value, String errorMessage) {
        if (value == null || value.isBlank()) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", errorMessage);
        }
        try {
            long parsed = Long.parseLong(value.trim());
            if (parsed <= 0) {
                throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", errorMessage);
            }
            return parsed;
        } catch (NumberFormatException e) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", errorMessage);
        }
    }

    private String computeFingerprint(Long patientId, Long doctorId, Long scheduleId, Instant startAt, Instant endAt, String reason) {
        String canonical = patientId + ":" + doctorId + ":" + scheduleId + ":" + startAt.toString() + ":" + endAt.toString() + ":" + (reason == null ? "" : reason.trim());
        return fingerprint(canonical);
    }

    static String fingerprint(String canonical) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(canonical.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) {
                hex.append(String.format("%02x", b));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 algorithm not available", e);
        }
    }

    private String generateAppointmentCode() {
        for (int i = 0; i < 10; i++) {
            int num = random.nextInt(1_000_000);
            String code = String.format("APP%06d", num);
            if (!appointmentRepository.existsByAppointmentCode(code)) {
                return code;
            }
        }
        return "APP" + System.currentTimeMillis();
    }
}
