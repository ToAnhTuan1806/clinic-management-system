package com.clinicmanagement.dto;

import jakarta.validation.constraints.*;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.core.JsonParser;
import tools.jackson.core.JsonToken;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.ValueDeserializer;

public record MedicalServiceCreateRequest(
        @NotBlank @Pattern(regexp = CatalogValues.CODE_PATTERN) String code,
        @NotBlank @Size(min = 1, max = 120) String name,
        @NotNull @Pattern(regexp = "[1-9][0-9]{0,18}")
        @JsonDeserialize(using = PrescriptionItemRequest.TextDeserializer.class) String specialtyId,
        @NotNull @JsonDeserialize(using = MedicalServiceCreateRequest.MoneyDeserializer.class) String priceVnd,
        @NotNull @JsonDeserialize(using = MedicalServiceCreateRequest.MoneyDeserializer.class) String depositVnd,
        @NotNull @JsonDeserialize(using = PrescriptionItemRequest.IntegerDeserializer.class) Integer slotMinutes,
        Boolean isActive) {
    public MedicalServiceCreateRequest { code = CatalogValues.code(code); name = CatalogValues.trim(name); }

    public static class MoneyDeserializer extends ValueDeserializer<String> {
        @Override public String deserialize(JsonParser parser, DeserializationContext context) {
            if (!parser.hasToken(JsonToken.VALUE_STRING))
                return context.reportInputMismatch(String.class, "Expected a canonical VND string.");
            String value = parser.getString();
            if (!value.matches("0|[1-9][0-9]{0,18}") || (value.length() == 19 && value.compareTo("9223372036854775807") > 0))
                return context.reportInputMismatch(String.class, "VND amount is outside the supported range.");
            return value;
        }
    }
}
