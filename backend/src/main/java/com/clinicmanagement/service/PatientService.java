package com.clinicmanagement.service;

import com.clinicmanagement.dto.PageResponse;
import com.clinicmanagement.dto.PatientCreateRequest;
import com.clinicmanagement.dto.PatientPatchRequest;
import com.clinicmanagement.dto.PatientResponse;
import com.clinicmanagement.entity.Patient;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.entity.User;
import com.clinicmanagement.entity.UserStatus;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.security.AuthenticatedUser;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Random;
import java.util.regex.Pattern;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
@PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST','DOCTOR','PATIENT')")
public class PatientService {
    static final String POSSIBLE_DUPLICATE_CODE = "POSSIBLE_DUPLICATE_PATIENT";
    private static final String POSSIBLE_DUPLICATE_DETAIL =
            "A patient record with matching identifying details already exists. Review the details or confirm to continue.";
    static final int DUPLICATE_SCAN_BATCH_SIZE = 200;
    private static final Pattern WHITESPACE_RUNS = Pattern.compile("[\\s\\u00A0]+");
    private static final Pattern PHONE_SEPARATORS = Pattern.compile("[\\s\\u00A0\\-./()\\u2013\\u2014]+");

    private final PatientRepository patients;
    private final UserRepository users;
    private final com.clinicmanagement.repository.AppointmentRepository appointments;
    private final Random random = new Random();

    public PatientService(PatientRepository patients, UserRepository users, com.clinicmanagement.repository.AppointmentRepository appointments) {
        this.patients = patients;
        this.users = users;
        this.appointments=appointments;
    }

    public PageResponse<PatientResponse> list(AuthenticatedUser viewer, String q, Boolean active, int page, int size) {
        if (viewer.role() != Role.ADMIN && viewer.role() != Role.RECEPTIONIST) {
            throw new AccessDeniedException("Access is denied.");
        }
        String like = CatalogQueries.like(q);
        Specification<Patient> search = (root, ignored, cb) -> cb.and(
                cb.or(
                        cb.like(cb.lower(root.get("patientCode")), like, '\\'),
                        cb.like(cb.lower(root.get("fullName")), like, '\\'),
                        cb.like(cb.lower(root.get("phone")), like, '\\')
                ),
                active == null ? cb.conjunction() : cb.equal(root.get("active"), active)
        );
        return PageResponse.from(patients.findAll(search, CatalogQueries.page(page, size, "patientCode"))
                .map(PatientResponse::from));
    }

    public PatientResponse get(AuthenticatedUser viewer, Long id) {
        if (viewer.role() == Role.DOCTOR) {
            throw new AccessDeniedException("Access is denied.");
        }
        Patient patient = patients.findById(id).orElseThrow(ManagementException::missing);
        if (viewer.role() == Role.PATIENT) {
            if (patient.getUser() == null || patient.getUser().getId() == null || !patient.getUser().getId().equals(viewer.id())) {
                throw ManagementException.missing();
            }
        }
        return PatientResponse.from(patient);
    }

    public PatientResponse getMePatientProfile(AuthenticatedUser viewer) {
        if (viewer.role() != Role.PATIENT) {
            throw new AccessDeniedException("Access is denied.");
        }
        Patient patient = patients.findByUserId(viewer.id()).orElseThrow(ManagementException::missing);
        return PatientResponse.from(patient);
    }

