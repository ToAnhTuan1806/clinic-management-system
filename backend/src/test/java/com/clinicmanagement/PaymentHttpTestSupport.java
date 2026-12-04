package com.clinicmanagement;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.payment.PaymentProvider.*;
import com.clinicmanagement.repository.PaymentRepository;
import com.clinicmanagement.service.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import vn.payos.crypto.CryptoProviderImpl;

abstract class PaymentHttpTestSupport extends CheckoutHttpTestSupport {
    @Autowired PaymentWorker worker;
    @Autowired PaymentWebhookService webhook;
    @MockitoSpyBean PaymentRepository payments;
    @MockitoSpyBean PaymentProvider provider;
    protected PaymentRepository.Order order() {return payments.byAppointment(Long.parseLong(createUnchecked())).orElseThrow();}
    private String createUnchecked() {try{return create(UUID.randomUUID().toString());}catch(Exception e){throw new RuntimeException(e);}}
    protected Transfer transfer(PaymentRepository.Order p,String reference,long amount) {
        return new Transfer(p.orderCode(),"mock-"+p.orderCode(),reference,amount,"VND",clock.instant());
    }
    protected byte[] signed(Transfer t) {
        Map<String,Object> data=new LinkedHashMap<>();
        data.put("orderCode",t.orderCode());data.put("amount",t.amount());data.put("paymentLinkId",t.linkId());data.put("reference",t.reference());
        data.put("currency",t.currency());data.put("code","00");data.put("description","Synthetic");data.put("accountNumber","00000000");data.put("desc","Synthetic");
        data.put("transactionDateTime",DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss").withZone(ZoneId.of("Asia/Ho_Chi_Minh")).format(t.at()));
        return mapper.writeValueAsBytes(Map.of("data",data,"signature",new CryptoProviderImpl().createSignatureFromObj(data,MockPaymentProvider.FIXTURE_KEY),"success",false));
    }
    protected void credit(PaymentRepository.Order p,String ref,long amount) {
        Transfer t=transfer(p,ref,amount);((MockPaymentProvider)provider).fixtureTransfer(t);webhook.receiveVerified(signed(t));
        worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
    }
    @Test void checkoutOrderAndReplayAreAtomicAndStable() throws Exception {
        String a=create("pay-atomic");var p=payments.byAppointment(Long.parseLong(a)).orElseThrow();
        data(send("POST","/api/v1/appointment-checkouts",request("pay-atomic"),Role.PATIENT),200);
        assertThat(count("payment_orders")).isOne();assertThat(payments.find(p.id()).orElseThrow()).isEqualTo(p);
        assertThat(p.operation()).isEqualTo("NEW");assertThat(p.amount()).isEqualTo(50000);assertThat(p.deadline()).isEqualTo(clock.instant().plusSeconds(600));
        assertThat(jdbc.queryForObject("SELECT created_at FROM payment_orders WHERE id=?",LocalDateTime.class,p.id()))
                .isEqualTo(LocalDateTime.ofInstant(clock.instant(),ZoneOffset.UTC));
    }
    @Test void insertFailureRollsBackAppointmentNotificationsAndAudit() throws Exception {
        doThrow(new org.springframework.dao.DataIntegrityViolationException("synthetic")).when(payments).create(anyLong(),anyString(),anyString(),anyLong(),any(),any());
        assertThat(send("POST","/api/v1/appointment-checkouts",request("pay-rollback"),Role.PATIENT).statusCode()).isGreaterThanOrEqualTo(400);
        assertThat(count("appointments")).isZero();assertThat(count("payment_orders")).isZero();assertThat(count("notifications")).isZero();assertThat(count("audit_logs")).isZero();
    }
    @Test void zeroAndHistoricalHoldsHaveNoPayment() throws Exception {
        var r=request("pay-zero");r.put("medicalServiceId","9102");String a=data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),201).path("appointmentId").asText();
        error(send("GET","/api/v1/appointments/"+a+"/payment",null,Role.PATIENT),404,"RESOURCE_NOT_FOUND");assertThat(count("payment_orders")).isZero();
    }
    @Test void dtoHasExactlySeventeenFieldsAndHidesClosedQr() throws Exception {
        var p=order();worker.runOrder(p.id());
        var d=data(send("GET","/api/v1/payments/"+p.id(),null,Role.PATIENT),200);
        assertThat(d.size()).isEqualTo(17);assertThat(d.path("qrCode").asText()).startsWith("CLINICOS-MOCK-");assertThat(d.path("amountVnd").isString()).isTrue();
        clock.time.set(p.deadline());d=data(send("GET","/api/v1/payments/"+p.id(),null,Role.PATIENT),200);assertThat(d.path("qrCode").isNull()).isTrue();assertThat(d.path("checkoutUrl").isNull()).isTrue();
    }
    @Test void verifiedExactPaymentSettlesOnceAndNeverConfirms() throws Exception {
        var p=order();worker.runOrder(p.id());credit(p,"exact-1",50000);
        var d=data(send("GET","/api/v1/payments/"+p.id(),null,Role.PATIENT),200);
        assertThat(d.path("status").asText()).isEqualTo("PAID");assertThat(d.path("appointmentStatus").asText()).isEqualTo("PENDING");assertThat(d.path("receivedVnd").asText()).isEqualTo("50000");assertThat(d.path("qrCode").isNull()).isTrue();
        webhook.receiveVerified(signed(transfer(p,"exact-1",50000)));assertThat(count("cash_receipts")).isOne();assertThat(count("payment_webhook_events")).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs WHERE action='PAYMENT_DEPOSIT_APPLIED'",Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications WHERE event_type='PAYMENT_RECEIVED'",Long.class)).isEqualTo(2);
    }
    @Test void partialAndExtraAreReceiptsWithoutSettlementOrSummingPartials() throws Exception {
        var p=order();worker.runOrder(p.id());credit(p,"partial-1",25000);credit(p,"partial-2",25000);
        assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");assertThat(payments.received(p.id())).isEqualTo("50000");
        assertThat(payments.find(p.id()).orElseThrow().review()).isEqualTo("AMOUNT_MISMATCH");assertThat(count("cash_receipts")).isEqualTo(2);
    }
    @Test void paidIsNeverDowngradedByExtraTransfer() throws Exception {
        var p=order();worker.runOrder(p.id());credit(p,"paid-1",50000);credit(p,"extra-1",1);
        assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");assertThat(payments.received(p.id())).isEqualTo("50001");
    }
    @Test void expiredOrDelayedProcessingKeepsVerifiedMoneyForReview() throws Exception {
        var p=order();worker.runOrder(p.id());Transfer t=transfer(p,"late-1",50000);((MockPaymentProvider)provider).fixtureTransfer(t);webhook.receiveVerified(signed(t));
        clock.time.set(p.deadline());expiration.expire(p.appointmentId());worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().review()).isEqualTo("LATE_PAYMENT");
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,p.appointmentId())).isEqualTo("CANCELLED");
    }
    @Test void cancellationDoesNotLoseLateMoneyOrExposeQr() throws Exception {
        var p=order();worker.runOrder(p.id());
        long version=jdbc.queryForObject("SELECT version FROM appointments WHERE id=?",Long.class,p.appointmentId());
        data(send("POST","/api/v1/appointments/"+p.appointmentId()+"/cancellation",cancellation(""+p.appointmentId(),version,"Synthetic",Role.PATIENT),Role.PATIENT),200);
        credit(p,"cancelled-1",50000);assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
    @Test void unknownOrderRequiresVerifiedProviderTransaction() {
        long code=8888888;provider.create(code,50000,clock.instant().plusSeconds(600));
        Transfer t=new Transfer(code,"mock-"+code,"unmatched-1",50000,"VND",clock.instant());((MockPaymentProvider)provider).fixtureTransfer(t);
        webhook.receiveVerified(signed(t));worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
        assertThat(count("cash_receipts")).isOne();assertThat(jdbc.queryForObject("SELECT payment_order_id FROM cash_receipts",Long.class)).isNull();
        assertThat(jdbc.queryForObject("SELECT status FROM payment_webhook_events",String.class)).isEqualTo("REVIEW");
    }
    @Test void validSignatureWithoutProviderProofStaysReview() {
        Transfer t=new Transfer(123,"124c33293c43417ab7879e14c8d9eb18","sample-1",3000,"VND",clock.instant());
        webhook.receiveVerified(signed(t));worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
        assertThat(count("cash_receipts")).isZero();assertThat(jdbc.queryForObject("SELECT status FROM payment_webhook_events",String.class)).isEqualTo("REVIEW");
    }
    @Test void invalidSignatureCannotWriteInbox() {
        assertThatThrownBy(()->webhook.receiveVerified("{\"data\":{},\"signature\":\"bad\"}".getBytes())).isInstanceOf(com.clinicmanagement.exception.ManagementException.class);
        assertThat(count("payment_webhook_events")).isZero();assertThat(count("cash_receipts")).isZero();
    }
    @Test void timeoutAfterCreateLooksUpSameCodeWithoutSecondCreate() {
        var p=order();doAnswer(call->{assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();call.callRealMethod();throw new PaymentProvider.Unavailable();}).when(provider).create(eq(p.orderCode()),anyLong(),any());
        worker.runOrder(p.id());assertThat(payments.find(p.id()).orElseThrow().operation()).isEqualTo("UNKNOWN");
        clock.time.set(clock.instant().plusSeconds(15));worker.runOrder(p.id());
        verify(provider,times(1)).create(eq(p.orderCode()),anyLong(),any());verify(provider).get(p.orderCode());assertThat(payments.find(p.id()).orElseThrow().operation()).isEqualTo("READY");
    }
    @Test void crashLeaseRecoveryUsesLookupAndDoesNotExtendHold() {
        var p=order();provider.create(p.orderCode(),p.amount(),p.deadline());
        jdbc.update("UPDATE payment_orders SET operation_status='IN_FLIGHT',attempts=8,lease_token='crashed',lease_until=? WHERE id=?",PaymentRepository.ts(clock.instant().plusSeconds(60)),p.id());
        worker.runOrder(p.id());verify(provider,never()).get(p.orderCode());clock.time.set(clock.instant().plusSeconds(61));assertThat(payments.due(provider.name(),provider.channel(),clock.instant())).contains(p.id());worker.runOrder(p.id());
        verify(provider).get(p.orderCode());assertThat(payments.find(p.id()).orElseThrow().deadline()).isEqualTo(p.deadline());
    }
    @Test void expirationCancelsOutsideTransactionWithoutCreate() {
        var p=order();clock.time.set(p.deadline());worker.runOrder(p.id());verify(provider,never()).create(anyLong(),anyLong(),any());assertThat(payments.find(p.id()).orElseThrow().cancelled()).isTrue();
    }
    @Test void financialOwnerSnapshotAndStaffRbacAreEnforced() throws Exception {
        var p=order();jdbc.update("UPDATE patients SET user_id=NULL WHERE id=9102");jdbc.update("UPDATE patients SET user_id=9200 WHERE id=9101");
        data(send("GET","/api/v1/payments/"+p.id(),null,Role.PATIENT),200);
        error(sendAs("GET","/api/v1/payments/"+p.id(),null,9200L),404,"RESOURCE_NOT_FOUND");
        error(send("GET","/api/v1/payments/"+p.id(),null,Role.DOCTOR),403,"ACCESS_DENIED");
        data(send("GET","/api/v1/payments/"+p.id(),null,Role.RECEPTIONIST),200);data(send("GET","/api/v1/payments",null,Role.ADMIN),200);
        assertThat(data(sendAs("GET","/api/v1/payments",null,9200L),200).path("totalElements").asLong()).isZero();
    }
    @Test void adminReconciliationIsDurableVersionedAndDoesNotMarkPaid() throws Exception {
        var p=order();error(send("POST","/api/v1/payments/"+p.id()+"/reconciliation",Map.of("expectedVersion",0),Role.RECEPTIONIST),403,"ACCESS_DENIED");
        data(send("POST","/api/v1/payments/"+p.id()+"/reconciliation",Map.of("expectedVersion",p.version()),Role.ADMIN),202);
        assertThat(payments.find(p.id()).orElseThrow().reconcile()).isTrue();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
        error(send("POST","/api/v1/payments/"+p.id()+"/reconciliation",Map.of("expectedVersion",p.version()),Role.ADMIN),409,"VERSION_CONFLICT");
        data(send("GET","/api/v1/payment-reconciliation",null,Role.ADMIN),200);error(send("GET","/api/v1/payment-reconciliation",null,Role.PATIENT),403,"ACCESS_DENIED");
    }
    @Test void sumOfVerifiedReceiptsCannotOverflowBigint() {
        var p=order();worker.runOrder(p.id());credit(p,"max-1",Long.MAX_VALUE);credit(p,"max-2",Long.MAX_VALUE);
        assertThat(payments.received(p.id())).isEqualTo("18446744073709551614");assertThat(count("cash_receipts")).isEqualTo(2);
    }
    @Test void mockCannotCreditThroughPublicPayosEndpoint() throws Exception {
        error(send("POST","/api/v1/payment-webhooks/payos",Map.of("data",Map.of(),"signature","bad"),null),400,"VALIDATION_FAILED");
        assertThat(send("GET","/api/v1/payment-webhooks/payos",null,null).statusCode()).isEqualTo(401);
    }
    @Test void webhookAcknowledgesOnlyDurableCommitAndRejectsOversize() throws Exception {
        doReturn("PAYOS").when(provider).name();
        Transfer t=new Transfer(7654321,"fixture-link","ack-fixture",50000,"VND",clock.instant());
        Object body=mapper.readTree(signed(t));
        assertThat(send("POST","/api/v1/payment-webhooks/payos",body,null).statusCode()).isEqualTo(200);
        assertThat(send("POST","/api/v1/payment-webhooks/payos",body,null).statusCode()).isEqualTo(200);
        assertThat(count("payment_webhook_events")).isOne();assertThat(count("cash_receipts")).isZero();
        error(send("POST","/api/v1/payment-webhooks/payos",Map.of("padding","x".repeat(16384)),null),400,"VALIDATION_FAILED");
        doThrow(new org.springframework.dao.DataAccessResourceFailureException("Synthetic write failure")).when(payments).inbox(anyString(),anyString(),anyString(),any(),any());
        assertThat(send("POST","/api/v1/payment-webhooks/payos",mapper.readTree(signed(new Transfer(7654321,"fixture-link","ack-fail",50000,"VND",clock.instant()))),null).statusCode()).isGreaterThanOrEqualTo(500);
        assertThat(count("payment_webhook_events")).isOne();
    }
    @Test void conflictingReferencePreservesOriginalReceiptAndRaisesReview() throws Exception {
        var p=order();worker.runOrder(p.id());credit(p,"same-ref",25000);credit(p,"same-ref",50000);
        assertThat(count("cash_receipts")).isOne();assertThat(payments.received(p.id())).isEqualTo("25000");
        assertThat(payments.find(p.id()).orElseThrow().review()).isEqualTo("REFERENCE_CONFLICT");
        assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs WHERE action='PAYMENT_REFERENCE_CONFLICT'",Long.class)).isOne();
    }
    @Test void providerIdentityMismatchPreservesUnmatchedMoneyWithoutSettlement() {
        var p=order();worker.runOrder(p.id());var t=transfer(p,"provider-mismatch",50000);((MockPaymentProvider)provider).fixtureTransfer(t);webhook.receiveVerified(signed(t));
        jdbc.update("UPDATE payment_orders SET channel='different-channel' WHERE id=?",p.id());
        worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
        assertThat(count("cash_receipts")).isOne();assertThat(payments.received(p.id())).isEqualTo("0");assertThat(payments.find(p.id()).orElseThrow().review()).isEqualTo("PROVIDER_MISMATCH");
        assertThat(jdbc.queryForObject("SELECT payment_order_id FROM cash_receipts",Long.class)).isNull();
    }
    @Test void unsupportedAmountCannotCreateAppointmentOrHold() throws Exception {
        doThrow(new IllegalArgumentException("Synthetic provider bound")).when(provider).validate(anyLong(),any());
        error(send("POST","/api/v1/appointment-checkouts",request("unsupported-deposit"),Role.PATIENT),400,"PAYMENT_AMOUNT_UNSUPPORTED");
        assertThat(count("appointments")).isZero();assertThat(count("payment_orders")).isZero();
    }
    @Test void paymentPaginationAndFiltersHaveStrictValidation() throws Exception {
        var p=order();
        assertThat(data(send("GET","/api/v1/payments?status=PENDING&appointmentId="+p.appointmentId(),null,Role.PATIENT),200).path("totalElements").asLong()).isOne();
        assertThat(data(send("GET","/api/v1/payments?status=PAID",null,Role.PATIENT),200).path("totalElements").asLong()).isZero();
        for(String query:List.of("size=101","page=-1","status=FAILED","appointmentId=-1")) error(send("GET","/api/v1/payments?"+query,null,Role.ADMIN),400,"VALIDATION_FAILED");
    }
    @Test void receiptAndOrderConstraintsRestrictDeletionAndDuplicateReference() {
        var p=order();worker.runOrder(p.id());credit(p,"restrict-1",50000);
        assertThatThrownBy(()->jdbc.update("DELETE FROM appointments WHERE id=?",p.appointmentId())).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThatThrownBy(()->jdbc.update("DELETE FROM payment_orders WHERE id=?",p.id())).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThatThrownBy(()->payments.receipt(provider.name(),provider.channel(),p.id(),transfer(p,"restrict-1",50000),null,clock.instant())).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThat(count("cash_receipts")).isOne();
    }
    @Test void rateLimitHintIsDurableAndNoRetryRunsBeforeDeadline() {
        var p=order();doThrow(new PaymentProvider.Unavailable(600)).when(provider).create(eq(p.orderCode()),anyLong(),any());
        worker.runOrder(p.id());var saved=payments.find(p.id()).orElseThrow();
        assertThat(saved.nextAttempt()).isEqualTo(clock.instant().plusSeconds(600));
        clock.time.set(clock.instant().plusSeconds(300));worker.runOrder(p.id());verify(provider,times(1)).create(eq(p.orderCode()),anyLong(),any());verify(provider,never()).get(p.orderCode());
    }
    @Test void providerSecondPrecisionCanSettleWithinCheckoutCreationSecond() {
        clock.time.set(clock.instant().plusNanos(123000000));var p=order();worker.runOrder(p.id());
        var t=new Transfer(p.orderCode(),"mock-"+p.orderCode(),"same-second",50000,"VND",clock.instant().truncatedTo(java.time.temporal.ChronoUnit.SECONDS));
        ((MockPaymentProvider)provider).fixtureTransfer(t);webhook.receiveVerified(signed(t));worker.processEvent(payments.events(provider.name(),provider.channel(),clock.instant()).getFirst());
        assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PAID");
    }
    @Test void providerCancelledLinkCannotExposeCachedQrForActiveHold() throws Exception {
        var p=order();worker.runOrder(p.id());provider.cancel(p.orderCode());
        clock.time.set(clock.instant().plusSeconds(15));worker.runOrder(p.id());
        var d=data(send("GET","/api/v1/payments/"+p.id(),null,Role.PATIENT),200);
        assertThat(d.path("qrCode").isNull()).isTrue();assertThat(d.path("reviewReason").asText()).isEqualTo("VERIFICATION_REQUIRED");
    }
    @Test void finalCancellationFailureStillPreservesAlreadyVerifiedMoney() {
        var p=order();worker.runOrder(p.id());((MockPaymentProvider)provider).fixtureTransfer(transfer(p,"cancel-failure-money",50000));
        clock.time.set(p.deadline());jdbc.update("UPDATE payment_orders SET attempts=7 WHERE id=?",p.id());
        doThrow(new PaymentProvider.Unavailable()).when(provider).cancel(p.orderCode());worker.runOrder(p.id());
        assertThat(count("cash_receipts")).isOne();assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
}
