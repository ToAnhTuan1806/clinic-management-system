package com.clinicmanagement.service;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.repository.PaymentRepository.Order;
import com.clinicmanagement.security.AuthenticatedUser;
import java.time.*;
import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
public class PaymentService {
    private final PaymentRepository payments;
    private final AppointmentRepository appointments;
    private final PaymentProvider provider;
    private final Clock clock;
    public PaymentService(PaymentRepository p,AppointmentRepository a,PaymentProvider provider,Clock clock) {payments=p;appointments=a;this.provider=provider;this.clock=clock;}
    public void validateDeposit(long amount,Instant deadline) {
        if(amount==0) return;
        if(provider.name().equals("DISABLED")) throw new ManagementException(HttpStatus.SERVICE_UNAVAILABLE,"PAYMENT_NOT_AVAILABLE","Payment is not available.");
        try {provider.validate(amount,deadline);}
        catch(IllegalArgumentException e) {throw new ManagementException(HttpStatus.BAD_REQUEST,"PAYMENT_AMOUNT_UNSUPPORTED","Deposit is unsupported by payment provider.");}
    }
    @Transactional(propagation=Propagation.MANDATORY)
    public void create(Appointment a,Instant now) {
        if(a.getDepositSnapshotVnd()==0) return;
        if(a.getId()>9007199254740991L) throw new ManagementException(HttpStatus.BAD_REQUEST,"PAYMENT_AMOUNT_UNSUPPORTED","Payment order code is unsupported.");
        payments.create(a.getId(),provider.name(),provider.channel(),a.getDepositSnapshotVnd(),a.getHoldExpiresAt(),now);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public PaymentResponse get(AuthenticatedUser actor,long id) { return response(actor,payments.find(id).orElseThrow(ManagementException::missing)); }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public PaymentResponse byAppointment(AuthenticatedUser actor,long id) { return response(actor,payments.byAppointment(id).orElseThrow(ManagementException::missing)); }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public PageResponse<PaymentResponse> list(AuthenticatedUser actor,String status,Long appointmentId,int page,int size) {
        CatalogQueries.page(page,size,"createdAt");
        if(status!=null && !Set.of("PENDING","PAID").contains(status)) throw invalid();
        if(appointmentId!=null && appointmentId<=0) throw invalid();
        Long owner=actor.role()==Role.PATIENT?actor.id():null;
        long count=payments.count(owner,status,appointmentId);
        return new PageResponse<>(payments.list(owner,status,appointmentId,page,size).stream().map(p->response(actor,p)).toList(),page,size,count,(int)((count+size-1)/size));
    }
    private PaymentResponse response(AuthenticatedUser actor,Order p) {
        var a=appointments.findById(p.appointmentId()).orElseThrow(ManagementException::missing);
        if(actor.role()==Role.PATIENT && !actor.id().equals(a.getFinancialOwnerUserId())) throw ManagementException.missing();
        Instant now=clock.instant();
        boolean visible=a.getStatus()==AppointmentStatus.AWAITING_PAYMENT && now.isBefore(p.deadline()) && p.status().equals("PENDING") && p.operation().equals("READY") && p.review()==null;
        return new PaymentResponse(""+p.id(),""+p.appointmentId(),""+p.orderCode(),p.provider(),p.status(),p.operation(),""+p.amount(),payments.received(p.id()),visible?p.qr():null,visible?p.url():null,a.getStatus().name(),p.deadline(),now,p.paidAt(),p.review(),p.createdAt(),p.version());
    }
    @Transactional
    @PreAuthorize("hasRole('ADMIN')")
    public Map<String,Object> reconcile(long id,long expectedVersion) {
        payments.find(id).orElseThrow(ManagementException::missing);
        var p=payments.lock(id);
        if(p.version()!=expectedVersion) throw ManagementException.conflict("VERSION_CONFLICT","Payment changed; refresh and retry.");
        payments.request(id,clock.instant());
        return Map.of("paymentId",""+id,"accepted",true);
    }
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    @PreAuthorize("hasRole('ADMIN')")
    public PageResponse<Map<String,Object>> queue(int page,int size) {
        CatalogQueries.page(page,size,"createdAt");long count=payments.reviewCount();
        return new PageResponse<>(payments.reviewQueue(page,size),page,size,count,(int)((count+size-1)/size));
    }
    private static ManagementException invalid() {return new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid payment query.");}
}
