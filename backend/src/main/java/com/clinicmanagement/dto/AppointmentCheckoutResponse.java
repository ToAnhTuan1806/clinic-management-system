package com.clinicmanagement.dto;

import com.clinicmanagement.entity.Appointment;
import java.time.Instant;

public record AppointmentCheckoutResponse(String appointmentId,String patientId,String doctorId,String scheduleId,
        String medicalServiceId,String serviceCode,String serviceName,String priceVnd,String depositVnd,int slotMinutes,
        Instant startAt,Instant endAt,String status,Instant holdExpiresAt,Instant serverNow,Long version) {
    public static AppointmentCheckoutResponse from(Appointment a,Instant now) {
        return new AppointmentCheckoutResponse(a.getId().toString(),a.getPatient().getId().toString(),a.getDoctor().getId().toString(),
                a.getSchedule().getId().toString(),a.getMedicalService().getId().toString(),a.getServiceCodeSnapshot(),a.getServiceNameSnapshot(),
                a.getPriceSnapshotVnd().toString(),a.getDepositSnapshotVnd().toString(),a.getSlotMinutesSnapshot(),a.getStartAt(),a.getEndAt(),
                a.getStatus().name(),a.getHoldExpiresAt(),now,a.getVersion());
    }
}
