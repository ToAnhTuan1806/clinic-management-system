package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.entity.*;
import com.clinicmanagement.repository.*;
import com.clinicmanagement.service.AppointmentService;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@org.springframework.test.context.TestPropertySource(properties = "clinic.checkout.expiration.enabled=false")
@ExtendWith(OutputCaptureExtension.class)
abstract class AppointmentHttpTestSupport extends TestSecurityProperties {
    @LocalServerPort
    private int port;
    @Autowired
    private ObjectMapper mapper;
    @Autowired
    private UserRepository users;
    @Autowired
    private SpecialtyRepository specialties;
    @Autowired
    private DoctorRepository doctors;
    @Autowired
    private PatientRepository patients;
    @Autowired
    private DoctorScheduleRepository schedules;
    @Autowired
    private AppointmentRepository appointments;
    @Autowired
    private MedicalServiceRepository medicalServices;
    @Autowired
    private PasswordEncoder passwords;
    @Autowired
    private DataSource dataSource;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private NotificationRepository notificationRepository;

    private final Map<Role, User> actors = new EnumMap<>(Role.class);
    private final Map<Role, String> tokens = new EnumMap<>(Role.class);
    private final List<String> secrets = new ArrayList<>();
    private String password;
    private String hash;

    private Specialty specialty;
    private Doctor mainDoctor;
    private Doctor secondDoctor;
    private Patient mainPatient;
    private Patient secondPatient;
    private DoctorSchedule mainSchedule;

    @BeforeEach
    void prepare() throws Exception {
        try (var connection = dataSource.getConnection()) {
            if (!"H2".equals(connection.getMetaData().getDatabaseProductName())) {
                MySqlTestDatabase.requireIsolatedUrl(connection.getMetaData().getURL());
            }
        }
        jdbc.execute("DELETE FROM audit_logs");
        jdbc.execute("DELETE FROM notifications");
        jdbc.execute("DELETE FROM prescription_items");
        jdbc.execute("DELETE FROM prescriptions");
        jdbc.execute("DELETE FROM medical_records");
        jdbc.execute("DELETE FROM appointments");
        jdbc.execute("DELETE FROM doctor_schedules");
        medicalServices.deleteAll();
        patients.deleteAll();
        doctors.deleteAll();
        specialties.deleteAll();
        users.deleteAll();
        actors.clear();
        tokens.clear();
        secrets.clear();
        password = UUID.randomUUID().toString();
        hash = passwords.encode(password);
        secrets.add(password);
        secrets.add(hash);

        for (Role role : Role.values()) {
            actors.put(role, seed(role, "User " + role));
        }

        specialty = specialties.saveAndFlush(new Specialty("CARD", "Cardiology", "Heart care", true));
        mainDoctor = doctors.saveAndFlush(new Doctor(actors.get(Role.DOCTOR), specialty, "DOC-01", "LIC-01", "Bio", true));

        User doctorUser2 = seed(Role.DOCTOR, "Doctor Beta");
        secondDoctor = doctors.saveAndFlush(new Doctor(doctorUser2, specialty, "DOC-02", "LIC-02", "Bio Beta", true));

        mainPatient = patients.saveAndFlush(new Patient(actors.get(Role.PATIENT), "PAT-001", "Main Patient",
                LocalDate.of(1990, 1, 1), Sex.MALE, "0901234567", "Hanoi", true));

        User patientUser2 = seed(Role.PATIENT, "Second Patient");
        secondPatient = patients.saveAndFlush(new Patient(patientUser2, "PAT-002", "Second Patient",
                LocalDate.of(1992, 2, 2), Sex.FEMALE, "0909998888", "Danang", true));

        Instant start = futureTime(3, 8, 0);
        Instant end = futureTime(3, 12, 0);
        LocalDate workDate = start.atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toLocalDate();
        mainSchedule = schedules.saveAndFlush(new DoctorSchedule(mainDoctor, workDate, start, end, 30, ScheduleStatus.ACTIVE));
    }

    @AfterEach
    void noCredentialOutput(CapturedOutput output) {
        for (String secret : secrets) {
            assertThat(output.getAll().contains(secret)).as("credential must not be logged").isFalse();
        }
    }

    private static final String RECORDS = "/api/v1/medical-records";

