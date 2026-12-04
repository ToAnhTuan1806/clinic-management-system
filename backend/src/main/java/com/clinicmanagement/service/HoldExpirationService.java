package com.clinicmanagement.service;

import com.clinicmanagement.entity.*;
import com.clinicmanagement.repository.*;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.springframework.stereotype.Service;
import org.springframework.transaction.*;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class HoldExpirationService {
    private final AppointmentRepository appointments;
    private final PatientRepository patients;
    private final UserRepository users;
    private final DoctorRepository doctors;
    private final DoctorScheduleRepository schedules;
    private final EntityManager em;
    private final Clock clock;
    private final AuditLogService audit;
    private final NotificationService notifications;
    private final TransactionTemplate transaction;
    public HoldExpirationService(AppointmentRepository a,PatientRepository p,UserRepository u,DoctorRepository d,
            DoctorScheduleRepository s,EntityManager em,Clock clock,AuditLogService audit,NotificationService notifications,PlatformTransactionManager tm) {
        appointments=a;patients=p;users=u;doctors=d;schedules=s;this.em=em;this.clock=clock;this.audit=audit;this.notifications=notifications;
        transaction=new TransactionTemplate(tm);transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }
    public void expireSlot(Long scheduleId,Instant start) {
        List<Long> ids=transaction.execute(status -> schedules.findDoctorId(scheduleId)
                .map(doctorId -> appointments.findExpiredAtSlot(doctorId,start,clock.instant()))
                .orElse(List.of()));
        for(Long id:ids) expire(id);
    }
    public boolean expire(Long id) {
        return Boolean.TRUE.equals(transaction.execute(status -> {
            var links=appointments.findCheckoutLinks(id).orElse(null);
            if(links==null) return false;
            AppointmentParentLocks.lock(em,patients,users,doctors,links.getPatientId(),links.getDoctorId(),links.getCreatorId(),links.getOwnerId());
            if(schedules.findLocked(links.getScheduleId()).isEmpty()) return false;
            var a=appointments.findLockedForExamination(id).orElse(null);
            if(a==null) return false;
            em.refresh(a);
            Instant now=clock.instant().truncatedTo(ChronoUnit.MICROS);
            if(a.getStatus()!=AppointmentStatus.AWAITING_PAYMENT || a.getHoldExpiresAt()==null || now.isBefore(a.getHoldExpiresAt())) return false;
            a.expireHold(now);appointments.flush();
            notifications.appointmentChanged(a,NotificationType.APPOINTMENT_CANCELLED,null);
            audit.recordSuccess(null,null,"APPOINTMENT_HOLD_EXPIRED","APPOINTMENT",id,
                    "appointment:"+id+":v"+a.getVersion()+":HOLD_EXPIRED",null);
            return true;
        }));
    }
}
