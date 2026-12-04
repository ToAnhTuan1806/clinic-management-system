package com.clinicmanagement.service;

import static org.assertj.core.api.Assertions.assertThat;
import java.math.BigInteger;
import java.time.Instant;
import org.junit.jupiter.api.Test;

class RefundPolicyTest {
    @Test void exactBoundariesUseMicrosecondsAndFloorOddVnd() {
        Instant anchor=Instant.parse("2026-12-20T03:00:00Z");
        assertThat(RefundPolicy.percent("PATIENT_REQUEST",anchor,anchor.minusSeconds(86400))).isEqualTo(100);
        assertThat(RefundPolicy.percent("PATIENT_REQUEST",anchor,anchor.minusSeconds(86400).plusNanos(1000))).isEqualTo(50);
        assertThat(RefundPolicy.percent("PATIENT_REQUEST",anchor,anchor.minusSeconds(7200))).isEqualTo(50);
        assertThat(RefundPolicy.percent("PATIENT_REQUEST",anchor,anchor.minusSeconds(7200).plusNanos(1000))).isZero();
        assertThat(RefundPolicy.percent("PATIENT_REQUEST",anchor,anchor.plusSeconds(1))).isZero();
        assertThat(RefundPolicy.percent("CLINIC_INITIATED",anchor,anchor.minusSeconds(1))).isEqualTo(100);
        assertThat(RefundPolicy.amount(BigInteger.valueOf(50001),50)).isEqualTo(BigInteger.valueOf(25000));
        assertThat(RefundPolicy.amount(BigInteger.ZERO,100)).isZero();
        assertThat(RefundPolicy.amount(BigInteger.valueOf(Long.MAX_VALUE),100)).isEqualTo(BigInteger.valueOf(Long.MAX_VALUE));
    }
}
