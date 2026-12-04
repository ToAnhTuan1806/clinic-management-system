package com.clinicmanagement.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

import com.clinicmanagement.dto.PatientCreateRequest;
import com.clinicmanagement.dto.PatientPatchRequest;
import com.clinicmanagement.entity.Patient;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.entity.Sex;
import com.clinicmanagement.entity.User;
import com.clinicmanagement.entity.UserStatus;
import com.clinicmanagement.exception.ManagementException;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.security.AuthenticatedUser;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.security.access.AccessDeniedException;

class PatientServiceTest {
    private final PatientRepository patients = mock(PatientRepository.class);
    private final UserRepository users = mock(UserRepository.class);
    private final PatientService service = new PatientService(patients, users, mock(com.clinicmanagement.repository.AppointmentRepository.class));

    @Test
    void doctorCannotAccessPatientList() {
        AuthenticatedUser doctor = new AuthenticatedUser(2L, "doc@test.com", "Doctor", Role.DOCTOR, UserStatus.ACTIVE);
        assertThrows(AccessDeniedException.class, () -> service.list(doctor, "", null, 0, 10));
    }

    @Test
    void patientCannotAccessPatientList() {
        AuthenticatedUser patient = new AuthenticatedUser(3L, "pat@test.com", "Patient", Role.PATIENT, UserStatus.ACTIVE);
        assertThrows(AccessDeniedException.class, () -> service.list(patient, "", null, 0, 10));
    }

    @Test
    void doctorCannotGetPatientByIdWithoutAssignment() {
        AuthenticatedUser doctor = new AuthenticatedUser(2L, "doc@test.com", "Doctor", Role.DOCTOR, UserStatus.ACTIVE);
        assertThrows(AccessDeniedException.class, () -> service.get(doctor, 100L));
    }

