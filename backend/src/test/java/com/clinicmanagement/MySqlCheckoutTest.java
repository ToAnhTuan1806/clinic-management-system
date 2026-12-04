package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.*;
import java.net.http.HttpResponse;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.aopalliance.intercept.MethodInterceptor;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.*;

@Tag("mysql")
@ActiveProfiles("mysql-integration")
class MySqlCheckoutTest extends CheckoutHttpTestSupport {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r){MySqlTestDatabase.properties(r);}
    @Autowired SpecialtyRepository specialties;
    @Autowired DoctorRepository doctors;
    @Autowired PatientRepository patients;
    @Autowired UserRepository userLocks;
    private List<Object> ordered(Object repository,Long parent,Callable<Object> first,Callable<Object> second) throws Exception {
        var acquired=new CountDownLatch(1);var waiting=new CountDownLatch(1);var release=new CountDownLatch(1);
        var owner=new AtomicReference<Thread>();
        MethodInterceptor gate=invocation -> {
            if(!invocation.getMethod().getName().equals("findLocked") || !parent.equals(invocation.getArguments()[0])) return invocation.proceed();
            if(owner.compareAndSet(null,Thread.currentThread())) {
                Object result=invocation.proceed();acquired.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return result;
            }
            if(owner.get()!=Thread.currentThread()) waiting.countDown();return invocation.proceed();
        };
        var proxy=(Advised)repository;proxy.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var a=pool.submit(first);assertThat(acquired.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(second);assertThat(waiting.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();
                return List.of(a.get(45,TimeUnit.SECONDS),b.get(45,TimeUnit.SECONDS));
            } finally {release.countDown();pool.shutdownNow();}
        } finally {proxy.removeAdvice(gate);}
    }
    @SuppressWarnings("unchecked") private HttpResponse<String> http(Object o){return (HttpResponse<String>)o;}
    @Test void concurrentDuplicateRequestCreatesExactlyOneAppointmentAndEvent() throws Exception {
        var r=ordered(specialties,9101L,() -> send("POST","/api/v1/appointment-checkouts",request("co-concurrent-key"),Role.PATIENT),
                () -> send("POST","/api/v1/appointment-checkouts",request("co-concurrent-key"),Role.PATIENT));
        var a=data(http(r.getFirst()),201);var b=data(http(r.getLast()),200);
        assertThat(a.path("appointmentId").asText()).isEqualTo(b.path("appointmentId").asText());
        assertThat(count("appointments")).isOne();assertThat(count("audit_logs")).isOne();assertThat(count("notifications")).isEqualTo(2);
    }
    @Test void twoPatientsCompetingForSameSlotHaveOneWinner() throws Exception {
        var r=ordered(specialties,9101L,() -> send("POST","/api/v1/appointment-checkouts",request("co-first-slot"),Role.PATIENT),
                () -> sendAs("POST","/api/v1/appointment-checkouts",request("co-second-slot"),9200L));
        data(http(r.getFirst()),201);error(http(r.getLast()),409,"SLOT_ALREADY_BOOKED");assertThat(count("appointments")).isOne();
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void checkoutAndServiceDeactivationBothOrders(boolean checkoutFirst) throws Exception {
        Callable<Object> checkout=() -> send("POST","/api/v1/appointment-checkouts",request("co-service-race"),Role.PATIENT);
        Callable<Object> disable=() -> send("PATCH","/api/v1/medical-services/9101",Map.of("isActive",false,"expectedVersion",0),Role.ADMIN);
        var r=checkoutFirst?ordered(specialties,9101L,checkout,disable):ordered(specialties,9101L,disable,checkout);
        data(http(r.getFirst()),checkoutFirst?201:200);
        if(checkoutFirst) data(http(r.getLast()),200);else error(http(r.getLast()),409,"MEDICAL_SERVICE_INACTIVE");
        assertThat(count("appointments")).isEqualTo(checkoutFirst?1:0);
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void checkoutAndPriceChangePreserveTheWinningSnapshot(boolean priceFirst) throws Exception {
        Callable<Object> checkout=() -> send("POST","/api/v1/appointment-checkouts",request("co-price-race"),Role.PATIENT);
        Callable<Object> price=() -> send("PATCH","/api/v1/medical-services/9101",Map.of("priceVnd","400000","expectedVersion",0),Role.ADMIN);
        var r=priceFirst?ordered(specialties,9101L,price,checkout):ordered(specialties,9101L,checkout,price);
        data(http(r.get(priceFirst?0:1)),200);
        if(priceFirst) {error(http(r.get(1)),409,"CHECKOUT_PRICE_CHANGED");assertThat(count("appointments")).isZero();assertThat(count("payment_orders")).isZero();}
        else {assertThat(data(http(r.get(0)),201).path("priceVnd").asText()).isEqualTo("300000");assertThat(jdbc.queryForObject("SELECT price_snapshot_vnd FROM appointments",Long.class)).isEqualTo(300000);}
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void checkoutAndDoctorDeactivationBothOrders(boolean checkoutFirst) throws Exception {
        Callable<Object> checkout=() -> send("POST","/api/v1/appointment-checkouts",request("co-doctor-race"),Role.PATIENT);
        Callable<Object> disable=() -> send("PATCH","/api/v1/doctors/9101",Map.of("isActive",false),Role.ADMIN);
        var r=checkoutFirst?ordered(specialties,9101L,checkout,disable):ordered(specialties,9101L,disable,checkout);
        data(http(r.getFirst()),checkoutFirst?201:200);error(http(r.getLast()),409,checkoutFirst?"DOCTOR_HAS_ACTIVE_APPOINTMENTS":"DOCTOR_INACTIVE");
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void checkoutAndScheduleBlockBothOrders(boolean checkoutFirst) throws Exception {
        Callable<Object> checkout=() -> send("POST","/api/v1/appointment-checkouts",request("co-block-race"),Role.PATIENT);
        Callable<Object> block=() -> send("PATCH","/api/v1/doctor-schedules/9101",Map.of("status","BLOCKED"),Role.ADMIN);
        var r=checkoutFirst?ordered(doctors,9101L,checkout,block):ordered(doctors,9101L,block,checkout);
        data(http(r.getFirst()),checkoutFirst?201:200);error(http(r.getLast()),409,checkoutFirst?"SCHEDULE_HAS_APPOINTMENTS":"SCHEDULE_BLOCKED");
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void checkoutAndScheduleModificationBothOrders(boolean checkoutFirst) throws Exception {
        Callable<Object> checkout=() -> send("POST","/api/v1/appointment-checkouts",request("co-duration-race"),Role.PATIENT);
        Callable<Object> modify=() -> send("PATCH","/api/v1/doctor-schedules/9101",Map.of("slotMinutes",15),Role.ADMIN);
        var r=checkoutFirst?ordered(doctors,9101L,checkout,modify):ordered(doctors,9101L,modify,checkout);
        data(http(r.getFirst()),checkoutFirst?201:200);error(http(r.getLast()),409,checkoutFirst?"SCHEDULE_HAS_APPOINTMENTS":"SERVICE_DURATION_MISMATCH");
    }
    @Test void concurrentExpirationIsIdempotent() throws Exception {
        Long id=Long.valueOf(create("co-expiration-race"));clock.time.set(clock.instant().plusSeconds(600));
        var r=ordered(patients,9101L,() -> expiration.expire(id),() -> expiration.expire(id));
        assertThat(r).containsExactly(true,false);
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=?",Long.class,id)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs WHERE action='APPOINTMENT_HOLD_EXPIRED'",Long.class)).isOne();
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void expirationAndNewPatientCheckoutBothOrders(boolean checkoutFirst) throws Exception {
        Long id=Long.valueOf(create("co-old-expiration"));clock.time.set(clock.instant().plusSeconds(600));
        Callable<Object> expire=() -> expiration.expire(id);
        Callable<Object> checkout=() -> sendAs("POST","/api/v1/appointment-checkouts",request("co-new-expiration"),9200L);
        var r=checkoutFirst?ordered(userLocks,uid(Role.DOCTOR),checkout,expire):ordered(userLocks,uid(Role.DOCTOR),expire,checkout);
        data(http(r.get(checkoutFirst?0:1)),201);assertThat(r.get(checkoutFirst?1:0)).isEqualTo(true);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments WHERE status<>'CANCELLED'",Long.class)).isOne();
    }
    @Test void databaseRejectsIncompleteOrInconsistentCheckoutMetadata() throws Exception {
        String id=create("co-constraints");
        for(String assignment:List.of("booking_mode='LEGACY'","service_name_snapshot=' '","service_code_snapshot=''","price_snapshot_vnd=-1","deposit_snapshot_vnd=300001","slot_minutes_snapshot=15","refund_policy_version='INVALID'","hold_expires_at=NULL","financial_owner_user_id=NULL,deposit_snapshot_vnd=0"))
            AuditLogSchemaTest.reject(() -> jdbc.update("UPDATE appointments SET "+assignment+" WHERE id="+id),3819);
        AuditLogSchemaTest.reject(() -> jdbc.update("UPDATE appointments SET financial_owner_user_id=999999 WHERE id="+id),1452);
        AuditLogSchemaTest.reject(() -> jdbc.update("DELETE FROM medical_services WHERE id=9101"),1451);
        assertThat(jdbc.queryForObject("SELECT active_slot_start_utc IS NOT NULL FROM appointments WHERE id=?",Boolean.class,id)).isTrue();
        clock.time.set(clock.instant().plusSeconds(600));expiration.expire(Long.valueOf(id));
        assertThat(jdbc.queryForObject("SELECT active_slot_start_utc IS NULL FROM appointments WHERE id=?",Boolean.class,id)).isTrue();
    }
}
