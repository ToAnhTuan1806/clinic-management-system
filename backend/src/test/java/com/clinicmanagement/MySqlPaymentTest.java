package com.clinicmanagement;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.repository.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.aop.framework.Advised;
import org.aopalliance.intercept.MethodInterceptor;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.test.context.*;
@Tag("mysql")
@ActiveProfiles("mysql-integration")
class MySqlPaymentTest extends PaymentHttpTestSupport {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r) {MySqlTestDatabase.properties(r);}
    @Autowired PatientRepository patientLocks;
    private List<Object> ordered(Callable<Object> first,Callable<Object> second) throws Exception {
        var acquired=new CountDownLatch(1);var waiting=new CountDownLatch(1);var release=new CountDownLatch(1);var owner=new AtomicReference<Thread>();
        MethodInterceptor gate=call->{
            if(!call.getMethod().getName().equals("findLocked") || !Long.valueOf(9101).equals(call.getArguments()[0])) return call.proceed();
            if(owner.compareAndSet(null,Thread.currentThread())) {
                Object value=call.proceed();acquired.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return value;
            }
            if(owner.get()!=Thread.currentThread()) waiting.countDown();return call.proceed();
        };
        var proxy=(Advised)patientLocks;proxy.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var a=pool.submit(first);assertThat(acquired.await(20,TimeUnit.SECONDS)).isTrue();var b=pool.submit(second);assertThat(waiting.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();return List.of(a.get(40,TimeUnit.SECONDS),b.get(40,TimeUnit.SECONDS));}
            finally {release.countDown();pool.shutdownNow();}
        } finally {proxy.removeAdvice(gate);}
    }
    @Test void concurrentClaimsCreateExactlyOneProviderLinkOutsideTransaction() throws Exception {
        var p=order();var entered=new CountDownLatch(1);var release=new CountDownLatch(1);
        doAnswer(call->{assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();entered.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return call.callRealMethod();}).when(provider).create(eq(p.orderCode()),anyLong(),any());
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var first=pool.submit(()->worker.runOrder(p.id()));assertThat(entered.await(20,TimeUnit.SECONDS)).isTrue();pool.submit(()->worker.runOrder(p.id())).get(20,TimeUnit.SECONDS);release.countDown();first.get(30,TimeUnit.SECONDS);}
            finally {release.countDown();}
        }
        verify(provider,times(1)).create(eq(p.orderCode()),anyLong(),any());assertThat(payments.find(p.id()).orElseThrow().operation()).isEqualTo("READY");
    }
    @Test void expiredLeaseCannotOverwriteRecoveryWorker() throws Exception {
        var p=order();var entered=new CountDownLatch(1);var release=new CountDownLatch(1);
        doAnswer(call->{call.callRealMethod();entered.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();throw new PaymentProvider.Unavailable();}).when(provider).create(eq(p.orderCode()),anyLong(),any());
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var first=pool.submit(()->worker.runOrder(p.id()));assertThat(entered.await(20,TimeUnit.SECONDS)).isTrue();clock.time.set(clock.instant().plusSeconds(61));pool.submit(()->worker.runOrder(p.id())).get(20,TimeUnit.SECONDS);release.countDown();first.get(20,TimeUnit.SECONDS);}
            finally {release.countDown();}
        }
        assertThat(payments.find(p.id()).orElseThrow().operation()).isEqualTo("READY");verify(provider,times(1)).create(eq(p.orderCode()),anyLong(),any());
    }
    private PaymentRepository.Event event(PaymentRepository.Order p,String reference) {
        var t=transfer(p,reference,50000);((MockPaymentProvider)provider).fixtureTransfer(t);webhook.receiveVerified(signed(t));return payments.events(provider.name(),provider.channel(),clock.instant()).getFirst();
    }
    @Test void concurrentIdenticalReferenceAndInboxCannotDoubleCredit() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"concurrent-ref");
        ordered(()->{worker.processEvent(event);return true;},()->{worker.processEvent(event);return true;});
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");
        var body=signed(transfer(p,"concurrent-ref",50000));try(var pool=Executors.newFixedThreadPool(2)) {var a=pool.submit(()->webhook.receiveVerified(body));var b=pool.submit(()->webhook.receiveVerified(body));a.get(20,TimeUnit.SECONDS);b.get(20,TimeUnit.SECONDS);}
        assertThat(count("payment_webhook_events")).isOne();
    }
    @Test void settlementWinningBeforeExpiryCannotBeCancelled() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"settle-first");
        ordered(()->{worker.processEvent(event);return true;},()->expiration.expire(p.appointmentId()));
        assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,p.appointmentId())).isEqualTo("PENDING");
    }
    @Test void expiryWinningCannotBeRevivedBySettlement() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"expire-first");clock.time.set(p.deadline());
        ordered(()->expiration.expire(p.appointmentId()),()->{worker.processEvent(event);return true;});
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,p.appointmentId())).isEqualTo("CANCELLED");
    }
    @Test void cancellationWinningKeepsMoneyWithoutRevival() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"cancel-race");
        var result=ordered(()->send("POST","/api/v1/appointments/"+p.appointmentId()+"/cancellation",cancellation(""+p.appointmentId(),0,"Synthetic",Role.PATIENT),Role.PATIENT),()->{worker.processEvent(event);return true;});
        assertThat(((java.net.http.HttpResponse<?>)result.getFirst()).statusCode()).isEqualTo(200);assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
    @Test void reconciliationAndWebhookSerializeTheSameReceipt() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"reconcile-race");jdbc.update("UPDATE payment_orders SET next_attempt_at=? WHERE id=?",PaymentRepository.ts(clock.instant()),p.id());
        ordered(()->{worker.runOrder(p.id());return true;},()->{worker.processEvent(event);return true;});
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");
    }
    @Test void lateMoneyCannotDisplaceNewBookingOnExpiredSlot() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"rebook-race");clock.time.set(p.deadline());expiration.expire(p.appointmentId());
        String newId=create("new-slot-owner");worker.processEvent(event);
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,newId)).isEqualTo("AWAITING_PAYMENT");assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");assertThat(count("cash_receipts")).isOne();
    }
    @Test void settlementWinningMakesConcurrentOldVersionCancellationConflict() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"settle-cancel-race");
        var result=ordered(()->{worker.processEvent(event);return true;},()->send("POST","/api/v1/appointments/"+p.appointmentId()+"/cancellation",cancellation(""+p.appointmentId(),0,"Synthetic",Role.PATIENT),Role.PATIENT));
        assertThat(((java.net.http.HttpResponse<?>)result.getLast()).statusCode()).isEqualTo(409);assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");
    }
    @Test void providerCancelCannotDiscardConcurrentVerifiedMoney() throws Exception {
        var p=order();worker.runOrder(p.id());var event=event(p,"cancel-provider-race");clock.time.set(p.deadline());
        var entered=new CountDownLatch(1);var release=new CountDownLatch(1);
        doAnswer(call->{assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();entered.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return call.callRealMethod();}).when(provider).cancel(p.orderCode());
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var cancellation=pool.submit(()->worker.runOrder(p.id()));assertThat(entered.await(20,TimeUnit.SECONDS)).isTrue();pool.submit(()->worker.processEvent(event)).get(20,TimeUnit.SECONDS);release.countDown();cancellation.get(20,TimeUnit.SECONDS);}
            finally {release.countDown();}
        }
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().review()).isEqualTo("LATE_PAYMENT");assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
}
