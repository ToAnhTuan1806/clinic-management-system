package com.clinicmanagement.service;

import java.math.BigInteger;
import java.time.Instant;

public final class RefundPolicy {
    private RefundPolicy() { }
    public static int percent(String cancellationType,Instant anchor,Instant now) {
        if("CLINIC_INITIATED".equals(cancellationType)) return 100;
        if(!now.isAfter(anchor.minusSeconds(86400))) return 100;
        return !now.isAfter(anchor.minusSeconds(7200))?50:0;
    }
    public static BigInteger amount(BigInteger eligible,int percent) {
        return eligible.multiply(BigInteger.valueOf(percent)).divide(BigInteger.valueOf(100));
    }
}
