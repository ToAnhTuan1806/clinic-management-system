package com.clinicmanagement.dto;

import com.clinicmanagement.entity.Sex;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.PastOrPresent;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Positive;
import jakarta.validation.constraints.Size;
import java.time.LocalDate;

public record PatientCreateRequest(
        @Positive Long userId,
        @Pattern(regexp = CatalogValues.CODE_PATTERN) String patientCode,
        @NotBlank @Size(max = 120) String fullName,
        @PastOrPresent LocalDate dateOfBirth,
        Sex sex,
        @Size(max = 24) String phone,
        @Size(max = 255) String address,
        Boolean isActive,
        Boolean acknowledgeDuplicate
) {
    public PatientCreateRequest(
            Long userId,
            String patientCode,
            String fullName,
            LocalDate dateOfBirth,
            Sex sex,
            String phone,
            String address,
            Boolean isActive
    ) {
        this(userId, patientCode, fullName, dateOfBirth, sex, phone, address, isActive, Boolean.FALSE);
    }

    public PatientCreateRequest {
        patientCode = CatalogValues.optionalText(CatalogValues.code(patientCode));
        fullName = CatalogValues.trim(fullName);
        phone = CatalogValues.optionalText(phone);
        address = CatalogValues.optionalText(address);
        isActive = isActive == null ? Boolean.TRUE : isActive;
        acknowledgeDuplicate = Boolean.TRUE.equals(acknowledgeDuplicate);
    }
}
