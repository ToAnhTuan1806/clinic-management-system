package com.clinicmanagement.dto;
import java.time.Instant;
public record ReceiptResponse(String id,String billId,String appointmentId,String paymentId,String method,
        String amountVnd,String allocatedVnd,String refundedVnd,Instant receivedAt,Instant createdAt) { }
