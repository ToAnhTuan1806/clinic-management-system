package com.clinicmanagement.security;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.clinicmanagement.entity.AuthProvider;
import com.clinicmanagement.entity.User;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.nimbusds.jose.JWSAlgorithm;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Date;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@Import(GoogleAuthHttpSecurityIntegrationTest.RealVerifierTestConfig.class)
class GoogleAuthHttpSecurityIntegrationTest {
    private static final Clock FIXED_CLOCK = Clock.fixed(GoogleTestTokenFixture.NOW, ZoneOffset.UTC);
    private static final AtomicReference<NimbusGoogleIdTokenVerifier> ACTIVE_VERIFIER = new AtomicReference<>();
    private static GoogleTestTokenFixture fixture;

    @LocalServerPort
    private int port;

    @Autowired
    private UserRepository users;

    @Autowired
    private PatientRepository patients;

    @Autowired
    private PasswordEncoder passwords;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ObjectMapper objectMapper;

    private final HttpClient http = HttpClient.newHttpClient();
    private User baselineLocalUser;
    private String baselinePasswordHash;

    @TestConfiguration
    static class RealVerifierTestConfig {
        @Bean
        @Primary
        GoogleIdTokenVerifier realGoogleIdTokenVerifier() {
            return idToken -> ACTIVE_VERIFIER.get().verify(idToken);
        }
    }

    @BeforeAll
    static void startFixture() throws Exception {
        fixture = new GoogleTestTokenFixture();
    }

    @AfterAll
    static void stopFixture() throws Exception {
        if (fixture != null) {
            fixture.close();
        }
    }

    @DynamicPropertySource
    static void registerDynamicJwtSecret(DynamicPropertyRegistry registry) {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        registry.add("clinic.security.jwt.secret-base64", () -> Base64.getEncoder().encodeToString(key));
    }

    @BeforeEach
    void setUp() {
        fixture.serveKeys(fixture.primaryKey());
        fixture.resetRequestCount();
        ACTIVE_VERIFIER.set(new NimbusGoogleIdTokenVerifier(
                GoogleTestTokenFixture.CLIENT_ID, fixture.jwksUri(), FIXED_CLOCK));
        jdbc.execute("DELETE FROM audit_logs");
        jdbc.execute("DELETE FROM notifications");
        jdbc.execute("DELETE FROM prescription_items");
        jdbc.execute("DELETE FROM prescriptions");
        jdbc.execute("DELETE FROM medical_records");
        jdbc.execute("DELETE FROM appointments");
        jdbc.execute("DELETE FROM doctor_schedules");
        jdbc.execute("DELETE FROM patients");
        jdbc.execute("DELETE FROM doctors");
        jdbc.execute("DELETE FROM specialties");
        jdbc.execute("DELETE FROM users");

        baselineLocalUser = users.saveAndFlush(User.registerPatient(
                "existing.local@example.com",
                passwords.encode("StrongPassword123!"),
                "Existing Local Patient"));
        baselinePasswordHash = baselineLocalUser.getPasswordHash();
    }

    @Test
    void validCryptographicGoogleTokenIssuesJwtAndCreatesPatient() throws Exception {
        String idToken = fixture.sign(
                fixture.validClaims()
                        .subject("real-http-sub-001")
                        .claim("email", "Real.Http.Patient@Example.com")
                        .claim("name", "Tran Thi Minh")
                        .build(),
                fixture.primaryKey());

        HttpResponse<String> response = postRaw("{\"idToken\":\"" + idToken + "\"}");
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");

        JsonNode data = objectMapper.readTree(response.body()).path("data");
        String accessToken = data.path("accessToken").asString();
        assertThat(accessToken).isNotBlank();
        assertThat(data.path("tokenType").asString()).isEqualTo("Bearer");
        assertThat(data.path("expiresIn").asLong()).isEqualTo(1800L);
        assertThat(data.path("user").path("email").asString()).isEqualTo("real.http.patient@example.com");
        assertThat(data.path("user").path("role").asString()).isEqualTo("PATIENT");

        assertThat(users.count()).isEqualTo(2);
        assertThat(patients.count()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(1L);

        HttpResponse<String> meResponse = http.send(
                HttpRequest.newBuilder(uri("/api/v1/auth/me"))
                        .header("Authorization", "Bearer " + accessToken)
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(meResponse.statusCode()).isEqualTo(200);
        assertThat(objectMapper.readTree(meResponse.body()).path("data").path("email").asString())
                .isEqualTo("real.http.patient@example.com");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "invalid-signature",
            "invalid-audience",
            "invalid-issuer",
            "expired",
            "missing-exp",
            "unverified-email",
            "missing-email-verified"
    })
    void rejectedGoogleTokensReturnRfc9457UnauthorizedWithoutSideEffectsOrLeaks(String scenario) throws Exception {
        String idToken = switch (scenario) {
            case "invalid-signature" -> fixture.sign(
                    fixture.validClaims().claim("email", "existing.local@example.com").build(),
                    fixture.untrustedKey(),
                    JWSAlgorithm.RS256,
                    fixture.primaryKey().getKeyID());
            case "invalid-audience" -> fixture.sign(
                    fixture.validClaims().audience("wrong-client.apps.googleusercontent.com").build(),
                    fixture.primaryKey());
            case "invalid-issuer" -> fixture.sign(
                    fixture.validClaims().issuer("https://evil.example.com").build(),
                    fixture.primaryKey());
            case "expired" -> fixture.sign(
                    fixture.validClaims()
                            .issueTime(Date.from(GoogleTestTokenFixture.NOW.minusSeconds(600)))
                            .expirationTime(Date.from(GoogleTestTokenFixture.NOW.minusSeconds(120)))
                            .build(),
                    fixture.primaryKey());
            case "missing-exp" -> fixture.sign(
                    fixture.validClaims().expirationTime(null).build(),
                    fixture.primaryKey());
            case "unverified-email" -> fixture.sign(
                    fixture.validClaims().claim("email_verified", false).build(),
                    fixture.primaryKey());
            case "missing-email-verified" -> fixture.sign(
                    fixture.validClaims().claim("email_verified", null).build(),
                    fixture.primaryKey());
            default -> throw new IllegalArgumentException(scenario);
        };

        Logger appLogger = (Logger) LoggerFactory.getLogger("com.clinicmanagement");
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        appLogger.addAppender(appender);
        try {
            HttpResponse<String> response = postRaw("{\"idToken\":\"" + idToken + "\"}");
            assertRfc9457Error(response, 401, "INVALID_GOOGLE_TOKEN", idToken);
            assertBaselineUnchanged();

            String logs = appender.list.stream()
                    .map(ILoggingEvent::getFormattedMessage)
                    .reduce("", (a, b) -> a + "\n" + b);
            assertThat(logs).doesNotContain(idToken);
            assertThat(logs).doesNotContain(idToken.split("\\.")[2]);
        } finally {
            appLogger.detachAppender(appender);
        }
    }

    @Test
    void missingGoogleClientIdReturnsRfc9457ServiceUnavailableWithoutSideEffects() throws Exception {
        ACTIVE_VERIFIER.set(new NimbusGoogleIdTokenVerifier("", fixture.jwksUri(), FIXED_CLOCK));
        String validToken = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());

        HttpResponse<String> response = postRaw("{\"idToken\":\"" + validToken + "\"}");
        assertRfc9457Error(response, 503, "GOOGLE_AUTH_NOT_CONFIGURED", validToken);
        assertBaselineUnchanged();
        assertThat(fixture.requestCount()).isZero();
    }

