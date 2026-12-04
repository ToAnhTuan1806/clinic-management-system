package com.clinicmanagement.repository;

import static com.clinicmanagement.repository.PaymentRepository.ts;
import java.math.BigInteger;
import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.support.*;
import org.springframework.stereotype.Repository;

@Repository
public class FinancialRepository {
    public record Receipt(long id,Long appointmentId,Long paymentId,Long billId,Long owner,String method,long amount,
            String reconciliation,String review,Instant receivedAt,Instant createdAt,boolean mock,String fingerprint) { }
    public record Refund(long id,long receiptId,Long appointmentId,Long paymentId,long amount,long eligible,String status,
            String reason,String policy,String review,Instant requestedAt,Instant approvedAt,Instant completedAt,
            Instant createdAt,long version,String fingerprint,String completionFingerprint) { }
    public record Bill(long id,long appointmentId,String code,String status,String charge,long serviceId,String serviceName,
            long amount,boolean mock,Instant issuedAt,Instant createdAt,long version,String fingerprint,Long owner) { }
    public record Allocation(long receiptId,long billId,long amount,Instant createdAt) { }
    private final JdbcTemplate db;
    public FinancialRepository(JdbcTemplate db) { this.db=db; }
    private static Instant at(ResultSet r,String column) throws SQLException {
        var value=r.getObject(column,LocalDateTime.class);return value==null?null:value.toInstant(ZoneOffset.UTC);
    }
    private static final String RECEIPTS="SELECT r.*,COALESCE(p.appointment_id,b.appointment_id) AS financial_appointment_id,"+
            "COALESCE(a.financial_owner_user_id,ma.financial_owner_user_id) AS financial_owner,"+
            "COALESCE(al.bill_id,r.origin_bill_id) AS financial_bill_id,"+
            "CASE WHEN r.provider='MOCK' OR p.provider='MOCK' OR b.is_mock=TRUE THEN TRUE ELSE FALSE END AS financial_mock "+
            "FROM cash_receipts r LEFT JOIN payment_orders p ON p.id=r.payment_order_id "+
            "LEFT JOIN appointments a ON a.id=p.appointment_id LEFT JOIN bills b ON b.id=r.origin_bill_id "+
            "LEFT JOIN appointments ma ON ma.id=b.appointment_id LEFT JOIN receipt_allocations al ON al.receipt_id=r.id ";
    private static final RowMapper<Receipt> RECEIPT=(r,n)->new Receipt(r.getLong("id"),r.getObject("financial_appointment_id",Long.class),
            r.getObject("payment_order_id",Long.class),r.getObject("financial_bill_id",Long.class),r.getObject("financial_owner",Long.class),
            r.getString("provider"),r.getLong("amount_vnd"),r.getString("reconciliation_status"),r.getString("review_reason"),
            at(r,"transaction_at"),at(r,"created_at"),r.getBoolean("financial_mock"),r.getString("request_fingerprint"));
    private static final RowMapper<Refund> REFUND=(r,n)->new Refund(r.getLong("id"),r.getLong("receipt_id"),r.getObject("appointment_id",Long.class),
            r.getObject("payment_order_id",Long.class),r.getLong("amount_vnd"),r.getLong("eligible_amount_vnd"),r.getString("status"),r.getString("reason"),
            r.getString("policy_version"),r.getString("review_reason"),at(r,"requested_at"),at(r,"approved_at"),at(r,"completed_at"),at(r,"created_at"),
            r.getLong("version"),r.getString("request_fingerprint"),r.getString("completion_fingerprint"));
    private static final String BILLS="SELECT b.*,a.financial_owner_user_id AS financial_owner FROM bills b JOIN appointments a ON a.id=b.appointment_id ";
    private static final RowMapper<Bill> BILL=(r,n)->new Bill(r.getLong("id"),r.getLong("appointment_id"),r.getString("bill_code"),r.getString("status"),
            r.getString("charge_type"),r.getLong("medical_service_id"),r.getString("service_name"),r.getLong("amount_vnd"),r.getBoolean("is_mock"),
            at(r,"issued_at"),at(r,"created_at"),r.getLong("version"),r.getString("request_fingerprint"),r.getObject("financial_owner",Long.class));
    public Optional<Receipt> receipt(long id) {return db.query(RECEIPTS+"WHERE r.id=?",RECEIPT,id).stream().findFirst();}
    public List<Receipt> receipts(long appointmentId) {return db.query(RECEIPTS+"WHERE COALESCE(p.appointment_id,b.appointment_id)=? ORDER BY r.id",RECEIPT,appointmentId);}
    public List<Receipt> billReceipts(long billId) {return db.query(RECEIPTS+"WHERE al.bill_id=? ORDER BY r.created_at DESC,r.id DESC",RECEIPT,billId);}
    public List<Receipt> allReceipts() {return db.query(RECEIPTS+"ORDER BY r.id",RECEIPT);}
    public Optional<Receipt> receiptRequest(long actor,String key) {return db.query(RECEIPTS+"WHERE r.created_by=? AND r.request_key=?",RECEIPT,actor,key).stream().findFirst();}
    public Optional<Refund> refund(long id) {return db.query("SELECT * FROM refunds WHERE id=?",REFUND,id).stream().findFirst();}
    public List<Refund> allRefunds() {return db.query("SELECT * FROM refunds ORDER BY id",REFUND);}
    public List<Refund> appointmentRefunds(long id) {return db.query("SELECT * FROM refunds WHERE appointment_id=? ORDER BY created_at DESC,id DESC",REFUND,id);}
    public Optional<Refund> refundRequest(long actor,String key) {return db.query("SELECT * FROM refunds WHERE created_by=? AND request_key=?",REFUND,actor,key).stream().findFirst();}
    public Optional<Refund> completionRequest(long actor,String key) {return db.query("SELECT * FROM refunds WHERE completed_by=? AND completion_request_key=?",REFUND,actor,key).stream().findFirst();}
    public Optional<Bill> bill(long id) {return db.query(BILLS+"WHERE b.id=?",BILL,id).stream().findFirst();}
    public Optional<Bill> appointmentBill(long id) {return db.query(BILLS+"WHERE b.appointment_id=?",BILL,id).stream().findFirst();}
    public Optional<Bill> billRequest(long actor,String key) {return db.query(BILLS+"WHERE b.created_by=? AND b.request_key=?",BILL,actor,key).stream().findFirst();}
    public List<Bill> allBills() {return db.query(BILLS+"ORDER BY b.id",BILL);}
    public List<Allocation> allAllocations() {return db.query("SELECT * FROM receipt_allocations ORDER BY id",(r,n)->new Allocation(r.getLong("receipt_id"),r.getLong("bill_id"),r.getLong("amount_vnd"),at(r,"created_at")));}
    public void lockReceipts(List<Receipt> receipts) {
        for(var r:receipts.stream().sorted(Comparator.comparingLong(Receipt::id)).toList())
            db.queryForList("SELECT id FROM cash_receipts WHERE id=? FOR UPDATE",Long.class,r.id());
        for(var r:receipts.stream().sorted(Comparator.comparingLong(Receipt::id)).toList())
            db.queryForList("SELECT id FROM refunds WHERE receipt_id=? ORDER BY id FOR UPDATE",Long.class,r.id());
    }
    public void lockBill(long id) {
        db.queryForList("SELECT id FROM bills WHERE id=? FOR UPDATE",Long.class,id);
        db.queryForList("SELECT id FROM receipt_allocations WHERE bill_id=? ORDER BY id FOR UPDATE",Long.class,id);
    }
    private BigInteger sum(String sql,long id) {return db.query(sql,(r,n)->BigInteger.valueOf(r.getLong(1)),id).stream().reduce(BigInteger.ZERO,BigInteger::add);}
    public BigInteger allocatedReceipt(long id) {return sum("SELECT amount_vnd FROM receipt_allocations WHERE receipt_id=?",id);}
    public BigInteger allocatedBill(long id) {return sum("SELECT amount_vnd FROM receipt_allocations WHERE bill_id=?",id);}
    public BigInteger refundsReservedOrCompleted(long id) {return sum("SELECT amount_vnd FROM refunds WHERE receipt_id=?",id);}
    public BigInteger refunded(long id) {return sum("SELECT amount_vnd FROM refunds WHERE receipt_id=? AND status='COMPLETED'",id);}
    public BigInteger available(Receipt r) {return BigInteger.valueOf(r.amount()).subtract(allocatedReceipt(r.id())).subtract(refundsReservedOrCompleted(r.id()));}
    private long insert(String sql,Object... values) {
        KeyHolder key=new GeneratedKeyHolder();
        db.update(connection->{var statement=connection.prepareStatement(sql,Statement.RETURN_GENERATED_KEYS);
            for(int i=0;i<values.length;i++) statement.setObject(i+1,values[i]);return statement;},key);
        return Objects.requireNonNull(key.getKey()).longValue();
    }
    public long createRefund(Receipt r,long amount,long eligible,String reason,String policy,String policyKey,long actor,String requestKey,String fingerprint,Instant now) {
        return insert("INSERT INTO refunds(receipt_id,payment_order_id,appointment_id,amount_vnd,eligible_amount_vnd,reason,policy_version,policy_key,created_by,request_key,request_fingerprint,requested_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                r.id(),r.paymentId(),r.appointmentId(),amount,eligible,reason,policy,policyKey,actor,requestKey,fingerprint,ts(now),ts(now));
    }
    public void approve(long id,long actor,Instant now) {db.update("UPDATE refunds SET status='APPROVED',approved_by=?,approved_at=?,version=version+1 WHERE id=?",actor,ts(now),id);}
    public void review(long id,String reason) {db.update("UPDATE refunds SET status='REVIEW',review_reason=?,version=version+1 WHERE id=?",reason,id);}
    public void complete(long id,long actor,String reference,String key,String fingerprint,Instant now) {
        db.update("UPDATE refunds SET status='COMPLETED',completed_by=?,completed_at=?,transfer_reference=?,completion_request_key=?,completion_fingerprint=?,review_reason=NULL,version=version+1 WHERE id=?",actor,ts(now),reference,key,fingerprint,id);
    }
    public long createBill(long appointment,long service,String name,long amount,String charge,boolean mock,long actor,String key,String fingerprint,Instant now) {
        return insert("INSERT INTO bills(appointment_id,bill_code,medical_service_id,service_name,amount_vnd,charge_type,is_mock,created_by,request_key,request_fingerprint,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                appointment,"BILL"+UUID.randomUUID().toString().replace("-",""),service,name,amount,charge,mock,actor,key,fingerprint,ts(now));
    }
    public void issue(long id,long amount,String charge,long actor,Instant now) {
        db.update("UPDATE bills SET amount_vnd=?,charge_type=?,status='ISSUED',issued_by=?,issued_at=?,version=version+1 WHERE id=?",amount,charge,actor,ts(now),id);
    }
    public void allocate(long receipt,long bill,long amount,Instant now) {db.update("INSERT INTO receipt_allocations(receipt_id,bill_id,amount_vnd,created_at) VALUES(?,?,?,?)",receipt,bill,amount,ts(now));}
    public long manualReceipt(long bill,String method,long amount,String reference,long actor,String key,String fingerprint,Instant now) {
        return insert("INSERT INTO cash_receipts(provider,channel,transaction_reference,origin_bill_id,created_by,request_key,request_fingerprint,amount_vnd,transaction_at,reconciliation_status,created_at) VALUES(?,'manual',?,?,?,?,?,?,?,'APPLIED',?)",
                method,reference==null?"cash-"+UUID.randomUUID():reference,bill,actor,key,fingerprint,amount,ts(now),ts(now));
    }
    public void bumpBill(long id) {db.update("UPDATE bills SET version=version+1 WHERE id=?",id);}
    public long completedUnbilled(boolean includeMock,Instant asOf) {
        return db.queryForObject("SELECT COUNT(*) FROM appointments a LEFT JOIN payment_orders p ON p.appointment_id=a.id WHERE a.booking_mode='SERVICE' AND a.status='COMPLETED' AND a.created_at<=? AND (?=TRUE OR p.provider IS NULL OR p.provider<>'MOCK') AND NOT EXISTS(SELECT 1 FROM bills b WHERE b.appointment_id=a.id AND b.status='ISSUED')",Long.class,ts(asOf),includeMock);
    }
}
