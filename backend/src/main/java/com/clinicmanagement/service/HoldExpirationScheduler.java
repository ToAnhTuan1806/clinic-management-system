package com.clinicmanagement.service;

import com.clinicmanagement.repository.AppointmentRepository;
import java.time.Clock;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@ConditionalOnProperty(name="clinic.checkout.expiration.enabled",havingValue="true",matchIfMissing=true)
public class HoldExpirationScheduler {
    private final AppointmentRepository appointments;
    private final HoldExpirationService expiration;
    private final Clock clock;
    private final int batchSize;
    public HoldExpirationScheduler(AppointmentRepository a,HoldExpirationService e,Clock c,
            @Value("${clinic.checkout.expiration.batch-size:100}") int size) {
        if(size<1 || size>500) throw new IllegalStateException("Hold expiration batch size must be between 1 and 500.");
        appointments=a;expiration=e;clock=c;batchSize=size;
    }
    @Scheduled(fixedDelayString="${clinic.checkout.expiration.delay-ms:30000}",initialDelayString="${clinic.checkout.expiration.delay-ms:30000}")
    public void expireBatch() {
        try {
            for(Long id:appointments.findExpiredHolds(clock.instant(),PageRequest.of(0,batchSize))) {
                try { expiration.expire(id); }
                catch(RuntimeException e) { failure(e); }
            }
        } catch(RuntimeException e) { failure(e); }
    }
    private static void failure(RuntimeException e) {
        org.slf4j.LoggerFactory.getLogger(HoldExpirationScheduler.class).warn("Hold expiration failed: {}",e.getClass().getSimpleName());
    }
}
