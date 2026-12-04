package com.clinicmanagement.service;

import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.*;
import jakarta.persistence.EntityManager;
import java.util.List;
import org.springframework.stereotype.Component;

@Component
public class FinancialLocks {
    public record Context(Appointment appointment,PaymentRepository.Order payment,List<FinancialRepository.Receipt> receipts,FinancialRepository.Bill bill) { }
    private final AppointmentRepository appointments;
    private final MedicalServiceRepository services;
    private final SpecialtyRepository specialties;
    private final PatientRepository patients;
    private final UserRepository users;
    private final DoctorRepository doctors;
    private final DoctorScheduleRepository schedules;
    private final PaymentRepository payments;
    private final FinancialRepository finances;
    private final EntityManager em;
    public FinancialLocks(AppointmentRepository a,MedicalServiceRepository ms,SpecialtyRepository sp,PatientRepository p,
            UserRepository u,DoctorRepository d,DoctorScheduleRepository s,PaymentRepository pay,FinancialRepository f,EntityManager em) {
        appointments=a;services=ms;specialties=sp;patients=p;users=u;doctors=d;schedules=s;payments=pay;finances=f;this.em=em;
    }
    public Context appointment(long id,long actor) {
        var peek=appointments.findById(id).orElseThrow(ManagementException::missing);
        if(peek.isServiceBooking()) {
            long service=peek.getMedicalService().getId();
            specialties.findLocked(services.findSpecialtyId(service).orElseThrow(ManagementException::missing)).orElseThrow(ManagementException::missing);
            services.findLocked(service).orElseThrow(ManagementException::missing);
        }
        var links=appointments.findCheckoutLinks(id).orElseThrow(ManagementException::missing);
        AppointmentParentLocks.lock(em,patients,users,doctors,links.getPatientId(),links.getDoctorId(),actor,links.getCreatorId(),links.getOwnerId());
        var current=appointments.findCheckoutLinks(id).orElseThrow(ManagementException::missing);
        schedules.findLocked(current.getScheduleId()).orElseThrow(ManagementException::missing);
        // Refresh the pre-lock peek before Hibernate compares its version during pessimistic locking.
        em.refresh(peek);
        var a=appointments.findLockedForExamination(id).orElseThrow(ManagementException::missing);
        var payment=payments.byAppointment(id).map(p->payments.lock(p.id())).orElse(null);
        var receipts=finances.receipts(id);finances.lockReceipts(receipts);
        var bill=finances.appointmentBill(id).orElse(null);
        if(bill!=null) finances.lockBill(bill.id());
        return new Context(a,payment,receipts,bill);
    }
    public void receipt(FinancialRepository.Receipt r,long actor) {
        if(r.appointmentId()!=null) appointment(r.appointmentId(),actor);
        else {users.findLocked(actor).orElseThrow(ManagementException::missing);finances.lockReceipts(List.of(r));}
    }
}
