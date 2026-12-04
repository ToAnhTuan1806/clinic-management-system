package com.clinicmanagement;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.doThrow;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.repository.PaymentRepository;
import com.clinicmanagement.service.PaymentWorker;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import com.clinicmanagement.repository.FinancialRepository;
import tools.jackson.databind.JsonNode;

abstract class FinancialHttpTestSupport extends CheckoutHttpFixture {
    @Autowired PaymentRepository payments;
    @Autowired PaymentProvider provider;
    @Autowired PaymentWorker worker;
    @MockitoSpyBean FinancialRepository finances;
    protected long version(String table,String id) {return jdbc.queryForObject("SELECT version FROM "+table+" WHERE id=?",Long.class,id);}
    protected String paid(String key) throws Exception {
        String id=create(key);var p=payments.byAppointment(Long.parseLong(id)).orElseThrow();worker.runOrder(p.id());
        credit(p,"transfer-"+key,p.amount());return id;
    }
    protected void credit(PaymentRepository.Order p,String ref,long amount) {
        ((MockPaymentProvider)provider).fixtureTransfer(new PaymentProvider.Transfer(p.orderCode(),"mock-"+p.orderCode(),ref,amount,"VND",clock.instant()));
        jdbc.update("UPDATE payment_orders SET next_attempt_at=? WHERE id=?",PaymentRepository.ts(clock.instant()),p.id());worker.runOrder(p.id());
    }
    protected String receipt() {return jdbc.queryForObject("SELECT MAX(id) FROM cash_receipts",String.class);}
    protected JsonNode cancel(String id) throws Exception {return data(send("POST","/api/v1/appointments/"+id+"/cancellation",cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT),Role.PATIENT),200);}
    protected String refund(String id) throws Exception {return data(send("GET","/api/v1/appointments/"+id+"/refunds",null,Role.PATIENT),200).get(0).path("id").asText();}
    protected String bill(String id) throws Exception {return data(send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","bill-"+id),Role.RECEPTIONIST),201).path("id").asText();}
    protected JsonNode issue(String id) throws Exception {return data(send("POST","/api/v1/appointments/"+id+"/bill/issuance",Map.of("expectedVersion",0),Role.RECEPTIONIST),200);}
    protected String completedBill() throws Exception {String id=paid("completed");jdbc.update("UPDATE appointments SET status='COMPLETED' WHERE id=?",id);String b=bill(id);issue(id);return b;}
    protected Map<String,Object> collection(String b,String key,String amount) {return Map.of("requestKey",key,"amountVnd",amount,"method","CASH","expectedVersion",version("bills",b));}
    protected void approve(String r) throws Exception {data(send("POST","/api/v1/refunds/"+r+"/approval",Map.of("expectedVersion",0),Role.ADMIN),200);}

    @Test void cancellationReservesPolicyAmountAndCompletionIsDurable() throws Exception {
        String id=paid("refund-workflow");cancel(id);String r=refund(id);
        var requested=data(send("GET","/api/v1/refunds/"+r,null,Role.PATIENT),200);
        assertThat(requested.size()).isEqualTo(14);assertThat(requested.path("amountVnd").asText()).isEqualTo("50000");
        error(send("POST","/api/v1/refunds/"+r+"/approval",Map.of("expectedVersion",0),Role.RECEPTIONIST),403,null);
        error(send("POST","/api/v1/refunds/"+r+"/completion",Map.of("requestKey","early","transferReference","synthetic-early","expectedVersion",0),Role.ADMIN),409,"REFUND_INVALID_STATE");
        approve(r);data(send("POST","/api/v1/refunds/"+r+"/review",Map.of("expectedVersion",1,"reason","TRANSFER_RESULT_UNKNOWN"),Role.ADMIN),200);
        String b=bill(id);var issued=issue(id);assertThat(issued.path("amountVnd").asText()).isEqualTo("0");assertThat(issued.path("settlementStatus").asText()).isEqualTo("PAID");
        assertThat(count("cash_receipts")).isOne();assertThat(count("receipt_allocations")).isZero();
        var body=Map.of("requestKey","complete-once","transferReference","synthetic-refund-1","expectedVersion",2);
        var done=data(send("POST","/api/v1/refunds/"+r+"/completion",body,Role.ADMIN),200);
        assertThat(data(send("POST","/api/v1/refunds/"+r+"/completion",body,Role.ADMIN),200)).isEqualTo(done);
        error(send("POST","/api/v1/refunds/"+r+"/completion",Map.of("requestKey","complete-once","transferReference","synthetic-changed","expectedVersion",2),Role.ADMIN),409,"IDEMPOTENCY_CONFLICT");
        assertThat(payments.byAppointment(Long.parseLong(id)).orElseThrow().status()).isEqualTo("PAID");
        assertThat(data(send("GET","/api/v1/receipts/"+receipt(),null,Role.PATIENT),200).path("refundedVnd").asText()).isEqualTo("50000");
        assertThat(data(send("GET","/api/v1/bills/"+b,null,Role.PATIENT),200).size()).isEqualTo(13);
    }
    @Test void staleQuoteAndStaleVersionDoNotCancelOrReserve() throws Exception {
        String id=paid("quote");clock.time.set(start.minusSeconds(86400));var quote=cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT);
        clock.time.set(clock.instant().plusNanos(1000));error(send("POST","/api/v1/appointments/"+id+"/cancellation",quote,Role.PATIENT),409,"REFUND_PREVIEW_CHANGED");
        var stale=new HashMap<>(quote);stale.put("expectedVersion",99);error(send("POST","/api/v1/appointments/"+id+"/cancellation",stale,Role.PATIENT),409,"VERSION_CONFLICT");
        assertThat(count("refunds")).isZero();assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,id)).isEqualTo("PENDING");
        cancel(id);assertThat(data(send("GET","/api/v1/refunds/"+refund(id),null,Role.ADMIN),200).path("amountVnd").asText()).isEqualTo("25000");
        bill(id);assertThat(issue(id).path("allocatedVnd").asText()).isEqualTo("25000");
    }
    @Test void clinicCancellationAlwaysRefundsAndUnpaidCreatesNoFakeMoney() throws Exception {
        String id=paid("clinic");clock.time.set(start.minusSeconds(1));
        error(send("GET","/api/v1/appointments/"+id+"/cancellation-preview?cancellationType=CLINIC_INITIATED",null,Role.PATIENT),403,null);
        var q=data(send("GET","/api/v1/appointments/"+id+"/cancellation-preview?cancellationType=CLINIC_INITIATED",null,Role.RECEPTIONIST),200);
        assertThat(q.size()).isEqualTo(13);assertThat(q.path("appointmentStatus").asText()).isEqualTo("PENDING");assertThat(q.path("appointmentVersion").asLong()).isEqualTo(version("appointments",id));assertThat(q.has("status")).isFalse();assertThat(q.has("version")).isFalse();
        jdbc.update("UPDATE patients SET is_active=FALSE WHERE id=9101");
        data(send("POST","/api/v1/appointments/"+id+"/cancellation",Map.of("reason","Synthetic clinic cancellation","expectedVersion",version("appointments",id),"cancellationType","CLINIC_INITIATED","expectedRefundAmountVnd",q.path("refundAmountVnd").asText(),"expectedRetainedAmountVnd","0"),Role.RECEPTIONIST),200);
        assertThat(count("refunds")).isOne();
        jdbc.update("UPDATE patients SET is_active=TRUE WHERE id=9101");clock.time.set(start.minusSeconds(90000));String unpaid=create("unpaid");cancel(unpaid);assertThat(count("refunds")).isOne();
        bill(unpaid);assertThat(issue(unpaid).path("settlementStatus").asText()).isEqualTo("PAID");assertThat(count("cash_receipts")).isOne();
    }
    @Test void completedBillAllocatesDepositThenCollectsOnlyBalance() throws Exception {
        String b=completedBill();var d=data(send("GET","/api/v1/bills/"+b,null,Role.PATIENT),200);
        assertThat(d.path("amountVnd").asText()).isEqualTo("300000");assertThat(d.path("allocatedVnd").asText()).isEqualTo("50000");assertThat(d.path("outstandingVnd").asText()).isEqualTo("250000");
        var body=collection(b,"cash-once","250000");var receipt=data(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.RECEPTIONIST),201);
        assertThat(receipt.size()).isEqualTo(10);assertThat(data(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.RECEPTIONIST),200)).isEqualTo(receipt);
        error(send("POST","/api/v1/bills/"+b+"/receipts",collection(b,"overcollect","1"),Role.ADMIN),409,"RECEIPT_AMOUNT_EXCEEDED");
        var changed=new HashMap<>(body);changed.put("amountVnd","1");error(send("POST","/api/v1/bills/"+b+"/receipts",changed,Role.RECEPTIONIST),409,"IDEMPOTENCY_CONFLICT");
        assertThat(count("cash_receipts")).isEqualTo(2);assertThat(count("receipt_allocations")).isEqualTo(2);
        assertThat(data(send("GET","/api/v1/bills/"+b,null,Role.ADMIN),200).path("settlementStatus").asText()).isEqualTo("PAID");
    }
    @Test void manualBankReferenceMoneyAndDraftValidation() throws Exception {
        String id=paid("bank");error(send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","ineligible"),Role.ADMIN),409,"BILL_NOT_ELIGIBLE");
        jdbc.update("UPDATE appointments SET status='COMPLETED' WHERE id=?",id);String b=bill(id);
        error(send("POST","/api/v1/bills/"+b+"/receipts",collection(b,"draft","1"),Role.ADMIN),409,"BILL_NOT_ISSUED");issue(id);
        for(Object bad:List.of("0","-1","01","1.5",1,"9223372036854775808")) {var body=new HashMap<String,Object>(collection(b,"bad","1"));body.put("amountVnd",bad);error(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN),400,null);}
        var body=new HashMap<String,Object>(collection(b,"bank","100"));body.put("method","BANK_MANUAL");error(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN),400,"VALIDATION_FAILED");
        body.put("reference","synthetic-bank-1");data(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN),201);
        body.put("requestKey","bank-second");body.put("expectedVersion",version("bills",b));error(send("POST","/api/v1/bills/"+b+"/receipts",body,Role.ADMIN),409,"RECEIPT_REFERENCE_EXISTS");
        assertThat(count("cash_receipts")).isEqualTo(2);
    }
    @Test void lateAndWrongMoneyCanBeRefundedWithoutPolicyBypass() throws Exception {
        String id=paid("late");String good=receipt();
        error(send("POST","/api/v1/receipts/"+good+"/refunds",Map.of("requestKey","bypass","amountVnd","1","reason","OVERPAYMENT"),Role.ADMIN),409,"REFUND_NOT_ELIGIBLE");
        credit(payments.byAppointment(Long.parseLong(id)).orElseThrow(),"extra",7);String extra=receipt();var body=Map.of("requestKey","extra-refund","amountVnd","7","reason","OVERPAYMENT");
        var r=data(send("POST","/api/v1/receipts/"+extra+"/refunds",body,Role.ADMIN),201);assertThat(data(send("POST","/api/v1/receipts/"+extra+"/refunds",body,Role.ADMIN),200)).isEqualTo(r);
        error(send("POST","/api/v1/receipts/"+extra+"/refunds",Map.of("requestKey","over","amountVnd","1","reason","OVERPAYMENT"),Role.ADMIN),409,"REFUND_AMOUNT_EXCEEDED");
        assertThat(payments.byAppointment(Long.parseLong(id)).orElseThrow().status()).isEqualTo("PAID");
    }
    @Test void financialOwnerSurvivesPatientRelinkAndDoctorIsDenied() throws Exception {
        String id=paid("owner");cancel(id);String r=refund(id),b=bill(id),cash=receipt();
        jdbc.update("UPDATE patients SET user_id=NULL WHERE id=9102");jdbc.update("UPDATE patients SET user_id=9200 WHERE id=9101");
        for(String path:List.of("/refunds/"+r,"/bills/"+b,"/receipts/"+cash,"/appointments/"+id+"/refunds","/appointments/"+id+"/bill")) {
            data(send("GET","/api/v1"+path,null,Role.PATIENT),200);error(sendAs("GET","/api/v1"+path,null,9200L),404,"RESOURCE_NOT_FOUND");error(send("GET","/api/v1"+path,null,Role.DOCTOR),403,null);
        }
        error(send("GET","/api/v1/reports/financial",null,Role.RECEPTIONIST),403,null);
        error(send("GET","/api/v1/refunds",null,null),401,null);
    }
    @Test void noShowUsesOnlyVerifiedDepositAndCannotGenerateRefund() throws Exception {
        String id=paid("no-show");data(send("POST","/api/v1/appointments/"+id+"/confirmation",Map.of("expectedVersion",version("appointments",id)),Role.RECEPTIONIST),200);
        clock.time.set(start.plusSeconds(1800));error(send("POST","/api/v1/appointments/"+id+"/no-show",Map.of("expectedVersion",version("appointments",id)),Role.RECEPTIONIST),409,"INVALID_STATE_TRANSITION");
        clock.time.set(clock.instant().plusNanos(1000));data(send("POST","/api/v1/appointments/"+id+"/no-show",Map.of("expectedVersion",version("appointments",id)),Role.RECEPTIONIST),200);bill(id);var d=issue(id);
        assertThat(d.path("chargeType").asText()).isEqualTo("NO_SHOW_FEE");assertThat(d.path("amountVnd").asText()).isEqualTo("50000");assertThat(d.path("settlementStatus").asText()).isEqualTo("PAID");
        error(send("POST","/api/v1/appointments/"+id+"/cancellation",cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT),Role.PATIENT),409,"INVALID_STATE_TRANSITION");assertThat(count("refunds")).isZero();
    }
    @Test void reportSeparatesPeriodFlowsFromCurrentBalancesAndZeroFillsDays() throws Exception {
        String b=completedBill();var d=data(send("GET","/api/v1/reports/financial",null,Role.ADMIN),200);var s=d.path("summary");
        assertThat(s.path("grossReceivedVnd").asText()).isEqualTo("50000");assertThat(s.path("serviceRevenueVnd").asText()).isEqualTo("300000");assertThat(s.path("outstandingVnd").asText()).isEqualTo("250000");
        assertThat(d.path("daily").size()).isEqualTo(clock.instant().atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toLocalDate().lengthOfMonth());assertThat(d.path("byService").size()).isOne();assertThat(d.toString()).doesNotContain("@","Synthetic patient");
        var past=data(send("GET","/api/v1/reports/financial?from=2020-01-01&to=2020-01-02",null,Role.ADMIN),200);assertThat(past.path("summary").path("grossReceivedVnd").asText()).isEqualTo("0");assertThat(past.path("summary").path("outstandingVnd").asText()).isEqualTo("250000");assertThat(past.path("daily").size()).isEqualTo(2);
        for(String query:List.of("from=2026-12-02&to=2026-12-01","from=2025-01-01&to=2026-01-02","from=bad")) error(send("GET","/api/v1/reports/financial?"+query,null,Role.ADMIN),400,null);
    }
    @Test void cancellationRefundFailureRollsBackAppointmentAuditAndNotification() throws Exception {
        String id=paid("atomic-cancel");long audit=count("audit_logs"),notifications=count("notifications");
        doThrow(new org.springframework.dao.DataIntegrityViolationException("synthetic rollback")) .when(finances).createRefund(any(),anyLong(),anyLong(),anyString(),any(),any(),anyLong(),any(),any(),any());
        assertThat(send("POST","/api/v1/appointments/"+id+"/cancellation",cancellation(id,version("appointments",id),"Synthetic",Role.PATIENT),Role.PATIENT).statusCode()).isGreaterThanOrEqualTo(400);
        assertThat(count("refunds")).isZero();assertThat(count("audit_logs")).isEqualTo(audit);assertThat(count("notifications")).isEqualTo(notifications);
        assertThat(jdbc.queryForObject("SELECT cancellation_type FROM appointments WHERE id=?",String.class,id)).isNull();assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,id)).isEqualTo("PENDING");
    }
    @Test void receiptAllocationFailureRollsBackCashAndBillVersion() throws Exception {
        String b=completedBill();long v=version("bills",b),receipts=count("cash_receipts");
        doThrow(new org.springframework.dao.DataIntegrityViolationException("synthetic allocation failure")).when(finances).allocate(anyLong(),anyLong(),anyLong(),any());
        assertThat(send("POST","/api/v1/bills/"+b+"/receipts",collection(b,"rollback-cash","100"),Role.ADMIN).statusCode()).isGreaterThanOrEqualTo(400);
        assertThat(count("cash_receipts")).isEqualTo(receipts);assertThat(version("bills",b)).isEqualTo(v);assertThat(count("receipt_allocations")).isOne();
    }
    @Test void rescheduleCannotExtendAnchorOrChangeSnapshotAndUsesSnapshotOwner() throws Exception {
        String id=paid("anchor");var order=payments.byAppointment(Long.parseLong(id)).orElseThrow();
        // Allow an earlier valid grid slot while retaining the original financial snapshot.
        jdbc.update("UPDATE doctor_schedules SET start_at_utc=? WHERE id=9101",PaymentRepository.ts(start.minusSeconds(3600)));
        data(send("PATCH","/api/v1/appointments/"+id+"/slot",Map.of("scheduleId","9101","startAt",start.minusSeconds(1800).toString(),"expectedVersion",version("appointments",id)),Role.PATIENT),200);
        Instant anchor=start.minusSeconds(1800);
        jdbc.update("UPDATE patients SET user_id=NULL WHERE id=9102");jdbc.update("UPDATE patients SET user_id=9200 WHERE id=9101");
        data(send("PATCH","/api/v1/appointments/"+id+"/slot",Map.of("scheduleId","9102","startAt",start.plusSeconds(10800).toString(),"expectedVersion",version("appointments",id)),Role.PATIENT),200);
        var q=data(send("GET","/api/v1/appointments/"+id+"/cancellation-preview",null,Role.PATIENT),200);assertThat(Instant.parse(q.path("refundAnchorStartAt").asText())).isEqualTo(anchor);
        assertThat(payments.byAppointment(Long.parseLong(id)).orElseThrow().id()).isEqualTo(order.id());
        assertThat(jdbc.queryForObject("SELECT price_snapshot_vnd FROM appointments WHERE id=?",Long.class,id)).isEqualTo(300000);
        clock.time.set(anchor.minusSeconds(7200).plusNanos(1000));error(send("PATCH","/api/v1/appointments/"+id+"/slot",Map.of("scheduleId","9101","startAt",start.toString(),"expectedVersion",version("appointments",id)),Role.PATIENT),409,"INVALID_STATE_TRANSITION");
    }
    @Test void completedRefundIsNegativeCashFlowOnItsOwnVietnameseDay() throws Exception {
        String id=paid("negative-flow");cancel(id);String r=refund(id);approve(r);clock.time.set(clock.instant().plusSeconds(86400));
        data(send("POST","/api/v1/refunds/"+r+"/completion",Map.of("requestKey","next-day","transferReference","synthetic-next-day","expectedVersion",1),Role.ADMIN),200);
        String day=clock.instant().atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toLocalDate().toString();
        var d=data(send("GET","/api/v1/reports/financial?from="+day+"&to="+day,null,Role.ADMIN),200);
        assertThat(d.path("summary").path("grossReceivedVnd").asText()).isEqualTo("0");assertThat(d.path("summary").path("completedRefundVnd").asText()).isEqualTo("50000");assertThat(d.path("summary").path("netCashFlowVnd").asText()).isEqualTo("-50000");assertThat(d.path("summary").path("pendingRefundVnd").asText()).isEqualTo("0");assertThat(d.path("summary").path("heldDepositVnd").asText()).isEqualTo("0");
    }
    @Test void lateVerifiedReceiptIsFullyRefundableAndNeverRevivesExpiredAppointment() throws Exception {
        String id=create("late-full");var p=payments.byAppointment(Long.parseLong(id)).orElseThrow();worker.runOrder(p.id());clock.time.set(p.deadline());expiration.expire(p.appointmentId());credit(p,"synthetic-late-full",p.amount());
        assertThat(jdbc.queryForObject("SELECT reconciliation_status FROM cash_receipts",String.class)).isEqualTo("REVIEW");
        var r=data(send("POST","/api/v1/receipts/"+receipt()+"/refunds",Map.of("requestKey","late-refund","amountVnd","50000","reason","LATE_PAYMENT"),Role.ADMIN),201);assertThat(r.path("amountVnd").asText()).isEqualTo("50000");
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,id)).isEqualTo("CANCELLED");assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
        error(send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","historical-hold"),Role.ADMIN),409,"BILL_NOT_ELIGIBLE");
    }
    @Test void wrongAmountRefundUsesReceiptAvailabilityAndPreservesPendingPayment() throws Exception {
        String id=create("wrong-refund");var p=payments.byAppointment(Long.parseLong(id)).orElseThrow();worker.runOrder(p.id());credit(p,"synthetic-wrong",25001);
        error(send("POST","/api/v1/receipts/"+receipt()+"/refunds",Map.of("requestKey","wrong-over","amountVnd","25002","reason","AMOUNT_MISMATCH"),Role.ADMIN),409,"REFUND_AMOUNT_EXCEEDED");
        data(send("POST","/api/v1/receipts/"+receipt()+"/refunds",Map.of("requestKey","wrong-full","amountVnd","25001","reason","AMOUNT_MISMATCH"),Role.ADMIN),201);assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
    protected JsonNode eligibility(String cash) throws Exception {return data(send("GET","/api/v1/receipts/"+cash+"/refund-eligibility",null,Role.ADMIN),200);}
    protected Map<String,Object> manualRefund(String key,String amount) {return Map.of("requestKey",key,"amountVnd",amount,"reason","OVERPAYMENT");}
    protected String extraReceipt(String key,long amount) throws Exception {
        String id=paid(key);credit(payments.byAppointment(Long.parseLong(id)).orElseThrow(),"extra-"+key,amount);return receipt();
    }
    @Test void eligibilityHasExactEightFieldsAndIsReadOnlyForVerifiedExtraMoney() throws Exception {
        String cash=extraReceipt("eligibility-fields",100000);var before=finances.allReceipts();long audits=count("audit_logs"),notifications=count("notifications");
        var e=eligibility(cash);var fields=new HashSet<String>();e.properties().forEach(p->fields.add(p.getKey()));
        assertThat(fields).containsExactlyInAnyOrder("receiptId","amountVnd","allocatedVnd","reservedRefundVnd","completedRefundVnd","refundableVnd","canRefund","blockedReason");
        assertThat(e.path("receiptId").asText()).isEqualTo(cash);
        assertThat(e.path("amountVnd").asText()).isEqualTo("100000");assertThat(e.path("refundableVnd").asText()).isEqualTo("100000");
        for(String field:List.of("allocatedVnd","reservedRefundVnd","completedRefundVnd")) assertThat(e.path(field).asText()).isEqualTo("0");
        for(String field:List.of("receiptId","amountVnd","allocatedVnd","reservedRefundVnd","completedRefundVnd","refundableVnd")) {assertThat(e.path(field).isString()).isTrue();assertThat(e.path(field).asText()).matches("0|[1-9][0-9]*");}
        assertThat(e.path("canRefund").asBoolean()).isTrue();assertThat(e.path("blockedReason").isNull()).isTrue();
        assertThat(finances.allReceipts()).isEqualTo(before);assertThat(count("refunds")).isZero();assertThat(count("audit_logs")).isEqualTo(audits);assertThat(count("notifications")).isEqualTo(notifications);
        assertThat(data(send("GET","/api/v1/receipts/"+cash,null,Role.ADMIN),200).size()).isEqualTo(10);
    }
    @Test void eligibilitySubtractsPartialAllocationAndEachRefundStateExactlyOnce() throws Exception {
        String cash=extraReceipt("eligibility-states",100000);var receipt=finances.receipt(Long.parseLong(cash)).orElseThrow();String id=""+receipt.appointmentId();
        jdbc.update("UPDATE appointments SET status='COMPLETED' WHERE id=?",id);String b=bill(id);issue(id);
        // Synthetic existing partial allocation; normal issuance never allocates uncertain REVIEW money.
        finances.allocate(Long.parseLong(cash),Long.parseLong(b),20000,clock.instant());assertThat(eligibility(cash).path("refundableVnd").asText()).isEqualTo("80000");
        for(String state:List.of("REQUESTED","APPROVED","REVIEW","COMPLETED")) {
            String r=data(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-"+state,"10000"),Role.ADMIN),201).path("id").asText();
            if(!state.equals("REQUESTED")) approve(r);
            if(state.equals("REVIEW")) data(send("POST","/api/v1/refunds/"+r+"/review",Map.of("expectedVersion",1,"reason","TRANSFER_RESULT_UNKNOWN"),Role.ADMIN),200);
            if(state.equals("COMPLETED")) data(send("POST","/api/v1/refunds/"+r+"/completion",Map.of("expectedVersion",1,"requestKey","eligibility-complete","transferReference","synthetic-eligibility-completed"),Role.ADMIN),200);
        }
        var before=finances.allRefunds();var e=eligibility(cash);
        assertThat(e.path("allocatedVnd").asText()).isEqualTo("20000");assertThat(e.path("reservedRefundVnd").asText()).isEqualTo("30000");assertThat(e.path("completedRefundVnd").asText()).isEqualTo("10000");assertThat(e.path("refundableVnd").asText()).isEqualTo("40000");assertThat(e.path("canRefund").asBoolean()).isTrue();assertThat(e.path("blockedReason").isNull()).isTrue();assertThat(finances.allRefunds()).isEqualTo(before);
        error(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-too-much","40001"),Role.ADMIN),409,"REFUND_AMOUNT_EXCEEDED");
        data(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-rest","40000"),Role.ADMIN),201);
        e=eligibility(cash);assertThat(e.path("refundableVnd").asText()).isEqualTo("0");assertThat(e.path("canRefund").asBoolean()).isFalse();assertThat(e.path("blockedReason").asText()).isEqualTo("REFUND_AMOUNT_EXCEEDED");
        error(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-zero","0"),Role.ADMIN),400,"VALIDATION_FAILED");
    }
    @Test void eligibilityDoesNotTurnRetainedPolicyDepositIntoManualRefund() throws Exception {
        String id=paid("eligibility-policy");String cash=receipt();clock.time.set(start.minusSeconds(7200));cancel(id);
        assertThat(finances.available(finances.receipt(Long.parseLong(cash)).orElseThrow()).toString()).isEqualTo("25000");
        var e=eligibility(cash);assertThat(e.path("reservedRefundVnd").asText()).isEqualTo("25000");assertThat(e.path("refundableVnd").asText()).isEqualTo("0");assertThat(e.path("canRefund").asBoolean()).isFalse();assertThat(e.path("blockedReason").asText()).isEqualTo("REFUND_NOT_ELIGIBLE");
        error(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-policy-bypass","1"),Role.ADMIN),409,"REFUND_NOT_ELIGIBLE");
    }
    @Test void eligibilityLateAndWrongVerifiedMoneyDoesNotApplyCancellationPercentage() throws Exception {
        String id=create("eligibility-wrong");var p=payments.byAppointment(Long.parseLong(id)).orElseThrow();worker.runOrder(p.id());credit(p,"eligibility-wrong-transfer",25001);
        assertThat(eligibility(receipt()).path("refundableVnd").asText()).isEqualTo("25001");
        clock.time.set(p.deadline());expiration.expire(p.appointmentId());credit(p,"eligibility-late-transfer",50000);
        assertThat(eligibility(receipt()).path("refundableVnd").asText()).isEqualTo("50000");assertThat(payments.find(p.id()).orElseThrow().status()).isEqualTo("PENDING");
    }
    @Test void eligibilityRejectsManualReceiptAndReportsBrokenConservation() throws Exception {
        String b=completedBill();String cash=data(send("POST","/api/v1/bills/"+b+"/receipts",collection(b,"eligibility-manual","100"),Role.ADMIN),201).path("id").asText();
        assertThat(eligibility(cash).path("blockedReason").asText()).isEqualTo("REFUND_NOT_ELIGIBLE");
        jdbc.update("UPDATE cash_receipts SET reconciliation_status='REVIEW' WHERE id=?",cash);
        assertThat(eligibility(cash).path("blockedReason").asText()).isEqualTo("REFUND_NOT_ELIGIBLE");
        String id=jdbc.queryForObject("SELECT appointment_id FROM bills WHERE id=?",String.class,b);credit(payments.byAppointment(Long.parseLong(id)).orElseThrow(),"eligibility-corrupt",1);cash=receipt();
        finances.allocate(Long.parseLong(cash),Long.parseLong(b),2,clock.instant());var e=eligibility(cash);
        assertThat(e.path("refundableVnd").asText()).isEqualTo("0");assertThat(e.path("canRefund").asBoolean()).isFalse();assertThat(e.path("blockedReason").asText()).isEqualTo("FINANCIAL_ALLOCATION_CONFLICT");
        error(send("POST","/api/v1/receipts/"+cash+"/refunds",manualRefund("eligibility-corrupt","1"),Role.ADMIN),409,"FINANCIAL_ALLOCATION_CONFLICT");
    }
    @Test void eligibilityIsAdminOnlyAndMissingReceiptIsNotFound() throws Exception {
        String cash=extraReceipt("eligibility-rbac",1);String path="/api/v1/receipts/"+cash+"/refund-eligibility";
        for(Role role:List.of(Role.PATIENT,Role.RECEPTIONIST,Role.DOCTOR)) error(send("GET",path,null,role),403,"ACCESS_DENIED");
        error(send("GET",path,null,null),401,null);error(send("GET","/api/v1/receipts/9223372036854775807/refund-eligibility",null,Role.ADMIN),404,"RESOURCE_NOT_FOUND");
    }
    @Test void creationGateOffDoesNotBypassServiceRefundPolicyOrOwnership() throws Exception {
        String id=paid("gate-finance");org.springframework.test.util.ReflectionTestUtils.setField(gate,"enabled",false);
        error(send("POST","/api/v1/appointments/"+id+"/cancellation",Map.of("reason","Synthetic","expectedVersion",version("appointments",id)),Role.PATIENT),400,"VALIDATION_FAILED");
        error(sendAs("GET","/api/v1/appointments/"+id+"/cancellation-preview",null,9200L),404,"RESOURCE_NOT_FOUND");
        cancel(id);assertThat(count("refunds")).isOne();String b=bill(id);issue(id);
        data(send("GET","/api/v1/bills/"+b,null,Role.PATIENT),200);data(send("GET","/api/v1/appointments/"+id+"/payment",null,Role.PATIENT),200);
        assertThat(eligibility(receipt()).path("refundableVnd").asText()).isEqualTo("0");
    }
    @Test void legacyCancellationRetainsOriginalBodyAndCannotFabricateBill() throws Exception {
        org.springframework.test.util.ReflectionTestUtils.setField(gate,"enabled",false);
        String id=data(send("POST","/api/v1/appointments",Map.of("scheduleId","9101","startAt",start.toString(),"requestKey","legacy-finance","reason","Synthetic"),Role.PATIENT),201).path("id").asText();
        data(send("POST","/api/v1/appointments/"+id+"/cancellation",Map.of("reason","Synthetic","expectedVersion",version("appointments",id)),Role.PATIENT),200);
        error(send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","legacy-bill"),Role.ADMIN),409,"BILL_NOT_ELIGIBLE");assertThat(count("refunds")).isZero();assertThat(count("cash_receipts")).isZero();
    }
}
