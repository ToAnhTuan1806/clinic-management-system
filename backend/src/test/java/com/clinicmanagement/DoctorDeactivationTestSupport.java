package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;

import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.service.JwtTokenService;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(DoctorDeactivationTestSupport.FixedTime.class)
@Timeout(90)
abstract class DoctorDeactivationTestSupport extends TestSecurityProperties {
    @TestConfiguration(proxyBeanMethods = false)
    static class FixedTime {
        @Bean @Primary Clock deactivationClock() {
            return Clock.fixed(Instant.now().truncatedTo(ChronoUnit.MICROS), ZoneOffset.UTC);
        }
    }

    @LocalServerPort private int port;
    @Autowired protected JdbcTemplate jdbc;
    @Autowired protected Clock clock;
    @Autowired protected ObjectMapper mapper;
    @Autowired private UserRepository users;
    @Autowired private JwtTokenService tokens;
    protected Instant start;

    @BeforeEach
    void fixtures() throws Exception {
        try (var connection = jdbc.getDataSource().getConnection()) {
            if (!connection.getMetaData().getDatabaseProductName().equals("H2")) {
                MySqlTestDatabase.requireIsolatedUrl(connection.getMetaData().getURL());
            }
        }
        for (String table : List.of("audit_logs", "notifications", "prescription_items", "prescriptions",
                "medical_records", "appointments", "doctor_schedules", "patients", "doctors", "specialties", "users")) {
            jdbc.update("DELETE FROM " + table);
        }
        for (Role role : Role.values()) {
            jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) "
                    + "VALUES(?,?,'synthetic-not-login','Synthetic deactivation',?,'ACTIVE',?,?)",
                    actorId(role), role.name().toLowerCase() + "@deactivation.invalid", role.name(),
                    Timestamp.from(clock.instant()), Timestamp.from(clock.instant()));
        }
        jdbc.update("INSERT INTO specialties(id,code,name,is_active,created_at,updated_at) VALUES(9701,'DC','Synthetic DC',TRUE,?,?)",
                Timestamp.from(clock.instant()), Timestamp.from(clock.instant()));
        jdbc.update("INSERT INTO doctors(id,user_id,specialty_id,doctor_code,is_active,created_at,updated_at) VALUES(9701,?,9701,'DC',TRUE,?,?)",
                actorId(Role.DOCTOR), Timestamp.from(clock.instant()), Timestamp.from(clock.instant()));
        jdbc.update("INSERT INTO patients(id,user_id,patient_code,full_name,is_active,created_at,updated_at) VALUES(9701,?,'DC','Synthetic patient',TRUE,?,?)",
                actorId(Role.PATIENT), Timestamp.from(clock.instant()), Timestamp.from(clock.instant()));
        var date = LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh")).plusDays(3);
        start = date.atTime(8, 0).atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toInstant();
        for (int i = 0; i < 2; i++) {
            Instant at = start.plusSeconds(i * 4 * 3600);
            jdbc.update("INSERT INTO doctor_schedules(id,doctor_id,work_date,start_at_utc,end_at_utc,slot_minutes,status,created_at,updated_at) "
                    + "VALUES(?,9701,?,?,?,30,'ACTIVE',?,?)", 9701 + i, date, Timestamp.from(at), Timestamp.from(at.plusSeconds(2 * 3600)),
                    Timestamp.from(clock.instant()), Timestamp.from(clock.instant()));
        }
    }

    @Test
    void dc01DoctorWithoutAppointmentsCanBeDeactivated() throws Exception {
        var before = snapshot();
        assertThat(deactivate().statusCode()).isEqualTo(200);
        assertThat(active()).isFalse();
        assertThat(snapshot()).isEqualTo(before);
    }

    @ParameterizedTest(name = "DC02-DC08 {0}, endAt-now={1}, blocked={2}")
    @CsvSource({"PENDING,600,true", "CONFIRMED,600,true", "CHECKED_IN,600,true", "IN_PROGRESS,600,true",
            "CHECKED_IN,-600,true", "IN_PROGRESS,-600,true", "COMPLETED,600,false", "CANCELLED,600,false",
            "NO_SHOW,600,false", "PENDING,-600,false", "CONFIRMED,-600,false", "PENDING,0,false", "CONFIRMED,0,false"})
    void dc02ThroughDc08StateAndExactUtcBoundary(String state, long seconds, boolean blocked) throws Exception {
        seedAppointment(state, clock.instant().plusSeconds(seconds));
        var before = snapshot();
        var response = deactivate();
        if (blocked) {
            conflict(response, "DOCTOR_HAS_ACTIVE_APPOINTMENTS");
            assertThat(active()).isTrue();
            assertThat(response.body()).doesNotContain("Synthetic patient", "deactivation.invalid", "patientId", "appointmentId");
        } else {
            assertThat(response.statusCode()).isEqualTo(200);
            assertThat(active()).isFalse();
        }
        assertThat(snapshot()).isEqualTo(before);
    }

    @ParameterizedTest
    @EnumSource(Role.class)
    void dc09OnlyAdminCanDeactivate(Role role) throws Exception {
        var response = send("PATCH", "/api/v1/doctors/9701", Map.of("isActive", false), role);
        assertThat(response.statusCode()).isEqualTo(role == Role.ADMIN ? 200 : 403);
        assertThat(active()).isEqualTo(role != Role.ADMIN);
    }

    @Test
    void dc09AnonymousCannotDeactivate() throws Exception {
        assertThat(send("PATCH", "/api/v1/doctors/9701", Map.of("isActive", false), null).statusCode()).isEqualTo(401);
        assertThat(active()).isTrue();
    }

    @Test
    void dc10NonDeactivationReactivationAndInactiveNoopRemainSupported() throws Exception {
        seedAppointment("IN_PROGRESS", clock.instant().minusSeconds(600));
        assertThat(send("PATCH", "/api/v1/doctors/9701", Map.of("biography", "Synthetic update"), Role.ADMIN).statusCode()).isEqualTo(200);
        assertThat(send("PATCH", "/api/v1/doctors/9701", Map.of("isActive", true), Role.ADMIN).statusCode()).isEqualTo(200);
        jdbc.update("UPDATE doctors SET is_active=FALSE WHERE id=9701");
        var before = snapshot();
        assertThat(deactivate().statusCode()).isEqualTo(200);
        assertThat(active()).isFalse();
        assertThat(send("PATCH", "/api/v1/doctors/9701", Map.of("isActive", true), Role.ADMIN).statusCode()).isEqualTo(200);
        assertThat(active()).isTrue();
        assertThat(snapshot()).isEqualTo(before);
    }

    protected void seedAppointment(String state, Instant end) {
        Instant at = end.minusSeconds(1800);
        jdbc.update("UPDATE doctor_schedules SET work_date=?,start_at_utc=?,end_at_utc=? WHERE id=9701",
                at.atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toLocalDate(), Timestamp.from(at), Timestamp.from(end));
        jdbc.update("INSERT INTO appointments(id,appointment_code,patient_id,doctor_id,schedule_id,created_by,"
                + "start_at_utc,end_at_utc,status,request_key,request_fingerprint,created_at,updated_at) "
                + "VALUES(9701,'DC-APT',9701,9701,9701,?,?,?,?,?, ?,?,?)",
                actorId(Role.RECEPTIONIST), Timestamp.from(at), Timestamp.from(end), state, "dc-fixture", "a".repeat(64),
                Timestamp.from(clock.instant().minusSeconds(7 * 86400)), Timestamp.from(clock.instant().minusSeconds(7 * 86400)));
    }

    protected List<List<Map<String, Object>>> snapshot() {
        return List.of("appointments", "notifications", "audit_logs", "doctor_schedules", "patients", "medical_records", "prescriptions")
                .stream().map(t -> jdbc.queryForList("SELECT * FROM " + t + " ORDER BY id")).toList();
    }

    protected boolean active() {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT is_active FROM doctors WHERE id=9701", Boolean.class));
    }

    protected HttpResponse<String> deactivate() throws Exception {
        return send("PATCH", "/api/v1/doctors/9701", Map.of("isActive", false), Role.ADMIN);
    }

    protected Map<String, Object> booking() {
        return Map.of("scheduleId", "9701", "patientId", "9701", "startAt", start.toString(), "requestKey", "dc-booking");
    }

    protected HttpResponse<String> book() throws Exception {
        return send("POST", "/api/v1/appointments", booking(), Role.RECEPTIONIST);
    }

    protected HttpResponse<String> move() throws Exception {
        return send("PATCH", "/api/v1/appointments/9701/slot", Map.of("scheduleId", "9702", "expectedVersion", 0,
                "startAt", start.plusSeconds(4 * 3600).toString()), Role.RECEPTIONIST);
    }

    protected void conflict(HttpResponse<String> response, String code) throws Exception {
        assertThat(response.statusCode()).isEqualTo(409);
        assertThat(mapper.readTree(response.body()).path("code").asText()).isEqualTo(code);
        assertThat(response.headers().firstValue("Content-Type").orElse("")).startsWith("application/problem+json");
    }

    protected HttpResponse<String> send(String method, String path, Object body, Role role) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).timeout(Duration.ofSeconds(40))
                .header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)));
        if (role != null) request.header("Authorization", "Bearer " + tokens.issue(users.findById(actorId(role)).orElseThrow()));
        try (var client = HttpClient.newHttpClient()) {
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }

    private static long actorId(Role role) { return 9701L + role.ordinal(); }
}
