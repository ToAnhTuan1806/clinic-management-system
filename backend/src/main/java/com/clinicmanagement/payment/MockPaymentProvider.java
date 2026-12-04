package com.clinicmanagement.payment;

import java.time.Instant;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import tools.jackson.databind.ObjectMapper;

public final class MockPaymentProvider implements PaymentProvider {
    public static final String FIXTURE_KEY="clinicos-synthetic-mock-callback-key";
    private final Map<Long,Link> links=new ConcurrentHashMap<>();
    private final ObjectMapper mapper;
    public MockPaymentProvider(ObjectMapper mapper) { this.mapper=mapper; }
    public String name() { return "MOCK"; }
    public String channel() { return "synthetic-qa"; }
    public void validate(long amount,Instant deadline) { if(amount<=0) throw new IllegalArgumentException("Positive deposit required."); }
    public Link create(long code,long amount,Instant deadline) {
        return links.computeIfAbsent(code,k -> new Link(code,"mock-"+code,amount,"CLINICOS-MOCK-"+code,null,false,List.of()));
    }
    public Link get(long code) { return links.get(code); }
    public void cancel(long code) {
        links.computeIfPresent(code,(k,v) -> new Link(v.orderCode(),v.id(),v.amount(),null,null,true,v.transfers()));
    }
    public Transfer verify(byte[] body) { return PaymentSignatures.verify(body,FIXTURE_KEY,mapper); }
    // Test fixture only; never exposed through an HTTP controller.
    public void fixtureTransfer(Transfer transfer) {
        links.compute(transfer.orderCode(),(k,v) -> {
            if(v==null) throw new IllegalStateException("Create fixture link first.");
            var transfers=new ArrayList<>(v.transfers());transfers.add(transfer);
            return new Link(v.orderCode(),v.id(),v.amount(),v.qrCode(),v.checkoutUrl(),v.cancelled(),List.copyOf(transfers));
        });
    }
}