    @Test
    void invalidRequestBodiesReturnRfc9457BadRequestWithoutSideEffectsOrLeaks() throws Exception {
        String oversizedSentinel = "OVERSIZED_SENSITIVE_TOKEN_" + "a".repeat(4080);

        HttpResponse<String> missingField = postRaw("{}");
        assertRfc9457BadRequest(missingField, "VALIDATION_FAILED", null);
        assertThat(objectMapper.readTree(missingField.body()).path("errors").toString()).contains("idToken");

        HttpResponse<String> blankToken = postRaw("{\"idToken\":\"   \"}");
        assertRfc9457BadRequest(blankToken, "VALIDATION_FAILED", null);

        HttpResponse<String> oversized = postRaw("{\"idToken\":\"" + oversizedSentinel + "\"}");
        assertRfc9457BadRequest(oversized, "VALIDATION_FAILED", oversizedSentinel);

        HttpResponse<String> unknownProperty = postRaw("{\"idToken\":\"valid-shape\",\"role\":\"ADMIN\"}");
        assertRfc9457BadRequest(unknownProperty, "HTTP_400", "valid-shape");

        HttpResponse<String> malformedJson = postRaw("{not-json");
        assertRfc9457BadRequest(malformedJson, "HTTP_400", null);

        assertBaselineUnchanged();
    }

    private void assertRfc9457Error(HttpResponse<String> response, int expectedStatus,
                                    String expectedCode, String sensitiveToken) throws Exception {
        assertThat(response.statusCode()).isEqualTo(expectedStatus);
        assertThat(response.headers().firstValue("Content-Type").orElse(""))
                .contains("application/problem+json");
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(response.body()).doesNotContain("accessToken");
        if (sensitiveToken != null) {
            assertThat(response.body()).doesNotContain(sensitiveToken);
        }

        JsonNode problem = objectMapper.readTree(response.body());
        assertThat(problem.path("status").asInt()).isEqualTo(expectedStatus);
        assertThat(problem.path("code").asString()).isEqualTo(expectedCode);
        assertThat(problem.path("title").asString()).isNotBlank();
        assertThat(problem.path("detail").asString()).isNotBlank();
        assertThat(problem.path("instance").asString()).isEqualTo("/api/v1/auth/google");
    }

    private void assertRfc9457BadRequest(HttpResponse<String> response, String expectedCode,
                                         String sensitiveToken) throws Exception {
        assertThat(response.statusCode()).isEqualTo(400);
        assertThat(response.headers().firstValue("Content-Type").orElse(""))
                .contains("application/problem+json");
        assertThat(response.body()).doesNotContain("accessToken");
        if (sensitiveToken != null) {
            assertThat(response.body()).doesNotContain(sensitiveToken);
        }

        JsonNode problem = objectMapper.readTree(response.body());
        assertThat(problem.path("status").asInt()).isEqualTo(400);
        assertThat(problem.path("code").asString()).isEqualTo(expectedCode);
        assertThat(problem.path("instance").asString()).isEqualTo("/api/v1/auth/google");
    }

    private void assertBaselineUnchanged() {
        assertThat(users.count()).isEqualTo(1);
        assertThat(patients.count()).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isZero();

        User persisted = users.findById(baselineLocalUser.getId()).orElseThrow();
        assertThat(persisted.getEmail()).isEqualTo("existing.local@example.com");
        assertThat(persisted.getPasswordHash()).isEqualTo(baselinePasswordHash);
        assertThat(persisted.getAuthProvider()).isEqualTo(AuthProvider.LOCAL);
        assertThat(persisted.getGoogleSub()).isNull();
        assertThat(persisted.getLastLoginAt()).isNull();
    }

    private HttpResponse<String> postRaw(String jsonBody) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(uri("/api/v1/auth/google"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody))
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private URI uri(String path) {
        return URI.create("http://127.0.0.1:" + port + path);
    }
}
