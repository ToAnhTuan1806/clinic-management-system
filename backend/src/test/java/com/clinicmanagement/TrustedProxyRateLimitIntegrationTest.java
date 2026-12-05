package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TestPropertySource(properties = {
        "clinic.security.rate-limit.enabled=true",
        "clinic.security.rate-limit.login-max-requests=2",
        "clinic.security.rate-limit.register-max-requests=2",
        "clinic.security.rate-limit.window-seconds=60",
        "clinic.security.trusted-proxy.enabled=true",
        "clinic.security.trusted-proxy.addresses=127.0.0.1,::1"
})
class TrustedProxyRateLimitIntegrationTest {
    @DynamicPropertySource
    static void registerDynamicJwtSecret(DynamicPropertyRegistry registry) {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        registry.add("clinic.security.jwt.secret-base64", () -> Base64.getEncoder().encodeToString(key));
    }

    @LocalServerPort
    private int port;

    private final HttpClient http = HttpClient.newHttpClient();

    @Test
    void trustedProxySeparatesDistinctClientsAcrossLoginAndGoogleAndPreservesHeaders() throws Exception {
        String loginBody = "{\"email\":\"missing@example.com\",\"password\":\"WrongPassword123!\"}";
        String googleBody = "{\"idToken\":\"invalid-google-token\"}";

        // Client A uses 1 login + 1 google (hits limit=2), 3rd request is 429.
        assertThat(post("/api/v1/auth/login", loginBody, "203.0.113.10").statusCode()).isEqualTo(401);
        assertThat(post("/api/v1/auth/google", googleBody, "203.0.113.10").statusCode()).isIn(401, 503);

        HttpResponse<String> clientAThrottled = post("/api/v1/auth/google", googleBody, "203.0.113.10");
        assertThat(clientAThrottled.statusCode()).isEqualTo(429);
        assertThat(clientAThrottled.headers().firstValue("Retry-After")).isPresent();
        assertThat(clientAThrottled.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(clientAThrottled.headers().firstValue("Content-Type").orElse(""))
                .contains("application/problem+json");
        assertThat(clientAThrottled.body()).contains("\"code\":\"RATE_LIMIT_EXCEEDED\"");
        assertThat(clientAThrottled.headers().firstValue("X-Frame-Options")).contains("DENY");
        assertThat(clientAThrottled.headers().firstValue("X-Content-Type-Options")).contains("nosniff");

        // Client B through the same loopback trusted proxy is completely unaffected.
        assertThat(post("/api/v1/auth/login", loginBody, "203.0.113.20").statusCode()).isEqualTo(401);
        assertThat(post("/api/v1/auth/login", loginBody, "203.0.113.20").statusCode()).isEqualTo(401);
        assertThat(post("/api/v1/auth/login", loginBody, "203.0.113.20").statusCode()).isEqualTo(429);
    }

    @Test
    void malformedOrMultiValueForwardedHeaderFallsBackToProxyPeerWithoutCreatingArbitraryBuckets() throws Exception {
        String registerBody = "{\"email\":\"bad\",\"password\":\"short\",\"fullName\":\"\"}";
        assertThat(post("/api/v1/auth/register", registerBody, "203.0.113.10, 198.51.100.1").statusCode())
                .isEqualTo(400);
        assertThat(post("/api/v1/auth/register", registerBody, "evil.example.invalid").statusCode())
                .isEqualTo(400);
        // Both invalid headers fell back to loopback peer 127.0.0.1, so a 3rd missing-header request is throttled.
        HttpResponse<String> throttled = post("/api/v1/auth/register", registerBody, null);
        assertThat(throttled.statusCode()).isEqualTo(429);
        assertThat(throttled.body()).contains("\"code\":\"RATE_LIMIT_EXCEEDED\"");
    }

    @Test
    void trailingSlashAndCaseVariantsDoNotBypassAuthSecurityOrControllerProtection() throws Exception {
        String loginBody = "{\"email\":\"missing@example.com\",\"password\":\"WrongPassword123!\"}";
        for (String variant : new String[]{
                "/api/v1/auth/login/",
                "/api/v1/auth/register/",
                "/api/v1/auth/google/",
                "/api/v1/auth/LOGIN"
        }) {
            HttpResponse<String> response = post(variant, loginBody, "203.0.113.55");
            // Spring Security denyAll() rejects non-canonical variants before any AuthController/BCrypt work.
            assertThat(response.statusCode()).isEqualTo(401);
            assertThat(response.body()).contains("\"code\":\"AUTHENTICATION_REQUIRED\"");
            assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
            assertThat(response.headers().firstValue("X-Frame-Options")).contains("DENY");
            assertThat(response.headers().firstValue("X-Content-Type-Options")).contains("nosniff");
        }
    }

    private HttpResponse<String> post(String path, String json, String realIp) throws Exception {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json));
        if (realIp != null) {
            builder.header("X-Real-IP", realIp);
        }
        return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }
}
