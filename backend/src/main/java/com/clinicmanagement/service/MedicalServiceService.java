package com.clinicmanagement.service;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.security.AuthenticatedUser;
import jakarta.persistence.EntityManager;
import java.util.*;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
@Transactional(readOnly = true)
@PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','DOCTOR','PATIENT')")
public class MedicalServiceService {
    private final MedicalServiceRepository services;
    private final SpecialtyRepository specialties;
    private final EntityManager em;
    public MedicalServiceService(MedicalServiceRepository services, SpecialtyRepository specialties, EntityManager em) {
        this.services = services; this.specialties = specialties; this.em = em;
    }
    public PageResponse<MedicalServiceResponse> list(AuthenticatedUser viewer, String q, Long specialtyId, Boolean active, int page, int size) {
        boolean restricted = restricted(viewer);
        if (restricted && Boolean.FALSE.equals(active)) throw new AccessDeniedException("Access is denied.");
        if (specialtyId != null && specialtyId <= 0) throw invalid();
        String like = CatalogQueries.like(q);
        Specification<MedicalService> query = (r, ignored, cb) -> cb.and(
                cb.or(cb.like(cb.lower(r.get("code")), like, '\\'), cb.like(cb.lower(r.get("name")), like, '\\')),
                specialtyId == null ? cb.conjunction() : cb.equal(r.get("specialty").get("id"), specialtyId),
                restricted || active != null ? cb.equal(r.get("active"), restricted || active) : cb.conjunction());
        return PageResponse.from(services.findAll(query, CatalogQueries.page(page,size,"code")).map(MedicalServiceResponse::from));
    }
    public MedicalServiceResponse get(AuthenticatedUser viewer, Long id) {
        var m = services.findById(id).orElseThrow(ManagementException::missing);
        if (restricted(viewer) && !m.isActive()) throw ManagementException.missing();
        return MedicalServiceResponse.from(m);
    }
    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public MedicalServiceResponse create(MedicalServiceCreateRequest r) {
        Specialty s = specialties.findLocked(id(r.specialtyId())).orElseThrow(ManagementException::missing);
        boolean active = r.isActive() == null || r.isActive();
        long price = money(r.priceVnd()), deposit = money(r.depositVnd());
        validate(r.code(), r.name(), price, deposit, r.slotMinutes(), active, s);
        unique(r.code(),0L);
        return save(new MedicalService(r.code(),r.name(),s,price,deposit,r.slotMinutes(),active));
    }
    @Transactional(isolation = Isolation.READ_COMMITTED)
    @PreAuthorize("hasRole('ADMIN')")
    public MedicalServiceResponse patch(Long id, MedicalServicePatchRequest r) {
        if (r.expectedVersion() == null || r.expectedVersion() < 0 ||
                (r.code()==null && r.name()==null && r.specialtyId()==null && r.priceVnd()==null && r.depositVnd()==null && r.slotMinutes()==null && r.isActive()==null)) throw invalid();
        Long original = services.findSpecialtyId(id).orElseThrow(ManagementException::missing);
        Long target = r.specialtyId()==null ? original : id(r.specialtyId());
        Map<Long,Specialty> locked = new HashMap<>();
        for (Long key : new TreeSet<>(List.of(original,target)))
            locked.put(key,specialties.findLocked(key).orElseThrow(ManagementException::missing));
        var m = services.findLocked(id).orElseThrow(ManagementException::missing);
        em.refresh(m);
        if (!m.getSpecialty().getId().equals(original) || !m.getVersion().equals(r.expectedVersion()))
            throw ManagementException.conflict("VERSION_CONFLICT","The service changed; reload and retry.");
        String code = r.code()==null ? m.getCode() : r.code(), name = r.name()==null ? m.getName() : r.name();
        long price = r.priceVnd()==null ? m.getPriceVnd() : money(r.priceVnd());
        long deposit = r.depositVnd()==null ? m.getDepositVnd() : money(r.depositVnd());
        int slot = r.slotMinutes()==null ? m.getSlotMinutes() : r.slotMinutes();
        boolean active = r.isActive()==null ? m.isActive() : r.isActive();
        validate(code,name,price,deposit,slot,active,locked.get(target));
        unique(code,id);
        m.update(code,name,locked.get(target),price,deposit,slot,active);
        return save(m);
    }
    private static boolean restricted(AuthenticatedUser u) { return u.role()==Role.DOCTOR || u.role()==Role.PATIENT; }
    private static Long id(String raw) {
        try { if (raw==null || !raw.matches("[1-9][0-9]{0,18}")) throw invalid(); return Long.valueOf(raw); }
        catch (NumberFormatException e) { throw invalid(); }
    }
    private static long money(String raw) {
        if (raw==null || !raw.matches("0|[1-9][0-9]{0,18}")) throw invalid();
        try { return Long.parseLong(raw); } catch (NumberFormatException e) { throw invalid(); }
    }
    private static void validate(String code,String name,long price,long deposit,Integer slot,boolean active,Specialty s) {
        if (code==null || !code.matches(CatalogValues.CODE_PATTERN) || name==null || name.isBlank() || name.length()>120 ||
                price<0 || deposit<0 || deposit>price || slot==null || !Set.of(15,30,60).contains(slot)) throw invalid();
        if (active && !s.isActive()) throw ManagementException.conflict("SPECIALTY_INACTIVE","Specialty is inactive.");
    }
    private void unique(String code,Long excluded) {
        if (services.existsByCodeAndIdNot(code,excluded)) throw ManagementException.conflict("MEDICAL_SERVICE_CODE_EXISTS","Service code already exists.");
    }
    private MedicalServiceResponse save(MedicalService m) {
        try { return MedicalServiceResponse.from(services.saveAndFlush(m)); }
        catch (DataIntegrityViolationException e) {
            // Constraint identity only; never return SQL values or classify every integrity error as duplicate code.
            Throwable cause=e;
            while (cause!=null) {
                if (cause instanceof org.hibernate.exception.ConstraintViolationException c &&
                        c.getConstraintName() != null &&
                        ("uk_medical_services_code".equalsIgnoreCase(c.getConstraintName()) || c.getConstraintName().endsWith(".uk_medical_services_code")))
                    throw ManagementException.conflict("MEDICAL_SERVICE_CODE_EXISTS","Service code already exists.");
                cause=cause.getCause();
            }
            throw ManagementException.conflict("MEDICAL_SERVICE_CONFLICT","Service conflicts with existing data.");
        }
    }
    private static ManagementException invalid() { return new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid medical service values."); }
}
