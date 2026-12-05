package com.clinicmanagement;

import com.clinicmanagement.payment.*;
import com.clinicmanagement.payment.PaymentProvider.Transfer;
import com.clinicmanagement.repository.PaymentRepository;
import com.clinicmanagement.service.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import tools.jackson.databind.ObjectMapper;
import vn.payos.crypto.CryptoProviderImpl;

/** Test runtime only: provider fixture -> signed inbox -> real verification/settlement. */
final class TestPaymentDriver {
    private final PaymentRepository payments;
    private final PaymentWorker worker;
    private final PaymentProvider provider;
    private final PaymentWebhookService webhook;
    private final Clock clock;
    private final ObjectMapper mapper;
    TestPaymentDriver(PaymentRepository p,PaymentWorker w,PaymentProvider provider,PaymentWebhookService webhook,Clock clock,ObjectMapper mapper) {
        payments=p;worker=w;this.provider=provider;this.webhook=webhook;this.clock=clock;this.mapper=mapper;
        if(!(provider instanceof MockPaymentProvider)) throw new IllegalStateException("QA driver requires MockPaymentProvider.");
    }
    static byte[] signed(ObjectMapper mapper,Transfer t) {
        Map<String,Object> data=new LinkedHashMap<>();
        data.put("orderCode",t.orderCode());data.put("amount",t.amount());data.put("paymentLinkId",t.linkId());data.put("reference",t.reference());
        data.put("currency",t.currency());data.put("code","00");data.put("description","Synthetic");data.put("accountNumber","00000000");data.put("desc","Synthetic");
        data.put("transactionDateTime",DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss").withZone(ZoneId.of("Asia/Ho_Chi_Minh")).format(t.at()));
        return mapper.writeValueAsBytes(Map.of("data",data,"signature",new CryptoProviderImpl().createSignatureFromObj(data,MockPaymentProvider.FIXTURE_KEY),"success",false));
    }
    void credit(PaymentRepository.Order p,String reference,long amount) {
        var transfer=new Transfer(p.orderCode(),"mock-"+p.orderCode(),reference,amount,"VND",clock.instant());
        ((MockPaymentProvider)provider).fixtureTransfer(transfer);webhook.receiveVerified(signed(mapper,transfer));
        for(var event:payments.events(provider.name(),provider.channel(),clock.instant()))
            if(event.transfer().reference().equals(reference) && event.transfer().orderCode()==p.orderCode()) worker.processEvent(event);
    }
}