    @Transactional
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST')")
    public PatientResponse create(PatientCreateRequest request) {
        if (request.dateOfBirth() != null && request.dateOfBirth().isAfter(LocalDate.now())) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Date of birth cannot be in the future.");
        }
        if (request.fullName() == null || request.fullName().trim().isEmpty()) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Full name cannot be blank.");
        }

        String requestedCode = request.patientCode();
        if (requestedCode != null && !requestedCode.isBlank()) {
            if (patients.existsByPatientCode(requestedCode)) {
                throw ManagementException.conflict("PATIENT_CODE_EXISTS", "Patient code already exists.");
            }
        }

        User user = null;
        if (request.userId() != null) {
            user = users.findLocked(request.userId()).orElseThrow(ManagementException::missing);
            validateLinkedUser(user);
            if (patients.existsByUserId(user.getId())) {
                throw ManagementException.conflict("USER_ALREADY_LINKED", "User already has a patient profile.");
            }
        }

        if (!Boolean.TRUE.equals(request.acknowledgeDuplicate())) {
            rejectIfPossibleDuplicate(null, request.fullName(), request.dateOfBirth(), request.phone());
        }

        String code = (requestedCode != null && !requestedCode.isBlank()) ? requestedCode : generatePatientCode();
        Patient patient = new Patient(user, code, request.fullName(), request.dateOfBirth(), request.sex(),
                request.phone(), request.address(), request.isActive() == null || request.isActive());
        return save(patient);
    }

    @Transactional
    @PreAuthorize("hasAnyRole('ADMIN','RECEPTIONIST')")
    public PatientResponse patch(Long id, PatientPatchRequest request) {
        if (request.userId() == null && request.patientCode() == null && request.fullName() == null
                && request.dateOfBirth() == null && request.sex() == null && request.phone() == null
                && request.address() == null && request.isActive() == null) {
            throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "No fields to update.");
        }

        Patient patient = patients.findLocked(id).orElseThrow(ManagementException::missing);
        if(patient.isActive() && Boolean.FALSE.equals(request.isActive()) && appointments.existsByPatientIdAndStatus(id,com.clinicmanagement.entity.AppointmentStatus.AWAITING_PAYMENT))
            throw ManagementException.conflict("APPOINTMENT_CONFLICT","Patient has an unreleased payment hold.");

        String effectiveFullName = patient.getFullName();
        if (request.fullName() != null) {
            if (request.fullName().trim().isEmpty()) {
                throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Full name cannot be blank.");
            }
            effectiveFullName = request.fullName().trim();
        }

        LocalDate effectiveDateOfBirth = patient.getDateOfBirth();
        if (request.dateOfBirth() != null) {
            if (request.dateOfBirth().isAfter(LocalDate.now())) {
                throw new ManagementException(HttpStatus.BAD_REQUEST, "VALIDATION_FAILED", "Date of birth cannot be in the future.");
            }
            effectiveDateOfBirth = request.dateOfBirth();
        }

        String effectivePhone = request.phone() != null ? request.phone() : patient.getPhone();

        if (request.patientCode() != null && patients.existsByPatientCodeAndIdNot(request.patientCode(), id)) {
            throw ManagementException.conflict("PATIENT_CODE_EXISTS", "Patient code already exists.");
        }

        User linkedUser = null;
        if (request.userId() != null) {
            linkedUser = users.findLocked(request.userId()).orElseThrow(ManagementException::missing);
            validateLinkedUser(linkedUser);
            if (patients.existsByUserIdAndIdNot(linkedUser.getId(), id)) {
                throw ManagementException.conflict("USER_ALREADY_LINKED", "User already has a patient profile.");
            }
        }

        boolean identifyingChanged =
                !Objects.equals(normalizeFullName(patient.getFullName()), normalizeFullName(effectiveFullName))
                || !Objects.equals(patient.getDateOfBirth(), effectiveDateOfBirth)
                || !Objects.equals(normalizePhone(patient.getPhone()), normalizePhone(effectivePhone));
        if (identifyingChanged && !Boolean.TRUE.equals(request.acknowledgeDuplicate())) {
            rejectIfPossibleDuplicate(id, effectiveFullName, effectiveDateOfBirth, effectivePhone);
        }

        // Mutate managed entity only after all validation, hard conflict, and duplicate checks pass.
        if (request.fullName() != null) {
            patient.setFullName(effectiveFullName);
        }
        if (request.dateOfBirth() != null) {
            patient.setDateOfBirth(effectiveDateOfBirth);
        }
        if (request.sex() != null) {
            patient.setSex(request.sex());
        }
        if (request.phone() != null) {
            patient.setPhone(request.phone());
        }
        if (request.address() != null) {
            patient.setAddress(request.address());
        }
        if (request.isActive() != null) {
            patient.setActive(request.isActive());
        }
        if (request.patientCode() != null) {
            patient.setPatientCode(request.patientCode());
        }
        if (linkedUser != null) {
            patient.setUser(linkedUser);
        }

        return save(patient);
    }

    private void rejectIfPossibleDuplicate(Long excludeId, String fullName, LocalDate dateOfBirth, String phone) {
        if (dateOfBirth == null) {
            return;
        }
        String normalizedName = normalizeFullName(fullName);
        String normalizedPhone = normalizePhone(phone);
        if (normalizedName == null || normalizedPhone == null) {
            return;
        }

        long afterId = 0L;
        PageRequest batchPage = PageRequest.of(0, DUPLICATE_SCAN_BATCH_SIZE);
        while (true) {
            long previousAfterId = afterId;
            List<PatientRepository.DuplicateCandidate> batch =
                    patients.findDuplicateCandidates(dateOfBirth, afterId, batchPage);
            if (batch == null || batch.isEmpty()) {
                return;
            }
            for (PatientRepository.DuplicateCandidate candidate : batch) {
                Long candidateId = candidate.getId();
                if (candidateId != null && candidateId > afterId) {
                    afterId = candidateId;
                }
                if (excludeId != null && excludeId.equals(candidateId)) {
                    continue;
                }
                if (normalizedName.equals(normalizeFullName(candidate.getFullName()))
                        && normalizedPhone.equals(normalizePhone(candidate.getPhone()))) {
                    throw ManagementException.conflict(POSSIBLE_DUPLICATE_CODE, POSSIBLE_DUPLICATE_DETAIL);
                }
            }
            if (batch.size() < DUPLICATE_SCAN_BATCH_SIZE || afterId <= previousAfterId) {
                return;
            }
        }
    }

    static String normalizeFullName(String raw) {
        if (raw == null) {
            return null;
        }
        String stripped = raw.strip();
        if (stripped.isEmpty()) {
            return null;
        }
        String collapsed = WHITESPACE_RUNS.matcher(stripped).replaceAll(" ");
        return Normalizer.normalize(collapsed, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
    }

    static String normalizePhone(String raw) {
        if (raw == null) {
            return null;
        }
        String stripped = PHONE_SEPARATORS.matcher(raw.strip()).replaceAll("");
        return stripped.isEmpty() ? null : stripped;
    }

    private void validateLinkedUser(User user) {
        if (user.getRole() != Role.PATIENT) {
            throw ManagementException.conflict("USER_NOT_ELIGIBLE", "Linked user must have role PATIENT.");
        }
        if (user.getStatus() != UserStatus.ACTIVE) {
            throw ManagementException.conflict("USER_NOT_ACTIVE", "Linked user must be active.");
        }
    }

    private String generatePatientCode() {
        for (int i = 0; i < 20; i++) {
            String candidate = "PAT" + (100000 + random.nextInt(900000));
            if (!patients.existsByPatientCode(candidate)) {
                return candidate;
            }
        }
        return "PAT" + System.currentTimeMillis();
    }

    private PatientResponse save(Patient patient) {
        try {
            return PatientResponse.from(patients.saveAndFlush(patient));
        } catch (DataIntegrityViolationException exception) {
            throw ManagementException.conflict("PATIENT_CONFLICT", "Patient conflicts with existing data.");
        }
    }
}
