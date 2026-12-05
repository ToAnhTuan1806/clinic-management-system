package com.clinicmanagement.service;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.repository.PaymentRepository;
import java.time.Clock;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class PaymentWebhookService {
    private final PaymentProvider provider;
    private final PaymentRepository payments;
    private final Clock clock;
    private final TransactionTemplate tx;
    public PaymentWebhookService(PaymentProvider provider,PaymentRepository payments,Clock clock,PlatformTransactionManager tm) {
        this.provider=provider;this.payments=payments;this.clock=clock;tx=new TransactionTemplate(tm);
    }
    public void receive(byte[] body) {
        if(!provider.name().equals("PAYOS")) throw PaymentSignatures.invalid();
        receiveVerified(body);
    }
    public void receiveVerified(byte[] body) {
        var transfer=provider.verify(body);
        String key=PaymentSignatures.hash(provider.name()+":"+provider.channel()+":"+transfer);
        try {tx.executeWithoutResult(s->payments.inbox(key,provider.name(),provider.channel(),transfer,clock.instant()));}
        catch(DuplicateKeyException e) {if(!payments.inboxExists(key)) throw e;}
    }
}
