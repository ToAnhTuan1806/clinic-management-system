package com.clinicmanagement.dto;
import java.time.Instant;
public record CancellationPreviewResponse(String appointmentId,String appointmentStatus,long appointmentVersion,
        String cancellationType,String policyVersion,Instant refundAnchorStartAt,Instant serverNow,
        String eligibleDepositVnd,int refundPercent,String refundAmountVnd,String retainedAmountVnd,
        boolean canCancel,String blockedReason) { }
