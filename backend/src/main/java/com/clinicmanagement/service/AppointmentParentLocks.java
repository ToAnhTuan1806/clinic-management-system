package com.clinicmanagement.service;

import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.*;
import jakarta.persistence.EntityManager;
import java.util.*;

final class AppointmentParentLocks {
    private AppointmentParentLocks() { }
    static void lock(EntityManager em, PatientRepository patients, UserRepository users, DoctorRepository doctors,
            Long patientId,Long doctorId,Long... extraUsers) {
        Patient patient=patients.findLocked(patientId).orElseThrow(ManagementException::missing);
        em.refresh(patient);
        var links=doctors.findLinks(doctorId).orElseThrow(ManagementException::missing);
        var ids=new TreeSet<Long>();ids.add(links.getUserId());
        if(patient.getUser()!=null) ids.add(patient.getUser().getId());
        for(Long id:extraUsers) if(id!=null) ids.add(id);
        for(Long id:ids) {
            User user=users.findLocked(id).orElseThrow(ManagementException::missing);
            em.refresh(user);
        }
        Doctor doctor=doctors.findLocked(doctorId).orElseThrow(ManagementException::missing);
        em.refresh(doctor);
    }
}