    @Test
    void patientCannotViewOtherPatientProfile() {
        AuthenticatedUser patient = new AuthenticatedUser(3L, "pat@test.com", "Patient", Role.PATIENT, UserStatus.ACTIVE);
        User otherUser = User.registerPatient("other@test.com", "hash", "Other");
        Patient otherPatient = new Patient(otherUser, "PT_OTHER", "Other", null, Sex.FEMALE, null, null, true);
        when(patients.findById(100L)).thenReturn(Optional.of(otherPatient));

        ManagementException ex = assertThrows(ManagementException.class, () -> service.get(patient, 100L));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.NOT_FOUND);
    }

    @Test
    void createRejectsFutureBirthDate() {
        PatientCreateRequest req = new PatientCreateRequest(null, "PT_01", "Future Person",
                LocalDate.now().plusDays(2), Sex.MALE, "0912345678", "Addr", true);
        ManagementException ex = assertThrows(ManagementException.class, () -> service.create(req));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(ex.getCode()).isEqualTo("VALIDATION_FAILED");
    }

    @Test
    void createRejectsDuplicateCode() {
        when(patients.existsByPatientCode("PT_EXISTS")).thenReturn(true);
        PatientCreateRequest req = new PatientCreateRequest(null, "PT_EXISTS", "Dup Person",
                LocalDate.now().minusYears(20), Sex.MALE, "0912345678", "Addr", true);
        ManagementException ex = assertThrows(ManagementException.class, () -> service.create(req));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(ex.getCode()).isEqualTo("PATIENT_CODE_EXISTS");
    }

    @Test
    void patchRejectsEmptyUpdate() {
        PatientPatchRequest req = new PatientPatchRequest(null, null, null, null, null, null, null, null);
        ManagementException ex = assertThrows(ManagementException.class, () -> service.patch(1L, req));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(ex.getCode()).isEqualTo("VALIDATION_FAILED");
    }

    @Test
    void patchRejectsAcknowledgeDuplicateWithoutUpdatableFields() {
        PatientPatchRequest req = new PatientPatchRequest(null, null, null, null, null, null, null, null, true);
        ManagementException ex = assertThrows(ManagementException.class, () -> service.patch(1L, req));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(ex.getCode()).isEqualTo("VALIDATION_FAILED");
    }

    @Test
    void normalizesNameWithWhitespaceUnicodeNfcAndVietnameseDiacritics() {
        String nfd = Normalizer.normalize("  NGUYỄN   VĂN\tAN  ", Normalizer.Form.NFD);
        String nfc = "nguyễn văn an";
        assertThat(PatientService.normalizeFullName(nfd)).isEqualTo(nfc);
        assertThat(PatientService.normalizeFullName("  Nguyễn\u00A0Văn  An ")).isEqualTo(nfc);
        // Preserves Vietnamese diacritics: unaccented name does not equal accented name.
        assertThat(PatientService.normalizeFullName("Nguyen Van An")).isNotEqualTo(nfc);
        assertThat(PatientService.normalizeFullName("Đặng Thị Ánh")).isEqualTo("đặng thị ánh");
        assertThat(PatientService.normalizeFullName("   ")).isNull();
    }

    @Test
    void normalizesPhoneByRemovingCommonSeparatorsWithoutGuessingCountryCode() {
        assertThat(PatientService.normalizePhone("0912 345-678")).isEqualTo("0912345678");
        assertThat(PatientService.normalizePhone("(091) 234.5678")).isEqualTo("0912345678");
        assertThat(PatientService.normalizePhone("0912/345\u2013678")).isEqualTo("0912345678");
        assertThat(PatientService.normalizePhone("+84 912-345-678")).isEqualTo("+84912345678");
        assertThat(PatientService.normalizePhone("+84 912-345-678"))
                .isNotEqualTo(PatientService.normalizePhone("0912345678"));
        assertThat(PatientService.normalizePhone("---")).isNull();
        assertThat(PatientService.normalizePhone("   ")).isNull();
    }

    @Test
    void duplicateScanPaginatesAcrossMultipleBatchesWithoutArbitraryLimit() {
        LocalDate dob = LocalDate.of(1990, 5, 15);
        List<PatientRepository.DuplicateCandidate> firstBatch = new ArrayList<>();
        for (long i = 1; i <= PatientService.DUPLICATE_SCAN_BATCH_SIZE; i++) {
            firstBatch.add(candidate(i, "Khác " + i, "0900000" + i));
        }
        List<PatientRepository.DuplicateCandidate> secondBatch = List.of(
                candidate(PatientService.DUPLICATE_SCAN_BATCH_SIZE + 5L, "Nguyễn Văn An", "0912-345-678")
        );

        when(patients.findDuplicateCandidates(eq(dob), eq(0L), any(Pageable.class))).thenReturn(firstBatch);
        when(patients.findDuplicateCandidates(eq(dob), eq((long) PatientService.DUPLICATE_SCAN_BATCH_SIZE),
                any(Pageable.class))).thenReturn(secondBatch);

        PatientCreateRequest req = new PatientCreateRequest(null, "PT_BATCH", "  nguyễn   văn an ",
                dob, Sex.MALE, "0912 345 678", "Addr", true);

        ManagementException ex = assertThrows(ManagementException.class, () -> service.create(req));
        assertThat(ex.getStatus()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(ex.getCode()).isEqualTo(PatientService.POSSIBLE_DUPLICATE_CODE);
        verify(patients, never()).saveAndFlush(any());
    }

    @Test
    void createSkipsDuplicateQueryWhenMissingPhoneOrDateOfBirth() {
        when(patients.saveAndFlush(any(Patient.class))).thenAnswer(inv -> inv.getArgument(0));
        service.create(new PatientCreateRequest(null, "PT_NODOB", "Nguyễn Văn An",
                null, Sex.MALE, "0912345678", null, true));
        service.create(new PatientCreateRequest(null, "PT_NOPHONE", "Nguyễn Văn An",
                LocalDate.of(1990, 5, 15), Sex.MALE, "   ", null, true));
        service.create(new PatientCreateRequest(null, "PT_SEPONLY", "Nguyễn Văn An",
                LocalDate.of(1990, 5, 15), Sex.MALE, "---", null, true));
        verify(patients, never()).findDuplicateCandidates(any(), any(), any());
    }

    private static PatientRepository.DuplicateCandidate candidate(Long id, String fullName, String phone) {
        return new PatientRepository.DuplicateCandidate() {
            @Override public Long getId() { return id; }
            @Override public String getFullName() { return fullName; }
            @Override public String getPhone() { return phone; }
        };
    }
}
