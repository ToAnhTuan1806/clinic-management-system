package com.clinicmanagement.service;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.payment.PaymentProvider;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.repository.FinancialRepository.*;
import com.clinicmanagement.security.AuthenticatedUser;
import java.math.BigInteger;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.function.Supplier;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
@Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
public class FinancialService {
    public record Created<T>(T value,boolean replayed) { }
    private final FinancialRepository finances;
    private final FinancialLocks locks;
    private final AppointmentRepository appointments;
    private final PaymentProvider provider;
    private final AuditLogService audit;
    private final NotificationService notifications;
    private final Clock clock;
    private final UserRepository users;
    public FinancialService(FinancialRepository f,FinancialLocks l,AppointmentRepository a,PaymentProvider p,
            AuditLogService audit,NotificationService n,Clock clock,UserRepository users) {finances=f;locks=l;appointments=a;provider=p;this.audit=audit;notifications=n;this.clock=clock;this.users=users;}
    private Instant now() {return clock.instant().truncatedTo(ChronoUnit.MICROS);}
    private static BigInteger money(long value) {return BigInteger.valueOf(value);}
    private static String id(Long id) {return id==null?null:id.toString();}
    private static ManagementException conflict(String code) {return ManagementException.conflict(code,"Financial state changed or operation is not eligible.");}
    private static ManagementException invalid() {return new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid financial request.");}
    private static void authorize(AuthenticatedUser actor,Long owner) {
        if(actor.role()==Role.PATIENT && !actor.id().equals(owner)) throw ManagementException.missing();
    }
    private void authorize(AuthenticatedUser actor,Appointment a) {
        authorize(actor,a.isServiceBooking()?a.getFinancialOwnerUserId():a.getPatient().getUser()==null?null:a.getPatient().getUser().getId());
    }
    private static void version(long actual,long expected) {if(actual!=expected) throw conflict("VERSION_CONFLICT");}
    private static void replay(String actual,String expected) {if(!Objects.equals(actual,expected)) throw conflict("IDEMPOTENCY_CONFLICT");}
    private static long positive(String raw) {
        if(raw==null || !raw.matches("[1-9][0-9]{0,18}")) throw invalid();
        try {return Long.parseLong(raw);} catch(NumberFormatException e) {throw invalid();}
    }
    private static String reference(String raw) {
        if(raw==null || !raw.matches("[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}")) throw invalid();return raw;
    }
    private <T> T unique(Supplier<T> action,String fallback) {
        try {return action.get();} catch(DuplicateKeyException e) {
            String message=e.getMessage()==null?"":e.getMessage().toLowerCase(Locale.ROOT);
            throw conflict(message.contains("uk_refund_transfer")?"REFUND_REFERENCE_EXISTS":
                    message.contains("uk_receipt_reference")?"RECEIPT_REFERENCE_EXISTS":
                    message.contains("request")?"IDEMPOTENCY_CONFLICT":fallback);
        }
    }
    private void audit(AuthenticatedUser actor,String action,String type,long id,long version) {
        audit.recordSuccess(actor.id(),actor.role(),action,type,id,type.toLowerCase(Locale.ROOT)+":"+id+":v"+version+":"+action,null);
    }
    private boolean deposit(Receipt r) {return r.paymentId()!=null && r.reconciliation().equals("APPLIED") && Set.of("MOCK","PAYOS").contains(r.method());}
    private BigInteger eligible(Appointment a,List<Receipt> receipts) {
        if(!a.isServiceBooking()) return BigInteger.ZERO;
        return receipts.stream().filter(this::deposit).map(r->money(r.amount())).reduce(BigInteger.ZERO,BigInteger::add).min(money(a.getDepositSnapshotVnd()));
    }
    private String cancellationType(AuthenticatedUser actor,String type) {
        if(!Set.of("PATIENT_REQUEST","CLINIC_INITIATED").contains(type)) throw invalid();
        if(actor.role()==Role.PATIENT && !type.equals("PATIENT_REQUEST"))
            throw new ManagementException(HttpStatus.FORBIDDEN,"ACCESS_DENIED","Access is denied.");
        return type;
    }
    private CancellationPreviewResponse quote(AuthenticatedUser actor,Appointment a,String type,List<Receipt> receipts) {
        authorize(actor,a);type=cancellationType(actor,type);Instant now=now();
        BigInteger eligible=eligible(a,receipts);int percent=a.isServiceBooking() && a.getStatus()!=AppointmentStatus.NO_SHOW?RefundPolicy.percent(type,a.getRefundAnchorStartAt(),now):0;
        BigInteger refund=RefundPolicy.amount(eligible,percent);
        boolean allowed=Set.of(AppointmentStatus.AWAITING_PAYMENT,AppointmentStatus.PENDING,AppointmentStatus.CONFIRMED).contains(a.getStatus())
                && now.isBefore(a.getStartAt()) && (actor.role()!=Role.PATIENT || a.getPatient().isActive());
        return new CancellationPreviewResponse(a.getId().toString(),a.getStatus().name(),a.getVersion(),type,a.getRefundPolicyVersion(),
                a.getRefundAnchorStartAt(),now,eligible.toString(),percent,refund.toString(),eligible.subtract(refund).toString(),allowed,allowed?null:"INVALID_STATE_TRANSITION");
    }
    @PreAuthorize("hasAnyRole('PATIENT','RECEPTIONIST')")
    public CancellationPreviewResponse preview(AuthenticatedUser actor,long id,String type) {
        var a=appointments.findById(id).orElseThrow(ManagementException::missing);
        return quote(actor,a,type==null?"PATIENT_REQUEST":type,finances.receipts(id));
    }
    @Transactional(propagation=Propagation.MANDATORY)
    @PreAuthorize("hasAnyRole('PATIENT','RECEPTIONIST')")
    public AppointmentResponse cancel(AuthenticatedUser actor,long id,AppointmentCancelRequest request) {
        var context=locks.appointment(id,actor.id());var a=context.appointment();authorize(actor,a);version(a.getVersion(),request.expectedVersion());
        if(request.cancellationType()==null || request.expectedRefundAmountVnd()==null || request.expectedRetainedAmountVnd()==null) throw invalid();
        var quote=quote(actor,a,request.cancellationType(),context.receipts());
        if(!quote.canCancel()) throw conflict("INVALID_STATE_TRANSITION");
        if(!quote.refundAmountVnd().equals(request.expectedRefundAmountVnd()) || !quote.retainedAmountVnd().equals(request.expectedRetainedAmountVnd())) throw conflict("REFUND_PREVIEW_CHANGED");
        a.freezeCancellation(quote.cancellationType(),Long.parseLong(quote.eligibleDepositVnd()),Long.parseLong(quote.refundAmountVnd()),Long.parseLong(quote.retainedAmountVnd()));
        a.cancelCheckout(users.findById(actor.id()).orElseThrow(ManagementException::missing),request.reason(),now());
        appointments.flush();
        BigInteger remaining=new BigInteger(quote.refundAmountVnd());var created=new ArrayList<Long>();
        for(var receipt:context.receipts()) if(deposit(receipt) && remaining.signum()>0) {
            BigInteger amount=remaining.min(finances.available(receipt));
            if(amount.signum()<=0) continue;
            long refund=finances.createRefund(receipt,amount.longValueExact(),amount.longValueExact(),
                    quote.cancellationType().equals("CLINIC_INITIATED")?"CLINIC_CANCELLATION":"PATIENT_CANCELLATION",
                    "S4-V1","appointment:"+id+":receipt:"+receipt.id(),actor.id(),null,null,now());
            created.add(refund);remaining=remaining.subtract(amount);
        }
        if(remaining.signum()!=0) throw conflict("FINANCIAL_ALLOCATION_CONFLICT");
        for(long refund:created) audit(actor,"REFUND_REQUESTED","REFUND",refund,0);
        notifications.appointmentChanged(a,NotificationType.APPOINTMENT_CANCELLED,null);
        audit(actor,"APPOINTMENT_CANCELLED","APPOINTMENT",id,a.getVersion());
        return AppointmentResponse.from(a);
    }
    private RefundResponse dto(Refund r) {return new RefundResponse(""+r.id(),""+r.receiptId(),id(r.appointmentId()),id(r.paymentId()),""+r.amount(),r.status(),r.reason(),r.policy(),r.review(),r.requestedAt(),r.approvedAt(),r.completedAt(),r.createdAt(),r.version());}
    private BillResponse dto(Bill b) {
        var allocated=finances.allocatedBill(b.id());var outstanding=money(b.amount()).subtract(allocated);
        if(outstanding.signum()<0) throw conflict("FINANCIAL_ALLOCATION_CONFLICT");
        String settlement=b.status().equals("ISSUED") && outstanding.signum()==0?"PAID":allocated.signum()==0?"UNPAID":"PARTIALLY_PAID";
        return new BillResponse(""+b.id(),""+b.appointmentId(),b.code(),b.status(),b.charge(),b.serviceName(),""+b.amount(),allocated.toString(),outstanding.toString(),settlement,b.issuedAt(),b.createdAt(),b.version());
    }
    private ReceiptResponse dto(Receipt r) {return new ReceiptResponse(""+r.id(),id(r.billId()),id(r.appointmentId()),id(r.paymentId()),r.method(),""+r.amount(),finances.allocatedReceipt(r.id()).toString(),finances.refunded(r.id()).toString(),r.receivedAt(),r.createdAt());}
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public RefundResponse refund(AuthenticatedUser actor,long id) {
        var r=finances.refund(id).orElseThrow(ManagementException::missing);authorize(actor,finances.receipt(r.receiptId()).orElseThrow().owner());return dto(r);
    }
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public List<RefundResponse> appointmentRefunds(AuthenticatedUser actor,long id) {
        authorize(actor,appointments.findById(id).orElseThrow(ManagementException::missing));return finances.appointmentRefunds(id).stream().map(this::dto).toList();
    }
    // shortcut: financial lists load the ledger; move filtering/paging into SQL when ledger size grows.
    private static <T> PageResponse<T> page(List<T> rows,int page,int size) {
        CatalogQueries.page(page,size,"createdAt");long offset=(long)page*size;
        return new PageResponse<>(offset>=rows.size()?List.of():rows.subList((int)offset,(int)Math.min(offset+size,rows.size())),page,size,rows.size(),(rows.size()+size-1)/size);
    }
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public PageResponse<RefundResponse> refunds(AuthenticatedUser actor,String status,Long appointment,int page,int size) {
        if(status!=null && !Set.of("REQUESTED","APPROVED","COMPLETED","REVIEW").contains(status) || appointment!=null && appointment<=0) throw invalid();
        var rows=finances.allRefunds().stream().filter(r->status==null || status.equals(r.status())).filter(r->appointment==null || appointment.equals(r.appointmentId()))
                .filter(r->actor.role()!=Role.PATIENT || actor.id().equals(finances.receipt(r.receiptId()).orElseThrow().owner()))
                .sorted(Comparator.comparing(Refund::createdAt).thenComparingLong(Refund::id).reversed()).map(this::dto).toList();return page(rows,page,size);
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public Created<RefundResponse> requestRefund(AuthenticatedUser actor,long receiptId,FinancialRequests.ManualRefund request) {
        var receipt=finances.receipt(receiptId).orElseThrow(ManagementException::missing);locks.receipt(receipt,actor.id());
        String fingerprint=AppointmentService.fingerprint(receiptId+":"+request.amountVnd()+":"+request.reason());
        var existing=finances.refundRequest(actor.id(),request.requestKey());
        if(existing.isPresent()) {replay(existing.get().fingerprint(),fingerprint);return new Created<>(dto(existing.get()),true);}
        if(!Set.of("LATE_PAYMENT","AMOUNT_MISMATCH","OVERPAYMENT").contains(request.reason())) throw conflict("REFUND_NOT_ELIGIBLE");
        long amount=positive(request.amountVnd());
        var eligibility=manualRefundEligibility(receipt);
        if(eligibility.blockedReason()!=null) throw conflict(eligibility.blockedReason());
        if(money(amount).compareTo(eligibility.refundable())>0) throw conflict("REFUND_AMOUNT_EXCEEDED");
        return unique(()->{long id=finances.createRefund(receipt,amount,eligibility.refundable().longValueExact(),request.reason(),null,null,actor.id(),request.requestKey(),fingerprint,now());
            audit(actor,"REFUND_REQUESTED","REFUND",id,0);return new Created<>(dto(finances.refund(id).orElseThrow()),false);},"FINANCIAL_ALLOCATION_CONFLICT");
    }
    private record ManualRefundEligibility(BigInteger allocated,BigInteger reserved,BigInteger completed,
            BigInteger refundable,String blockedReason) { }
    private ManualRefundEligibility manualRefundEligibility(Receipt receipt) {
        var allocated=finances.allocatedReceipt(receipt.id());var completed=finances.refunded(receipt.id());
        var reserved=finances.refundsReservedOrCompleted(receipt.id()).subtract(completed);
        var available=money(receipt.amount()).subtract(allocated).subtract(reserved).subtract(completed);
        String blocked=null;
        if(available.signum()<0) blocked="FINANCIAL_ALLOCATION_CONFLICT";
        else if(!receipt.reconciliation().equals("REVIEW") || !Set.of("MOCK","PAYOS").contains(receipt.method())) blocked="REFUND_NOT_ELIGIBLE";
        else if(available.signum()==0) blocked="REFUND_AMOUNT_EXCEEDED";
        return new ManualRefundEligibility(allocated,reserved,completed,blocked==null?available:BigInteger.ZERO,blocked);
    }
    @PreAuthorize("hasRole('ADMIN')")
    public RefundEligibilityResponse refundEligibility(long id) {
        var receipt=finances.receipt(id).orElseThrow(ManagementException::missing);var eligibility=manualRefundEligibility(receipt);
        return new RefundEligibilityResponse(""+id,""+receipt.amount(),eligibility.allocated().toString(),
                eligibility.reserved().toString(),eligibility.completed().toString(),eligibility.refundable().toString(),
                eligibility.blockedReason()==null,eligibility.blockedReason());
    }
    private Refund lockedRefund(AuthenticatedUser actor,long id,long expected) {
        var peek=finances.refund(id).orElseThrow(ManagementException::missing);locks.receipt(finances.receipt(peek.receiptId()).orElseThrow(),actor.id());
        var r=finances.refund(id).orElseThrow();version(r.version(),expected);
        if(finances.available(finances.receipt(r.receiptId()).orElseThrow()).signum()<0) throw conflict("FINANCIAL_ALLOCATION_CONFLICT");return r;
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public RefundResponse approve(AuthenticatedUser actor,long id,long expected) {
        var r=lockedRefund(actor,id,expected);if(!r.status().equals("REQUESTED")) throw conflict("REFUND_INVALID_STATE");
        finances.approve(id,actor.id(),now());audit(actor,"REFUND_APPROVED","REFUND",id,r.version()+1);return dto(finances.refund(id).orElseThrow());
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public RefundResponse review(AuthenticatedUser actor,long id,FinancialRequests.Review request) {
        var r=lockedRefund(actor,id,request.expectedVersion());if(!r.status().equals("APPROVED")) throw conflict("REFUND_INVALID_STATE");
        if(!request.reason().equals("TRANSFER_RESULT_UNKNOWN")) throw invalid();
        finances.review(id,request.reason());audit(actor,"REFUND_REVIEW","REFUND",id,r.version()+1);return dto(finances.refund(id).orElseThrow());
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public RefundResponse complete(AuthenticatedUser actor,long id,FinancialRequests.Completion request) {
        reference(request.transferReference());String fingerprint=AppointmentService.fingerprint(id+":"+request.expectedVersion()+":"+request.transferReference());
        var peek=finances.refund(id).orElseThrow(ManagementException::missing);locks.receipt(finances.receipt(peek.receiptId()).orElseThrow(),actor.id());
        var existing=finances.completionRequest(actor.id(),request.requestKey());
        if(existing.isPresent()) {replay(existing.get().completionFingerprint(),fingerprint);return dto(existing.get());}
        var r=finances.refund(id).orElseThrow();version(r.version(),request.expectedVersion());
        if(!Set.of("APPROVED","REVIEW").contains(r.status())) throw conflict("REFUND_INVALID_STATE");
        if(finances.available(finances.receipt(r.receiptId()).orElseThrow()).signum()<0) throw conflict("FINANCIAL_ALLOCATION_CONFLICT");
        return unique(()->{finances.complete(id,actor.id(),request.transferReference(),request.requestKey(),fingerprint,now());
            audit(actor,"REFUND_COMPLETED","REFUND",id,r.version()+1);return dto(finances.refund(id).orElseThrow());},"REFUND_REFERENCE_EXISTS");
    }
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public BillResponse bill(AuthenticatedUser actor,long id) {var b=finances.bill(id).orElseThrow(ManagementException::missing);authorize(actor,b.owner());return dto(b);}
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public BillResponse appointmentBill(AuthenticatedUser actor,long id) {authorize(actor,appointments.findById(id).orElseThrow(ManagementException::missing));return dto(finances.appointmentBill(id).orElseThrow(ManagementException::missing));}
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public PageResponse<BillResponse> bills(AuthenticatedUser actor,String status,String settlement,Long appointment,int page,int size) {
        if(status!=null && !Set.of("DRAFT","ISSUED").contains(status) || settlement!=null && !Set.of("UNPAID","PARTIALLY_PAID","PAID").contains(settlement) || appointment!=null && appointment<=0) throw invalid();
        var rows=finances.allBills().stream().filter(b->actor.role()!=Role.PATIENT || actor.id().equals(b.owner())).filter(b->status==null || status.equals(b.status()))
                .filter(b->appointment==null || appointment==b.appointmentId()).sorted(Comparator.comparing(Bill::createdAt).thenComparingLong(Bill::id).reversed())
                .map(this::dto).filter(b->settlement==null || settlement.equals(b.settlementStatus())).toList();return page(rows,page,size);
    }
    private long charge(Appointment a,List<Receipt> receipts) {
        if(!a.isServiceBooking()) throw conflict("BILL_NOT_ELIGIBLE");
        return switch(a.getStatus()) {
            case COMPLETED -> a.getPriceSnapshotVnd();
            case CANCELLED -> {if(a.getRetainedDepositVnd()==null) throw conflict("BILL_NOT_ELIGIBLE");yield a.getRetainedDepositVnd();}
            case NO_SHOW -> eligible(a,receipts).longValueExact();
            default -> throw conflict("BILL_NOT_ELIGIBLE");
        };
    }
    private String chargeType(Appointment a) {return a.getStatus()==AppointmentStatus.COMPLETED?"SERVICE":a.getStatus()==AppointmentStatus.CANCELLED?"CANCELLATION_FEE":"NO_SHOW_FEE";}
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST')")
    public Created<BillResponse> createBill(AuthenticatedUser actor,long id,FinancialRequests.Key request) {
        var context=locks.appointment(id,actor.id());var a=context.appointment();String fingerprint=AppointmentService.fingerprint("bill:"+id);
        var replay=finances.billRequest(actor.id(),request.requestKey());
        if(replay.isPresent()) {replay(replay.get().fingerprint(),fingerprint);return new Created<>(dto(replay.get()),true);}
        if(context.bill()!=null) throw conflict("BILL_ALREADY_EXISTS");long amount=charge(a,context.receipts());
        return unique(()->{long bill=finances.createBill(id,a.getMedicalService().getId(),a.getServiceNameSnapshot(),amount,chargeType(a),
                    provider.name().equals("MOCK") || context.payment()!=null && context.payment().provider().equals("MOCK"),actor.id(),request.requestKey(),fingerprint,now());
            audit(actor,"BILL_CREATED","BILL",bill,0);return new Created<>(dto(finances.bill(bill).orElseThrow()),false);},"BILL_ALREADY_EXISTS");
    }
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST')")
    public BillResponse issueBill(AuthenticatedUser actor,long appointment,long expected) {
        var context=locks.appointment(appointment,actor.id());var bill=context.bill();if(bill==null) throw ManagementException.missing();version(bill.version(),expected);
        if(bill.status().equals("ISSUED")) throw conflict("BILL_ALREADY_ISSUED");long amount=charge(context.appointment(),context.receipts());
        finances.issue(bill.id(),amount,chargeType(context.appointment()),actor.id(),now());BigInteger remaining=money(amount);
        for(var receipt:context.receipts()) if(deposit(receipt) && remaining.signum()>0) {
            var available=finances.available(receipt);if(available.signum()<0) throw conflict("FINANCIAL_ALLOCATION_CONFLICT");
            var allocated=remaining.min(available);if(allocated.signum()==0) continue;
            finances.allocate(receipt.id(),bill.id(),allocated.longValueExact(),now());remaining=remaining.subtract(allocated);
        }
        audit(actor,"BILL_ISSUED","BILL",bill.id(),bill.version()+1);return dto(finances.bill(bill.id()).orElseThrow());
    }
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public ReceiptResponse receipt(AuthenticatedUser actor,long id) {var r=finances.receipt(id).orElseThrow(ManagementException::missing);authorize(actor,r.owner());return dto(r);}
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','PATIENT')")
    public List<ReceiptResponse> billReceipts(AuthenticatedUser actor,long id) {var b=finances.bill(id).orElseThrow(ManagementException::missing);authorize(actor,b.owner());return finances.billReceipts(id).stream().map(this::dto).toList();}
    @Transactional(isolation=Isolation.READ_COMMITTED)
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST')")
    public Created<ReceiptResponse> collect(AuthenticatedUser actor,long billId,FinancialRequests.ManualReceipt request) {
        var peek=finances.bill(billId).orElseThrow(ManagementException::missing);var context=locks.appointment(peek.appointmentId(),actor.id());var bill=context.bill();
        if(!Set.of("CASH","BANK_MANUAL").contains(request.method())) throw invalid();
        if(request.reference()!=null) reference(request.reference());else if(request.method().equals("BANK_MANUAL")) throw invalid();
        String fingerprint=AppointmentService.fingerprint(billId+":"+request.amountVnd()+":"+request.method()+":"+request.reference()+":"+request.expectedVersion());
        var existing=finances.receiptRequest(actor.id(),request.requestKey());
        if(existing.isPresent()) {replay(existing.get().fingerprint(),fingerprint);return new Created<>(dto(existing.get()),true);}
        version(bill.version(),request.expectedVersion());if(!bill.status().equals("ISSUED")) throw conflict("BILL_NOT_ISSUED");
        long amount=positive(request.amountVnd());var outstanding=money(bill.amount()).subtract(finances.allocatedBill(billId));
        if(money(amount).compareTo(outstanding)>0) throw conflict("RECEIPT_AMOUNT_EXCEEDED");
        return unique(()->{long receipt=finances.manualReceipt(billId,request.method(),amount,request.reference(),actor.id(),request.requestKey(),fingerprint,now());
            finances.allocate(receipt,billId,amount,now());finances.bumpBill(billId);audit(actor,"RECEIPT_RECORDED","RECEIPT",receipt,0);
            return new Created<>(dto(finances.receipt(receipt).orElseThrow()),false);},"FINANCIAL_ALLOCATION_CONFLICT");
    }
}
