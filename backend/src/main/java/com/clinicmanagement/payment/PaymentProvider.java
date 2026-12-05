package com.clinicmanagement.payment;

import java.time.Instant;
import java.util.List;

public interface PaymentProvider {
    record Link(long orderCode, String id, long amount, String qrCode, String checkoutUrl,
                boolean cancelled, List<Transfer> transfers) { }
    record Transfer(long orderCode, String linkId, String reference, long amount, String currency, Instant at) { }
    String name();
    String channel();
    void validate(long amount, Instant deadline);
    Link create(long orderCode, long amount, Instant deadline);
    // Null means confirmed absent, never timeout or an unverified provider error.
    Link get(long orderCode);
    void cancel(long orderCode);
    Transfer verify(byte[] body);

    final class Unavailable extends RuntimeException {
        private final long retryAfterSeconds;
        public Unavailable() { this(0); }
        public Unavailable(long retryAfterSeconds) { super("Payment provider is unavailable.");this.retryAfterSeconds=retryAfterSeconds; }
        public long retryAfterSeconds() { return retryAfterSeconds; }
    }
}
