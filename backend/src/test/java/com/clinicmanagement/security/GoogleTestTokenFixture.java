package com.clinicmanagement.security;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.PlainHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jose.jwk.JWK;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.RSAKey;
import com.nimbusds.jose.jwk.gen.RSAKeyGenerator;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.PlainJWT;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

final class GoogleTestTokenFixture implements AutoCloseable {
    static final String CLIENT_ID = "test-google-client.apps.googleusercontent.com";
    static final Instant NOW = Instant.parse("2026-12-03T12:00:00Z");

    private final RSAKey primaryKey;
    private final RSAKey secondaryKey;
    private final RSAKey untrustedKey;
    private final HttpServer server;
    private final AtomicReference<JwksResponse> responseRef;
    private final AtomicInteger requestCount = new AtomicInteger();

    record JwksResponse(int status, String body) {
    }

    GoogleTestTokenFixture() throws Exception {
        this.primaryKey = generateRsaKey("test-key-1");
        this.secondaryKey = generateRsaKey("test-key-2");
        this.untrustedKey = generateRsaKey("untrusted-key");
        this.responseRef = new AtomicReference<>(jwksOk(primaryKey));
        this.server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        this.server.createContext("/oauth2/v3/certs", exchange -> {
            requestCount.incrementAndGet();
            JwksResponse current = responseRef.get();
            byte[] bytes = current.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(current.status(), bytes.length);
            try (var out = exchange.getResponseBody()) {
                out.write(bytes);
            }
        });
        this.server.start();
    }

    static RSAKey generateRsaKey(String kid) throws Exception {
        return new RSAKeyGenerator(2048)
                .keyID(kid)
                .keyUse(KeyUse.SIGNATURE)
                .generate();
    }

    static JwksResponse jwksOk(JWK... keys) {
        return new JwksResponse(200, new JWKSet(List.of(keys)).toString(true));
    }

    String jwksUri() {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/oauth2/v3/certs";
    }

    RSAKey primaryKey() {
        return primaryKey;
    }

    RSAKey secondaryKey() {
        return secondaryKey;
    }

    RSAKey untrustedKey() {
        return untrustedKey;
    }

    int requestCount() {
        return requestCount.get();
    }

    void resetRequestCount() {
        requestCount.set(0);
    }

    void serveKeys(JWK... keys) {
        responseRef.set(jwksOk(keys));
    }

    void serveRaw(int status, String body) {
        responseRef.set(new JwksResponse(status, body));
    }

    JWTClaimsSet.Builder validClaims() {
        return new JWTClaimsSet.Builder()
                .issuer("https://accounts.google.com")
                .audience(CLIENT_ID)
                .subject("google-sub-test-001")
                .claim("email", "Patient.Test@Example.com")
                .claim("email_verified", true)
                .claim("name", "Nguyen Van Test")
                .issueTime(Date.from(NOW.minusSeconds(30)))
                .expirationTime(Date.from(NOW.plusSeconds(300)));
    }

    String sign(JWTClaimsSet claims, RSAKey key) throws Exception {
        return sign(claims, key, JWSAlgorithm.RS256, key.getKeyID());
    }

    String sign(JWTClaimsSet claims, RSAKey key, JWSAlgorithm algorithm, String kid) throws Exception {
        JWSHeader header = new JWSHeader.Builder(algorithm).keyID(kid).build();
        SignedJWT jwt = new SignedJWT(header, claims);
        jwt.sign(new RSASSASigner(key.toRSAPrivateKey()));
        return jwt.serialize();
    }

    String signHmac(JWTClaimsSet claims, byte[] secret, String kid) throws Exception {
        JWSHeader header = new JWSHeader.Builder(JWSAlgorithm.HS256).keyID(kid).build();
        SignedJWT jwt = new SignedJWT(header, claims);
        jwt.sign(new MACSigner(secret));
        return jwt.serialize();
    }

    String unsigned(JWTClaimsSet claims) {
        return new PlainJWT(new PlainHeader(), claims).serialize();
    }

    @Override
    public void close() throws IOException {
        server.stop(0);
    }
}
