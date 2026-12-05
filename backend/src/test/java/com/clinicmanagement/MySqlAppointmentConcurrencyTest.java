package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;

import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.DoctorRepository;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.service.JwtTokenService;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.aopalliance.intercept.MethodInterceptor;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.aop.framework.Advised;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.ObjectMapper;

@Tag("mysql")
@ActiveProfiles("mysql-integration")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Timeout(90)
class MySqlAppointmentConcurrencyTest extends TestSecurityProperties {
    @LocalServerPort private int port;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper mapper;
    @Autowired private UserRepository users;
    @Autowired private JwtTokenService tokens;
    @Autowired private DoctorRepository doctors;
    @Autowired private PatientRepository patients;
    private String bearer;
    private Instant source;
    private Instant target;
    private long appointmentId;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        MySqlTestDatabase.properties(registry);
    }

    @BeforeEach
    void prepare() throws Exception {
        try (var connection = jdbc.getDataSource().getConnection()) {
            MySqlTestDatabase.requireIsolatedUrl(connection.getMetaData().getURL());
        }
        for (String table : List.of("audit_logs", "notifications", "prescription_items", "prescriptions", "medical_records",
                "appointments", "doctor_schedules", "patients", "doctors", "specialties", "users")) {
            jdbc.update("DELETE FROM " + table);
        }
        for (Role role : List.of(Role.DOCTOR, Role.PATIENT, Role.RECEPTIONIST)) {
            long id = 9001 + List.of(Role.DOCTOR, Role.PATIENT, Role.RECEPTIONIST).indexOf(role);
            jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) "
                    + "VALUES(?,?,'synthetic-not-login','Concurrency fixture',?,'ACTIVE',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",
                    id, role.name().toLowerCase() + "@concurrency.invalid", role.name());
        }
        jdbc.update("INSERT INTO specialties(id,code,name,created_at,updated_at) VALUES(9001,'RACE','Concurrency',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))");
        jdbc.update("INSERT INTO doctors(id,user_id,specialty_id,doctor_code,created_at,updated_at) VALUES(9001,9001,9001,'RACE',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))");
        jdbc.update("INSERT INTO patients(id,user_id,patient_code,full_name,created_at,updated_at) VALUES(9001,9002,'RACE','Concurrency',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))");
        var date = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh")).plusDays(3);
        source = date.atTime(8, 0).atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toInstant();
        target = source.plusSeconds(5 * 3600);
        for (int i = 0; i < 2; i++) {
            Instant start = i == 0 ? source : target;
            jdbc.update("INSERT INTO doctor_schedules(id,doctor_id,work_date,start_at_utc,end_at_utc,created_at,updated_at) "
                    + "VALUES(?,9001,?,?,?,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))",
                    9001 + i, date, java.sql.Timestamp.from(start), java.sql.Timestamp.from(start.plusSeconds(4 * 3600)));
        }
        bearer = tokens.issue(users.findById(9003L).orElseThrow());
        var booked = send("POST", "/api/v1/appointments", booking(false));
        assertThat(booked.statusCode()).isEqualTo(201);
        appointmentId = mapper.readTree(booked.body()).path("data").path("id").asLong();
    }

    @Test
    void sameSlotNoopRequiresCurrentVersionAndEmitsNoEvents() throws Exception {
        var before = snapshot();
        var response = mutation("same");
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(mapper.readTree(response.body()).path("data").path("version").asLong()).isZero();
        assertThat(snapshot()).isEqualTo(before);
        assertThat(mutation("confirm").statusCode()).isEqualTo(200);
        before = snapshot();
        assertConflict(mutation("same"), "VERSION_CONFLICT");
        assertThat(snapshot()).isEqualTo(before);
    }

    @ParameterizedTest
    @CsvSource({"cancel,same,CANCELLED", "confirm,same,CONFIRMED", "cancel,move,CANCELLED",
            "move,cancel,PENDING", "cancel,cancel,CANCELLED", "move,move,PENDING",
            "confirm,cancel,CONFIRMED", "cancel,confirm,CANCELLED"})
    void staleMutationAfterDoctorLockConflictsWithoutSideEffects(String first, String second, String state) throws Exception {
        var responses = ordered(() -> mutation(first), () -> mutation(second));
        assertThat(responses.getFirst().statusCode()).isEqualTo(200);
        assertConflict(responses.getLast(), "VERSION_CONFLICT");
        var row = jdbc.queryForMap("SELECT * FROM appointments WHERE id=?", appointmentId);
        assertThat(row.get("status")).isEqualTo(state);
        assertThat(((Number) row.get("version")).longValue()).isEqualTo(1);
        var persistedStart = jdbc.queryForObject("SELECT start_at_utc FROM appointments WHERE id=?", java.sql.Timestamp.class, appointmentId);
        assertThat(persistedStart.toInstant()).isEqualTo(first.equals("move") ? target : source);
        assertThat(row.get("rescheduled_at") != null).isEqualTo(first.equals("move"));
        assertThat(row.get("cancelled_at") != null).isEqualTo(first.equals("cancel"));
        assertThat(row.get("confirmed_at") != null).isEqualTo(first.equals("confirm"));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(4);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications WHERE event_type=?", Long.class,
                "APPOINTMENT_" + (first.equals("move") ? "RESCHEDULED" : first.equals("cancel") ? "CANCELLED" : "CONFIRMED")))
                .isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments WHERE active_slot_start_utc IS NOT NULL", Long.class))
                .isEqualTo(first.equals("cancel") ? 0 : 1);
    }

    @Test
    void bookingWinsTargetSlotBeforeRescheduleChecksAvailability() throws Exception {
        var responses = ordered(() -> send("POST", "/api/v1/appointments", booking(true)), () -> mutation("move"));
        assertThat(responses.getFirst().statusCode()).isEqualTo(201);
        assertConflict(responses.getLast(), "SLOT_ALREADY_BOOKED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments WHERE schedule_id=9002", Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=?", Long.class, appointmentId)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(4);
    }

    @ParameterizedTest
    @CsvSource({"block,move", "move,block", "block,book"})
    void scheduleBlockingAndSlotWritesSerialize(String first, String second) throws Exception {
        var responses = ordered(() -> mutation(first), () -> mutation(second));
        assertThat(responses.getFirst().statusCode()).isEqualTo(200);
        assertConflict(responses.getLast(), first.equals("block") ? "SCHEDULE_BLOCKED" : "SCHEDULE_HAS_APPOINTMENTS");
        assertThat(jdbc.queryForObject("SELECT status FROM doctor_schedules WHERE id=9002", String.class))
                .isEqualTo(first.equals("block") ? "BLOCKED" : "ACTIVE");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments WHERE schedule_id=9002", Long.class))
                .isEqualTo(first.equals("block") ? 0 : 1);
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=?", Long.class, appointmentId))
                .isEqualTo(first.equals("block") ? 0 : 1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(first.equals("block") ? 1 : 2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(first.equals("block") ? 2 : 4);
    }

    // Pause A only after the real DB lock; B reaches the same lock only after reading its entity.
    private List<HttpResponse<String>> ordered(Callable<HttpResponse<String>> first, Callable<HttpResponse<String>> second) throws Exception {
        var acquired = new CountDownLatch(1);
        var waiting = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var calls = new AtomicInteger();
        MethodInterceptor gate = invocation -> {
            if (!invocation.getMethod().getName().equals("findLocked")) return invocation.proceed();
            if (calls.incrementAndGet() == 1) {
                Object result = invocation.proceed();
                acquired.countDown();
                assertThat(release.await(20, TimeUnit.SECONDS)).as("Release first Doctor lock").isTrue();
                return result;
            }
            waiting.countDown();
            return invocation.proceed();
        };
        MethodInterceptor userGate = invocation -> {
            if (invocation.getMethod().getName().equals("findLocked") && acquired.getCount() == 0) waiting.countDown();
            return invocation.proceed();
        };
        var patientProxy = (Advised) patients;
        patientProxy.addAdvice(0, userGate);
        var userProxy = (Advised) users;
        userProxy.addAdvice(0, userGate);
        var proxy = (Advised) doctors;
        proxy.addAdvice(0, gate);
        try (var executor = Executors.newFixedThreadPool(2)) {
            try {
                var a = executor.submit(first);
                assertThat(acquired.await(20, TimeUnit.SECONDS)).as("First request owns Doctor lock").isTrue();
                var b = executor.submit(second);
                assertThat(waiting.await(20, TimeUnit.SECONDS)).as("Second request read before Doctor lock").isTrue();
                release.countDown();
                return List.of(a.get(40, TimeUnit.SECONDS), b.get(40, TimeUnit.SECONDS));
            } finally {
                release.countDown();
                executor.shutdownNow();
            }
        } finally {
            proxy.removeAdvice(gate);
            userProxy.removeAdvice(userGate);
            patientProxy.removeAdvice(userGate);
        }
    }

    private HttpResponse<String> mutation(String operation) throws Exception {
        if (operation.equals("book")) return send("POST", "/api/v1/appointments", booking(true));
        if (operation.equals("block")) return send("PATCH", "/api/v1/doctor-schedules/9002", Map.of("status", "BLOCKED"));
        String path = "/api/v1/appointments/" + appointmentId;
        return switch (operation) {
            case "cancel" -> send("POST", path + "/cancellation", Map.of("expectedVersion", 0, "reason", "Concurrent cancellation"));
            case "confirm" -> send("POST", path + "/confirmation", Map.of("expectedVersion", 0));
            default -> send("PATCH", path + "/slot", Map.of("expectedVersion", 0,
                    "scheduleId", operation.equals("same") ? "9001" : "9002", "startAt", (operation.equals("same") ? source : target).toString()));
        };
    }

    private Map<String, Object> booking(boolean atTarget) {
        return Map.of("scheduleId", atTarget ? "9002" : "9001", "patientId", "9001",
                "startAt", (atTarget ? target : source).toString(), "requestKey", atTarget ? "race-target" : "race-source");
    }

    private HttpResponse<String> send(String method, String path, Object body) throws Exception {
        try (var client = HttpClient.newHttpClient()) {
            return client.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                    .timeout(Duration.ofSeconds(40)).header("Authorization", "Bearer " + bearer)
                    .header("Content-Type", "application/json")
                    .method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))).build(),
                    HttpResponse.BodyHandlers.ofString());
        }
    }

    private void assertConflict(HttpResponse<String> response, String code) {
        assertThat(response.statusCode()).as("HTTP conflict").isEqualTo(409);
        assertThat(mapper.readTree(response.body()).path("code").asText()).isEqualTo(code);
        assertThat(response.headers().firstValue("Content-Type").orElse("")).contains("application/problem+json");
    }

    private List<List<Map<String, Object>>> snapshot() {
        return List.of(jdbc.queryForList("SELECT * FROM appointments ORDER BY id"),
                jdbc.queryForList("SELECT * FROM notifications ORDER BY id"), jdbc.queryForList("SELECT * FROM audit_logs ORDER BY id"));
    }
}
