package com.clinicmanagement.service;

import com.clinicmanagement.config.CheckoutConfiguration;
import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.security.AuthenticatedUser;
import jakarta.persistence.EntityManager;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.*;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class AppointmentCheckoutService {
    public record Result(AppointmentCheckoutResponse checkout,boolean replayed) { }
    private static class ExpiredSlot extends RuntimeException {
        final Long id; ExpiredSlot(Long id) { this.id=id; }
    }
    private final AppointmentRepository appointments;
    private final MedicalServiceRepository services;
    private final SpecialtyRepository specialties;
    private final PatientRepository patients;
    private final UserRepository users;
    private final DoctorRepository doctors;
    private final DoctorScheduleRepository schedules;
    private final EntityManager em;
    private final Clock clock;
    private final CheckoutConfiguration gate;
    private final HoldExpirationService expiration;
    private final NotificationService notifications;
    private final AuditLogService audit;
    private final TransactionTemplate transaction;
    private final PaymentService payments;
    public AppointmentCheckoutService(AppointmentRepository a,MedicalServiceRepository m,SpecialtyRepository sp,
            PatientRepository p,UserRepository u,DoctorRepository d,DoctorScheduleRepository s,EntityManager em,
            Clock clock,CheckoutConfiguration gate,HoldExpirationService expiration,NotificationService n,AuditLogService audit,PlatformTransactionManager tm,PaymentService payments) {
        appointments=a;services=m;specialties=sp;patients=p;users=u;doctors=d;schedules=s;this.em=em;this.clock=clock;
        this.gate=gate;this.expiration=expiration;notifications=n;this.audit=audit;
        this.payments=payments;
        transaction=new TransactionTemplate(tm);transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    }
    @PreAuthorize("hasAnyRole('PATIENT','RECEPTIONIST')")
    public Result checkout(AuthenticatedUser actor,AppointmentCheckoutRequest r) {
        validateQuote(r);
        if(actor.role()==Role.PATIENT && r.patientId()!=null) throw new ManagementException(HttpStatus.FORBIDDEN,"ACCESS_DENIED","Patients cannot specify patientId.");
        if(actor.role()==Role.RECEPTIONIST && r.patientId()==null) throw invalid();
        Long serviceId=id(r.medicalServiceId()),scheduleId=id(r.scheduleId());
        String fingerprint=AppointmentService.fingerprint("SERVICE:"+serviceId+":"+scheduleId+":"+r.startAt()+":"+
                (actor.role()==Role.PATIENT?"SELF":id(r.patientId()).toString())+":"+(r.reason()==null?"":r.reason()));
        for(int attempt=0;attempt<3;attempt++) {
            try {
                Result result=transaction.execute(status -> create(actor,r,serviceId,scheduleId,fingerprint));
                if(result.checkout().status().equals("AWAITING_PAYMENT") && !clock.instant().isBefore(result.checkout().holdExpiresAt())) {
                    expiration.expire(Long.valueOf(result.checkout().appointmentId()));
                    return new Result(get(actor,Long.valueOf(result.checkout().appointmentId())),result.replayed());
                }
                return result;
            } catch(ExpiredSlot e) {
                // Release the new patient's locks before acquiring an expired hold's potentially different patient.
                expiration.expire(e.id);
            }
        }
        throw ManagementException.conflict("SLOT_ALREADY_BOOKED","Selected slot changed; retry checkout.");
    }
    private Result create(AuthenticatedUser actor,AppointmentCheckoutRequest r,Long serviceId,Long scheduleId,String fingerprint) {
        var existing=appointments.findByCreatedByIdAndRequestKey(actor.id(),r.requestKey());
        if(existing.isPresent()) return replay(actor,existing.get(),fingerprint,r);
        if(!gate.enabled()) throw new ManagementException(HttpStatus.SERVICE_UNAVAILABLE,"CHECKOUT_NOT_AVAILABLE","Checkout foundation is not available.");
        Long specialtyId=services.findSpecialtyId(serviceId).orElseThrow(ManagementException::missing);
        Specialty specialty=specialties.findLocked(specialtyId).orElseThrow(ManagementException::missing);
        var service=services.findLocked(serviceId).orElseThrow(ManagementException::missing);em.refresh(service);
        if(!service.getSpecialty().getId().equals(specialtyId)) throw ManagementException.conflict("VERSION_CONFLICT","Service changed; retry checkout.");
        Long patientId=actor.role()==Role.PATIENT ? patients.findByUserId(actor.id()).orElseThrow(ManagementException::missing).getId() : id(r.patientId());
        Long doctorId=schedules.findDoctorId(scheduleId).orElseThrow(ManagementException::missing);
        AppointmentParentLocks.lock(em,patients,users,doctors,patientId,doctorId,actor.id());
        var schedule=schedules.findLocked(scheduleId).orElseThrow(ManagementException::missing);em.refresh(schedule);
        var patient=patients.findById(patientId).orElseThrow(ManagementException::missing);
        var doctor=doctors.findById(doctorId).orElseThrow(ManagementException::missing);
        existing=appointments.findByCreatedByIdAndRequestKey(actor.id(),r.requestKey());
        if(existing.isPresent()) return replay(actor,existing.get(),fingerprint,r);
        User creator=users.findById(actor.id()).orElseThrow(ManagementException::missing);
        if(creator.getStatus()!=UserStatus.ACTIVE || creator.getRole()!=actor.role()) throw new ManagementException(HttpStatus.FORBIDDEN,"ACCESS_DENIED","Access is denied.");
        if(actor.role()==Role.PATIENT && (patient.getUser()==null || !actor.id().equals(patient.getUser().getId()))) throw ManagementException.missing();
        if(r.expectedPriceVnd()==null) throw invalid();
        if(!r.expectedPriceVnd().equals(service.getPriceVnd().toString()) || !r.expectedDepositVnd().equals(service.getDepositVnd().toString()))
            throw ManagementException.conflict("CHECKOUT_PRICE_CHANGED","Service price or deposit changed; reload catalog and confirm a new checkout intent.");
        if(!patient.isActive()) throw ManagementException.conflict("PATIENT_INACTIVE","Patient is inactive.");
        if(!service.isActive()) throw ManagementException.conflict("MEDICAL_SERVICE_INACTIVE","Medical service is inactive.");
        if(!specialty.isActive()) throw ManagementException.conflict("SPECIALTY_INACTIVE","Specialty is inactive.");
        if(!doctor.isActive()) throw ManagementException.conflict("DOCTOR_INACTIVE","Doctor is inactive.");
        if(doctor.getUser().getStatus()!=UserStatus.ACTIVE) throw ManagementException.conflict("USER_NOT_ACTIVE","Doctor account is inactive.");
        if(!doctor.getSpecialty().getId().equals(specialtyId)) throw ManagementException.conflict("SERVICE_SPECIALTY_MISMATCH","Service and doctor specialty do not match.");
        if(schedule.getStatus()!=ScheduleStatus.ACTIVE) throw ManagementException.conflict("SCHEDULE_BLOCKED","Schedule is blocked.");
        if(schedule.getSlotMinutes()!=service.getSlotMinutes()) throw ManagementException.conflict("SERVICE_DURATION_MISMATCH","Service and schedule duration do not match.");
        Instant now=clock.instant().truncatedTo(ChronoUnit.MICROS), start=r.startAt();
        payments.validateDeposit(service.getDepositVnd(),now.plusSeconds(600));
        Instant end=start.plusSeconds(service.getSlotMinutes()*60L);
        Duration offset=Duration.between(schedule.getStartAt(),start);
        if(!start.isAfter(now) || start.isBefore(schedule.getStartAt()) || end.isAfter(schedule.getEndAt()) ||
                offset.getNano()!=0 || offset.getSeconds()%(service.getSlotMinutes()*60L)!=0) throw invalid();
        if(service.getDepositVnd()>0 && start.isBefore(now.plusSeconds(600)))
            throw ManagementException.conflict("PAYMENT_HOLD_TOO_CLOSE","Appointment must start at least ten minutes after checkout creation.");
        for(var occupied:appointments.findOccupants(doctorId,start)) {
            if(occupied.getStatus()==AppointmentStatus.AWAITING_PAYMENT && !now.isBefore(occupied.getHoldExpiresAt())) throw new ExpiredSlot(occupied.getId());
            throw ManagementException.conflict("SLOT_ALREADY_BOOKED","Selected slot is already booked.");
        }
        var appointment=new Appointment("APP"+UUID.randomUUID().toString().replace("-","").substring(0,29).toUpperCase(Locale.ROOT),patient,doctor,schedule,creator,r.requestKey(),fingerprint,start,end,AppointmentStatus.PENDING,r.reason());
        appointment.initializeCheckout(service,patient.getUser()==null?null:patient.getUser().getId(),now);
        try { appointment=appointments.saveAndFlush(appointment); }
        catch(DataIntegrityViolationException e) {
            throw ManagementException.conflict("APPOINTMENT_CONFLICT","Appointment conflicts with existing data; retry with the same request key.");
        }
        payments.create(appointment,now);
        notifications.appointmentChanged(appointment,NotificationType.APPOINTMENT_CREATED,null);
        audit.recordSuccess(actor.id(),actor.role(),"APPOINTMENT_CHECKOUT_CREATED","APPOINTMENT",appointment.getId(),
                "appointment:"+appointment.getId()+":v0:CHECKOUT",null);
        return new Result(AppointmentCheckoutResponse.from(appointment,clock.instant()),false);
    }
    private Result replay(AuthenticatedUser actor,Appointment a,String fingerprint,AppointmentCheckoutRequest r) {
        authorize(actor,a);
        if(!a.getRequestFingerprint().equals(fingerprint)) throw ManagementException.conflict("IDEMPOTENCY_CONFLICT","Request key was used with different booking data.");
        if(r.expectedPriceVnd()!=null && (!r.expectedPriceVnd().equals(a.getPriceSnapshotVnd().toString()) || !r.expectedDepositVnd().equals(a.getDepositSnapshotVnd().toString())))
            throw ManagementException.conflict("IDEMPOTENCY_CONFLICT","Confirmed quote differs from the existing checkout snapshot.");
        return new Result(AppointmentCheckoutResponse.from(a,clock.instant()),true);
    }
    private static void validateQuote(AppointmentCheckoutRequest r) {
        if((r.expectedPriceVnd()==null)!=(r.expectedDepositVnd()==null)) throw invalid();
        if(r.expectedPriceVnd()!=null) {
            try {
                if(!r.expectedPriceVnd().matches("0|[1-9][0-9]{0,18}") || !r.expectedDepositVnd().matches("0|[1-9][0-9]{0,18}")
                        || Long.parseLong(r.expectedDepositVnd())>Long.parseLong(r.expectedPriceVnd())) throw invalid();
            } catch(NumberFormatException e) {throw invalid();}
        }
    }
    @PreAuthorize("hasAnyRole('PATIENT','RECEPTIONIST','ADMIN')")
    public AppointmentCheckoutResponse get(AuthenticatedUser actor,Long id) {
        AppointmentCheckoutResponse result=transaction.execute(status -> read(actor,id));
        if(result.status().equals("AWAITING_PAYMENT") && !clock.instant().isBefore(result.holdExpiresAt())) {
            expiration.expire(id);return transaction.execute(status -> read(actor,id));
        }
        return result;
    }
    private AppointmentCheckoutResponse read(AuthenticatedUser actor,Long id) {
        var a=appointments.findById(id).orElseThrow(ManagementException::missing);authorize(actor,a);
        return AppointmentCheckoutResponse.from(a,clock.instant());
    }
    private static void authorize(AuthenticatedUser actor,Appointment a) {
        if(!a.isServiceBooking() || (actor.role()==Role.PATIENT && !actor.id().equals(a.getFinancialOwnerUserId()))) throw ManagementException.missing();
    }
    private static Long id(String raw) {
        try { if(raw==null || !raw.matches("[1-9][0-9]{0,18}")) throw invalid();return Long.valueOf(raw); }
        catch(NumberFormatException e) { throw invalid(); }
    }
    private static ManagementException invalid() { return new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid checkout values."); }
}
