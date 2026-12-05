package com.clinicmanagement.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.clinicmanagement.exception.AuthApiException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jwt.JWTClaimsSet;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;

class NimbusGoogleIdTokenVerifierTest {
    private static final Clock FIXED_CLOCK = Clock.fixed(GoogleTestTokenFixture.NOW, ZoneOffset.UTC);
    private static GoogleTestTokenFixture fixture;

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

    @BeforeEach
    void resetJwks() {
        fixture.serveKeys(fixture.primaryKey());
        fixture.resetRequestCount();
    }

    private NimbusGoogleIdTokenVerifier newVerifier() {
        return new NimbusGoogleIdTokenVerifier(GoogleTestTokenFixture.CLIENT_ID, fixture.jwksUri(), FIXED_CLOCK);
    }

    @Test
    void tv01_validRs256TokenIsAcceptedAndNormalized() throws Exception {
        String token = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());

        GoogleUserClaims claims = newVerifier().verify(token);

        assertThat(claims.subject()).isEqualTo("google-sub-test-001");
        assertThat(claims.email()).isEqualTo("patient.test@example.com");
        assertThat(claims.fullName()).isEqualTo("Nguyen Van Test");
        assertThat(claims.emailVerified()).isTrue();
    }

    @Test
    void tv02_invalidSignatureIsRejected() throws Exception {
        String signedByUntrustedWithValidKid = fixture.sign(
                fixture.validClaims().build(),
                fixture.untrustedKey(),
                JWSAlgorithm.RS256,
                fixture.primaryKey().getKeyID());

        String valid = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());
        String[] parts = valid.split("\\.");
        char flipped = parts[2].charAt(0) == 'A' ? 'B' : 'A';
        String corruptedSignature = parts[0] + "." + parts[1] + "." + flipped + parts[2].substring(1);

        NimbusGoogleIdTokenVerifier verifier = newVerifier();
        assertInvalidToken(verifier, signedByUntrustedWithValidKid);
        assertInvalidToken(verifier, corruptedSignature);
    }

    @Test
    void tv03_tamperedPayloadIsRejected() throws Exception {
        String valid = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());
        String[] parts = valid.split("\\.");
        String tamperedJson = "{\"iss\":\"https://accounts.google.com\",\"aud\":\""
                + GoogleTestTokenFixture.CLIENT_ID
                + "\",\"sub\":\"attacker-sub\",\"email\":\"victim@example.com\",\"email_verified\":true,\"exp\":"
                + GoogleTestTokenFixture.NOW.plusSeconds(300).getEpochSecond() + "}";
        String tamperedPayload = Base64.getUrlEncoder().withoutPadding()
                .encodeToString(tamperedJson.getBytes(StandardCharsets.UTF_8));
        String tamperedToken = parts[0] + "." + tamperedPayload + "." + parts[2];

        assertInvalidToken(newVerifier(), tamperedToken);
    }

    @Test
    void tv04_unsignedJwtIsRejected() {
        String unsigned = fixture.unsigned(fixture.validClaims().build());
        assertInvalidToken(newVerifier(), unsigned);
    }

    @Test
    void tv05_disallowedAlgorithmsAreRejected() throws Exception {
        JWTClaimsSet claims = fixture.validClaims().build();
        byte[] rsaPublicKeyBytes = fixture.primaryKey().toRSAPublicKey().getEncoded();
        String hs256Confusion = fixture.signHmac(claims, rsaPublicKeyBytes, fixture.primaryKey().getKeyID());
        String rs384 = fixture.sign(claims, fixture.primaryKey(), JWSAlgorithm.RS384, fixture.primaryKey().getKeyID());
        String rs512 = fixture.sign(claims, fixture.primaryKey(), JWSAlgorithm.RS512, fixture.primaryKey().getKeyID());

        NimbusGoogleIdTokenVerifier verifier = newVerifier();
        assertInvalidToken(verifier, hs256Confusion);
        assertInvalidToken(verifier, rs384);
        assertInvalidToken(verifier, rs512);
    }

    @ParameterizedTest
    @ValueSource(strings = {"https://accounts.google.com", "accounts.google.com"})
    void tv06_validGoogleIssuersAreAccepted(String issuer) throws Exception {
        String token = fixture.sign(fixture.validClaims().issuer(issuer).build(), fixture.primaryKey());
        assertThat(newVerifier().verify(token).subject()).isEqualTo("google-sub-test-001");
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"https://evil.example.com", "https://accounts.google.com/", "http://accounts.google.com"})
    void tv07_invalidOrMissingIssuerIsRejected(String issuer) throws Exception {
        JWTClaimsSet.Builder builder = fixture.validClaims();
        builder.issuer(issuer);
        String token = fixture.sign(builder.build(), fixture.primaryKey());
        assertInvalidToken(newVerifier(), token);
    }

    @Test
    void tv08_validAudienceIsAcceptedForSingleAndMultiAudience() throws Exception {
        String singleAud = fixture.sign(
                fixture.validClaims().audience(GoogleTestTokenFixture.CLIENT_ID).build(),
                fixture.primaryKey());
        String multiAud = fixture.sign(
                fixture.validClaims().audience(List.of("other-client", GoogleTestTokenFixture.CLIENT_ID)).build(),
                fixture.primaryKey());

        NimbusGoogleIdTokenVerifier verifier = newVerifier();
        assertThat(verifier.verify(singleAud).email()).isEqualTo("patient.test@example.com");
        assertThat(verifier.verify(multiAud).email()).isEqualTo("patient.test@example.com");
    }

    @Test
    void tv09_invalidOrMissingAudienceIsRejected() throws Exception {
        String wrongAud = fixture.sign(
                fixture.validClaims().audience("other-client.apps.googleusercontent.com").build(),
                fixture.primaryKey());
        String missingAud = fixture.sign(
                fixture.validClaims().audience((List<String>) null).build(),
                fixture.primaryKey());

        NimbusGoogleIdTokenVerifier verifier = newVerifier();
        assertInvalidToken(verifier, wrongAud);
        assertInvalidToken(verifier, missingAud);
    }

    @Test
    void tv10_expiredTokenIsRejected() throws Exception {
        String expired = fixture.sign(
                fixture.validClaims()
                        .issueTime(Date.from(GoogleTestTokenFixture.NOW.minusSeconds(600)))
                        .expirationTime(Date.from(GoogleTestTokenFixture.NOW.minusSeconds(120)))
                        .build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), expired);
    }

    @Test
    void tv11_missingExpirationIsRejected() throws Exception {
        String missingExp = fixture.sign(
                fixture.validClaims().expirationTime(null).build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), missingExp);
    }

    @Test
    void tv12_notYetValidNbfTokenIsRejected() throws Exception {
        String futureNbf = fixture.sign(
                fixture.validClaims()
                        .notBeforeTime(Date.from(GoogleTestTokenFixture.NOW.plusSeconds(120)))
                        .expirationTime(Date.from(GoogleTestTokenFixture.NOW.plusSeconds(600)))
                        .build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), futureNbf);
    }

    @Test
    void tv13_verifiedEmailIsAccepted() throws Exception {
        String token = fixture.sign(
                fixture.validClaims().claim("email_verified", true).build(),
                fixture.primaryKey());
        assertThat(newVerifier().verify(token).emailVerified()).isTrue();
    }

    @Test
    void tv14_unverifiedEmailFalseIsRejected() throws Exception {
        String token = fixture.sign(
                fixture.validClaims().claim("email_verified", false).build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), token);
    }

    @Test
    void tv15_missingEmailVerifiedIsRejected() throws Exception {
        String token = fixture.sign(
                fixture.validClaims().claim("email_verified", null).build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), token);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void tv16_missingOrBlankEmailIsRejected(String email) throws Exception {
        String token = fixture.sign(
                fixture.validClaims().claim("email", email).build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), token);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void tv17_missingOrBlankSubjectIsRejected(String subject) throws Exception {
        String token = fixture.sign(
                fixture.validClaims().subject(subject).build(),
                fixture.primaryKey());
        assertInvalidToken(newVerifier(), token);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   ", "not-a-jwt", "header.payload", "not-base64.not-base64.not-base64"})
    void tv18_malformedTokenIsRejected(String malformed) {
        assertInvalidToken(newVerifier(), malformed);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void tv19_missingGoogleClientIdReturnsNotConfiguredWithoutCallingJwks(String blankClientId) throws Exception {
        NimbusGoogleIdTokenVerifier verifier = new NimbusGoogleIdTokenVerifier(
                blankClientId, fixture.jwksUri(), FIXED_CLOCK);
        String token = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());

        assertThatThrownBy(() -> verifier.verify(token))
                .isInstanceOf(AuthApiException.class)
                .satisfies(ex -> {
                    AuthApiException authEx = (AuthApiException) ex;
                    assertThat(authEx.getStatus()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
                    assertThat(authEx.getCode()).isEqualTo("GOOGLE_AUTH_NOT_CONFIGURED");
                });
        assertThat(fixture.requestCount()).isZero();
    }

    @Test
    void tv20_jwksWithoutMatchingKeyIsRejected() throws Exception {
        String unknownKidToken = fixture.sign(fixture.validClaims().build(), fixture.secondaryKey());
        assertInvalidToken(newVerifier(), unknownKidToken);

        fixture.serveKeys();
        String primaryToken = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());
        assertInvalidToken(newVerifier(), primaryToken);
    }

    @Test
    void tv21_jwksEndpointErrorsFailClosed() throws Exception {
        String token = fixture.sign(fixture.validClaims().build(), fixture.primaryKey());

        fixture.serveRaw(500, "internal server error");
        assertInvalidToken(newVerifier(), token);

        fixture.serveRaw(200, "not-valid-json");
        assertInvalidToken(newVerifier(), token);

        int closedPort;
        try (ServerSocket socket = new ServerSocket(0)) {
            closedPort = socket.getLocalPort();
        }
        NimbusGoogleIdTokenVerifier unreachable = new NimbusGoogleIdTokenVerifier(
                GoogleTestTokenFixture.CLIENT_ID,
                "http://127.0.0.1:" + closedPort + "/oauth2/v3/certs",
                FIXED_CLOCK);
        assertInvalidToken(unreachable, token);
    }

    @Test
    void tv22_jwksKeyRotationRefreshesAndAcceptsNewKeyWhileRejectingRemovedKey() throws Exception {
        NimbusGoogleIdTokenVerifier verifier = newVerifier();

        String tokenKey1 = fixture.sign(fixture.validClaims().subject("sub-key-1").build(), fixture.primaryKey());
        assertThat(verifier.verify(tokenKey1).subject()).isEqualTo("sub-key-1");

        // Rotate JWKS to secondary key only.
        fixture.serveKeys(fixture.secondaryKey());

        String tokenKey2 = fixture.sign(fixture.validClaims().subject("sub-key-2").build(), fixture.secondaryKey());
        assertThat(verifier.verify(tokenKey2).subject()).isEqualTo("sub-key-2");
        assertThat(fixture.requestCount()).isGreaterThanOrEqualTo(2);

        // Removed key-1 and unknown untrusted key must both be rejected after rotation.
        assertInvalidToken(verifier, tokenKey1);
        String tokenUntrusted = fixture.sign(fixture.validClaims().build(), fixture.untrustedKey());
        assertInvalidToken(verifier, tokenUntrusted);
    }

    @Test
    void tv23_errorsAndLogsNeverLeakRawToken() throws Exception {
        Logger appLogger = (Logger) LoggerFactory.getLogger("com.clinicmanagement");
        Logger securityLogger = (Logger) LoggerFactory.getLogger("org.springframework.security");
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        appLogger.addAppender(appender);
        securityLogger.addAppender(appender);

        try {
            String sentinelEmail = "leak-check-sentinel@example.com";
            String badSigToken = fixture.sign(
                    fixture.validClaims().claim("email", sentinelEmail).build(),
                    fixture.untrustedKey(),
                    JWSAlgorithm.RS256,
                    fixture.primaryKey().getKeyID());
            String malformedSentinel = "malformed.SENSITIVE_GOOGLE_TOKEN_PAYLOAD.SENSITIVE_SIG";

            NimbusGoogleIdTokenVerifier verifier = newVerifier();
            for (String candidate : List.of(badSigToken, malformedSentinel)) {
                assertThatThrownBy(() -> verifier.verify(candidate))
                        .isInstanceOf(AuthApiException.class)
                        .satisfies(ex -> {
                            assertThat(ex.getMessage()).doesNotContain(candidate);
                            assertThat(ex.getMessage()).doesNotContain("SENSITIVE_GOOGLE_TOKEN");
                            assertThat(ex.getCause()).isNull();
                        });
            }

            String allLogs = appender.list.stream()
                    .map(ILoggingEvent::getFormattedMessage)
                    .reduce("", (a, b) -> a + "\n" + b);
            assertThat(allLogs).doesNotContain(badSigToken);
            assertThat(allLogs).doesNotContain(badSigToken.split("\\.")[2]);
            assertThat(allLogs).doesNotContain("SENSITIVE_GOOGLE_TOKEN");
        } finally {
            appLogger.detachAppender(appender);
            securityLogger.detachAppender(appender);
        }
    }

    private void assertInvalidToken(NimbusGoogleIdTokenVerifier verifier, String token) {
        assertThatThrownBy(() -> verifier.verify(token))
                .isInstanceOf(AuthApiException.class)
                .satisfies(ex -> {
                    AuthApiException authEx = (AuthApiException) ex;
                    assertThat(authEx.getStatus()).isEqualTo(HttpStatus.UNAUTHORIZED);
                    assertThat(authEx.getCode()).isEqualTo("INVALID_GOOGLE_TOKEN");
                });
    }
}
