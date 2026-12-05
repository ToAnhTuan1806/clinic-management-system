package com.clinicmanagement.dto;

import jakarta.validation.constraints.*;
import tools.jackson.databind.annotation.JsonDeserialize;

public record MedicalServicePatchRequest(
        @Pattern(regexp = CatalogValues.CODE_PATTERN) String code,
        @Size(min = 1, max = 120) String name,
        @Pattern(regexp = "[1-9][0-9]{0,18}")
        @JsonDeserialize(using = PrescriptionItemRequest.TextDeserializer.class) String specialtyId,
        @JsonDeserialize(using = MedicalServiceCreateRequest.MoneyDeserializer.class) String priceVnd,
        @JsonDeserialize(using = MedicalServiceCreateRequest.MoneyDeserializer.class) String depositVnd,
        @JsonDeserialize(using = PrescriptionItemRequest.IntegerDeserializer.class) Integer slotMinutes,
        Boolean isActive,
        @NotNull @PositiveOrZero @JsonDeserialize(using = MedicalRecordCompletionRequest.VersionDeserializer.class) Long expectedVersion) {
    public MedicalServicePatchRequest { code = CatalogValues.code(code); name = CatalogValues.trim(name); }
}
