package com.clinicmanagement.dto;

import jakarta.validation.constraints.*;
import java.time.Instant;
import tools.jackson.databind.annotation.JsonDeserialize;

public record AppointmentCheckoutRequest(
        @NotBlank @Pattern(regexp="[1-9][0-9]{0,18}") @JsonDeserialize(using=PrescriptionItemRequest.TextDeserializer.class) String medicalServiceId,
        @NotBlank @Pattern(regexp="[1-9][0-9]{0,18}") @JsonDeserialize(using=PrescriptionItemRequest.TextDeserializer.class) String scheduleId,
        @NotNull Instant startAt,
        @NotBlank @Size(max=64) String requestKey,
        @Size(max=500) String reason,
        @Pattern(regexp="[1-9][0-9]{0,18}") @JsonDeserialize(using=PrescriptionItemRequest.TextDeserializer.class) String patientId,
        @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String expectedPriceVnd,
        @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String expectedDepositVnd) {
    public AppointmentCheckoutRequest {
        requestKey=CatalogValues.trim(requestKey);reason=CatalogValues.trim(reason);
    }
}
