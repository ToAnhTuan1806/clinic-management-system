package com.clinicmanagement;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.payment.PaymentProvider;
import com.clinicmanagement.repository.PaymentRepository;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.util.ReflectionTestUtils;

abstract class PriceConfirmationHttpTestSupport extends CheckoutHttpFixture {
    @MockitoSpyBean PaymentProvider provider;
    @Autowired PaymentRepository payments;
    @Test void missingOrPartialQuotesCannotCreateEitherDepositKind() throws Exception {
        for(String service:List.of("9101","9102")) for(String missing:List.of("both","expectedPriceVnd","expectedDepositVnd")) {
            var r=request("missing-"+service+missing);r.put("medicalServiceId",service);if(service.equals("9102")) r.put("expectedDepositVnd","0");
            if(missing.equals("both")) {r.remove("expectedPriceVnd");r.remove("expectedDepositVnd");} else r.remove(missing);
            error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),400,"VALIDATION_FAILED");
        }
        assertThat(count("appointments")).isZero();assertThat(count("payment_orders")).isZero();
    }
    @Test void malformedMoneyOrDepositAbovePriceIsRejected() throws Exception {
        for(String field:List.of("expectedPriceVnd","expectedDepositVnd")) for(Object invalid:List.of(1,1.5,"01","-1","1.5","9223372036854775808"," ")) {
            var r=request("invalid-money");r.put(field,invalid);error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),400,null);
        }
        var r=request("deposit-above-price");r.put("expectedDepositVnd","300001");error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),400,"VALIDATION_FAILED");assertThat(count("appointments")).isZero();
    }
    @Test void staleQuoteHasNoFinancialOrSlotSideEffectsAndNoProviderTransport() throws Exception {
        jdbc.update("UPDATE medical_services SET price_vnd=400000,deposit_vnd=60000 WHERE id=9101");
        error(send("POST","/api/v1/appointment-checkouts",request("stale"),Role.PATIENT),409,"CHECKOUT_PRICE_CHANGED");
        for(String table:List.of("appointments","payment_orders","cash_receipts","audit_logs","notifications")) assertThat(count(table)).isZero();
        verify(provider,never()).create(anyLong(),anyLong(),any());verify(provider,never()).get(anyLong());verify(provider,never()).cancel(anyLong());
        var r=request("confirmed-new-intent");r.put("expectedPriceVnd","400000");r.put("expectedDepositVnd","60000");data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),201);
    }
    @Test void receptionistAndZeroDepositAlsoRequireMatchingConfirmation() throws Exception {
        var r=request("staff-stale");r.put("patientId","9101");r.put("expectedPriceVnd","300001");error(send("POST","/api/v1/appointment-checkouts",r,Role.RECEPTIONIST),409,"CHECKOUT_PRICE_CHANGED");
        r=request("zero-stale");r.put("medicalServiceId","9102");r.put("expectedDepositVnd","0");r.put("expectedPriceVnd","300001");error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),409,"CHECKOUT_PRICE_CHANGED");
        r.put("expectedPriceVnd","300000");assertThat(data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),201).path("status").asText()).isEqualTo("PENDING");assertThat(count("payment_orders")).isZero();
    }
    @Test void historicalReplayRetainsFingerprintSnapshotDeadlineAndOrder() throws Exception {
        var r=request("replay");var original=data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),201);String id=original.path("appointmentId").asText();
        String fingerprint=jdbc.queryForObject("SELECT request_fingerprint FROM appointments WHERE id=?",String.class,id);var order=payments.byAppointment(Long.parseLong(id)).orElseThrow();
        jdbc.update("UPDATE medical_services SET price_vnd=400000,deposit_vnd=60000 WHERE id=9101");
        var same=data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),200);assertThat(same.path("priceVnd")).isEqualTo(original.path("priceVnd"));assertThat(same.path("holdExpiresAt")).isEqualTo(original.path("holdExpiresAt"));
        r.remove("expectedPriceVnd");r.remove("expectedDepositVnd");data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),200);
        assertThat(payments.byAppointment(Long.parseLong(id)).orElseThrow()).isEqualTo(order);assertThat(jdbc.queryForObject("SELECT request_fingerprint FROM appointments WHERE id=?",String.class,id)).isEqualTo(fingerprint);
        r.put("expectedPriceVnd","400000");r.put("expectedDepositVnd","60000");error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),409,"IDEMPOTENCY_CONFLICT");
        clock.time.set(order.deadline());r.remove("expectedPriceVnd");r.remove("expectedDepositVnd");assertThat(data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),200).path("status").asText()).isEqualTo("CANCELLED");assertThat(count("payment_orders")).isOne();
    }
    @Test void creationGateOffPreservesReplayReadsAndExpiration() throws Exception {
        String id=create("gate-replay");ReflectionTestUtils.setField(gate,"enabled",false);
        data(send("POST","/api/v1/appointment-checkouts",request("gate-replay"),Role.PATIENT),200);data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),200);
        error(send("POST","/api/v1/appointment-checkouts",request("gate-new"),Role.PATIENT),503,"CHECKOUT_NOT_AVAILABLE");
        clock.time.set(clock.instant().plusSeconds(600));assertThat(expiration.expire(Long.parseLong(id))).isTrue();
    }
}
