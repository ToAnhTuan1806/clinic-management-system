package com.clinicmanagement.dto;

public record RefundEligibilityResponse(String receiptId,String amountVnd,String allocatedVnd,
        String reservedRefundVnd,String completedRefundVnd,String refundableVnd,
        boolean canRefund,String blockedReason) { }
