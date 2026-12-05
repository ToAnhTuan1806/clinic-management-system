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
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.*;

@Tag("mysql")
@ActiveProfiles("mysql-integration")
class MySqlFinancialTest extends FinancialHttpTestSupport {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r) {MySqlTestDatabase.properties(r);}
    @Autowired PatientRepository patientLocks;
    @Autowired SpecialtyRepository catalogLocks;
    private List<Object> ordered(Callable<Object> first,Callable<Object> second) throws Exception {
        var acquired=new CountDownLatch(1);var waiting=new CountDownLatch(1);var release=new CountDownLatch(1);var owner=new AtomicReference<Thread>();
        MethodInterceptor gate=call->{
            if(!call.getMethod().getName().equals("findLocked")) return call.proceed();
            boolean patient=call.getThis() instanceof org.springframework.data.repository.Repository && call.getMethod().getDeclaringClass()==PatientRepository.class;
            // First pauses with Patient locked; second signals before its earliest potentially blocking catalog/Patient lock.
            if(owner.get()!=null && owner.get()!=Thread.currentThread()) waiting.countDown();
            if(patient && owner.compareAndSet(null,Thread.currentThread())) {
                Object value=call.proceed();acquired.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return value;
            }
            return call.proceed();
        };
        var patient=(Advised)patientLocks;var catalog=(Advised)catalogLocks;patient.addAdvice(0,gate);catalog.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var a=pool.submit(first);assertThat(acquired.await(20,TimeUnit.SECONDS)).isTrue();var b=pool.submit(second);assertThat(waiting.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();return List.of(a.get(40,TimeUnit.SECONDS),b.get(40,TimeUnit.SECONDS));}
            finally {release.countDown();pool.shutdownNow();}
        } finally {patient.removeAdvice(gate);catalog.removeAdvice(gate);}
    }
    private List<Integer> statuses(List<Object> responses) {return responses.stream().map(r->((HttpResponse<?>)r).statusCode()).toList();}
    @Test void duplicateCancellationReservesOnceAndCompetingBillUsesOnlyRetainedMoney() throws Exception {
        String id=paid("race-cancel");clock.time.set(start.minusSeconds(7200));var body=cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT);
        assertThat(statuses(ordered(()->send("POST","/api/v1/appointments/"+id+"/cancellation",body,Role.PATIENT),()->send("POST","/api/v1/appointments/"+id+"/cancellation",body,Role.PATIENT)))).containsExactly(200,409);
        assertThat(count("refunds")).isOne();bill(id);String r=refund(id);
        var result=ordered(()->send("POST","/api/v1/refunds/"+r+"/approval",Map.of("expectedVersion",0),Role.ADMIN),()->send("POST","/api/v1/appointments/"+id+"/bill/issuance",Map.of("expectedVersion",0),Role.RECEPTIONIST));
        assertThat(statuses(result)).containsExactly(200,200);assertThat(finances.allAllocations().getFirst().amount()).isEqualTo(25000);assertThat(finances.allRefunds().getFirst().amount()).isEqualTo(25000);assertThat(finances.available(finances.receipt(Long.parseLong(receipt())).orElseThrow())).isZero();
    }
    @Test void duplicateBillCreationAndIssuanceAreSerialized() throws Exception {
        String id=paid("race-bill");jdbc.update("UPDATE appointments SET status='COMPLETED' WHERE id=?",id);
        assertThat(statuses(ordered(()->send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","bill-a"),Role.ADMIN),()->send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","bill-b"),Role.RECEPTIONIST)))).containsExactly(201,409);
        var body=Map.of("expectedVersion",0);assertThat(statuses(ordered(()->send("POST","/api/v1/appointments/"+id+"/bill/issuance",body,Role.ADMIN),()->send("POST","/api/v1/appointments/"+id+"/bill/issuance",body,Role.RECEPTIONIST)))).containsExactly(200,409);
        assertThat(count("bills")).isOne();assertThat(count("receipt_allocations")).isOne();
    }
    @Test void concurrentCollectionCannotExceedBalanceAndIdenticalReplayCollectsOnce() throws Exception {
        String b=completedBill();var a=collection(b,"collect-a","250000");var c=collection(b,"collect-b","250000");
        assertThat(statuses(ordered(()->send("POST","/api/v1/bills/"+b+"/receipts",a,Role.ADMIN),()->send("POST","/api/v1/bills/"+b+"/receipts",c,Role.RECEPTIONIST)))).containsExactly(201,409);
        assertThat(data(send("POST","/api/v1/bills/"+b+"/receipts",a,Role.ADMIN),200).path("amountVnd").asText()).isEqualTo("250000");assertThat(count("cash_receipts")).isEqualTo(2);
    }
    @Test void identicalConcurrentManualReceiptReplayReturnsOriginal() throws Exception {
        String b=completedBill();var body=collection(b,"same-cash","10");
        var result=ordered(()->send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN),()->send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN));
        assertThat(statuses(result)).containsExactly(201,200);assertThat(count("cash_receipts")).isEqualTo(2);assertThat(count("receipt_allocations")).isEqualTo(2);
    }
    @Test void approvalAndCompletionConcurrencyCannotDoubleReleaseReservation() throws Exception {
        String id=paid("race-refund");cancel(id);String r=refund(id);
        assertThat(statuses(ordered(()->send("POST","/api/v1/refunds/"+r+"/approval",Map.of("expectedVersion",0),Role.ADMIN),()->send("POST","/api/v1/refunds/"+r+"/approval",Map.of("expectedVersion",0),Role.ADMIN)))).containsExactly(200,409);
        var body=Map.of("requestKey","same-completion","transferReference","synthetic-race-reference","expectedVersion",1);
        assertThat(statuses(ordered(()->send("POST","/api/v1/refunds/"+r+"/completion",body,Role.ADMIN),()->send("POST","/api/v1/refunds/"+r+"/completion",body,Role.ADMIN)))).containsExactly(200,200);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs WHERE action='REFUND_COMPLETED'",Long.class)).isOne();assertThat(finances.available(finances.receipt(Long.parseLong(receipt())).orElseThrow())).isZero();
    }
    @Test void concurrentDuplicateTransferReferenceCompletesOnlyOneRefund() throws Exception {
        String id=paid("race-reference");credit(payments.byAppointment(Long.parseLong(id)).orElseThrow(),"extra-race-reference",2);String cash=receipt();
        String first=data(send("POST","/api/v1/receipts/"+cash+"/refunds",Map.of("requestKey","refund-one","amountVnd","1","reason","OVERPAYMENT"),Role.ADMIN),201).path("id").asText();
        String second=data(send("POST","/api/v1/receipts/"+cash+"/refunds",Map.of("requestKey","refund-two","amountVnd","1","reason","OVERPAYMENT"),Role.ADMIN),201).path("id").asText();approve(first);approve(second);
        var result=ordered(()->send("POST","/api/v1/refunds/"+first+"/completion",Map.of("requestKey","complete-one","transferReference","synthetic-shared-reference","expectedVersion",1),Role.ADMIN),()->send("POST","/api/v1/refunds/"+second+"/completion",Map.of("requestKey","complete-two","transferReference","synthetic-shared-reference","expectedVersion",1),Role.ADMIN));
        assertThat(statuses(result)).containsExactly(200,409);assertThat(finances.allRefunds().stream().filter(r->r.status().equals("COMPLETED")).count()).isOne();assertThat(finances.available(finances.receipt(Long.parseLong(cash)).orElseThrow())).isZero();
    }
    @Test void rescheduleWinningRejectsOldCancellationQuoteVersion() throws Exception {
        String id=paid("race-reschedule");var cancel=cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT);
        var result=ordered(()->send("PATCH","/api/v1/appointments/"+id+"/slot",Map.of("scheduleId","9102","startAt",start.plusSeconds(10800).toString(),"expectedVersion",version("appointments",id)),Role.PATIENT),()->send("POST","/api/v1/appointments/"+id+"/cancellation",cancel,Role.PATIENT));
        assertThat(statuses(result)).containsExactly(200,409);assertThat(count("refunds")).isZero();
    }
    @Test void cancellationReservationCommitsBeforeCompetingBillDerivesRetainedCharge() throws Exception {
        String id=paid("race-reservation");clock.time.set(start.minusSeconds(7200));var body=cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT);
        var result=ordered(()->send("POST","/api/v1/appointments/"+id+"/cancellation",body,Role.PATIENT),()->send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","after-cancel"),Role.ADMIN));
        data((HttpResponse<String>)result.get(0),200);data((HttpResponse<String>)result.get(1),201);assertThat(issue(id).path("allocatedVnd").asText()).isEqualTo("25000");assertThat(finances.refundsReservedOrCompleted(Long.parseLong(receipt())).toString()).isEqualTo("25000");
    }
    @Test void eligibilitySnapshotCannotAuthorizeConcurrentOverRefund() throws Exception {
        String cash=extraReceipt("eligibility-race",100000);assertThat(eligibility(cash).path("refundableVnd").asText()).isEqualTo("100000");
        var result=ordered(()->send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-winner","60000"),Role.ADMIN),
                ()->send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-stale","100000"),Role.ADMIN));
        data((HttpResponse<String>)result.get(0),201);error((HttpResponse<String>)result.get(1),409,"REFUND_AMOUNT_EXCEEDED");
        assertThat(finances.allRefunds()).hasSize(1);assertThat(eligibility(cash).path("refundableVnd").asText()).isEqualTo("40000");
        data(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-stale","40000"),Role.ADMIN),201);
        assertThat(eligibility(cash).path("canRefund").asBoolean()).isFalse();
    }
    @Test void reportUsesOneSnapshotWhileCollectionCommits() throws Exception {
        String b=completedBill();var read=new CountDownLatch(1);var release=new CountDownLatch(1);
        MethodInterceptor gate=call->{Object value=call.proceed();if(call.getMethod().getName().equals("allReceipts")) {read.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();}return value;};
        var proxy=(Advised)finances;proxy.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {
                var report=pool.submit(()->send("GET","/api/v1/reports/financial",null,Role.ADMIN));assertThat(read.await(20,TimeUnit.SECONDS)).isTrue();
                data(send("POST","/api/v1/bills/"+b+"/receipts",collection(b,"snapshot-cash","100"),Role.RECEPTIONIST),201);release.countDown();
                var summary=data(report.get(30,TimeUnit.SECONDS),200).path("summary");assertThat(summary.path("grossReceivedVnd").asText()).isEqualTo("50000");assertThat(summary.path("outstandingVnd").asText()).isEqualTo("250000");
            } finally {release.countDown();}
        } finally {proxy.removeAdvice(gate);}
        var current=data(send("GET","/api/v1/reports/financial",null,Role.ADMIN),200).path("summary");assertThat(current.path("grossReceivedVnd").asText()).isEqualTo("50100");assertThat(current.path("outstandingVnd").asText()).isEqualTo("249900");
    }
}
