package com.clinicmanagement.dto;

import jakarta.validation.constraints.*;
import tools.jackson.databind.annotation.JsonDeserialize;

public final class FinancialRequests {
    private FinancialRequests() { }
    public record Key(@NotBlank @Size(max=64) String requestKey) { }
    public record Version(@NotNull @PositiveOrZero Long expectedVersion) { }
    public record ManualRefund(@NotNull @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String amountVnd,
            @NotBlank String reason,@NotBlank @Size(max=64) String requestKey) { }
    public record Completion(@NotNull @PositiveOrZero Long expectedVersion,
            @NotBlank @Size(max=128) String transferReference,@NotBlank @Size(max=64) String requestKey) { }
    public record Review(@NotNull @PositiveOrZero Long expectedVersion,@NotBlank @Size(max=32) String reason) { }
    public record ManualReceipt(@NotNull @JsonDeserialize(using=MedicalServiceCreateRequest.MoneyDeserializer.class) String amountVnd,
            @NotBlank String method,@Size(max=128) String reference,@NotBlank @Size(max=64) String requestKey,
            @NotNull @PositiveOrZero Long expectedVersion) { }
}
