package com.clinicmanagement.repository;

import com.clinicmanagement.payment.PaymentProvider.Transfer;
import java.math.BigInteger;
import java.sql.*;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.*;
import org.springframework.jdbc.core.*;
import org.springframework.stereotype.Repository;

/** JDBC uses the same datasource/transaction as appointment JPA; explicit SQL preserves lock order. */
@Repository
public class PaymentRepository {
    public record Order(long id,long appointmentId,String provider,String channel,long orderCode,String linkId,
            long amount,String status,String operation,Instant deadline,String review,String qr,String url,
            int attempts,Instant nextAttempt,String lease,Instant leaseUntil,boolean reconcile,boolean cancelled,
            long version,Instant createdAt,Instant paidAt) { }
    public record Event(long id,String provider,String channel,Transfer transfer,int attempts) { }
    public record Receipt(long id,Long paymentId,Transfer transfer,String review) { }
    private final JdbcTemplate db;
    public PaymentRepository(JdbcTemplate db) { this.db=db; }
    public static LocalDateTime ts(Instant value) { return value==null?null:LocalDateTime.ofInstant(value,ZoneOffset.UTC); }
    private static Instant instant(ResultSet r,String key) throws SQLException {
        LocalDateTime value=r.getObject(key,LocalDateTime.class);return value==null?null:value.toInstant(ZoneOffset.UTC);
    }
    private static final RowMapper<Order> ORDER=(r,n) -> new Order(r.getLong("id"),r.getLong("appointment_id"),r.getString("provider"),r.getString("channel"),r.getLong("order_code"),r.getString("payment_link_id"),r.getLong("amount_vnd"),r.getString("status"),r.getString("operation_status"),instant(r,"hold_expires_at"),r.getString("review_reason"),r.getString("qr_code"),r.getString("checkout_url"),r.getInt("attempts"),instant(r,"next_attempt_at"),r.getString("lease_token"),instant(r,"lease_until"),r.getBoolean("reconciliation_requested"),r.getBoolean("cancel_completed"),r.getLong("version"),instant(r,"created_at"),instant(r,"paid_at"));
    private static Transfer transfer(ResultSet r) throws SQLException {
        return new Transfer(r.getLong("order_code"),r.getString("payment_link_id"),r.getString("transaction_reference"),r.getLong("amount_vnd"),"VND",instant(r,"transaction_at"));
    }
    public Optional<Order> find(long id) { return db.query("SELECT * FROM payment_orders WHERE id=?",ORDER,id).stream().findFirst(); }
    public Optional<Order> byAppointment(long id) { return db.query("SELECT * FROM payment_orders WHERE appointment_id=?",ORDER,id).stream().findFirst(); }
    public Optional<Order> byCode(long code) { return db.query("SELECT * FROM payment_orders WHERE order_code=?",ORDER,code).stream().findFirst(); }
    public Order lock(long id) { return db.queryForObject("SELECT * FROM payment_orders WHERE id=? FOR UPDATE",ORDER,id); }
    public void create(long appointmentId,String provider,String channel,long amount,Instant deadline,Instant now) {
        db.update("INSERT INTO payment_orders(appointment_id,provider,channel,order_code,amount_vnd,hold_expires_at,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",appointmentId,provider,channel,appointmentId,amount,ts(deadline),ts(now),ts(now),ts(now));
    }
    public List<Order> list(Long owner,String status,Long appointmentId,int page,int size) {
        return db.query("SELECT p.* FROM payment_orders p JOIN appointments a ON a.id=p.appointment_id WHERE (? IS NULL OR a.financial_owner_user_id=?) AND (? IS NULL OR p.status=?) AND (? IS NULL OR p.appointment_id=?) ORDER BY p.created_at DESC,p.id DESC LIMIT ? OFFSET ?",ORDER,owner,owner,status,status,appointmentId,appointmentId,size,(long)page*size);
    }
    public long count(Long owner,String status,Long appointmentId) {
        return db.queryForObject("SELECT COUNT(*) FROM payment_orders p JOIN appointments a ON a.id=p.appointment_id WHERE (? IS NULL OR a.financial_owner_user_id=?) AND (? IS NULL OR p.status=?) AND (? IS NULL OR p.appointment_id=?)",Long.class,owner,owner,status,status,appointmentId,appointmentId);
    }
    public String received(long id) {
        // Sum in arbitrary precision: multiple valid BIGINT receipts can exceed BIGINT in aggregate.
        return db.query("SELECT amount_vnd FROM cash_receipts WHERE payment_order_id=?",(r,n)->BigInteger.valueOf(r.getLong(1)),id).stream().reduce(BigInteger.ZERO,BigInteger::add).toString();
    }
    public List<Long> due(String provider,String channel,Instant now) {
        return db.queryForList("SELECT id FROM payment_orders WHERE provider=? AND channel=? AND next_attempt_at<=? AND (lease_until IS NULL OR lease_until<=?) AND (reconciliation_requested=TRUE OR operation_status='IN_FLIGHT' OR (status='PENDING' AND (attempts<8 OR (hold_expires_at<=? AND cancel_completed=FALSE AND attempts<9)))) ORDER BY next_attempt_at,id LIMIT 25",Long.class,provider,channel,ts(now),ts(now),ts(now));
    }
    public boolean claim(long id,String token,Instant now) {
        return db.update("UPDATE payment_orders SET lease_token=?,lease_until=?,operation_status='IN_FLIGHT',attempts=attempts+1,version=version+1,updated_at=? WHERE id=? AND next_attempt_at<=? AND (lease_until IS NULL OR lease_until<=?)",token,ts(now.plusSeconds(60)),ts(now),id,ts(now),ts(now))==1;
    }
    public void finish(Order p,String operation,String link,String qr,String url,String review,boolean cancelled,Instant now,long retryAfter) {
        long delay=Math.max(retryAfter,Math.min(300,5L << Math.min(p.attempts(),6)));
        db.update("UPDATE payment_orders SET operation_status=?,payment_link_id=COALESCE(?,payment_link_id),qr_code=COALESCE(?,qr_code),checkout_url=COALESCE(?,checkout_url),review_reason=COALESCE(?,review_reason),cancel_completed=?,reconciliation_requested=FALSE,lease_token=NULL,lease_until=NULL,next_attempt_at=?,version=version+1,updated_at=? WHERE id=? AND lease_token=?",operation,link,qr,url,review,cancelled,ts(now.plusSeconds(delay)),ts(now),p.id(),p.lease());
    }
    public void request(long id,Instant now) {
        db.update("UPDATE payment_orders SET reconciliation_requested=TRUE,next_attempt_at=?,attempts=0,lease_token=NULL,lease_until=NULL,version=version+1,updated_at=? WHERE id=?",ts(now),ts(now),id);
    }
    public void paid(long id,Instant now) {
        db.update("UPDATE payment_orders SET status='PAID',paid_at=?,review_reason=NULL,version=version+1,updated_at=? WHERE id=? AND status='PENDING'",ts(now),ts(now),id);
    }
    public void review(long id,String reason,Instant now) {
        db.update("UPDATE payment_orders SET review_reason=?,version=version+1,updated_at=? WHERE id=?",reason,ts(now),id);
    }
    public Optional<Receipt> receipt(String provider,String channel,String reference) {
        return db.query("SELECT * FROM cash_receipts WHERE provider=? AND channel=? AND transaction_reference=?",(r,n)->new Receipt(r.getLong("id"),r.getObject("payment_order_id",Long.class),transfer(r),r.getString("review_reason")),provider,channel,reference).stream().findFirst();
    }
    public void receipt(String provider,String channel,Long paymentId,Transfer t,String reason,Instant now) {
        db.update("INSERT INTO cash_receipts(provider,channel,transaction_reference,order_code,payment_link_id,payment_order_id,amount_vnd,transaction_at,reconciliation_status,review_reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",provider,channel,t.reference(),t.orderCode(),t.linkId(),paymentId,t.amount(),ts(t.at()),reason==null?"APPLIED":"REVIEW",reason,ts(now));
    }
    public void inbox(String key,String provider,String channel,Transfer t,Instant now) {
        db.update("INSERT INTO payment_webhook_events(deduplication_key,provider,channel,order_code,payment_link_id,transaction_reference,amount_vnd,currency,transaction_at,next_attempt_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",key,provider,channel,t.orderCode(),t.linkId(),t.reference(),t.amount(),t.currency(),ts(t.at()),ts(now),ts(now));
    }
    public boolean inboxExists(String key) { return db.queryForObject("SELECT COUNT(*) FROM payment_webhook_events WHERE deduplication_key=?",Long.class,key)>0; }
    public List<Event> events(String provider,String channel,Instant now) {
        return db.query("SELECT * FROM payment_webhook_events WHERE provider=? AND channel=? AND status='RECEIVED' AND next_attempt_at<=? ORDER BY id LIMIT 25",(r,n)->new Event(r.getLong("id"),r.getString("provider"),r.getString("channel"),transfer(r),r.getInt("attempts")),provider,channel,ts(now));
    }
    public void eventDone(long id,String review,Instant now) {
        db.update("UPDATE payment_webhook_events SET status=?,review_reason=?,processed_at=? WHERE id=? AND status='RECEIVED'",review==null?"PROCESSED":"REVIEW",review,ts(now),id);
    }
    public void eventRetry(Event e,Instant now,long retryAfter) {
        if(e.attempts()>=7) {eventDone(e.id(),"VERIFICATION_REQUIRED",now);return;}
        db.update("UPDATE payment_webhook_events SET attempts=attempts+1,next_attempt_at=? WHERE id=? AND status='RECEIVED'",ts(now.plusSeconds(Math.max(retryAfter,Math.min(300,5L << e.attempts())))),e.id());
    }
    public List<Map<String,Object>> reviewQueue(int page,int size) {
        return db.query("SELECT * FROM (SELECT 'PAYMENT' AS recordType,id AS recordId,id AS paymentId,review_reason AS reviewReason,created_at AS createdAt FROM payment_orders WHERE review_reason IS NOT NULL UNION ALL SELECT 'WEBHOOK',id,NULL,review_reason,created_at FROM payment_webhook_events WHERE status='REVIEW' UNION ALL SELECT 'RECEIPT',id,payment_order_id,review_reason,created_at FROM cash_receipts WHERE reconciliation_status='REVIEW') q ORDER BY createdAt DESC,recordType,recordId DESC LIMIT ? OFFSET ?",(r,n)->{
            Map<String,Object> row=new LinkedHashMap<>();row.put("recordType",r.getString("recordType"));row.put("recordId",r.getString("recordId"));row.put("paymentId",r.getString("paymentId"));row.put("reviewReason",r.getString("reviewReason"));row.put("createdAt",instant(r,"createdAt"));return row;
        },size,(long)page*size);
    }
    public long reviewCount() { return db.queryForObject("SELECT (SELECT COUNT(*) FROM payment_orders WHERE review_reason IS NOT NULL)+(SELECT COUNT(*) FROM payment_webhook_events WHERE status='REVIEW')+(SELECT COUNT(*) FROM cash_receipts WHERE reconciliation_status='REVIEW')",Long.class); }
}
