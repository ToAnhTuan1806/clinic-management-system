package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

import com.clinicmanagement.entity.AuthProvider;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.entity.User;
import com.clinicmanagement.exception.AuthApiException;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.security.GoogleIdTokenVerifier;
import com.clinicmanagement.security.GoogleUserClaims;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.util.Base64;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class GoogleAuthIntegrationTest {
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

    @MockitoBean
    private GoogleIdTokenVerifier googleVerifier;

    private final HttpClient http = HttpClient.newHttpClient();

    @DynamicPropertySource
    static void registerDynamicJwtSecret(DynamicPropertyRegistry registry) {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        registry.add("clinic.security.jwt.secret-base64", () -> Base64.getEncoder().encodeToString(key));
    }

    @BeforeEach
    void cleanDatabase() throws Exception {
        try (var connection = jdbc.getDataSource().getConnection()) {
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
        jdbc.execute("DELETE FROM patients");
        jdbc.execute("DELETE FROM doctors");
        jdbc.execute("DELETE FROM specialties");
        jdbc.execute("DELETE FROM users");
    }

    @Test
    void newGoogleUserCreatesPatientAndLinkedProfileAndCanAccessProtectedEndpoints() throws Exception {
        when(googleVerifier.verify("valid-google-token"))
                .thenAnswer(invocation -> {
                    assertThat(org.springframework.transaction.support.TransactionSynchronizationManager
                            .isActualTransactionActive()).isFalse();
                    return new GoogleUserClaims("google-sub-1001", "patient.google@example.com", "Nguyễn Minh Anh", true);
                });

        HttpResponse<String> response = postGoogle("valid-google-token");
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");

        JsonNode root = objectMapper.readTree(response.body()).path("data");
        String accessToken = root.path("accessToken").asString();
        assertThat(accessToken).isNotBlank();
        assertThat(root.path("user").path("role").asString()).isEqualTo("PATIENT");
        assertThat(root.path("user").path("email").asString()).isEqualTo("patient.google@example.com");

        User saved = users.findByGoogleSub("google-sub-1001").orElseThrow();
        assertThat(saved.getAuthProvider()).isEqualTo(AuthProvider.GOOGLE);
        assertThat(saved.getRole()).isEqualTo(Role.PATIENT);
        assertThat(patients.existsByUserId(saved.getId())).isTrue();

        // Issued token works on /api/v1/me/patient-profile
        HttpRequest profileReq = HttpRequest.newBuilder(uri("/api/v1/me/patient-profile"))
                .header("Authorization", "Bearer " + accessToken)
                .GET().build();
        HttpResponse<String> profileResp = http.send(profileReq, HttpResponse.BodyHandlers.ofString());
        assertThat(profileResp.statusCode()).isEqualTo(200);
        assertThat(profileResp.body()).contains("PT-G-" + saved.getId());

        // Second sign-in reuses existing user and does not duplicate
        HttpResponse<String> second = postGoogle("valid-google-token");
        assertThat(second.statusCode()).isEqualTo(200);
        assertThat(objectMapper.readTree(second.body()).path("data").path("user").path("id").asString())
                .isEqualTo(saved.getId().toString());
        assertThat(users.count()).isEqualTo(1);
        assertThat(patients.count()).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"local@example.com", " LOCAL@EXAMPLE.COM "})
    void localEmailCannotBeAutomaticallyLinked(String email) throws Exception {
        User local = users.saveAndFlush(User.registerPatient("local@example.com",
                passwords.encode("StrongPassword123!"), "Local Patient"));
        String hash = local.getPasswordHash();
        when(googleVerifier.verify("local-token"))
                .thenReturn(new GoogleUserClaims("new-sub", email, "Google Patient", true));

        HttpResponse<String> response = postGoogle("local-token");
        assertThat(response.statusCode()).isEqualTo(409);
        assertThat(response.body()).contains("\"code\":\"GOOGLE_ACCOUNT_LINK_REQUIRED\"")
                .doesNotContain("accessToken");
        User unchanged = users.findById(local.getId()).orElseThrow();
        assertThat(unchanged.getGoogleSub()).isNull();
        assertThat(unchanged.getAuthProvider()).isEqualTo(AuthProvider.LOCAL);
        assertThat(unchanged.getPasswordHash()).isEqualTo(hash);
        assertThat(unchanged.getLastLoginAt()).isNull();
        assertThat(users.count()).isEqualTo(1);
        assertThat(patients.count()).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {"ADMIN", "DOCTOR", "RECEPTIONIST"})
    void staffAccountsCannotSignInWithGoogle(String role) throws Exception {
        User admin = User.registerPatient("admin@example.com", passwords.encode("StrongPassword123!"), "Clinic Admin");
        User saved = users.saveAndFlush(admin);
        jdbc.update("UPDATE users SET role = ? WHERE id = ?", role, saved.getId());

        when(googleVerifier.verify("staff-google-token"))
                .thenReturn(new GoogleUserClaims("google-sub-staff", "admin@example.com", "Clinic Admin", true));

        HttpResponse<String> response = postGoogle("staff-google-token");
        assertThat(response.statusCode()).isEqualTo(403);
        assertThat(response.body()).contains("\"code\":\"GOOGLE_LOGIN_NOT_ALLOWED\"");
        assertThat(patients.count()).isZero();
        assertThat(users.findById(saved.getId()).orElseThrow().getGoogleSub()).isNull();
    }

    @Test
    void sameSubWithChangedEmailKeepsOriginalAccountAndCredentials() throws Exception {
        User saved = users.saveAndFlush(User.registerGooglePatient("original@example.com",
                passwords.encode("RandomPassword123!"), "Patient", "stable-sub"));
        when(googleVerifier.verify("changed-email"))
                .thenReturn(new GoogleUserClaims("stable-sub", "changed@example.com", "Changed Name", true));
        assertThat(postGoogle("changed-email").statusCode()).isEqualTo(200);
        User actual = users.findByGoogleSub("stable-sub").orElseThrow();
        assertThat(actual.getId()).isEqualTo(saved.getId());
        assertThat(actual.getEmail()).isEqualTo(saved.getEmail());
        assertThat(actual.getPasswordHash()).isEqualTo(saved.getPasswordHash());
        assertThat(actual.getAuthProvider()).isEqualTo(AuthProvider.GOOGLE);
        assertThat(users.count()).isEqualTo(1);
        assertThat(patients.count()).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void mismatchedIdentityCannotMutateAccounts(boolean existingSub) throws Exception {
        users.saveAndFlush(User.registerGooglePatient("owner@example.com", passwords.encode("RandomPassword123!"),
                "Owner", "owner-sub"));
        if (existingSub) {
            users.saveAndFlush(User.registerGooglePatient("other@example.com", passwords.encode("RandomPassword123!"),
                    "Other", "other-sub"));
        }
        when(googleVerifier.verify("mismatch"))
                .thenReturn(new GoogleUserClaims("other-sub", "owner@example.com", "Other", true));
        HttpResponse<String> response = postGoogle("mismatch");
        assertThat(response.statusCode()).isEqualTo(409);
        assertThat(response.body()).contains("GOOGLE_ACCOUNT_MISMATCH").doesNotContain("accessToken");
        assertThat(users.findByGoogleSub("owner-sub").orElseThrow().getEmail()).isEqualTo("owner@example.com");
        assertThat(users.count()).isEqualTo(existingSub ? 2 : 1);
        assertThat(patients.count()).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isZero();
    }

    @Test
    void disabledGoogleUserCannotSignIn() throws Exception {
        User saved = users.saveAndFlush(User.registerGooglePatient("disabled@example.com",
                passwords.encode("RandomPassword123!"), "Disabled", "disabled-sub"));
        jdbc.update("UPDATE users SET status = 'DISABLED' WHERE id = ?", saved.getId());
        when(googleVerifier.verify("disabled"))
                .thenReturn(new GoogleUserClaims("disabled-sub", "disabled@example.com", "Disabled", true));
        HttpResponse<String> response = postGoogle("disabled");
        assertThat(response.statusCode()).isEqualTo(401);
        assertThat(response.body()).doesNotContain("accessToken");
        assertThat(patients.count()).isZero();
        assertThat(users.findById(saved.getId()).orElseThrow().getLastLoginAt()).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"same-sub", "different-sub", "local-registration"})
    void concurrentCreationCannotDuplicateOrLinkAccounts(String scenario) throws Exception {
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        when(googleVerifier.verify("first"))
                .thenReturn(new GoogleUserClaims("first-sub", "race@example.com", "First", true));
        when(googleVerifier.verify("second"))
                .thenReturn(new GoogleUserClaims(scenario.equals("same-sub") ? "first-sub" : "second-sub",
                        " RACE@EXAMPLE.COM ", "Second", true));
        var first = concurrentPost(ready, start, "/api/v1/auth/google", "{\"idToken\":\"first\"}");
        var second = scenario.equals("local-registration")
                ? concurrentPost(ready, start, "/api/v1/auth/register",
                    "{\"email\":\" RACE@EXAMPLE.COM \",\"password\":\"StrongPassword123!\",\"fullName\":\"Local\"}")
                : concurrentPost(ready, start, "/api/v1/auth/google", "{\"idToken\":\"second\"}");
        assertThat(ready.await(10, TimeUnit.SECONDS)).isTrue();
        start.countDown();
        var responses = java.util.List.of(first.get(30, TimeUnit.SECONDS), second.get(30, TimeUnit.SECONDS));
        for (var response : responses) {
            assertThat(response.statusCode()).isIn(200, 201, 409);
            if (response.statusCode() == 409) assertThat(response.body()).doesNotContain("accessToken");
        }
        assertThat(responses.stream().filter(r -> r.statusCode() < 300).count())
                .isBetween(1L, scenario.equals("same-sub") ? 2L : 1L);
        assertThat(users.count()).isEqualTo(1);
        User winner = users.findByEmail("race@example.com").orElseThrow();
        assertThat(patients.count()).isEqualTo(winner.getAuthProvider() == AuthProvider.GOOGLE ? 1 : 0);
        if (winner.getAuthProvider() == AuthProvider.LOCAL) assertThat(winner.getGoogleSub()).isNull();
        else assertThat(winner.getGoogleSub()).isIn("first-sub", "second-sub");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isEqualTo(1);
    }

    private CompletableFuture<HttpResponse<String>> concurrentPost(CountDownLatch ready, CountDownLatch start,
            String path, String body) {
        return CompletableFuture.supplyAsync(() -> {
            ready.countDown();
            try {
                if (!start.await(10, TimeUnit.SECONDS)) throw new AssertionError("Concurrent request timed out");
                return http.send(HttpRequest.newBuilder(uri(path)).header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(body)).build(), HttpResponse.BodyHandlers.ofString());
            } catch (Exception exception) {
                throw new AssertionError("Concurrent request failed", exception);
            }
        });
    }

    @Test
    void invalidGoogleTokenReturnsUnauthorized() throws Exception {
        when(googleVerifier.verify("bad-token"))
                .thenThrow(new AuthApiException(HttpStatus.UNAUTHORIZED, "INVALID_GOOGLE_TOKEN",
                        "Invalid or expired Google credential."));

        HttpResponse<String> response = postGoogle("bad-token");
        assertThat(response.statusCode()).isEqualTo(401);
        assertThat(response.body()).contains("\"code\":\"INVALID_GOOGLE_TOKEN\"");
    }

    @Test
    void blankIdTokenReturnsBadRequest() throws Exception {
        HttpResponse<String> response = postGoogle("   ");
        assertThat(response.statusCode()).isEqualTo(400);
    }

    private HttpResponse<String> postGoogle(String idToken) throws Exception {
        String body = "{\"idToken\":\"" + idToken + "\"}";
        HttpRequest request = HttpRequest.newBuilder(uri("/api/v1/auth/google"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body))
                .build();
        return http.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private URI uri(String path) {
        return URI.create("http://127.0.0.1:" + port + path);
    }
}
