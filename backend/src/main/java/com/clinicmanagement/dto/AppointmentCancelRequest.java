package com.clinicmanagement.dto;
import tools.jackson.databind.annotation.JsonDeserialize;

public record AppointmentCancelRequest(
        String reason,
        Long expectedVersion,
        String cancellationType,
        @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String expectedRefundAmountVnd,
        @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String expectedRetainedAmountVnd
) {
    public AppointmentCancelRequest(String reason,Long expectedVersion) {this(reason,expectedVersion,null,null,null);}
}
