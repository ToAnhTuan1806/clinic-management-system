package com.clinicmanagement.dto;

import com.clinicmanagement.entity.MedicalService;

public record MedicalServiceResponse(String id, String code, String name, String specialtyId,
        String priceVnd, String depositVnd, int slotMinutes, boolean isActive, Long version) {
    public static MedicalServiceResponse from(MedicalService m) {
        return new MedicalServiceResponse(m.getId().toString(), m.getCode(), m.getName(), m.getSpecialty().getId().toString(),
                m.getPriceVnd().toString(), m.getDepositVnd().toString(), m.getSlotMinutes(), m.isActive(), m.getVersion());
    }
}