    @Test
    void d10MedicalRecordLifecycleAndVisibility(CapturedOutput output) throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String patient = token(Role.PATIENT);
        String otherDoctor = tokenForUser(secondDoctor.getUser());
        String otherPatient = tokenForUser(secondPatient.getUser());
        String createBody = d10CreateBody(appointment);
        String lookup = RECORDS + "/by-appointment/" + appointment.getId();
        assertThat(send("GET", lookup, null, null).statusCode()).isEqualTo(401);
        assertThat(send("GET", lookup, null, doctor).statusCode()).isEqualTo(404);
        assertThat(send("GET", RECORDS + "/by-appointment/0", null, doctor).statusCode()).isEqualTo(400);
        assertThat(send("POST", RECORDS, mapper.writeValueAsString(Map.of(
                "appointmentId", appointment.getId().toString(), "symptoms", "Synthetic")), doctor)
                .statusCode()).isEqualTo(400);
        assertThat(send("POST", RECORDS, createBody, null).statusCode()).isEqualTo(401);
        assertThat(send("POST", RECORDS, createBody, patient).statusCode()).isEqualTo(403);
        assertThat(send("POST", RECORDS, createBody, otherDoctor).statusCode()).isEqualTo(404);
        var created = send("POST", RECORDS, createBody, doctor);
        assertThat(created.statusCode()).isEqualTo(201);
        var draft = mapper.readTree(created.body()).path("data");
        assertThat(draft.path("id").isString()).isTrue();
        assertThat(draft.path("appointmentId").asText()).isEqualTo(appointment.getId().toString());
        assertThat(draft.path("status").asText()).isEqualTo("IN_PROGRESS");
        assertThat(draft.path("version").asLong()).isZero();
        assertThat(draft.path("createdAt").asText()).endsWith("Z");
        String path = RECORDS + "/" + draft.path("id").asText();
        assertThat(created.headers().firstValue("Location")).contains(path);
        var reloaded = send("GET", lookup, null, doctor);
        assertThat(reloaded.statusCode()).isEqualTo(200);
        assertThat(reloaded.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(mapper.readTree(reloaded.body()).path("data")).isEqualTo(draft);
        assertThat(send("GET", lookup, null, patient).statusCode()).isEqualTo(404);
        assertThat(send("GET", lookup, null, otherDoctor).statusCode()).isEqualTo(404);
        assertThat(send("GET", path, null, patient).statusCode()).isEqualTo(404);
        assertThat(send("GET", path, null, otherDoctor).statusCode()).isEqualTo(404);
        assertThat(send("PATCH", path, "{\"expectedVersion\":0,\"notes\":\"test\"}", otherDoctor)
                .statusCode()).isEqualTo(404);
        assertThat(send("POST", path + "/completion", "{\"expectedVersion\":0}", doctor).statusCode()).isEqualTo(400);
        assertThat(appointments.findById(appointment.getId()).orElseThrow().getStatus())
                .isEqualTo(AppointmentStatus.IN_PROGRESS);

        String marker = "synthetic-clinical-" + UUID.randomUUID();
        String content = mapper.writeValueAsString(Map.of("expectedVersion", 0, "symptoms", marker,
                "diagnosis", "Synthetic diagnosis", "notes", "Draft note", "conclusion", "Synthetic conclusion"));
        var patched = send("PATCH", path, content, doctor);
        assertThat(patched.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(patched.body()).path("data").path("version").asLong()).isEqualTo(1);
        for (var role : List.of(Role.ADMIN, Role.RECEPTIONIST)) {
            var response = send("GET", path, null, token(role));
            assertThat(response.statusCode()).isEqualTo(200);
            var metadata = mapper.readTree(response.body()).path("data");
            for (String field : List.of("symptoms", "diagnosis", "notes", "conclusion")) {
                assertThat(metadata.has(field)).isFalse();
            }
            assertThat(response.body().contains(marker)).isFalse();
            var lookupResponse = send("GET", lookup, null, token(role));
            assertThat(lookupResponse.statusCode()).isEqualTo(200);
            assertThat(mapper.readTree(lookupResponse.body()).path("data")).isEqualTo(metadata);
            assertThat(send("POST", path + "/completion", "{\"expectedVersion\":1}", token(role))
                    .statusCode()).isEqualTo(403);
        }
        var invalid = send("PATCH", path, mapper.writeValueAsString(Map.of(
                "expectedVersion", 1, "symptoms", marker.repeat(500))), doctor);
        assertThat(invalid.statusCode()).isEqualTo(400);
        assertThat(invalid.body().contains(marker)).isFalse();
        var cleared = send("PATCH", path,
                "{\"expectedVersion\":1,\"symptoms\":null,\"notes\":\"   \"}", doctor);
        assertThat(cleared.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(cleared.body()).path("data").path("notes").isNull()).isTrue();
        assertThat(send("PATCH", path, content, doctor).statusCode()).isEqualTo(409);
        var completed = send("POST", path + "/completion", "{\"expectedVersion\":2}", doctor);
        assertThat(completed.statusCode()).isEqualTo(200);
        var finalRecord = mapper.readTree(completed.body()).path("data");
        assertThat(finalRecord.path("status").asText()).isEqualTo("COMPLETED");
        assertThat(finalRecord.path("version").asLong()).isEqualTo(3);
        assertThat(finalRecord.path("completedBy").asText()).isEqualTo(actors.get(Role.DOCTOR).getId().toString());
        assertThat(finalRecord.path("completedAt").asText()).endsWith("Z");
        var own = send("GET", path, null, patient);
        assertThat(own.statusCode()).isEqualTo(404);
        assertThat(send("GET", lookup, null, patient).statusCode()).isEqualTo(404);
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":3}", doctor).statusCode()).isEqualTo(200);
        finalRecord = mapper.readTree(send("GET", path, null, doctor).body()).path("data");
        own = send("GET", path, null, patient);
        assertThat(own.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(own.body()).path("data").path("symptoms").asText().equals(marker)).isTrue();
        assertThat(mapper.readTree(send("GET", lookup, null, patient).body()).path("data")).isEqualTo(finalRecord);
        assertThat(send("GET", lookup, null, otherPatient).statusCode()).isEqualTo(404);
        assertThat(send("GET", path, null, otherPatient).statusCode()).isEqualTo(404);
        assertThat(send("PATCH", path, "{\"expectedVersion\":3,\"notes\":\"test\"}", doctor)
                .statusCode()).isEqualTo(409);
        assertThat(output.getAll().contains(marker)).isFalse();
    }

    @Test
    void d10CreateRequiresCheckInAndConcurrentCreatesProduceOneDraft() throws Exception {
        String doctor = token(Role.DOCTOR);
        var confirmed = d10Appointment(AppointmentStatus.CONFIRMED);
        assertThat(send("POST", RECORDS, d10CreateBody(confirmed), doctor).statusCode()).isEqualTo(409);
        jdbc.update("UPDATE appointments SET status = 'CHECKED_IN' WHERE id = ?", confirmed.getId());
        assertThat(d10Race("POST", RECORDS, d10CreateBody(confirmed), doctor)).containsExactlyInAnyOrder(201, 409);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM medical_records", Long.class)).isEqualTo(1L);
    }

    @Test
    void d10ConcurrentCompletionRecordsOneTransition() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String path = d10PreparedRecord(appointment, doctor);
        assertThat(send("PATCH", path, "{\"expectedVersion\":1.5,\"notes\":\"Draft\"}", doctor).statusCode())
                .isEqualTo(400);
        assertThat(send("POST", path + "/completion", "{\"expectedVersion\":\"1\"}", doctor).statusCode())
                .isEqualTo(400);
        assertThat(d10Race("PATCH", path, "{\"expectedVersion\":1,\"notes\":\"Draft\"}", doctor))
                .containsExactlyInAnyOrder(200, 409);
        assertThat(d10Race("POST", path + "/completion", "{\"expectedVersion\":2}", doctor))
                .containsExactlyInAnyOrder(200, 409);
        var finalRecord = mapper.readTree(send("GET", path, null, doctor).body()).path("data");
        assertThat(finalRecord.path("version").asLong()).isEqualTo(3);
        assertThat(finalRecord.path("status").asText()).isEqualTo("COMPLETED");
    }

    @Test
    void d10DatabaseWriteFailuresRollbackBothLifecycleTransitions() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        jdbc.execute("ALTER TABLE medical_records ADD CONSTRAINT d10_test_reject CHECK (version < 0)");
        try {
            assertThat(send("POST", RECORDS, d10CreateBody(appointment), doctor).statusCode()).isEqualTo(409);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM medical_records", Long.class)).isZero();
            assertThat(appointments.findById(appointment.getId()).orElseThrow().getStatus())
                    .isEqualTo(AppointmentStatus.CHECKED_IN);
        } finally {
            jdbc.execute("ALTER TABLE medical_records DROP CONSTRAINT d10_test_reject");
        }
        String path = d10PreparedRecord(appointment, doctor);
        jdbc.execute("ALTER TABLE medical_records ADD CONSTRAINT d10_test_reject CHECK (completed_at IS NULL)");
        try {
            assertThat(send("POST", path + "/completion", "{\"expectedVersion\":1}", doctor)
                    .statusCode()).isEqualTo(409);
            var draft = mapper.readTree(send("GET", path, null, doctor).body()).path("data");
            assertThat(draft.path("status").asText()).isEqualTo("IN_PROGRESS");
            assertThat(draft.path("version").asLong()).isEqualTo(1);
            assertThat(draft.path("completedAt").isNull()).isTrue();
            assertThat(draft.path("completedBy").isNull()).isTrue();
        } finally {
            jdbc.execute("ALTER TABLE medical_records DROP CONSTRAINT d10_test_reject");
        }
    }

    private Appointment d10Appointment(AppointmentStatus status) {
        Instant start = mainSchedule.getStartAt();
        return appointments.saveAndFlush(new Appointment("D10-TEST", mainPatient, mainDoctor, mainSchedule,
                actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(), "a".repeat(64),
                start, start.plusSeconds(1800), status, null));
    }

    @Test
    void d11ReleaseChecksOwnershipVersionsAndIsIdempotent() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String path = d10PreparedRecord(appointment, doctor);
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":1}", doctor).statusCode()).isEqualTo(409);
        assertThat(send("POST", path + "/completion", "{\"expectedVersion\":1}", doctor).statusCode()).isEqualTo(200);
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":2}", null).statusCode()).isEqualTo(401);
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST, Role.PATIENT)) {
            assertThat(send("POST", path + "/release", "{\"expectedVersion\":2}", token(role)).statusCode()).isEqualTo(403);
        }
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":2}",
                tokenForUser(secondDoctor.getUser())).statusCode()).isEqualTo(404);
        assertThat(send("POST", path + "/release", "{}", doctor).statusCode()).isEqualTo(400);
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":1}", doctor).statusCode()).isEqualTo(409);
        assertThat(d10Race("POST", path + "/release", "{\"expectedVersion\":2}", doctor))
                .containsExactlyInAnyOrder(200, 409);
        var released = send("POST", path + "/release", "{\"expectedVersion\":3}", doctor);
        assertThat(released.statusCode()).isEqualTo(200);
        var data = mapper.readTree(released.body()).path("data");
        assertThat(data.path("version").asLong()).isEqualTo(3);
        assertThat(data.path("releasedAt").asText()).endsWith("Z");
        assertThat(data.path("releasedBy").asText()).isEqualTo(actors.get(Role.DOCTOR).getId().toString());
        assertThat(send("POST", path + "/release", "{\"expectedVersion\":2}", doctor).statusCode()).isEqualTo(409);
    }

    @Test
    void d11HistoryFiltersBeforePaginationAndHasStableOrdering() throws Exception {
        List<Long> ids = new ArrayList<>();
        Instant now = Instant.now().minusSeconds(60);
        for (int i = 0; i < 5; i++) {
            Instant start = mainSchedule.getStartAt().plusSeconds(i * 1800L);
            var appointment = appointments.saveAndFlush(new Appointment("HISTORY-" + i, mainPatient,
                    mainDoctor, mainSchedule, actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(),
                    "a".repeat(64), start, start.plusSeconds(1800), AppointmentStatus.COMPLETED, null));
            jdbc.update("""
                    INSERT INTO medical_records(appointment_id,created_by,completed_by,completed_at,
                    created_at,updated_at,version,symptoms,diagnosis,conclusion)
                    VALUES(?,?,?,?,?,?,0,'Synthetic symptom','Synthetic diagnosis','Synthetic conclusion')
                    """, appointment.getId(), actors.get(Role.DOCTOR).getId(), actors.get(Role.DOCTOR).getId(),
                    java.sql.Timestamp.from(now), java.sql.Timestamp.from(now.minusSeconds(60)),
                    java.sql.Timestamp.from(now));
            Long id = jdbc.queryForObject("SELECT id FROM medical_records WHERE appointment_id=?", Long.class, appointment.getId());
            ids.add(id);
            if (i % 2 == 0) {
                assertThat(send("POST", RECORDS + "/" + id + "/release", "{\"expectedVersion\":0}", token(Role.DOCTOR))
                        .statusCode()).isEqualTo(200);
            }
        }
        String path = "/api/v1/patients/" + mainPatient.getId() + "/medical-history";
        assertThat(send("GET", path, null, null).statusCode()).isEqualTo(401);
        assertThat(send("GET", path, null, tokenForUser(secondPatient.getUser())).statusCode()).isEqualTo(404);
        assertThat(send("GET", path, null, tokenForUser(secondDoctor.getUser())).statusCode()).isEqualTo(404);
        assertThat(send("GET", path + "?size=101", null, token(Role.ADMIN)).statusCode()).isEqualTo(400);
        for (Role role : Role.values()) {
            var response = send("GET", path + "?size=2", null, token(role));
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
            var data = mapper.readTree(response.body()).path("data");
            assertThat(data.path("totalElements").asInt()).isEqualTo(role == Role.PATIENT ? 3 : 5);
            assertThat(data.path("items").get(0).path("id").asText()).isEqualTo(ids.get(4).toString());
            for (var item : data.path("items")) {
                for (String field : List.of("symptoms", "diagnosis", "notes", "conclusion")) {
                    assertThat(item.has(field)).isFalse();
                }
            }
        }
        var secondPage = mapper.readTree(send("GET", path + "?size=2&page=1", null, token(Role.PATIENT)).body()).path("data");
        assertThat(secondPage.path("items").size()).isEqualTo(1);
        assertThat(secondPage.path("items").get(0).path("id").asText()).isEqualTo(ids.get(0).toString());
        assertThat(mapper.readTree(send("GET", path + "?size=2&page=2", null, token(Role.PATIENT))
                .body()).path("data").path("items").isEmpty()).isTrue();
        var legacy = ids.get(1);
        assertThat(send("GET", RECORDS + "/" + legacy, null, token(Role.PATIENT)).statusCode()).isEqualTo(404);
        Long appointmentId = jdbc.queryForObject("SELECT appointment_id FROM medical_records WHERE id=?", Long.class, legacy);
        assertThat(send("GET", RECORDS + "/by-appointment/" + appointmentId, null, token(Role.PATIENT))
                .statusCode()).isEqualTo(404);
    }

    @Test
    void d12PrescriptionLifecycleRbacAndValidation() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String patient = token(Role.PATIENT);
        String otherDoctor = tokenForUser(secondDoctor.getUser());
        String otherPatient = tokenForUser(secondPatient.getUser());
        String recordPath = d10PreparedRecord(appointment, doctor);
        String prescriptionPath = recordPath + "/prescription";

        // Unauthenticated
        assertThat(send("GET", prescriptionPath, null, null).statusCode()).isEqualTo(401);
        assertThat(send("PUT", prescriptionPath, "{}", null).statusCode()).isEqualTo(401);

        // Disallowed roles: ADMIN, RECEPTIONIST
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST)) {
            assertThat(send("GET", prescriptionPath, null, token(role)).statusCode()).isEqualTo(403);
            assertThat(send("PUT", prescriptionPath, "{}", token(role)).statusCode()).isEqualTo(403);
        }

        // PATIENT cannot PUT
        assertThat(send("PUT", prescriptionPath, "{}", patient).statusCode()).isEqualTo(403);

        // Other doctor cannot view or edit (privacy/leak prevention -> 404)
        assertThat(send("GET", prescriptionPath, null, otherDoctor).statusCode()).isEqualTo(404);
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":1,\"items\":[]}", otherDoctor).statusCode()).isEqualTo(404);

        // Patient cannot view while record is IN_PROGRESS (not completed/released)
        assertThat(send("GET", prescriptionPath, null, patient).statusCode()).isEqualTo(404);

        // Assigned doctor GET before prescription exists -> empty simulation response
        var initialGet = send("GET", prescriptionPath, null, doctor);
        assertThat(initialGet.statusCode()).isEqualTo(200);
        assertThat(initialGet.headers().firstValue("Cache-Control")).contains("no-store");
        var initialData = mapper.readTree(initialGet.body()).path("data");
        assertThat(initialData.path("id").isNull()).isTrue();
        assertThat(initialData.path("medicalRecordId").asText()).isEqualTo(recordPath.substring(recordPath.lastIndexOf('/') + 1));
        assertThat(initialData.path("recordVersion").asLong()).isEqualTo(1L);
        assertThat(initialData.path("editable").asBoolean()).isTrue();
        assertThat(initialData.path("simulation").asBoolean()).isTrue();
        assertThat(initialData.path("items").isEmpty()).isTrue();

        // Validation failures on PUT
        assertThat(send("PUT", prescriptionPath, "{\"items\":[]}", doctor).statusCode()).isEqualTo(400); // missing expectedVersion
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":-1,\"items\":[]}", doctor).statusCode()).isEqualTo(400); // negative expectedVersion
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":1}", doctor).statusCode()).isEqualTo(400); // missing items
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":" ","quantity":10,"dosage":"1 pill","frequency":"Daily","durationDays":5}]}
                """, doctor).statusCode()).isEqualTo(400); // blank medicationName
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"%s","quantity":10,"dosage":"1 pill","frequency":"Daily","durationDays":5}]}
                """.formatted("M".repeat(201)), doctor).statusCode()).isEqualTo(400); // medicationName > 200
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":0,"dosage":"1 pill","frequency":"Daily","durationDays":5}]}
                """, doctor).statusCode()).isEqualTo(400); // quantity <= 0
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":10001,"dosage":"1 pill","frequency":"Daily","durationDays":5}]}
                """, doctor).statusCode()).isEqualTo(400); // quantity > 10000
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":" ","frequency":"Daily","durationDays":5}]}
                """, doctor).statusCode()).isEqualTo(400); // dosage blank
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"%s","frequency":"Daily","durationDays":5}]}
                """.formatted("D".repeat(101)), doctor).statusCode()).isEqualTo(400); // dosage > 100
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"10mg","frequency":" ","durationDays":5}]}
                """, doctor).statusCode()).isEqualTo(400); // frequency blank
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"10mg","frequency":"%s","durationDays":5}]}
                """.formatted("F".repeat(101)), doctor).statusCode()).isEqualTo(400); // frequency > 100
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"10mg","frequency":"Daily","durationDays":0}]}
                """, doctor).statusCode()).isEqualTo(400); // durationDays <= 0
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"10mg","frequency":"Daily","durationDays":366}]}
                """, doctor).statusCode()).isEqualTo(400); // durationDays > 365
        assertThat(send("PUT", prescriptionPath, """
                {"expectedVersion":1,"items":[{"medicationName":"Med","quantity":1,"dosage":"10mg","frequency":"Daily","durationDays":1,"instructions":"%s"}]}
                """.formatted("I".repeat(1001)), doctor).statusCode()).isEqualTo(400); // instructions > 1000

        // Items list > 50
        List<Map<String, Object>> manyItems = new ArrayList<>();
        for (int i = 0; i < 51; i++) {
            manyItems.add(Map.of("medicationName", "Med " + i, "quantity", 1, "dosage", "1 tab", "frequency", "Daily", "durationDays", 1));
        }
        assertThat(send("PUT", prescriptionPath, mapper.writeValueAsString(Map.of("expectedVersion", 1, "items", manyItems)), doctor).statusCode()).isEqualTo(400);

        // Version conflict on PUT
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":0,\"items\":[]}", doctor).statusCode()).isEqualTo(409);
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":99,\"items\":[]}", doctor).statusCode()).isEqualTo(409);

        // Valid PUT with 2 items (testing trimming, sorting, simulation flag)
        String putBody = """
                {
                  "expectedVersion": 1,
                  "items": [
                    {
                      "medicationName": "  Simulated Paracetamol 500mg  ",
                      "quantity": 10,
                      "dosage": "  500mg  ",
                      "frequency": "  2 times/day  ",
                      "durationDays": 5,
                      "instructions": "  Take after meals  "
                    },
                    {
                      "medicationName": "Simulated Vitamin C",
                      "quantity": 20,
                      "dosage": "100mg",
                      "frequency": "Once daily",
                      "durationDays": 10,
                      "instructions": null
                    }
                  ]
                }
                """;
        var putRes = send("PUT", prescriptionPath, putBody, doctor);
        assertThat(putRes.statusCode()).isEqualTo(200);
        assertThat(putRes.headers().firstValue("Cache-Control")).contains("no-store");
        var putData = mapper.readTree(putRes.body()).path("data");
        assertThat(putData.path("id").isNull()).isFalse();
        assertThat(putData.path("recordVersion").asLong()).isEqualTo(2L);
        assertThat(putData.path("editable").asBoolean()).isTrue();
        assertThat(putData.path("simulation").asBoolean()).isTrue();
        assertThat(putData.path("items").size()).isEqualTo(2);

        var item0 = putData.path("items").get(0);
        assertThat(item0.path("medicationName").asText()).isEqualTo("Simulated Paracetamol 500mg");
        assertThat(item0.path("dosage").asText()).isEqualTo("500mg");
        assertThat(item0.path("frequency").asText()).isEqualTo("2 times/day");
        assertThat(item0.path("durationDays").asInt()).isEqualTo(5);
        assertThat(item0.path("instructions").asText()).isEqualTo("Take after meals");

        var item1 = putData.path("items").get(1);
        assertThat(item1.path("medicationName").asText()).isEqualTo("Simulated Vitamin C");
        assertThat(item1.path("dosage").asText()).isEqualTo("100mg");
        assertThat(item1.path("frequency").asText()).isEqualTo("Once daily");
        assertThat(item1.path("durationDays").asInt()).isEqualTo(10);
        assertThat(item1.path("instructions").isNull()).isTrue();

        // Doctor GET after PUT
        var docGet = send("GET", prescriptionPath, null, doctor);
        assertThat(docGet.statusCode()).isEqualTo(200);
        var docData = mapper.readTree(docGet.body()).path("data");
        assertThat(docData.path("recordVersion").asLong()).isEqualTo(2L);
        assertThat(docData.path("editable").asBoolean()).isTrue();
        assertThat(docData.path("items").size()).isEqualTo(2);

        // Replace with empty items list
        var clearRes = send("PUT", prescriptionPath, "{\"expectedVersion\":2,\"items\":[]}", doctor);
        assertThat(clearRes.statusCode()).isEqualTo(200);
        var clearData = mapper.readTree(clearRes.body()).path("data");
        assertThat(clearData.path("recordVersion").asLong()).isEqualTo(3L);
        assertThat(clearData.path("items").isEmpty()).isTrue();

        // Repopulate prescription
        String repopulateBody = """
                {
                  "expectedVersion": 3,
                  "items": [
                    {
                      "medicationName": "Final Medication",
                      "quantity": 1,
                      "dosage": "1 pill",
                      "frequency": "Daily",
                      "durationDays": 7,
                      "instructions": "Before sleep"
                    }
                  ]
                }
                """;
        assertThat(send("PUT", prescriptionPath, repopulateBody, doctor).statusCode()).isEqualTo(200);

        // Patient still cannot view before completion
        assertThat(send("GET", prescriptionPath, null, patient).statusCode()).isEqualTo(404);

        // Doctor completes record (expectedVersion 4 -> becomes 5)
        assertThat(send("POST", recordPath + "/completion", "{\"expectedVersion\":4}", doctor).statusCode()).isEqualTo(200);

        // Doctor can no longer PUT after completion (INVALID_STATE_TRANSITION -> 409)
        assertThat(send("PUT", prescriptionPath, "{\"expectedVersion\":5,\"items\":[]}", doctor).statusCode()).isEqualTo(409);

        // Doctor GET shows editable = false
        var completedDocGet = send("GET", prescriptionPath, null, doctor);
        assertThat(completedDocGet.statusCode()).isEqualTo(200);
        var completedDocData = mapper.readTree(completedDocGet.body()).path("data");
        assertThat(completedDocData.path("recordVersion").asLong()).isEqualTo(5L);
        assertThat(completedDocData.path("editable").asBoolean()).isFalse();

        // Patient cannot view before release even when completed
        assertThat(send("GET", prescriptionPath, null, patient).statusCode()).isEqualTo(404);

        // Doctor releases record (expectedVersion 5 -> becomes 6)
        assertThat(send("POST", recordPath + "/release", "{\"expectedVersion\":5}", doctor).statusCode()).isEqualTo(200);

        // Patient GET after release succeeds
        var patientGet = send("GET", prescriptionPath, null, patient);
        assertThat(patientGet.statusCode()).isEqualTo(200);
        assertThat(patientGet.headers().firstValue("Cache-Control")).contains("no-store");
        var patientData = mapper.readTree(patientGet.body()).path("data");
        assertThat(patientData.path("recordVersion").asLong()).isEqualTo(6L);
        assertThat(patientData.path("editable").asBoolean()).isFalse();
        assertThat(patientData.path("simulation").asBoolean()).isTrue();
        assertThat(patientData.path("items").size()).isEqualTo(1);
        assertThat(patientData.path("items").get(0).path("medicationName").asText()).isEqualTo("Final Medication");

        // Other patient receives 404
        assertThat(send("GET", prescriptionPath, null, otherPatient).statusCode()).isEqualTo(404);
    }

    @Test
    void d12ConcurrentPutRaceAndCompletionRace() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String recordPath = d10PreparedRecord(appointment, doctor);
        String prescriptionPath = recordPath + "/prescription";

        // Concurrent PUTs with same expectedVersion: 1
        String putBody1 = """
                {"expectedVersion":1,"items":[{"medicationName":"Drug 1","quantity":1,"dosage":"1","frequency":"1","durationDays":1}]}
                """;
        String putBody2 = """
                {"expectedVersion":1,"items":[{"medicationName":"Drug 2","quantity":2,"dosage":"2","frequency":"2","durationDays":2}]}
                """;
        assertThat(d12RaceTwoRequests(
                () -> send("PUT", prescriptionPath, putBody1, doctor).statusCode(),
                () -> send("PUT", prescriptionPath, putBody2, doctor).statusCode()
        )).containsExactlyInAnyOrder(200, 409);

        // Now record version is 2. Concurrent PUT vs Completion race with expectedVersion: 2
        String putBody3 = """
                {"expectedVersion":2,"items":[{"medicationName":"Drug 3","quantity":3,"dosage":"3","frequency":"3","durationDays":3}]}
                """;
        assertThat(d12RaceTwoRequests(
                () -> send("PUT", prescriptionPath, putBody3, doctor).statusCode(),
                () -> send("POST", recordPath + "/completion", "{\"expectedVersion\":2}", doctor).statusCode()
        )).containsExactlyInAnyOrder(200, 409);
    }

    @Test
    void d12DatabaseWriteFailuresRollbackPrescriptionTransaction() throws Exception {
        var appointment = d10Appointment(AppointmentStatus.CHECKED_IN);
        String doctor = token(Role.DOCTOR);
        String recordPath = d10PreparedRecord(appointment, doctor);
        String prescriptionPath = recordPath + "/prescription";

        jdbc.execute("ALTER TABLE prescription_items ADD CONSTRAINT d12_test_reject CHECK (sort_order < 0)");
        try {
            String putBody = """
                    {"expectedVersion":1,"items":[{"medicationName":"Fail Drug","quantity":1,"dosage":"1","frequency":"1","durationDays":1}]}
                    """;
            assertThat(send("PUT", prescriptionPath, putBody, doctor).statusCode()).isEqualTo(409);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM prescription_items", Long.class)).isZero();
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM prescriptions", Long.class)).isZero();
            Long recordId = Long.valueOf(recordPath.substring(recordPath.lastIndexOf('/') + 1));
            assertThat(jdbc.queryForObject("SELECT version FROM medical_records WHERE id=?", Long.class, recordId)).isEqualTo(1L);
        } finally {
            jdbc.execute("ALTER TABLE prescription_items DROP CONSTRAINT d12_test_reject");
        }
    }

    private List<Integer> d12RaceTwoRequests(Callable<Integer> req1, Callable<Integer> req2) throws Exception {
        var start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            var first = pool.submit(() -> {
                start.await();
                return req1.call();
            });
            var second = pool.submit(() -> {
                start.await();
                return req2.call();
            });
            start.countDown();
            return List.of(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS));
        }
    }

    private String d10CreateBody(Appointment appointment) {
        return "{\"appointmentId\":\"" + appointment.getId() + "\"}";
    }

    private String d10PreparedRecord(Appointment appointment, String doctor) throws Exception {
        var created = send("POST", RECORDS, d10CreateBody(appointment), doctor);
        assertThat(created.statusCode()).isEqualTo(201);
        String path = created.headers().firstValue("Location").orElseThrow();
        assertThat(send("PATCH", path, """
                {"expectedVersion":0,"symptoms":"Synthetic symptoms","diagnosis":"Synthetic diagnosis",
                 "conclusion":"Synthetic conclusion"}
                """, doctor).statusCode()).isEqualTo(200);
        return path;
    }

    private List<Integer> d10Race(String method, String path, String body, String doctor) throws Exception {
        var start = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            Callable<Integer> request = () -> {
                start.await();
                return send(method, path, body, doctor).statusCode();
            };
            var first = pool.submit(request);
            var second = pool.submit(request);
            start.countDown();
            return List.of(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS));
        }
    }

    @Test
    void d13DashboardPermissionsEmptyDatesAndDefaultVietnamDay() throws Exception {
        String path = "/api/v1/dashboard/summary";
        assertThat(send("GET", path, null, null).statusCode()).isEqualTo(401);
        assertThat(send("GET", path, null, token(Role.PATIENT)).statusCode()).isEqualTo(403);
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST, Role.DOCTOR)) {
            var response = send("GET", path, null, token(role));
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
            var data = mapper.readTree(response.body()).path("data");
            assertThat(data.path("totalAppointments").asLong()).isZero();
            assertThat(data.path("uniquePatients").asLong()).isZero();
            assertThat(data.path("checkedInCount").asLong()).isZero();
            assertThat(data.path("completedCount").asLong()).isZero();
            assertThat(data.path("from").asText()).isEqualTo(LocalDate.now(AppointmentService.ZONE_VN).toString());
            assertThat(data.path("timezone").asText()).isEqualTo("Asia/Ho_Chi_Minh");
            assertThat(data.path("appointmentsByStatus").size()).isEqualTo(AppointmentStatus.values().length);
        }
        for (String query : List.of("?from=invalid", "?from=2026-02-30", "?from=2026-11-23&to=2026-11-22",
                "?from=2024-01-01&to=2025-01-01", "?from=0001-01-01&to=0001-01-02",
                "?from=1000-01-01&to=1000-01-01")) {
            assertThat(send("GET", path + query, null, token(Role.ADMIN)).statusCode()).isEqualTo(400);
        }
        assertThat(send("GET", path + "?from=2024-01-01&to=2024-12-31", null, token(Role.ADMIN)).statusCode())
                .isEqualTo(200);
        assertThat(send("GET", path + "?from=9999-12-31&to=9999-12-31", null, token(Role.ADMIN)).statusCode())
                .isEqualTo(200);
    }

    @Test
    void d13DashboardUsesVietnamBoundariesStatusTotalsDistinctPatientsAndDoctorScope() throws Exception {
        Instant start = Instant.parse("2026-01-01T17:00:00Z");
        var secondSchedule = schedules.saveAndFlush(new DoctorSchedule(secondDoctor, LocalDate.of(2026, 1, 2),
                start, start.plusSeconds(8 * 3600), 30, ScheduleStatus.ACTIVE));
        int index = 0;
        for (AppointmentStatus status : AppointmentStatus.values()) {
            Doctor owner = status == AppointmentStatus.COMPLETED ? secondDoctor : mainDoctor;
            Patient patient = index % 2 == 0 ? mainPatient : secondPatient;
            var appointment = d13SeedAppointment(owner, owner == mainDoctor ? mainSchedule : secondSchedule,
                    patient, start.plusSeconds(index++ * 1800L), status);
            if (status == AppointmentStatus.CHECKED_IN || status == AppointmentStatus.COMPLETED
                    || status == AppointmentStatus.CANCELLED) {
                jdbc.update("UPDATE appointments SET checked_in_at=? WHERE id=?",
                        java.sql.Timestamp.from(Instant.now()), appointment.getId());
            }
            // Multiple notification rows must not multiply aggregate appointment counts.
            for (User recipient : List.of(actors.get(Role.PATIENT), owner.getUser())) {
                notificationRepository.saveAndFlush(new Notification(recipient, appointment,
                        NotificationType.APPOINTMENT_CREATED, "seed:" + appointment.getId(), Instant.now()));
            }
        }
        d13SeedAppointment(mainDoctor, mainSchedule, mainPatient, start.minusSeconds(1), AppointmentStatus.PENDING);
        d13SeedAppointment(mainDoctor, mainSchedule, mainPatient, start.plusSeconds(86400), AppointmentStatus.PENDING);
        String path = "/api/v1/dashboard/summary?from=2026-01-02&to=2026-01-02";
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST)) {
            var data = mapper.readTree(send("GET", path, null, token(role)).body()).path("data");
            assertThat(data.path("totalAppointments").asLong()).isEqualTo(8);
            assertThat(data.path("uniquePatients").asLong()).isEqualTo(2);
            assertThat(data.path("checkedInCount").asLong()).isEqualTo(3);
            assertThat(data.path("completedCount").asLong()).isEqualTo(1);
            long sum = 0;
            for (var status : AppointmentStatus.values()) {
                long count = data.path("appointmentsByStatus").path(status.name()).asLong();
                assertThat(count).isEqualTo(1);
                sum += count;
            }
            assertThat(sum).isEqualTo(data.path("totalAppointments").asLong());
            assertThat(data.has("patientId")).isFalse();
            assertThat(data.has("diagnosis")).isFalse();
        }
        var own = mapper.readTree(send("GET", path + "&doctorId=" + secondDoctor.getId(), null, token(Role.DOCTOR)).body()).path("data");
        assertThat(own.path("totalAppointments").asLong()).isEqualTo(7);
        assertThat(own.path("completedCount").asLong()).isZero();
        assertThat(mapper.readTree(send("GET", path, null, tokenForUser(secondDoctor.getUser())).body())
                .path("data").path("totalAppointments").asLong()).isEqualTo(1);
    }

    @Test
    void d13DashboardMonthYearResponsesMatchIndependentSql() throws Exception {
        Instant[] starts = {
                Instant.parse("2025-12-31T16:59:59.999999Z"), Instant.parse("2025-12-31T17:00:00Z"),
                Instant.parse("2026-01-31T16:59:59.999999Z"), Instant.parse("2026-01-31T17:00:00Z"),
                Instant.parse("2026-12-31T16:59:59.999999Z"), Instant.parse("2026-12-31T17:00:00Z"),
                Instant.parse("2026-01-15T01:00:00Z")};
        var secondSchedule = schedules.saveAndFlush(new DoctorSchedule(secondDoctor,
                LocalDate.of(2026, 1, 1), Instant.parse("2026-01-01T01:00:00Z"),
                Instant.parse("2026-01-01T09:00:00Z"), 30, ScheduleStatus.ACTIVE));
        for (int i = 0; i < starts.length; i++) {
            boolean own = i % 2 == 0;
            var appointment = d13SeedAppointment(own ? mainDoctor : secondDoctor,
                    own ? mainSchedule : secondSchedule, own ? mainPatient : secondPatient,
                    starts[i], AppointmentStatus.values()[i]);
            if (i % 3 == 0) jdbc.update("UPDATE appointments SET checked_in_at=? WHERE id=?",
                    java.sql.Timestamp.from(Instant.now()), appointment.getId());
        }
        var before = jdbc.queryForList("SELECT * FROM appointments ORDER BY id");
        for (var range : List.of(List.of("2025-12-31", "2025-12-31"), List.of("2026-01-01", "2026-01-01"),
                List.of("2026-01-01", "2026-01-31"), List.of("2026-02-01", "2026-02-01"),
                List.of("2026-01-01", "2026-12-31"), List.of("2026-12-31", "2027-01-01"),
                List.of("2028-01-01", "2028-01-01"))) {
            var start = java.sql.Timestamp.from(LocalDate.parse(range.get(0)).atStartOfDay(AppointmentService.ZONE_VN).toInstant());
            var end = java.sql.Timestamp.from(LocalDate.parse(range.get(1)).plusDays(1).atStartOfDay(AppointmentService.ZONE_VN).toInstant());
            for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST, Role.DOCTOR)) {
                String scope = role == Role.DOCTOR ? " AND doctor_id=" + mainDoctor.getId() : "";
                String filter = " FROM appointments WHERE start_at_utc>=? AND start_at_utc<?" + scope;
                String path = "/api/v1/dashboard/summary?from=" + range.get(0) + "&to=" + range.get(1);
                var response = send("GET", path, null, token(role));
                assertThat(response.statusCode()).isEqualTo(200);
                assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
                var data = mapper.readTree(response.body()).path("data");
                assertThat(data.path("totalAppointments").asLong()).isEqualTo(jdbc.queryForObject("SELECT COUNT(*)" + filter, Long.class, start, end));
                assertThat(data.path("uniquePatients").asLong()).isEqualTo(jdbc.queryForObject("SELECT COUNT(DISTINCT patient_id)" + filter, Long.class, start, end));
                assertThat(data.path("checkedInCount").asLong()).isEqualTo(jdbc.queryForObject("SELECT COUNT(*)" + filter + " AND checked_in_at IS NOT NULL", Long.class, start, end));
                assertThat(data.path("completedCount").asLong()).isEqualTo(jdbc.queryForObject("SELECT COUNT(*)" + filter + " AND status='COMPLETED'", Long.class, start, end));
                for (var status : AppointmentStatus.values()) {
                    assertThat(data.path("appointmentsByStatus").path(status.name()).asLong())
                            .isEqualTo(jdbc.queryForObject("SELECT COUNT(*)" + filter + " AND status=?", Long.class, start, end, status.name()));
                }
                Set<String> fields = new HashSet<>();
                data.properties().forEach(entry -> fields.add(entry.getKey()));
                assertThat(fields).containsExactlyInAnyOrder("from", "to", "timezone", "totalAppointments",
                        "appointmentsByStatus", "checkedInCount", "completedCount", "uniquePatients");
            }
        }
        assertThat(jdbc.queryForList("SELECT * FROM appointments ORDER BY id")).isEqualTo(before);
    }

    @Test
    void d14ReportsVisitsRbacAggregationAndMatchesDashboard() throws Exception {
        String basePath = "/api/v1/reports/visits";
        assertThat(send("GET", basePath, null, null).statusCode()).isEqualTo(401);
        assertThat(send("GET", basePath, null, token(Role.PATIENT)).statusCode()).isEqualTo(403);
        assertThat(send("GET", basePath + "?from=2026-11-30&to=2026-11-28", null, token(Role.ADMIN)).statusCode()).isEqualTo(400);
        assertThat(send("GET", basePath + "?from=2025-01-01&to=2026-01-02", null, token(Role.ADMIN)).statusCode()).isEqualTo(400);

        Specialty neuro = specialties.saveAndFlush(new Specialty("NEUR", "Neurology", "Brain care", true));
        User doc3User = seed(Role.DOCTOR, "Doctor Gamma");
        Doctor doc3 = doctors.saveAndFlush(new Doctor(doc3User, neuro, "DOC-03", "LIC-03", "Bio Gamma", true));

        // 2026-06-10 08:00 VN = 2026-06-10 01:00 UTC (mainDoctor, CARD)
        Instant day1Slot1 = LocalDate.of(2026, 6, 10).atTime(8, 0).atZone(AppointmentService.ZONE_VN).toInstant();
        // 2026-06-11 06:30 VN = 2026-06-10 23:30 UTC (cross-midnight UTC->VN test! mainDoctor, CARD)
        Instant day2EarlyVn = LocalDate.of(2026, 6, 11).atTime(6, 30).atZone(AppointmentService.ZONE_VN).toInstant();
        // 2026-06-11 09:00 VN (doc3, NEUR)
        Instant day2Slot2 = LocalDate.of(2026, 6, 11).atTime(9, 0).atZone(AppointmentService.ZONE_VN).toInstant();

        var s1 = schedules.saveAndFlush(new DoctorSchedule(mainDoctor, LocalDate.of(2026, 6, 10),
                day1Slot1, day1Slot1.plusSeconds(7200), 30, ScheduleStatus.ACTIVE));
        var s2 = schedules.saveAndFlush(new DoctorSchedule(mainDoctor, LocalDate.of(2026, 6, 11),
                day2EarlyVn, day2EarlyVn.plusSeconds(7200), 30, ScheduleStatus.ACTIVE));
        var s3 = schedules.saveAndFlush(new DoctorSchedule(doc3, LocalDate.of(2026, 6, 11),
                day2Slot2, day2Slot2.plusSeconds(7200), 30, ScheduleStatus.ACTIVE));

        var a1 = appointments.saveAndFlush(new Appointment("RPT-1", mainPatient, mainDoctor, s1,
                actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(), "a".repeat(64),
                day1Slot1, day1Slot1.plusSeconds(1800), AppointmentStatus.COMPLETED, null));
        jdbc.update("UPDATE appointments SET checked_in_at = ?, checked_in_by = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().plusSeconds(1)), actors.get(Role.RECEPTIONIST).getId(), a1.getId());

        appointments.saveAndFlush(new Appointment("RPT-2", secondPatient, mainDoctor, s2,
                actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(), "b".repeat(64),
                day2EarlyVn, day2EarlyVn.plusSeconds(1800), AppointmentStatus.CANCELLED, null));

        var a3 = appointments.saveAndFlush(new Appointment("RPT-3", mainPatient, doc3, s3,
                actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(), "c".repeat(64),
                day2Slot2, day2Slot2.plusSeconds(1800), AppointmentStatus.CHECKED_IN, null));
        jdbc.update("UPDATE appointments SET checked_in_at = ?, checked_in_by = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().plusSeconds(1)), actors.get(Role.RECEPTIONIST).getId(), a3.getId());

        String query = "?from=2026-06-10&to=2026-06-11";
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST, Role.DOCTOR)) {
            var reportRes = send("GET", basePath + query, null, token(role));
            var dashRes = send("GET", "/api/v1/dashboard/summary" + query, null, token(role));
            assertThat(reportRes.statusCode()).isEqualTo(200);
            assertThat(reportRes.headers().firstValue("Cache-Control")).contains("no-store");
            var reportData = mapper.readTree(reportRes.body()).path("data");
            var dashData = mapper.readTree(dashRes.body()).path("data");

            // Report totals must match D13 Dashboard exactly
            assertThat(reportData.path("totalAppointments").asLong()).isEqualTo(dashData.path("totalAppointments").asLong());
            assertThat(reportData.path("checkedInCount").asLong()).isEqualTo(dashData.path("checkedInCount").asLong());
            assertThat(reportData.path("completedCount").asLong()).isEqualTo(dashData.path("completedCount").asLong());
            assertThat(reportData.path("uniquePatients").asLong()).isEqualTo(dashData.path("uniquePatients").asLong());
            for (AppointmentStatus status : AppointmentStatus.values()) {
                assertThat(reportData.path("appointmentsByStatus").path(status.name()).asLong())
                        .isEqualTo(dashData.path("appointmentsByStatus").path(status.name()).asLong());
            }

            if (role == Role.DOCTOR) {
                assertThat(reportData.path("totalAppointments").asLong()).isEqualTo(2L);
                assertThat(reportData.path("byDoctor").size()).isEqualTo(1);
                assertThat(reportData.path("byDoctor").get(0).path("doctorId").asText()).isEqualTo(mainDoctor.getId().toString());
                assertThat(reportData.path("bySpecialty").size()).isEqualTo(1);
                assertThat(reportData.path("dailyVisits").size()).isEqualTo(2);
                assertThat(reportData.path("dailyVisits").get(0).path("date").asText()).isEqualTo("2026-06-10");
                assertThat(reportData.path("dailyVisits").get(1).path("date").asText()).isEqualTo("2026-06-11");
                assertThat(reportData.path("dailyVisits").get(1).path("cancelledCount").asLong()).isEqualTo(1L);
            } else {
                assertThat(reportData.path("totalAppointments").asLong()).isEqualTo(3L);
                assertThat(reportData.path("checkedInCount").asLong()).isEqualTo(2L);
                assertThat(reportData.path("completedCount").asLong()).isEqualTo(1L);
                assertThat(reportData.path("uniquePatients").asLong()).isEqualTo(2L);
                assertThat(reportData.path("byDoctor").size()).isEqualTo(2);
                assertThat(reportData.path("bySpecialty").size()).isEqualTo(2);
                assertThat(reportData.path("dailyVisits").size()).isEqualTo(2);
                assertThat(reportData.path("dailyVisits").get(0).path("date").asText()).isEqualTo("2026-06-10");
                assertThat(reportData.path("dailyVisits").get(0).path("totalAppointments").asLong()).isEqualTo(1L);
                assertThat(reportData.path("dailyVisits").get(1).path("date").asText()).isEqualTo("2026-06-11");
                assertThat(reportData.path("dailyVisits").get(1).path("totalAppointments").asLong()).isEqualTo(2L);
            }
        }
    }

    @Test
    void d14AuditLogsRbacFiltersPaginationIdempotencyAndRollback() throws Exception {
        String auditPath = "/api/v1/audit-logs";
        String adminToken = token(Role.ADMIN);
        String receptionistToken = token(Role.RECEPTIONIST);
        String doctorToken = token(Role.DOCTOR);
        String patientToken = token(Role.PATIENT);

        // RBAC & append-only checks
        assertThat(send("GET", auditPath, null, null).statusCode()).isEqualTo(401);
        for (Role role : List.of(Role.DOCTOR, Role.RECEPTIONIST, Role.PATIENT)) {
            assertThat(send("GET", auditPath, null, token(role)).statusCode()).isEqualTo(403);
        }
        assertThat(send("POST", auditPath, "{}", adminToken).statusCode()).isEqualTo(403);
        assertThat(send("PATCH", auditPath, "{}", adminToken).statusCode()).isEqualTo(403);
        assertThat(send("DELETE", auditPath, null, adminToken).statusCode()).isEqualTo(403);
        assertThat(send("GET", auditPath + "?sort=invalid", null, adminToken).statusCode()).isEqualTo(400);
        assertThat(send("GET", auditPath + "?actorUserId=0", null, adminToken).statusCode()).isEqualTo(400);

        // 1. Booking + idempotent retry (must emit only ONE APPOINTMENT_BOOKED audit)
        String reqBody = d13Booking("d14-audit-book", "Private booking reason");
        var booked = send("POST", "/api/v1/appointments", reqBody, patientToken);
        assertThat(booked.statusCode()).isEqualTo(201);
        String apptId = mapper.readTree(booked.body()).path("data").path("id").asText();
        assertThat(send("POST", "/api/v1/appointments", reqBody, patientToken).statusCode()).isEqualTo(200);

        // 2. Confirm appointment
        assertThat(send("POST", "/api/v1/appointments/" + apptId + "/confirmation", "{\"expectedVersion\":0}", receptionistToken)
                .statusCode()).isEqualTo(200);

        // 3. Medical record complete & release (+ idempotent release retry)
        var checkedInAppt = d10Appointment(AppointmentStatus.CHECKED_IN);
        String recordPath = d10PreparedRecord(checkedInAppt, doctorToken);
        assertThat(send("POST", recordPath + "/completion", "{\"expectedVersion\":1}", doctorToken).statusCode()).isEqualTo(200);
        assertThat(send("POST", recordPath + "/release", "{\"expectedVersion\":2}", doctorToken).statusCode()).isEqualTo(200);
        // Repeat release with current version 3 -> idempotent 200, no duplicate audit
        assertThat(send("POST", recordPath + "/release", "{\"expectedVersion\":3}", doctorToken).statusCode()).isEqualTo(200);

        // 4. Profile update
        assertThat(send("PATCH", "/api/v1/me/profile", "{\"fullName\":\"Updated Patient Name\"}", patientToken)
                .statusCode()).isEqualTo(200);

        // Verify filtered audit queries
        var bookedLogs = send("GET", auditPath + "?action=APPOINTMENT_BOOKED", null, adminToken);
        assertThat(bookedLogs.statusCode()).isEqualTo(200);
        assertThat(bookedLogs.headers().firstValue("Cache-Control")).contains("no-store");
        var bookedItems = mapper.readTree(bookedLogs.body()).path("data").path("items");
        assertThat(bookedItems.size()).isEqualTo(1);
        assertThat(bookedItems.get(0).path("entityId").asText()).isEqualTo(apptId);
        assertThat(bookedItems.get(0).path("result").asText()).isEqualTo("SUCCESS");
        assertThat(bookedItems.get(0).path("occurredAt").asText()).endsWith("Z");
        assertThat(bookedItems.get(0).path("metadata").asText()).doesNotContain("Private booking reason");

        var releaseLogs = mapper.readTree(send("GET", auditPath + "?action=MEDICAL_RECORD_RELEASED", null, adminToken).body())
                .path("data").path("items");
        assertThat(releaseLogs.size()).isEqualTo(1);
        assertThat(releaseLogs.get(0).path("metadata").asText()).doesNotContain("Synthetic diagnosis");

        var actorFiltered = mapper.readTree(send("GET", auditPath + "?actorUserId=" + actors.get(Role.RECEPTIONIST).getId()
                + "&sort=occurredAt,asc&page=0&size=10", null, adminToken).body()).path("data");
        assertThat(actorFiltered.path("totalElements").asLong()).isEqualTo(1L);
        assertThat(actorFiltered.path("items").get(0).path("action").asText()).isEqualTo("APPOINTMENT_CONFIRMED");

        // 5. Rollback test: DB failure writing audit log rolls back business mutation
        var pendingAppt = appointments.saveAndFlush(new Appointment("RPT-RB", mainPatient, mainDoctor, mainSchedule,
                actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(), "d".repeat(64),
                futureTime(3, 10, 0), futureTime(3, 10, 30), AppointmentStatus.PENDING, null));
        long countBefore = jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class);
        jdbc.execute("ALTER TABLE audit_logs ADD CONSTRAINT d14_test_reject CHECK (entity_id <> " + pendingAppt.getId() + ")");
        try {
            assertThat(send("POST", "/api/v1/appointments/" + pendingAppt.getId() + "/confirmation",
                    "{\"expectedVersion\":0}", receptionistToken).statusCode()).isEqualTo(409);
            assertThat(appointments.findById(pendingAppt.getId()).orElseThrow().getStatus())
                    .isEqualTo(AppointmentStatus.PENDING);
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(countBefore);
        } finally {
            jdbc.execute("ALTER TABLE audit_logs DROP CONSTRAINT d14_test_reject");
        }
    }

    @Test
    void d13NotificationEventsPaginationOwnershipReadAndRetry() throws Exception {
        String reason = "synthetic-private-reason-" + UUID.randomUUID();
        secrets.add(reason);
        String request = d13Booking("d13-events", reason);
        String patientToken = token(Role.PATIENT);
        var created = send("POST", "/api/v1/appointments", request, patientToken);
        assertThat(created.statusCode()).isEqualTo(201);
        String id = mapper.readTree(created.body()).path("data").path("id").asText();
        assertThat(send("POST", "/api/v1/appointments", request, patientToken).statusCode()).isEqualTo(200);
        assertThat(notificationRepository.count()).isEqualTo(2);
        assertThat(send("GET", "/api/v1/notifications", null, null).statusCode()).isEqualTo(401);
        for (String query : List.of("?page=-1", "?size=0", "?size=101")) {
            assertThat(send("GET", "/api/v1/notifications" + query, null, patientToken).statusCode()).isEqualTo(400);
        }
        var patientList = d13Notifications(patientToken, "");
        var doctorList = d13Notifications(token(Role.DOCTOR), "");
        assertThat(patientList.path("unreadCount").asLong()).isEqualTo(1);
        assertThat(patientList.path("totalElements").asLong()).isEqualTo(1);
        String notificationId = patientList.path("items").get(0).path("id").asText();
        assertThat(patientList.path("items").get(0).has("recipientUserId")).isFalse();
        assertThat(patientList.path("items").get(0).path("eventType").asText()).isEqualTo("APPOINTMENT_CREATED");
        assertThat(patientList.toString().contains(reason)).isFalse();
        String readPath = "/api/v1/notifications/" + notificationId + "/read";
        assertThat(send("PATCH", readPath, null, null).statusCode()).isEqualTo(401);
        assertThat(send("PATCH", readPath, null, token(Role.DOCTOR)).statusCode()).isEqualTo(404);
        assertThat(send("PATCH", "/api/v1/notifications/0/read", null, patientToken).statusCode()).isEqualTo(400);
        assertThat(d10Race("PATCH", readPath, null, patientToken)).containsExactly(200, 200);
        var read = send("PATCH", readPath, null, patientToken);
        assertThat(read.statusCode()).isEqualTo(200);
        var readAt = mapper.readTree(read.body()).path("data").path("readAt").asText();
        assertThat(readAt).endsWith("Z");
        assertThat(mapper.readTree(send("PATCH", readPath, null, patientToken).body())
                .path("data").path("readAt").asText()).isEqualTo(readAt);
        assertThat(d13Notifications(patientToken, "?recipientUserId=" + actors.get(Role.DOCTOR).getId())
                .path("unreadCount").asLong()).isZero();
        for (Role role : List.of(Role.ADMIN, Role.RECEPTIONIST)) {
            assertThat(d13Notifications(token(role), "").path("totalElements").asLong()).isZero();
        }
        assertThat(d13Notifications(tokenForUser(secondPatient.getUser()), "").path("totalElements").asLong()).isZero();
        assertThat(doctorList.path("unreadCount").asLong()).isEqualTo(1);

        assertThat(send("POST", "/api/v1/appointments/" + id + "/confirmation",
                "{\"expectedVersion\":0}", token(Role.RECEPTIONIST)).statusCode()).isEqualTo(200);
        var otherSchedule = schedules.saveAndFlush(new DoctorSchedule(secondDoctor, mainSchedule.getWorkDate(),
                mainSchedule.getStartAt(), mainSchedule.getEndAt(), 30, ScheduleStatus.ACTIVE));
        var originalAppointment = jdbc.queryForList("SELECT * FROM appointments WHERE id=?", Long.valueOf(id));
        long originalNotifications = notificationRepository.count();
        String switchDoctor = mapper.writeValueAsString(Map.of("expectedVersion", 1,
                "scheduleId", otherSchedule.getId().toString(), "startAt", otherSchedule.getStartAt().toString()));
        var rejected = send("PATCH", "/api/v1/appointments/" + id + "/slot", switchDoctor, patientToken);
        assertThat(rejected.statusCode()).isEqualTo(400);
        assertThat(mapper.readTree(rejected.body()).path("code").asText()).isEqualTo("VALIDATION_FAILED");
        assertThat(notificationRepository.count()).isEqualTo(originalNotifications);
        assertThat(jdbc.queryForList("SELECT * FROM appointments WHERE id=?", Long.valueOf(id))).isEqualTo(originalAppointment);
        String reschedule = mapper.writeValueAsString(Map.of("expectedVersion", 1,
                "scheduleId", mainSchedule.getId().toString(), "startAt", mainSchedule.getStartAt().plusSeconds(3600).toString()));
        assertThat(send("PATCH", "/api/v1/appointments/" + id + "/slot", reschedule, patientToken).statusCode()).isEqualTo(200);
        String noop = mapper.writeValueAsString(Map.of("expectedVersion", 2,
                "scheduleId", mainSchedule.getId().toString(), "startAt", mainSchedule.getStartAt().plusSeconds(3600).toString()));
        assertThat(send("PATCH", "/api/v1/appointments/" + id + "/slot", noop, patientToken).statusCode()).isEqualTo(200);
        assertThat(notificationRepository.count()).isEqualTo(6);
        assertThat(send("POST", "/api/v1/appointments/" + id + "/cancellation",
                "{\"expectedVersion\":2,\"reason\":\"Synthetic cancellation\"}", patientToken).statusCode()).isEqualTo(200);
        assertThat(notificationRepository.count()).isEqualTo(8);
        assertThat(send("POST", "/api/v1/appointments", request, patientToken).statusCode()).isEqualTo(200);
        assertThat(notificationRepository.count()).isEqualTo(8);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications WHERE event_key LIKE '%:version:0:event:APPOINTMENT_CREATED'",
                Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(DISTINCT event_key) FROM notifications", Long.class)).isEqualTo(4);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications WHERE event_key LIKE '%:version:3:event:APPOINTMENT_CANCELLED'",
                Long.class)).isEqualTo(2);
        var page0 = d13Notifications(patientToken, "?size=2&page=0");
        var page1 = d13Notifications(patientToken, "?size=2&page=1");
        assertThat(page0.path("totalElements").asLong()).isEqualTo(4);
        assertThat(page0.path("unreadCount").asLong()).isEqualTo(3);
        assertThat(page0.path("items").get(0).path("eventType").asText()).isEqualTo("APPOINTMENT_CANCELLED");
        assertThat(page1.path("items").get(1).path("id").asText()).isEqualTo(notificationId);
        assertThat(d13Notifications(patientToken, "?size=2&page=2").path("items").isEmpty()).isTrue();
    }

    @Test
    void d13ConcurrentBookingAndConfirmationDoNotDuplicateNotifications() throws Exception {
        String request = d13Booking("d13-race", "Synthetic booking");
        assertThat(d10Race("POST", "/api/v1/appointments", request, token(Role.PATIENT)))
                .containsExactlyInAnyOrder(201, 200);
        assertThat(notificationRepository.count()).isEqualTo(2);
        Long id = jdbc.queryForObject("SELECT id FROM appointments", Long.class);
        assertThat(d10Race("POST", "/api/v1/appointments/" + id + "/confirmation",
                "{\"expectedVersion\":0}", token(Role.RECEPTIONIST))).containsExactlyInAnyOrder(200, 409);
        assertThat(notificationRepository.count()).isEqualTo(4);
    }

    @Test
    void d13NotificationWriteFailuresRollbackEveryAppointmentMutation() throws Exception {
        String body = d13Booking("d13-rollback", "Synthetic booking");
        String patient = token(Role.PATIENT);
        String receptionist = token(Role.RECEPTIONIST);
        d13RejectNotification(NotificationType.APPOINTMENT_CREATED,
                () -> send("POST", "/api/v1/appointments", body, patient));
        assertThat(appointments.count()).isZero();
        assertThat(notificationRepository.count()).isZero();
        var created = send("POST", "/api/v1/appointments", body, patient);
        assertThat(created.statusCode()).isEqualTo(201);
        Long id = mapper.readTree(created.body()).path("data").path("id").asLong();
        String confirmationPath = "/api/v1/appointments/" + id + "/confirmation";
        d13RejectNotification(NotificationType.APPOINTMENT_CONFIRMED,
                () -> send("POST", confirmationPath, "{\"expectedVersion\":0}", receptionist));
        assertThat(appointments.findById(id).orElseThrow().getStatus()).isEqualTo(AppointmentStatus.PENDING);
        assertThat(appointments.findById(id).orElseThrow().getVersion()).isZero();
        assertThat(notificationRepository.count()).isEqualTo(2);
        assertThat(send("POST", confirmationPath, "{\"expectedVersion\":0}", receptionist).statusCode()).isEqualTo(200);
        String move = mapper.writeValueAsString(Map.of("expectedVersion", 1,
                "scheduleId", mainSchedule.getId().toString(), "startAt", mainSchedule.getStartAt().plusSeconds(3600).toString()));
        Instant previous = appointments.findById(id).orElseThrow().getStartAt();
        d13RejectNotification(NotificationType.APPOINTMENT_RESCHEDULED,
                () -> send("PATCH", "/api/v1/appointments/" + id + "/slot", move, patient));
        assertThat(appointments.findById(id).orElseThrow().getStartAt()).isEqualTo(previous);
        assertThat(appointments.findById(id).orElseThrow().getStatus()).isEqualTo(AppointmentStatus.CONFIRMED);
        assertThat(notificationRepository.count()).isEqualTo(4);
        d13RejectNotification(NotificationType.APPOINTMENT_CANCELLED,
                () -> send("POST", "/api/v1/appointments/" + id + "/cancellation", "{\"expectedVersion\":1,\"reason\":\"Synthetic cancellation\"}", patient));
        assertThat(appointments.findById(id).orElseThrow().getStatus()).isEqualTo(AppointmentStatus.CONFIRMED);
        assertThat(appointments.findById(id).orElseThrow().getCancelledAt()).isNull();
        assertThat(appointments.findById(id).orElseThrow().getVersion()).isEqualTo(1);
        assertThat(notificationRepository.count()).isEqualTo(4);
    }

    @Test
    void d13NotificationsSkipDisabledAndUnlinkedPatientAccounts() throws Exception {
        jdbc.update("UPDATE users SET status='DISABLED' WHERE id=?", actors.get(Role.PATIENT).getId());
        String body = mapper.writeValueAsString(Map.of("scheduleId", mainSchedule.getId().toString(),
                "patientId", mainPatient.getId().toString(), "requestKey", "d13-disabled",
                "startAt", mainSchedule.getStartAt().toString()));
        assertThat(send("POST", "/api/v1/appointments", body, token(Role.RECEPTIONIST)).statusCode()).isEqualTo(201);
        assertThat(notificationRepository.count()).isEqualTo(1);
        jdbc.update("UPDATE patients SET user_id=NULL WHERE id=?", mainPatient.getId());
        String walkin = mapper.writeValueAsString(Map.of("scheduleId", mainSchedule.getId().toString(),
                "patientId", mainPatient.getId().toString(), "requestKey", "d13-walkin",
                "startAt", mainSchedule.getStartAt().plusSeconds(1800).toString()));
        assertThat(send("POST", "/api/v1/appointments", walkin, token(Role.RECEPTIONIST)).statusCode()).isEqualTo(201);
        assertThat(notificationRepository.count()).isEqualTo(2);
    }

    private String d13Booking(String key, String reason) {
        return mapper.writeValueAsString(Map.of("scheduleId", mainSchedule.getId().toString(),
                "startAt", mainSchedule.getStartAt().plusSeconds(1800).toString(), "requestKey", key, "reason", reason));
    }

    private JsonNode d13Notifications(String bearer, String query) throws Exception {
        var response = send("GET", "/api/v1/notifications" + query, null, bearer);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
        return mapper.readTree(response.body()).path("data");
    }

    private Appointment d13SeedAppointment(Doctor doctor, DoctorSchedule schedule, Patient patient,
                                           Instant start, AppointmentStatus status) {
        var appointment = new Appointment("D13" + UUID.randomUUID().toString().replace("-", "").substring(0, 20).toUpperCase(),
                patient, doctor, schedule, actors.get(Role.RECEPTIONIST), UUID.randomUUID().toString(),
                "a".repeat(64), start, start.plusSeconds(1800), status, null);
        if (status == AppointmentStatus.AWAITING_PAYMENT) {
            var service = medicalServices.saveAndFlush(new MedicalService("D13_HOLD", "Synthetic service",
                    specialty, 300000, 50000, 30, true));
            appointment.initializeCheckout(service, patient.getUser().getId(), start.minusSeconds(3600));
        }
        return appointments.saveAndFlush(appointment);
    }

    private void d13RejectNotification(NotificationType type, Callable<HttpResponse<String>> mutation) throws Exception {
        jdbc.execute("ALTER TABLE notifications ADD CONSTRAINT d13_test_failure CHECK (event_type <> '" + type.name() + "')");
        try {
            var response = mutation.call();
            assertThat(response.statusCode()).isEqualTo(409);
            assertThat(mapper.readTree(response.body()).path("code").asText()).isEqualTo("NOTIFICATION_CONFLICT");
        } finally {
            jdbc.execute("ALTER TABLE notifications DROP CONSTRAINT d13_test_failure");
        }
    }

    private Instant futureTime(int plusDays, int hour, int minute) {
        LocalDate targetDate = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh")).plusDays(plusDays);
        ZonedDateTime vnTime = targetDate.atTime(hour, minute).atZone(ZoneId.of("Asia/Ho_Chi_Minh"));
        return vnTime.toInstant();
    }

    private User seed(Role role, String name) {
        String email = role.name().toLowerCase(Locale.ROOT) + "-" + UUID.randomUUID() + "@clinic.invalid";
        User user = users.saveAndFlush(User.registerPatient(email, hash, name));
        jdbc.update("UPDATE users SET role = ? WHERE id = ?", role.name(), user.getId());
        return user;
    }

    private String token(Role role) throws Exception {
        if (!tokens.containsKey(role)) {
            User user = actors.get(role);
            String payload = mapper.writeValueAsString(Map.of("email", user.getEmail(), "password", password));
            HttpResponse<String> response = send("POST", "/api/v1/auth/login", payload, null);
            assertThat(response.statusCode()).isEqualTo(200);
            String accessToken = mapper.readTree(response.body()).path("data").path("accessToken").asText();
            tokens.put(role, accessToken);
        }
        return tokens.get(role);
    }

    private HttpResponse<String> send(String method, String path, String body, String bearer) throws Exception {
        try (HttpClient client = HttpClient.newHttpClient()) {
            HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                    .header("Accept", "application/json");
            if (body != null) {
                builder.header("Content-Type", "application/json")
                        .method(method, HttpRequest.BodyPublishers.ofString(body));
            } else {
                builder.method(method, HttpRequest.BodyPublishers.noBody());
            }
            if (bearer != null) {
                builder.header("Authorization", "Bearer " + bearer);
            }
            return client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    @Test
    void unauthenticatedRequestsReturn401() throws Exception {
        HttpResponse<String> resGet = send("GET", "/api/v1/appointments", null, null);
        assertThat(resGet.statusCode()).isEqualTo(401);

        HttpResponse<String> resPost = send("POST", "/api/v1/appointments", "{}", null);
        assertThat(resPost.statusCode()).isEqualTo(401);

        HttpResponse<String> resGetOne = send("GET", "/api/v1/appointments/1", null, null);
        assertThat(resGetOne.statusCode()).isEqualTo(401);
    }

    @Test
    void patientCanBookAppointmentSuccessfully() throws Exception {
        Instant slotStart = futureTime(3, 8, 30);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "p-book-1",
                "reason", "Routine Checkup"
        ));

        HttpResponse<String> response = send("POST", "/api/v1/appointments", body, token(Role.PATIENT));
        assertThat(response.statusCode()).isEqualTo(201);
        assertThat(response.headers().firstValue("Location")).isPresent();

        JsonNode data = mapper.readTree(response.body()).path("data");
        assertThat(data.path("id").asText()).isNotBlank();
        assertThat(data.path("appointmentCode").asText()).startsWith("APP");
        assertThat(data.path("patientId").asText()).isEqualTo(mainPatient.getId().toString());
        assertThat(data.path("doctorId").asText()).isEqualTo(mainDoctor.getId().toString());
        assertThat(data.path("scheduleId").asText()).isEqualTo(mainSchedule.getId().toString());
        assertThat(data.path("startAt").asText()).isEqualTo(slotStart.toString());
        assertThat(data.path("status").asText()).isEqualTo("PENDING");
        assertThat(data.path("reason").asText()).isEqualTo("Routine Checkup");
    }

    @Test
    void receptionistCanBookForAnyPatient() throws Exception {
        Instant slotStart = futureTime(3, 9, 0);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "rec-book-1",
                "reason", "Walk-in consultation",
                "patientId", secondPatient.getId().toString()
        ));

        HttpResponse<String> response = send("POST", "/api/v1/appointments", body, token(Role.RECEPTIONIST));
        assertThat(response.statusCode()).isEqualTo(201);

        JsonNode data = mapper.readTree(response.body()).path("data");
        assertThat(data.path("patientId").asText()).isEqualTo(secondPatient.getId().toString());
    }

    @Test
    void patientCannotSpecifyPatientId() throws Exception {
        Instant slotStart = futureTime(3, 9, 30);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "p-book-fail-1",
                "patientId", secondPatient.getId().toString()
        ));

        HttpResponse<String> response = send("POST", "/api/v1/appointments", body, token(Role.PATIENT));
        assertThat(response.statusCode()).isEqualTo(403);
        JsonNode err = mapper.readTree(response.body());
        assertThat(err.path("code").asText()).isEqualTo("ACCESS_DENIED");
    }

    @Test
    void receptionistRequiresPatientId() throws Exception {
        Instant slotStart = futureTime(3, 9, 30);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "rec-book-fail-1"
        ));

        HttpResponse<String> response = send("POST", "/api/v1/appointments", body, token(Role.RECEPTIONIST));
        assertThat(response.statusCode()).isEqualTo(400);
        JsonNode err = mapper.readTree(response.body());
        assertThat(err.path("code").asText()).isEqualTo("VALIDATION_FAILED");
    }

    @Test
    void doctorAndAdminCannotCallPostAppointments() throws Exception {
        Instant slotStart = futureTime(3, 10, 0);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "forbidden-book-1"
        ));

        HttpResponse<String> resDoc = send("POST", "/api/v1/appointments", body, token(Role.DOCTOR));
        assertThat(resDoc.statusCode()).isEqualTo(403);

        HttpResponse<String> resAdmin = send("POST", "/api/v1/appointments", body, token(Role.ADMIN));
        assertThat(resAdmin.statusCode()).isEqualTo(403);
    }

    @Test
    void bookingValidationFailures() throws Exception {
        // 1. Past startAt
        Instant past = Instant.now().minus(Duration.ofHours(2));
        String bodyPast = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", past.toString(),
                "requestKey", "val-past"
        ));
        HttpResponse<String> resPast = send("POST", "/api/v1/appointments", bodyPast, token(Role.PATIENT));
        assertThat(resPast.statusCode()).isEqualTo(400);

        // 2. Misaligned slot grid (schedule is at 8:00 with 30 min slots; 8:10 is invalid)
        Instant misaligned = futureTime(3, 8, 10);
        String bodyMisaligned = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", misaligned.toString(),
                "requestKey", "val-misaligned"
        ));
        HttpResponse<String> resMisaligned = send("POST", "/api/v1/appointments", bodyMisaligned, token(Role.PATIENT));
        assertThat(resMisaligned.statusCode()).isEqualTo(400);

        // 3. Out of schedule range (schedule ends at 12:00; slot at 12:00 ends at 12:30)
        Instant outRange = futureTime(3, 12, 0);
        String bodyOut = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", outRange.toString(),
                "requestKey", "val-out"
        ));
        HttpResponse<String> resOut = send("POST", "/api/v1/appointments", bodyOut, token(Role.PATIENT));
        assertThat(resOut.statusCode()).isEqualTo(400);
    }

    @Test
    void doubleBookingSlotReturns409() throws Exception {
        Instant slotStart = futureTime(3, 10, 0);
        String body1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "dup-1"
        ));
        HttpResponse<String> res1 = send("POST", "/api/v1/appointments", body1, token(Role.PATIENT));
        assertThat(res1.statusCode()).isEqualTo(201);

        String body2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "dup-2",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> res2 = send("POST", "/api/v1/appointments", body2, token(Role.RECEPTIONIST));
        assertThat(res2.statusCode()).isEqualTo(409);
        JsonNode err = mapper.readTree(res2.body());
        assertThat(err.path("code").asText()).isEqualTo("SLOT_ALREADY_BOOKED");
    }

    @Test
    void idempotencyReplayReturnsSameAppointmentAndConflictOnDifferentPayload() throws Exception {
        Instant slotStart = futureTime(3, 10, 30);
        String body = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "idem-test-key",
                "reason", "Initial reason"
        ));

        HttpResponse<String> res1 = send("POST", "/api/v1/appointments", body, token(Role.PATIENT));
        assertThat(res1.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(res1.body()).path("data").path("id").asText();

        // Replay exactly identical requestKey and payload
        HttpResponse<String> resReplay = send("POST", "/api/v1/appointments", body, token(Role.PATIENT));
        assertThat(resReplay.statusCode()).isIn(200, 201);
        String replayedId = mapper.readTree(resReplay.body()).path("data").path("id").asText();
        assertThat(replayedId).isEqualTo(appId);

        // Same requestKey but different reason
        String bodyDiff = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "idem-test-key",
                "reason", "Different reason"
        ));
        HttpResponse<String> resConflict = send("POST", "/api/v1/appointments", bodyDiff, token(Role.PATIENT));
        assertThat(resConflict.statusCode()).isEqualTo(409);
        JsonNode err = mapper.readTree(resConflict.body());
        assertThat(err.path("code").asText()).isEqualTo("IDEMPOTENCY_CONFLICT");
    }

    @Test
    void scheduleSlotsRemovesBookedSlot() throws Exception {
        LocalDate testDate = futureTime(3, 8, 0).atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toLocalDate();

        // 1. Check initial slots count
        HttpResponse<String> initialRes = send("GET", "/api/v1/doctors/" + mainDoctor.getId() + "/schedule-slots?date=" + testDate, null, token(Role.PATIENT));
        assertThat(initialRes.statusCode()).isEqualTo(200);
        JsonNode initialSlots = mapper.readTree(initialRes.body()).path("data");
        int initialCount = initialSlots.size();
        assertThat(initialCount).isGreaterThan(0);

        // 2. Book one slot
        Instant slotToBook = futureTime(3, 8, 0);
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotToBook.toString(),
                "requestKey", "slot-removal-test"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);

        // 3. Query slots again: slotToBook must not be in list!
        HttpResponse<String> afterRes = send("GET", "/api/v1/doctors/" + mainDoctor.getId() + "/schedule-slots?date=" + testDate, null, token(Role.PATIENT));
        assertThat(afterRes.statusCode()).isEqualTo(200);
        JsonNode afterSlots = mapper.readTree(afterRes.body()).path("data");
        assertThat(afterSlots.size()).isEqualTo(initialCount - 1);

        for (JsonNode slot : afterSlots) {
            assertThat(slot.path("startAt").asText()).isNotEqualTo(slotToBook.toString());
        }
    }

    @Test
    void patchScheduleCannotBlockOrInvalidateExistingBookings() throws Exception {
        // Book slot at 8:00
        Instant slotStart = futureTime(3, 8, 0);
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "block-protect-test"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);

        // Attempt to PATCH schedule to BLOCKED
        String patchBlocked = mapper.writeValueAsString(Map.of("status", "BLOCKED"));
        HttpResponse<String> blockRes = send("PATCH", "/api/v1/doctor-schedules/" + mainSchedule.getId(), patchBlocked, token(Role.ADMIN));
        assertThat(blockRes.statusCode()).isEqualTo(409);
        JsonNode errBlock = mapper.readTree(blockRes.body());
        assertThat(errBlock.path("code").asText()).isEqualTo("SCHEDULE_HAS_APPOINTMENTS");

        // Attempt to PATCH schedule start time to 8:30 (cutting off the 8:00 appointment)
        Instant newStart = futureTime(3, 8, 30);
        String patchTime = mapper.writeValueAsString(Map.of("startAt", newStart.toString()));
        HttpResponse<String> timeRes = send("PATCH", "/api/v1/doctor-schedules/" + mainSchedule.getId(), patchTime, token(Role.ADMIN));
        assertThat(timeRes.statusCode()).isEqualTo(409);
        JsonNode errTime = mapper.readTree(timeRes.body());
        assertThat(errTime.path("code").asText()).isEqualTo("SCHEDULE_HAS_APPOINTMENTS");
    }

    @Test
    void concurrentBookingsForSameSlotProduceOneSuccessAndOneConflict() throws Exception {
        Instant slotStart = futureTime(3, 11, 0);
        int threads = 2;
        ExecutorService executor = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger successCount = new AtomicInteger(0);
        AtomicInteger conflictCount = new AtomicInteger(0);

        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < threads; i++) {
            final int index = i;
            futures.add(executor.submit(() -> {
                ready.countDown();
                try {
                    start.await();
                    String body = mapper.writeValueAsString(Map.of(
                            "scheduleId", mainSchedule.getId().toString(),
                            "startAt", slotStart.toString(),
                            "requestKey", "concurrent-race-" + index,
                            "patientId", (index == 0 ? mainPatient.getId() : secondPatient.getId()).toString()
                    ));
                    HttpResponse<String> res = send("POST", "/api/v1/appointments", body, token(Role.RECEPTIONIST));
                    if (res.statusCode() == 201) {
                        successCount.incrementAndGet();
                    } else if (res.statusCode() == 409) {
                        conflictCount.incrementAndGet();
                    }
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }));
        }

        ready.await();
        start.countDown();
        for (Future<?> f : futures) {
            f.get(10, TimeUnit.SECONDS);
        }
        executor.shutdown();

        assertThat(successCount.get()).isEqualTo(1);
        assertThat(conflictCount.get()).isEqualTo(1);
    }

    @Test
    void getAppointmentsScopedByRoleAndOwnership() throws Exception {
        // Book appointment for mainPatient with mainDoctor
        Instant slot1 = futureTime(3, 8, 0);
        String body1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "list-test-1"
        ));
        HttpResponse<String> res1 = send("POST", "/api/v1/appointments", body1, token(Role.PATIENT));
        assertThat(res1.statusCode()).isEqualTo(201);
        String app1Id = mapper.readTree(res1.body()).path("data").path("id").asText();

        // Book appointment for secondPatient with mainDoctor (via Receptionist)
        Instant slot2 = futureTime(3, 8, 30);
        String body2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "requestKey", "list-test-2",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> res2 = send("POST", "/api/v1/appointments", body2, token(Role.RECEPTIONIST));
        assertThat(res2.statusCode()).isEqualTo(201);
        String app2Id = mapper.readTree(res2.body()).path("data").path("id").asText();

        // 1. ADMIN sees both
        HttpResponse<String> adminList = send("GET", "/api/v1/appointments", null, token(Role.ADMIN));
        assertThat(adminList.statusCode()).isEqualTo(200);
        JsonNode adminItems = mapper.readTree(adminList.body()).path("data").path("items");
        assertThat(adminItems.size()).isGreaterThanOrEqualTo(2);

        // 2. PATIENT only sees app1 (mainPatient)
        HttpResponse<String> patientList = send("GET", "/api/v1/appointments", null, token(Role.PATIENT));
        assertThat(patientList.statusCode()).isEqualTo(200);
        JsonNode patientItems = mapper.readTree(patientList.body()).path("data").path("items");
        assertThat(patientItems).extracting(item -> item.path("id").asText()).contains(app1Id).doesNotContain(app2Id);

        // 3. GET /appointments/{id}
        // PATIENT can view own app1
        HttpResponse<String> pGetOwn = send("GET", "/api/v1/appointments/" + app1Id, null, token(Role.PATIENT));
        assertThat(pGetOwn.statusCode()).isEqualTo(200);

        // PATIENT viewing app2 of other patient returns 404
        HttpResponse<String> pGetOther = send("GET", "/api/v1/appointments/" + app2Id, null, token(Role.PATIENT));
        assertThat(pGetOther.statusCode()).isEqualTo(404);
    }

    @Test
    void cancellingAppointmentReleasesSlotAndAllowsRebookingWithHistoryPreserved() throws Exception {
        Instant slotStart = futureTime(3, 9, 0);
        String bookBody1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "rebook-p1",
                "reason", "Initial booking to be cancelled"
        ));

        // 1. First booking succeeds
        HttpResponse<String> res1 = send("POST", "/api/v1/appointments", bookBody1, token(Role.PATIENT));
        assertThat(res1.statusCode()).isEqualTo(201);
        String app1Id = mapper.readTree(res1.body()).path("data").path("id").asText();

        // 2. Second booking competing for the active slot is blocked
        String bookBody2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "rebook-p2",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> resBlocked = send("POST", "/api/v1/appointments", bookBody2, token(Role.RECEPTIONIST));
        assertThat(resBlocked.statusCode()).isEqualTo(409);

        // 3. Cancel the first appointment at the data level (without D08 cancel endpoint)
        jdbc.update("UPDATE appointments SET status = 'CANCELLED' WHERE id = ?", Long.parseLong(app1Id));

        // Verify active_slot_start_utc is released to NULL
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT status, active_slot_start_utc FROM appointments WHERE id = ?", Long.parseLong(app1Id));
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).get("status")).isEqualTo("CANCELLED");
        assertThat(rows.get(0).get("active_slot_start_utc")).isNull();

        // 4. Now second booking for the EXACT same slot succeeds!
        HttpResponse<String> resRebooked = send("POST", "/api/v1/appointments", bookBody2, token(Role.RECEPTIONIST));
        assertThat(resRebooked.statusCode()).isEqualTo(201);
        String app2Id = mapper.readTree(resRebooked.body()).path("data").path("id").asText();
        assertThat(app2Id).isNotEqualTo(app1Id);

        // 5. Verify both records exist in DB (full historical preservation)
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM appointments WHERE doctor_id = ? AND start_at_utc = (SELECT start_at_utc FROM appointments WHERE id = ?)",
                Integer.class, mainDoctor.getId(), Long.parseLong(app1Id));
        assertThat(count).isEqualTo(2);

        // 6. Verify active slot is re-blocked by the new appointment
        String bookBody3 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slotStart.toString(),
                "requestKey", "rebook-p3"
        ));
        HttpResponse<String> resBlockedAgain = send("POST", "/api/v1/appointments", bookBody3, token(Role.PATIENT));
        assertThat(resBlockedAgain.statusCode()).isEqualTo(409);
    }

    @Test
    void compositeForeignKeyEnforcesDoctorScheduleOwnership() {
        // Attempting to insert an appointment where schedule_id belongs to mainDoctor but doctor_id points to secondDoctor
        Instant slotStart = futureTime(3, 9, 30);
        Instant slotEnd = futureTime(3, 10, 0);
        String fp = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

        assertThrows(DataIntegrityViolationException.class, () -> {
            jdbc.update("INSERT INTO appointments(appointment_code, patient_id, doctor_id, schedule_id, created_by, "
                    + "start_at_utc, end_at_utc, status, reason, request_key, request_fingerprint, version, created_at, updated_at) "
                    + "VALUES ('APP-MISMATCH-1', ?, ?, ?, ?, ?, ?, 'PENDING', 'Mismatch doctor and schedule', 'req-mismatch-1', ?, 0, NOW(), NOW())",
                    mainPatient.getId(), secondDoctor.getId(), mainSchedule.getId(), actors.get(Role.PATIENT).getId(),
                    slotStart, slotEnd, fp);
        });
    }

    @Test
    void concurrentBookingAndScheduleBlockingSerializeCleanly() throws Exception {
        Instant slotStart = futureTime(3, 11, 30);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger bookStatus = new AtomicInteger(0);
        AtomicInteger patchStatus = new AtomicInteger(0);

        Future<?> patchFuture = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String patchBlocked = mapper.writeValueAsString(Map.of("status", "BLOCKED"));
                HttpResponse<String> res = send("PATCH", "/api/v1/doctor-schedules/" + mainSchedule.getId(), patchBlocked, token(Role.ADMIN));
                patchStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> bookFuture = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                Thread.sleep(100);
                String body = mapper.writeValueAsString(Map.of(
                        "scheduleId", mainSchedule.getId().toString(),
                        "startAt", slotStart.toString(),
                        "requestKey", "race-block-book"
                ));
                HttpResponse<String> res = send("POST", "/api/v1/appointments", body, token(Role.PATIENT));
                bookStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        patchFuture.get(10, TimeUnit.SECONDS);
        bookFuture.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        assertThat(patchStatus.get()).isEqualTo(200);
        assertThat(bookStatus.get()).isEqualTo(409);
    }

    private String tokenForUser(User user) throws Exception {
        String payload = mapper.writeValueAsString(Map.of("email", user.getEmail(), "password", password));
        HttpResponse<String> response = send("POST", "/api/v1/auth/login", payload, null);
        assertThat(response.statusCode()).isEqualTo(200);
        return mapper.readTree(response.body()).path("data").path("accessToken").asText();
    }

    @Test
    void patientAndReceptionistCanRescheduleAppointment() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);
        Instant slot3 = futureTime(3, 9, 30);

        // 1. Patient books slot 1
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "resched-book-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();
        long version0 = mapper.readTree(bookRes.body()).path("data").path("version").asLong();
        assertThat(version0).isEqualTo(0L);

        // 2. Patient reschedules from slot 1 to slot 2
        String reschedBody1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "expectedVersion", 0
        ));
        HttpResponse<String> patchRes1 = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody1, token(Role.PATIENT));
        assertThat(patchRes1.statusCode()).isEqualTo(200);
        JsonNode data1 = mapper.readTree(patchRes1.body()).path("data");
        assertThat(data1.path("id").asText()).isEqualTo(appId);
        assertThat(data1.path("startAt").asText()).isEqualTo(slot2.toString());
        assertThat(data1.path("status").asText()).isEqualTo("PENDING");
        assertThat(data1.path("version").asLong()).isEqualTo(1L);
        assertThat(data1.path("previousScheduleId").asText()).isEqualTo(mainSchedule.getId().toString());
        assertThat(data1.path("previousStartAt").asText()).isEqualTo(slot1.toString());
        assertThat(data1.path("rescheduledAt").asText()).isNotBlank();
        assertThat(data1.path("rescheduledBy").asText()).isNotBlank();

        // 3. Slot 1 is now freed: another booking on slot 1 succeeds
        String bookBodySlot1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "resched-rebook-slot1",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> rebookRes = send("POST", "/api/v1/appointments", bookBodySlot1, token(Role.RECEPTIONIST));
        assertThat(rebookRes.statusCode()).isEqualTo(201);

        // 4. Receptionist reschedules appId from slot 2 to slot 3
        String reschedBody2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot3.toString(),
                "expectedVersion", 1
        ));
        HttpResponse<String> patchRes2 = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody2, token(Role.RECEPTIONIST));
        assertThat(patchRes2.statusCode()).isEqualTo(200);
        JsonNode data2 = mapper.readTree(patchRes2.body()).path("data");
        assertThat(data2.path("id").asText()).isEqualTo(appId);
        assertThat(data2.path("startAt").asText()).isEqualTo(slot3.toString());
        assertThat(data2.path("status").asText()).isEqualTo("PENDING");
        assertThat(data2.path("version").asLong()).isEqualTo(2L);
    }

    @Test
    void rescheduleRbacAndOwnership() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "resched-rbac-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        String reschedBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "expectedVersion", 0
        ));

        // Unauthenticated -> 401
        HttpResponse<String> unauth = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, null);
        assertThat(unauth.statusCode()).isEqualTo(401);

        // ADMIN -> 403
        HttpResponse<String> adminRes = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, token(Role.ADMIN));
        assertThat(adminRes.statusCode()).isEqualTo(403);

        // DOCTOR -> 403
        HttpResponse<String> doctorRes = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, token(Role.DOCTOR));
        assertThat(doctorRes.statusCode()).isEqualTo(403);

        // Second patient (not owner) -> 404 (does not leak existence)
        String tokenP2 = tokenForUser(secondPatient.getUser());
        HttpResponse<String> otherPatientRes = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, tokenP2);
        assertThat(otherPatientRes.statusCode()).isEqualTo(404);
    }

    @Test
    void rescheduleValidationAndConflicts() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);

        // Book slot 1 for main patient
        String bookBody1 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "resched-val-1"
        ));
        HttpResponse<String> bookRes1 = send("POST", "/api/v1/appointments", bookBody1, token(Role.PATIENT));
        assertThat(bookRes1.statusCode()).isEqualTo(201);
        String app1Id = mapper.readTree(bookRes1.body()).path("data").path("id").asText();

        // Book slot 2 for second patient
        String bookBody2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "requestKey", "resched-val-2",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> bookRes2 = send("POST", "/api/v1/appointments", bookBody2, token(Role.RECEPTIONIST));
        assertThat(bookRes2.statusCode()).isEqualTo(201);

        // 1. Version conflict: wrong expectedVersion
        String bodyVersionConflict = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", futureTime(3, 10, 0).toString(),
                "expectedVersion", 99
        ));
        HttpResponse<String> resVer = send("PATCH", "/api/v1/appointments/" + app1Id + "/slot", bodyVersionConflict, token(Role.PATIENT));
        assertThat(resVer.statusCode()).isEqualTo(409);
        assertThat(resVer.body()).contains("VERSION_CONFLICT");

        // 2. Conflict: target slot 2 already booked
        String bodySlotBooked = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "expectedVersion", 0
        ));
        HttpResponse<String> resSlotBooked = send("PATCH", "/api/v1/appointments/" + app1Id + "/slot", bodySlotBooked, token(Role.PATIENT));
        assertThat(resSlotBooked.statusCode()).isEqualTo(409);
        assertThat(resSlotBooked.body()).contains("SLOT_ALREADY_BOOKED");

        // Verify app1 remains unchanged on slot 1 (rollback / atomicity)
        HttpResponse<String> getApp1 = send("GET", "/api/v1/appointments/" + app1Id, null, token(Role.PATIENT));
        assertThat(getApp1.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(getApp1.body()).path("data").path("startAt").asText()).isEqualTo(slot1.toString());
        assertThat(mapper.readTree(getApp1.body()).path("data").path("version").asLong()).isEqualTo(0L);

        // 3. Validation failed: negative expectedVersion
        String bodyNegVer = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", futureTime(3, 10, 0).toString(),
                "expectedVersion", -1
        ));
        HttpResponse<String> resNegVer = send("PATCH", "/api/v1/appointments/" + app1Id + "/slot", bodyNegVer, token(Role.PATIENT));
        assertThat(resNegVer.statusCode()).isEqualTo(400);

        // 4. Validation failed: misaligned startAt
        String bodyMisaligned = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", futureTime(3, 8, 15).toString(),
                "expectedVersion", 0
        ));
        HttpResponse<String> resMisaligned = send("PATCH", "/api/v1/appointments/" + app1Id + "/slot", bodyMisaligned, token(Role.PATIENT));
        assertThat(resMisaligned.statusCode()).isEqualTo(400);

        // 5. Validation failed: startAt in past
        String bodyPast = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", Instant.now().minus(Duration.ofHours(1)).toString(),
                "expectedVersion", 0
        ));
        HttpResponse<String> resPast = send("PATCH", "/api/v1/appointments/" + app1Id + "/slot", bodyPast, token(Role.PATIENT));
        assertThat(resPast.statusCode()).isEqualTo(400);
    }

    @Test
    void patientAndReceptionistCanCancelAppointmentAndReleaseSlot() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);

        // Book slot 1
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "cancel-test-1",
                "reason", "Khám định kỳ ban đầu"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // 1. Patient cancels appointment
        String cancelBody = mapper.writeValueAsString(Map.of(
                "reason", "Không thể đến khám đúng giờ",
                "expectedVersion", 0
        ));
        HttpResponse<String> cancelRes = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.PATIENT));
        assertThat(cancelRes.statusCode()).isEqualTo(200);
        JsonNode cancelData = mapper.readTree(cancelRes.body()).path("data");
        assertThat(cancelData.path("id").asText()).isEqualTo(appId);
        assertThat(cancelData.path("status").asText()).isEqualTo("CANCELLED");
        assertThat(cancelData.path("reason").asText()).isEqualTo("Khám định kỳ ban đầu");
        assertThat(cancelData.path("cancellationReason").asText()).isEqualTo("Không thể đến khám đúng giờ");
        assertThat(cancelData.path("cancelledAt").asText()).isNotBlank();
        assertThat(cancelData.path("cancelledBy").asText()).isNotBlank();
        assertThat(cancelData.path("version").asLong()).isEqualTo(1L);

        // 2. Slot is released: Rebooking the same slot succeeds
        String rebookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "cancel-rebook-2",
                "patientId", secondPatient.getId().toString()
        ));
        HttpResponse<String> rebookRes = send("POST", "/api/v1/appointments", rebookBody, token(Role.RECEPTIONIST));
        assertThat(rebookRes.statusCode()).isEqualTo(201);
        String newAppId = mapper.readTree(rebookRes.body()).path("data").path("id").asText();
        assertThat(newAppId).isNotEqualTo(appId);

        // 3. Repeated cancellation fails:
        // A. With stale version (expectedVersion = 0) -> 409 VERSION_CONFLICT
        HttpResponse<String> repeatStale = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.PATIENT));
        assertThat(repeatStale.statusCode()).isEqualTo(409);
        assertThat(repeatStale.body()).contains("VERSION_CONFLICT");

        // B. With current version (expectedVersion = 1) -> 409 INVALID_STATE_TRANSITION (already cancelled)
        String cancelBodyCurrentVer = mapper.writeValueAsString(Map.of(
                "reason", "Hủy lại lần 2",
                "expectedVersion", 1
        ));
        HttpResponse<String> repeatCurrent = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBodyCurrentVer, token(Role.PATIENT));
        assertThat(repeatCurrent.statusCode()).isEqualTo(409);
        assertThat(repeatCurrent.body()).contains("INVALID_STATE_TRANSITION");
    }

    @Test
    void cancelRbacAndOwnership() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "cancel-rbac-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        String cancelBody = mapper.writeValueAsString(Map.of(
                "reason", "Lý do hủy hợp lệ",
                "expectedVersion", 0
        ));

        // Unauthenticated -> 401
        HttpResponse<String> unauth = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, null);
        assertThat(unauth.statusCode()).isEqualTo(401);

        // ADMIN -> 403
        HttpResponse<String> adminRes = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.ADMIN));
        assertThat(adminRes.statusCode()).isEqualTo(403);

        // DOCTOR -> 403
        HttpResponse<String> docRes = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.DOCTOR));
        assertThat(docRes.statusCode()).isEqualTo(403);

        // Second patient -> 404
        String tokenP2 = tokenForUser(secondPatient.getUser());
        HttpResponse<String> otherPRes = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, tokenP2);
        assertThat(otherPRes.statusCode()).isEqualTo(404);
    }

    @Test
    void cancelValidationFailures() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "cancel-val-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // 1. Empty reason -> 400
        String emptyReason = mapper.writeValueAsString(Map.of(
                "reason", "   ",
                "expectedVersion", 0
        ));
        HttpResponse<String> resEmpty = send("POST", "/api/v1/appointments/" + appId + "/cancellation", emptyReason, token(Role.PATIENT));
        assertThat(resEmpty.statusCode()).isEqualTo(400);

        // 2. Negative expectedVersion -> 400
        String negVer = mapper.writeValueAsString(Map.of(
                "reason", "Valid reason",
                "expectedVersion", -1
        ));
        HttpResponse<String> resNeg = send("POST", "/api/v1/appointments/" + appId + "/cancellation", negVer, token(Role.PATIENT));
        assertThat(resNeg.statusCode()).isEqualTo(400);

        // 3. Reason 255 chars -> 200 OK
        String reason255 = "R".repeat(255);
        String body255 = mapper.writeValueAsString(Map.of(
                "reason", reason255,
                "expectedVersion", 0
        ));
        HttpResponse<String> res255 = send("POST", "/api/v1/appointments/" + appId + "/cancellation", body255, token(Role.PATIENT));
        assertThat(res255.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(res255.body()).path("data").path("cancellationReason").asText()).isEqualTo(reason255);

        // Book another appointment to test 256 chars
        Instant slot2 = futureTime(3, 9, 0);
        String bookBody2 = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot2.toString(),
                "requestKey", "cancel-val-2"
        ));
        HttpResponse<String> bookRes2 = send("POST", "/api/v1/appointments", bookBody2, token(Role.PATIENT));
        assertThat(bookRes2.statusCode()).isEqualTo(201);
        String app2Id = mapper.readTree(bookRes2.body()).path("data").path("id").asText();

        // 4. Reason 256 chars -> 400 VALIDATION_FAILED
        String reason256 = "R".repeat(256);
        String body256 = mapper.writeValueAsString(Map.of(
                "reason", reason256,
                "expectedVersion", 0
        ));
        HttpResponse<String> res256 = send("POST", "/api/v1/appointments/" + app2Id + "/cancellation", body256, token(Role.PATIENT));
        assertThat(res256.statusCode()).isEqualTo(400);
        assertThat(res256.body()).contains("VALIDATION_FAILED");
    }

    @Test
    void concurrentRescheduleAndBookingRace() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);

        // Patient 1 books slot 1
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "race-resched-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // Now two threads compete for slot 2:
        // Thread 1: Patient 1 reschedules app1 to slot 2
        // Thread 2: Receptionist books slot 2 for secondPatient
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger rescheduleStatus = new AtomicInteger(0);
        AtomicInteger bookStatus = new AtomicInteger(0);

        Future<?> f1 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String reschedBody = mapper.writeValueAsString(Map.of(
                        "scheduleId", mainSchedule.getId().toString(),
                        "startAt", slot2.toString(),
                        "expectedVersion", 0
                ));
                HttpResponse<String> res = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, token(Role.PATIENT));
                rescheduleStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> f2 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String bookBody2 = mapper.writeValueAsString(Map.of(
                        "scheduleId", mainSchedule.getId().toString(),
                        "startAt", slot2.toString(),
                        "requestKey", "race-competing-book",
                        "patientId", secondPatient.getId().toString()
                ));
                HttpResponse<String> res = send("POST", "/api/v1/appointments", bookBody2, token(Role.RECEPTIONIST));
                bookStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        // Exactly one succeeds (200 or 201), the other gets 409 SLOT_ALREADY_BOOKED
        List<Integer> statuses = List.of(rescheduleStatus.get(), bookStatus.get());
        assertThat(statuses).contains(409);
        boolean validOutcomes = statuses.contains(200) || statuses.contains(201);
        assertThat(validOutcomes).isTrue();
    }

    @Test
    void concurrentRescheduleAndCancellationRace() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);

        // Patient books slot 1
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "race-cancel-resched-1"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // Two threads race on the same appointment with expectedVersion 0:
        // Thread 1: Reschedule to slot 2
        // Thread 2: Cancel
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger rescheduleStatus = new AtomicInteger(0);
        AtomicInteger cancelStatus = new AtomicInteger(0);

        Future<?> f1 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String reschedBody = mapper.writeValueAsString(Map.of(
                        "scheduleId", mainSchedule.getId().toString(),
                        "startAt", slot2.toString(),
                        "expectedVersion", 0
                ));
                HttpResponse<String> res = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, token(Role.PATIENT));
                rescheduleStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> f2 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String cancelBody = mapper.writeValueAsString(Map.of(
                        "reason", "Raced cancellation",
                        "expectedVersion", 0
                ));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.PATIENT));
                cancelStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        // Exactly one succeeds with 200, the other fails with 409 (VERSION_CONFLICT or INVALID_STATE_TRANSITION)
        List<Integer> statuses2 = List.of(rescheduleStatus.get(), cancelStatus.get());
        assertThat(statuses2).contains(200).contains(409);
    }

    @Test
    void d09RbacPermissionsOnConfirmationCheckInAndNoShow() throws Exception {
        Instant slot = futureTime(3, 8, 30);
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot.toString(),
                "requestKey", "d09-rbac-test"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        String transitionBody = mapper.writeValueAsString(Map.of("expectedVersion", 0));

        // 401 unauthenticated
        for (String action : List.of("confirmation", "check-in", "no-show")) {
            HttpResponse<String> unauthRes = send("POST", "/api/v1/appointments/" + appId + "/" + action, transitionBody, null);
            assertThat(unauthRes.statusCode()).isEqualTo(401);
        }

        // 403 for ADMIN, DOCTOR, PATIENT
        for (Role role : List.of(Role.ADMIN, Role.DOCTOR, Role.PATIENT)) {
            for (String action : List.of("confirmation", "check-in", "no-show")) {
                HttpResponse<String> forbiddenRes = send("POST", "/api/v1/appointments/" + appId + "/" + action, transitionBody, token(role));
                assertThat(forbiddenRes.statusCode()).isEqualTo(403);
            }
        }

        // 200 for RECEPTIONIST on confirmation
        HttpResponse<String> okRes = send("POST", "/api/v1/appointments/" + appId + "/confirmation", transitionBody, token(Role.RECEPTIONIST));
        assertThat(okRes.statusCode()).isEqualTo(200);
        JsonNode data = mapper.readTree(okRes.body()).path("data");
        assertThat(data.path("status").asText()).isEqualTo("CONFIRMED");
        assertThat(data.path("version").asLong()).isEqualTo(1L);
        assertThat(data.path("confirmedAt").asText()).isNotEmpty();
        assertThat(data.path("confirmedBy").asText()).isEqualTo(actors.get(Role.RECEPTIONIST).getId().toString());
    }

    @Test
    void d09ConfirmationCheckInLifecycleAndRepeatedCheckIn() throws Exception {
        // Create schedule for today in VN timezone
        LocalDate todayVn = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh"));
        Instant todayStart = Instant.now().plus(Duration.ofMinutes(2)).truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        Instant todayEnd = todayStart.plus(Duration.ofMinutes(30));
        DoctorSchedule todaySchedule = schedules.saveAndFlush(new DoctorSchedule(
                mainDoctor, todayVn, todayStart, todayEnd, 30, ScheduleStatus.ACTIVE));

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", todaySchedule.getId().toString(),
                "startAt", todayStart.toString(),
                "requestKey", "d09-lifecycle-test",
                "patientId", mainPatient.getId().toString()
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.RECEPTIONIST));
        assertThat(bookRes.statusCode()).isEqualTo(201);
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // 1. Check-in directly from PENDING should fail with 409 INVALID_STATE_TRANSITION
        String checkInBody0 = mapper.writeValueAsString(Map.of("expectedVersion", 0));
        HttpResponse<String> prematureCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in", checkInBody0, token(Role.RECEPTIONIST));
        assertThat(prematureCheckIn.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(prematureCheckIn.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");

        // 2. Confirm appointment
        String confirmBody = mapper.writeValueAsString(Map.of("expectedVersion", 0));
        HttpResponse<String> confirmRes = send("POST", "/api/v1/appointments/" + appId + "/confirmation", confirmBody, token(Role.RECEPTIONIST));
        assertThat(confirmRes.statusCode()).isEqualTo(200);
        JsonNode confirmData = mapper.readTree(confirmRes.body()).path("data");
        assertThat(confirmData.path("status").asText()).isEqualTo("CONFIRMED");
        assertThat(confirmData.path("version").asLong()).isEqualTo(1L);

        // 3. Confirm again with stale version -> 409 VERSION_CONFLICT
        HttpResponse<String> staleConfirm = send("POST", "/api/v1/appointments/" + appId + "/confirmation", confirmBody, token(Role.RECEPTIONIST));
        assertThat(staleConfirm.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(staleConfirm.body()).path("code").asText()).isEqualTo("VERSION_CONFLICT");

        // 4. Confirm again with current version (1) -> 409 INVALID_STATE_TRANSITION (already CONFIRMED)
        String confirmBody1 = mapper.writeValueAsString(Map.of("expectedVersion", 1));
        HttpResponse<String> repeatedConfirm = send("POST", "/api/v1/appointments/" + appId + "/confirmation", confirmBody1, token(Role.RECEPTIONIST));
        assertThat(repeatedConfirm.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(repeatedConfirm.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");

        // 5. Check-in with version mismatch -> 409 VERSION_CONFLICT
        HttpResponse<String> wrongVersionCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in", checkInBody0, token(Role.RECEPTIONIST));
        assertThat(wrongVersionCheckIn.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(wrongVersionCheckIn.body()).path("code").asText()).isEqualTo("VERSION_CONFLICT");

        // 6. Check-in successfully with version 1
        HttpResponse<String> checkInRes = send("POST", "/api/v1/appointments/" + appId + "/check-in", confirmBody1, token(Role.RECEPTIONIST));
        assertThat(checkInRes.statusCode()).isEqualTo(200);
        JsonNode checkInData = mapper.readTree(checkInRes.body()).path("data");
        assertThat(checkInData.path("status").asText()).isEqualTo("CHECKED_IN");
        assertThat(checkInData.path("version").asLong()).isEqualTo(2L);
        assertThat(checkInData.path("checkedInAt").asText()).isNotEmpty();
        assertThat(checkInData.path("checkedInBy").asText()).isEqualTo(actors.get(Role.RECEPTIONIST).getId().toString());

        // 7. Repeated check-in with replay version (1) -> 200 OK, same version 2, no increment
        HttpResponse<String> replayCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in", confirmBody1, token(Role.RECEPTIONIST));
        assertThat(replayCheckIn.statusCode()).isEqualTo(200);
        JsonNode replayData = mapper.readTree(replayCheckIn.body()).path("data");
        assertThat(replayData.path("status").asText()).isEqualTo("CHECKED_IN");
        assertThat(replayData.path("version").asLong()).isEqualTo(2L);

        // 8. Repeated check-in with current version (2) -> 200 OK, same version 2
        String checkInBody2 = mapper.writeValueAsString(Map.of("expectedVersion", 2));
        HttpResponse<String> currentCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in", checkInBody2, token(Role.RECEPTIONIST));
        assertThat(currentCheckIn.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(currentCheckIn.body()).path("data").path("version").asLong()).isEqualTo(2L);

        // 9. Check-in with future version (99) -> 409 VERSION_CONFLICT
        String futureVersionBody = mapper.writeValueAsString(Map.of("expectedVersion", 99));
        HttpResponse<String> futureCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in", futureVersionBody, token(Role.RECEPTIONIST));
        assertThat(futureCheckIn.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(futureCheckIn.body()).path("code").asText()).isEqualTo("VERSION_CONFLICT");

        // 10. Check-in appointment cannot be cancelled or rescheduled -> 409 INVALID_STATE_TRANSITION
        String cancelBody = mapper.writeValueAsString(Map.of("reason", "Cannot cancel", "expectedVersion", 2));
        HttpResponse<String> cancelRes = send("POST", "/api/v1/appointments/" + appId + "/cancellation", cancelBody, token(Role.RECEPTIONIST));
        assertThat(cancelRes.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(cancelRes.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");
    }

    @Test
    void d09TimeBoundariesAndNoShowLifecycle() throws Exception {
        // Appointment in the future (3 days later)
        Instant futureSlot = futureTime(3, 8, 30);
        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", futureSlot.toString(),
                "requestKey", "d09-future-test"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // Confirm it
        send("POST", "/api/v1/appointments/" + appId + "/confirmation",
                mapper.writeValueAsString(Map.of("expectedVersion", 0)), token(Role.RECEPTIONIST));

        // Check-in on different date (not today) -> 409 INVALID_STATE_TRANSITION
        HttpResponse<String> wrongDateCheckIn = send("POST", "/api/v1/appointments/" + appId + "/check-in",
                mapper.writeValueAsString(Map.of("expectedVersion", 1)), token(Role.RECEPTIONIST));
        assertThat(wrongDateCheckIn.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(wrongDateCheckIn.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");

        // No-show before endAt (future slot) -> 409 INVALID_STATE_TRANSITION
        HttpResponse<String> prematureNoShow = send("POST", "/api/v1/appointments/" + appId + "/no-show",
                mapper.writeValueAsString(Map.of("expectedVersion", 1)), token(Role.RECEPTIONIST));
        assertThat(prematureNoShow.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(prematureNoShow.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");

        // Create an appointment with endAt in the past via JPA to simulate ended appointment
        Appointment appToUpdate = appointments.findById(Long.parseLong(appId)).orElseThrow();
        Instant pastStart = Instant.now().minus(Duration.ofHours(2));
        Instant pastEnd = Instant.now().minus(Duration.ofHours(1));
        org.springframework.test.util.ReflectionTestUtils.setField(appToUpdate, "startAt", pastStart);
        org.springframework.test.util.ReflectionTestUtils.setField(appToUpdate, "endAt", pastEnd);
        Appointment savedApp = appointments.saveAndFlush(appToUpdate);

        // Now endAt is past, mark as NO_SHOW with current version -> 200 OK
        Long currentVersion = savedApp.getVersion();
        HttpResponse<String> noShowRes = send("POST", "/api/v1/appointments/" + appId + "/no-show",
                mapper.writeValueAsString(Map.of("expectedVersion", currentVersion)), token(Role.RECEPTIONIST));
        assertThat(noShowRes.statusCode()).as("noShow body: %s", noShowRes.body()).isEqualTo(200);
        JsonNode noShowData = mapper.readTree(noShowRes.body()).path("data");
        assertThat(noShowData.path("status").asText()).isEqualTo("NO_SHOW");
        assertThat(noShowData.path("noShowAt").asText()).isNotEmpty();
        assertThat(noShowData.path("noShowBy").asText()).isEqualTo(actors.get(Role.RECEPTIONIST).getId().toString());
        assertThat(noShowData.path("version").asLong()).isEqualTo(currentVersion + 1);

        // Mark no-show again on already NO_SHOW appointment -> 409 INVALID_STATE_TRANSITION
        HttpResponse<String> repeatedNoShow = send("POST", "/api/v1/appointments/" + appId + "/no-show",
                mapper.writeValueAsString(Map.of("expectedVersion", currentVersion + 1)), token(Role.RECEPTIONIST));
        assertThat(repeatedNoShow.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(repeatedNoShow.body()).path("code").asText()).isEqualTo("INVALID_STATE_TRANSITION");
    }

    @Test
    void d09ConcurrentConfirmVsRescheduleRace() throws Exception {
        Instant slot1 = futureTime(3, 8, 30);
        Instant slot2 = futureTime(3, 9, 0);

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", mainSchedule.getId().toString(),
                "startAt", slot1.toString(),
                "requestKey", "d09-race-confirm-resched"
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.PATIENT));
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger confirmStatus = new AtomicInteger(0);
        AtomicInteger rescheduleStatus = new AtomicInteger(0);

        Future<?> f1 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String confirmBody = mapper.writeValueAsString(Map.of("expectedVersion", 0));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/confirmation", confirmBody, token(Role.RECEPTIONIST));
                confirmStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> f2 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String reschedBody = mapper.writeValueAsString(Map.of(
                        "scheduleId", mainSchedule.getId().toString(),
                        "startAt", slot2.toString(),
                        "expectedVersion", 0
                ));
                HttpResponse<String> res = send("PATCH", "/api/v1/appointments/" + appId + "/slot", reschedBody, token(Role.PATIENT));
                rescheduleStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        List<Integer> statuses = List.of(confirmStatus.get(), rescheduleStatus.get());
        assertThat(statuses).contains(200).contains(409);
    }

    @Test
    void d09ConcurrentCheckInDuplicateRequestRace() throws Exception {
        LocalDate todayVn = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh"));
        Instant todayStart = Instant.now().plus(Duration.ofMinutes(2)).truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        Instant todayEnd = todayStart.plus(Duration.ofMinutes(30));
        DoctorSchedule todaySchedule = schedules.saveAndFlush(new DoctorSchedule(
                mainDoctor, todayVn, todayStart, todayEnd, 30, ScheduleStatus.ACTIVE));

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", todaySchedule.getId().toString(),
                "startAt", todayStart.toString(),
                "requestKey", "d09-race-checkin-dup",
                "patientId", mainPatient.getId().toString()
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.RECEPTIONIST));
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // Confirm first
        send("POST", "/api/v1/appointments/" + appId + "/confirmation",
                mapper.writeValueAsString(Map.of("expectedVersion", 0)), token(Role.RECEPTIONIST));

        // Two concurrent threads both send check-in with expectedVersion 1 (check-in trùng request)
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger status1 = new AtomicInteger(0);
        AtomicInteger status2 = new AtomicInteger(0);
        java.util.concurrent.atomic.AtomicReference<String> body1 = new java.util.concurrent.atomic.AtomicReference<>();
        java.util.concurrent.atomic.AtomicReference<String> body2 = new java.util.concurrent.atomic.AtomicReference<>();

        Future<?> f1 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String body = mapper.writeValueAsString(Map.of("expectedVersion", 1));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/check-in", body, token(Role.RECEPTIONIST));
                status1.set(res.statusCode());
                body1.set(res.body());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> f2 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String body = mapper.writeValueAsString(Map.of("expectedVersion", 1));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/check-in", body, token(Role.RECEPTIONIST));
                status2.set(res.statusCode());
                body2.set(res.body());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        // At least one thread succeeds with 200; the other gets 200 (if serialized) or 409 VERSION_CONFLICT (if concurrent conflict)
        List<Integer> statuses = List.of(status1.get(), status2.get());
        assertThat(statuses).contains(200);
        for (int st : statuses) {
            assertThat(st).isIn(200, 409);
        }

        // Sequential replay of check-in MUST always return 200 OK without increasing version
        HttpResponse<String> replayRes = send("POST", "/api/v1/appointments/" + appId + "/check-in",
                mapper.writeValueAsString(Map.of("expectedVersion", 1)), token(Role.RECEPTIONIST));
        assertThat(replayRes.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(replayRes.body()).path("data").path("status").asText()).isEqualTo("CHECKED_IN");
        assertThat(mapper.readTree(replayRes.body()).path("data").path("version").asLong()).isEqualTo(2L);

        // Verify final appointment state in DB
        Appointment finalApp = appointments.findById(Long.parseLong(appId)).orElseThrow();
        assertThat(finalApp.getStatus()).isEqualTo(AppointmentStatus.CHECKED_IN);
        assertThat(finalApp.getVersion()).isEqualTo(2L);
    }

    @Test
    void d09ConcurrentNoShowVsCheckInRace() throws Exception {
        LocalDate todayVn = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh"));
        Instant todayStart = Instant.now().plus(Duration.ofMinutes(2)).truncatedTo(java.time.temporal.ChronoUnit.MINUTES);
        Instant todayEnd = todayStart.plus(Duration.ofMinutes(30));
        DoctorSchedule todaySchedule = schedules.saveAndFlush(new DoctorSchedule(
                mainDoctor, todayVn, todayStart, todayEnd, 30, ScheduleStatus.ACTIVE));

        String bookBody = mapper.writeValueAsString(Map.of(
                "scheduleId", todaySchedule.getId().toString(),
                "startAt", todayStart.toString(),
                "requestKey", "d09-race-noshow-checkin",
                "patientId", mainPatient.getId().toString()
        ));
        HttpResponse<String> bookRes = send("POST", "/api/v1/appointments", bookBody, token(Role.RECEPTIONIST));
        String appId = mapper.readTree(bookRes.body()).path("data").path("id").asText();

        // Confirm
        send("POST", "/api/v1/appointments/" + appId + "/confirmation",
                mapper.writeValueAsString(Map.of("expectedVersion", 0)), token(Role.RECEPTIONIST));

        // Two concurrent threads race:
        // Thread 1: Check-in
        // Thread 2: No-show (would fail if before endAt, or race with check-in)
        ExecutorService executor = Executors.newFixedThreadPool(2);
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);

        AtomicInteger checkInStatus = new AtomicInteger(0);
        AtomicInteger noShowStatus = new AtomicInteger(0);

        Future<?> f1 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String body = mapper.writeValueAsString(Map.of("expectedVersion", 1));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/check-in", body, token(Role.RECEPTIONIST));
                checkInStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        Future<?> f2 = executor.submit(() -> {
            ready.countDown();
            try {
                start.await();
                String body = mapper.writeValueAsString(Map.of("expectedVersion", 1));
                HttpResponse<String> res = send("POST", "/api/v1/appointments/" + appId + "/no-show", body, token(Role.RECEPTIONIST));
                noShowStatus.set(res.statusCode());
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });

        ready.await();
        start.countDown();
        f1.get(10, TimeUnit.SECONDS);
        f2.get(10, TimeUnit.SECONDS);
        executor.shutdown();

        // Check-in succeeds with 200 (since it's within appointment slot), no-show fails with 409
        assertThat(checkInStatus.get()).isEqualTo(200);
        assertThat(noShowStatus.get()).isEqualTo(409);
    }
}
