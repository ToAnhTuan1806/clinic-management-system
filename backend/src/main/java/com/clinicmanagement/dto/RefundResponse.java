package com.clinicmanagement.dto;
import java.time.Instant;
public record RefundResponse(String id,String receiptId,String appointmentId,String paymentId,String amountVnd,
        String status,String reason,String policyVersion,String reviewReason,Instant requestedAt,Instant approvedAt,
        Instant completedAt,Instant createdAt,long version) { }
