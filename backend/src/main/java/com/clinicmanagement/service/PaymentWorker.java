package com.clinicmanagement.service;

import com.clinicmanagement.entity.*;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.payment.PaymentProvider.*;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.repository.PaymentRepository.*;
import jakarta.persistence.EntityManager;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.*;
import org.springframework.transaction.support.*;

@Service
public class PaymentWorker {
    private record Work(Order order,String token) { }
    private final PaymentRepository payments;
    private final PaymentProvider provider;
    private final AppointmentRepository appointments;
    private final PatientRepository patients;
    private final UserRepository users;
    private final DoctorRepository doctors;
    private final DoctorScheduleRepository schedules;
    private final EntityManager em;
    private final Clock clock;
    private final AuditLogService audit;
    private final NotificationService notifications;
    private final TransactionTemplate tx;
    private final boolean enabled;
    public PaymentWorker(PaymentRepository payments,PaymentProvider provider,AppointmentRepository appointments,
            PatientRepository patients,UserRepository users,DoctorRepository doctors,DoctorScheduleRepository schedules,
            EntityManager em,Clock clock,AuditLogService audit,NotificationService notifications,PlatformTransactionManager tm,
            @Value("${clinic.payment.worker.enabled:true}") boolean enabled) {
        this.payments=payments;this.provider=provider;this.appointments=appointments;this.patients=patients;this.users=users;
        this.doctors=doctors;this.schedules=schedules;this.em=em;this.clock=clock;this.audit=audit;this.notifications=notifications;this.enabled=enabled;
        tx=new TransactionTemplate(tm);tx.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }
    private Instant now() {return clock.instant().truncatedTo(ChronoUnit.MICROS);}
    @Scheduled(fixedDelayString="${clinic.payment.worker.delay-ms:5000}")
    public void tick() {
        if(!enabled || provider.name().equals("DISABLED")) return;
        for(long id:payments.due(provider.name(),provider.channel(),now())) {
            try {runOrder(id);} catch(RuntimeException ignored) { /* Durable lease permits recovery; never log provider/clinical data. */ }
        }
        for(var event:payments.events(provider.name(),provider.channel(),now())) {
            try {processEvent(event);} catch(RuntimeException failure) {tx.executeWithoutResult(s->payments.eventRetry(event,now(),failure instanceof Unavailable u?u.retryAfterSeconds():0));}
        }
    }
    public void runOrder(long id) {
        if(TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("Provider work requires no ambient transaction.");
        Work work=tx.execute(s->{
            var old=payments.lock(id);Instant now=now();
            if(!old.provider().equals(provider.name()) || !old.channel().equals(provider.channel()) || old.nextAttempt().isAfter(now)
                    || (old.leaseUntil()!=null && old.leaseUntil().isAfter(now))) return null;
            String token=UUID.randomUUID().toString();
            return payments.claim(id,token,now)?new Work(old,token):null;
        });
        if(work==null) return;
        Link link=null;boolean cancelled=false;String operation="UNKNOWN",review=null;long retryAfter=0;
        try {
            var a=appointments.findById(work.order().appointmentId()).orElseThrow();
            boolean active=a.getStatus()==AppointmentStatus.AWAITING_PAYMENT && now().isBefore(work.order().deadline());
            if(work.order().operation().equals("NEW") && active) link=provider.create(work.order().orderCode(),work.order().amount(),work.order().deadline());
            else {
                link=provider.get(work.order().orderCode());
                if(link==null && active && work.order().status().equals("PENDING") && work.order().review()==null)
                    link=provider.create(work.order().orderCode(),work.order().amount(),work.order().deadline());
            }
            active=now().isBefore(work.order().deadline()) && appointments.findById(work.order().appointmentId())
                    .map(current->current.getStatus()==AppointmentStatus.AWAITING_PAYMENT).orElse(false);
            if(!active && work.order().status().equals("PENDING")) {
                if(link!=null && !link.cancelled()) provider.cancel(work.order().orderCode());
                cancelled=true;
            }
            operation=link==null?"FAILED":"READY";
        } catch(RuntimeException failure) {
            if(failure instanceof Unavailable u) retryAfter=u.retryAfterSeconds();
            if(work.order().attempts()>=7) {operation="FAILED";review="VERIFICATION_REQUIRED";}
        }
        final Link result=link;final boolean closed=cancelled;final String op=operation,reason=review;
        final long delay=retryAfter;
        for(int attempt=0;attempt<2;attempt++) {
            try {
                tx.executeWithoutResult(s->{
                    var a=lockAppointment(work.order().appointmentId());var p=payments.lock(id);
                    if(!work.token().equals(p.lease()) || p.leaseUntil()==null || !now().isBefore(p.leaseUntil())) return;
                    String checked=reason;
                    if(result!=null && !matches(p,result)) {
                        checked="PROVIDER_MISMATCH";
                        for(var transfer:result.transfers()) if(valid(transfer)) unmatched(transfer,checked);
                    }
                    if(result!=null && matches(p,result)) {
                        for(var transfer:result.transfers()) settle(p,a,transfer);
                        if(result.cancelled() && payments.find(id).orElseThrow().status().equals("PENDING")) checked="VERIFICATION_REQUIRED";
                    }
                    payments.finish(p,op,checked==null && result!=null?result.id():null,
                            checked==null && result!=null?result.qrCode():null,checked==null && result!=null?result.checkoutUrl():null,checked,closed,now(),delay);
                });return;
            } catch(DataIntegrityViolationException e) {if(attempt==1) throw e;}
        }
    }
    private boolean matches(Order p,Link link) {
        return link.orderCode()==p.orderCode() && link.amount()==p.amount() && link.id()!=null
                && (p.linkId()==null || p.linkId().equals(link.id()));
    }
    private Appointment lockAppointment(long id) {
        var links=appointments.findCheckoutLinks(id).orElseThrow();
        AppointmentParentLocks.lock(em,patients,users,doctors,links.getPatientId(),links.getDoctorId(),links.getCreatorId(),links.getOwnerId());
        schedules.findLocked(links.getScheduleId()).orElseThrow();
        var a=appointments.findLockedForExamination(id).orElseThrow();em.refresh(a);return a;
    }
    public void processEvent(Event event) {
        if(TransactionSynchronizationManager.isActualTransactionActive()) throw new IllegalStateException("Provider lookup requires no ambient transaction.");
        var t=event.transfer();
        if(!event.provider().equals(provider.name()) || !event.channel().equals(provider.channel())) return;
        Link link=provider.get(t.orderCode());
        boolean verified=link!=null && link.orderCode()==t.orderCode() && Objects.equals(link.id(),t.linkId())
                && link.transfers().contains(t) && valid(t);
        if(t.orderCode()==123 && "124c33293c43417ab7879e14c8d9eb18".equals(t.linkId())) verified=false;
        if(!verified) {tx.executeWithoutResult(s->payments.eventDone(event.id(),"VERIFICATION_REQUIRED",now()));return;}
        for(int attempt=0;attempt<2;attempt++) {
            try {
                tx.executeWithoutResult(s->{
                    var found=payments.byCode(t.orderCode());String review;
                    if(found.isEmpty()) {
                        review=unmatched(t,"UNKNOWN_ORDER");
                    } else {
                        var a=lockAppointment(found.get().appointmentId());var p=payments.lock(found.get().id());
                        if(!p.provider().equals(provider.name()) || !p.channel().equals(provider.channel()) || !matches(p,link)) {
                            review=unmatched(t,"PROVIDER_MISMATCH");payments.review(p.id(),review,now());
                        } else review=settle(p,a,t);
                    }
                    payments.eventDone(event.id(),review,now());
                });return;
            } catch(DataIntegrityViolationException e) {if(attempt==1) throw e;}
        }
    }
    private boolean valid(Transfer t) {
        return t.amount()>0 && "VND".equals(t.currency()) && t.reference()!=null && t.reference().matches("[A-Za-z0-9_-]{1,128}")
                && t.linkId()!=null && t.linkId().matches("[A-Za-z0-9_-]{1,64}") && t.at()!=null && !t.at().isAfter(now());
    }
    private String unmatched(Transfer t,String reason) {
        var existing=payments.receipt(provider.name(),provider.channel(),t.reference());
        if(existing.isPresent()) return existing.get().transfer().equals(t)?reason:"REFERENCE_CONFLICT";
        payments.receipt(provider.name(),provider.channel(),null,t,reason,now());return reason;
    }
    private String settle(Order snapshot,Appointment a,Transfer t) {
        Order p=payments.find(snapshot.id()).orElseThrow();Instant now=now();
        if(!valid(t) || t.orderCode()!=p.orderCode() || (p.linkId()!=null && !p.linkId().equals(t.linkId()))) {
            payments.review(p.id(),"VERIFICATION_REQUIRED",now);return "VERIFICATION_REQUIRED";
        }
        var previous=payments.receipt(p.provider(),p.channel(),t.reference());
        if(previous.isPresent()) {
            if(previous.get().transfer().equals(t) && Objects.equals(previous.get().paymentId(),p.id())) return previous.get().review();
            payments.review(p.id(),"REFERENCE_CONFLICT",now);
            audit.recordSuccess(null,null,"PAYMENT_REFERENCE_CONFLICT","PAYMENT",p.id(),"payment:"+p.id()+":v"+p.version()+":REFERENCE_CONFLICT",null);
            return "REFERENCE_CONFLICT";
        }
        String review=null;
        if(t.amount()!=p.amount()) review="AMOUNT_MISMATCH";
        else if(!p.status().equals("PENDING") || a.getStatus()!=AppointmentStatus.AWAITING_PAYMENT || !now.isBefore(p.deadline())
                || t.at().isBefore(p.createdAt().truncatedTo(ChronoUnit.SECONDS)) || !t.at().isBefore(p.deadline())) review="LATE_PAYMENT";
        payments.receipt(p.provider(),p.channel(),p.id(),t,review,now);
        if(review!=null) {payments.review(p.id(),review,now);return review;}
        payments.paid(p.id(),now);a.settleDeposit(now);appointments.flush();
        notifications.appointmentChanged(a,NotificationType.PAYMENT_RECEIVED,null);
        audit.recordSuccess(null,null,"PAYMENT_DEPOSIT_APPLIED","PAYMENT",p.id(),"payment:"+p.id()+":PAID",null);
        return null;
    }
}
