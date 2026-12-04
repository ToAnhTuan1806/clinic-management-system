package com.clinicmanagement.dto;
import jakarta.validation.constraints.*;
public record PaymentReconciliationRequest(@NotNull @PositiveOrZero Long expectedVersion) { }
