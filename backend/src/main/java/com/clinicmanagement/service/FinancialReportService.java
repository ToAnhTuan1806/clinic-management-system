package com.clinicmanagement.service;

import com.clinicmanagement.dto.FinancialReportResponse;
import com.clinicmanagement.dto.FinancialReportResponse.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.FinancialRepository;
import com.clinicmanagement.repository.FinancialRepository.*;
import java.math.BigInteger;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.core.env.Environment;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
public class FinancialReportService {
    private static final ZoneId ZONE=ZoneId.of("Asia/Ho_Chi_Minh");
    private final FinancialRepository finances;
    private final Clock clock;
    private final boolean includeMock;
    public FinancialReportService(FinancialRepository f,Clock clock,Environment environment) {
        finances=f;this.clock=clock;var allowed=Set.of("dev","qa","test","mysql-integration");
        includeMock=environment.getActiveProfiles().length>0 && Arrays.stream(environment.getActiveProfiles()).allMatch(allowed::contains);
    }
    private static BigInteger money(long n) {return BigInteger.valueOf(n);}
    private static void add(Map<Long,BigInteger> values,long id,long amount) {values.merge(id,money(amount),BigInteger::add);}
    private static boolean period(Instant value,Instant start,Instant end,Instant asOf) {return value!=null && !value.isBefore(start) && value.isBefore(end) && !value.isAfter(asOf);}
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    @PreAuthorize("hasRole('ADMIN')")
    public FinancialReportResponse report(LocalDate from,LocalDate to) {
        Instant asOf=clock.instant().truncatedTo(ChronoUnit.MICROS);LocalDate today=asOf.atZone(ZONE).toLocalDate();
        LocalDate first=from==null?today.withDayOfMonth(1):from,last=to==null?today.withDayOfMonth(today.lengthOfMonth()):to;
        if(first.isBefore(LocalDate.of(1000,1,2)) || last.getYear()>9999 || first.isAfter(last) || ChronoUnit.DAYS.between(first,last)>=366)
            throw new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid financial report date range.");
        Instant start=first.atStartOfDay(ZONE).toInstant(),end=last.plusDays(1).atStartOfDay(ZONE).toInstant();
        var receipts=finances.allReceipts().stream().filter(r->includeMock || !r.mock()).filter(r->!r.createdAt().isAfter(asOf)).toList();
        var ids=new HashSet<Long>();receipts.forEach(r->ids.add(r.id()));
        var refunds=finances.allRefunds().stream().filter(r->ids.contains(r.receiptId()) && !r.createdAt().isAfter(asOf)).toList();
        var bills=finances.allBills().stream().filter(b->includeMock || !b.mock()).filter(b->!b.createdAt().isAfter(asOf)).toList();
        Map<Long,BigInteger> allocatedReceipt=new HashMap<>(),allocatedBill=new HashMap<>(),refundUsage=new HashMap<>();
        for(var allocation:finances.allAllocations()) if(!allocation.createdAt().isAfter(asOf)) {add(allocatedReceipt,allocation.receiptId(),allocation.amount());add(allocatedBill,allocation.billId(),allocation.amount());}
        for(var r:refunds) add(refundUsage,r.receiptId(),r.amount());
        var days=new TreeMap<LocalDate,BigInteger[]>();for(LocalDate d=first;!d.isAfter(last);d=d.plusDays(1)) days.put(d,new BigInteger[]{BigInteger.ZERO,BigInteger.ZERO,BigInteger.ZERO});
        BigInteger gross=BigInteger.ZERO,completed=BigInteger.ZERO,held=BigInteger.ZERO,pending=BigInteger.ZERO,reconciliation=BigInteger.ZERO;
        for(var r:receipts) {
            if(period(r.receivedAt(),start,end,asOf)) {gross=gross.add(money(r.amount()));var day=days.get(r.receivedAt().atZone(ZONE).toLocalDate());day[0]=day[0].add(money(r.amount()));}
            BigInteger available=money(r.amount()).subtract(allocatedReceipt.getOrDefault(r.id(),BigInteger.ZERO)).subtract(refundUsage.getOrDefault(r.id(),BigInteger.ZERO));
            if(available.signum()<0) throw ManagementException.conflict("FINANCIAL_ALLOCATION_CONFLICT","Receipt conservation failed.");
            if(r.reconciliation().equals("REVIEW")) reconciliation=reconciliation.add(available);
            else if(r.paymentId()!=null) held=held.add(available);
        }
        for(var r:refunds) {
            if(!r.status().equals("COMPLETED")) pending=pending.add(money(r.amount()));
            else if(period(r.completedAt(),start,end,asOf)) {completed=completed.add(money(r.amount()));var day=days.get(r.completedAt().atZone(ZONE).toLocalDate());day[1]=day[1].add(money(r.amount()));}
        }
        BigInteger service=BigInteger.ZERO,cancellation=BigInteger.ZERO,noShow=BigInteger.ZERO,outstanding=BigInteger.ZERO;
        record ServiceKey(long id,String name) { }
        var groups=new TreeMap<ServiceKey,BigInteger[]>(Comparator.comparingLong(ServiceKey::id).thenComparing(ServiceKey::name));
        for(var b:bills) if(b.status().equals("ISSUED") && !b.issuedAt().isAfter(asOf)) {
            var balance=money(b.amount()).subtract(allocatedBill.getOrDefault(b.id(),BigInteger.ZERO));
            if(balance.signum()<0) throw ManagementException.conflict("FINANCIAL_ALLOCATION_CONFLICT","Bill conservation failed.");
            outstanding=outstanding.add(balance);
            if(period(b.issuedAt(),start,end,asOf)) switch(b.charge()) {
                case "SERVICE" -> {
                    service=service.add(money(b.amount()));var day=days.get(b.issuedAt().atZone(ZONE).toLocalDate());day[2]=day[2].add(money(b.amount()));
                    var group=groups.computeIfAbsent(new ServiceKey(b.serviceId(),b.serviceName()),k->new BigInteger[]{BigInteger.ZERO,BigInteger.ZERO});
                    group[0]=group[0].add(money(b.amount()));group[1]=group[1].add(BigInteger.ONE);
                }
                case "CANCELLATION_FEE" -> cancellation=cancellation.add(money(b.amount()));
                case "NO_SHOW_FEE" -> noShow=noShow.add(money(b.amount()));
                default -> throw new IllegalStateException("Unknown bill charge type.");
            }
        }
        return new FinancialReportResponse(first,last,ZONE.getId(),asOf,new Summary(gross.toString(),completed.toString(),gross.subtract(completed).toString(),held.toString(),pending.toString(),service.toString(),cancellation.toString(),noShow.toString(),outstanding.toString(),reconciliation.toString(),finances.completedUnbilled(includeMock,asOf)),
                days.entrySet().stream().map(e->new Daily(e.getKey(),e.getValue()[0].toString(),e.getValue()[1].toString(),e.getValue()[0].subtract(e.getValue()[1]).toString(),e.getValue()[2].toString())).toList(),
                groups.entrySet().stream().map(e->new ByService(""+e.getKey().id(),e.getKey().name(),e.getValue()[0].toString(),e.getValue()[1].longValueExact())).toList());
    }
}
