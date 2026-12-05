package com.clinicmanagement.dto;

import java.time.Instant;

public record PaymentResponse(String id,String appointmentId,String orderCode,String provider,String status,
        String operationStatus,String amountVnd,String receivedVnd,String qrCode,String checkoutUrl,
        String appointmentStatus,Instant holdExpiresAt,Instant serverNow,Instant paidAt,String reviewReason,
        Instant createdAt,long version) { }
