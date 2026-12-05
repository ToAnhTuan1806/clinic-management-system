package com.clinicmanagement.dto;
import java.time.Instant;
public record BillResponse(String id,String appointmentId,String billCode,String status,String chargeType,
        String serviceName,String amountVnd,String allocatedVnd,String outstandingVnd,String settlementStatus,
        Instant issuedAt,Instant createdAt,long version) { }
