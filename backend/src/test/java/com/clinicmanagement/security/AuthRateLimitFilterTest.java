package com.clinicmanagement.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import tools.jackson.databind.ObjectMapper;

class AuthRateLimitFilterTest {
    private static final Instant START = Instant.parse("2026-12-03T15:00:00Z");
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void rl14_twoClientsBehindTrustedProxyHaveIndependentBuckets() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 2, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver);

        // Client A exhausts quota (2 allowed, 3rd throttled).
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.10").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.10").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.10").getStatus()).isEqualTo(429);

        // Client B behind the same trusted proxy still has full quota.
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.20").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.20").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.20").getStatus()).isEqualTo(429);
    }

    @Test
    void rl12_equivalentIpv6FormatsShareSingleRateLimitBucket() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "::1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 2, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver);

        assertThat(send(filter, "/api/v1/auth/login", "0:0:0:0:0:0:0:1", "2001:0DB8:0000:0000:0000:0000:0000:0001")
                .getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "::1", "2001:db8::1").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "::1", "2001:DB8:0::1").getStatus()).isEqualTo(429);
    }

    @Test
    void rl15_bc13_directAndUntrustedClientRotatingSpoofedHeadersCannotBypassLimiter() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 2, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver, 2);

        for (int i = 0; i < 2; i++) {
            MockHttpServletRequest req = post("/api/v1/auth/login", "198.51.100.50");
            req.addHeader("X-Forwarded-For", "203.0.113." + (i + 1));
            req.addHeader("X-Real-IP", "203.0.113." + (i + 10));
            req.addHeader("Forwarded", "for=203.0.113." + (i + 20));
            MockHttpServletResponse res = new MockHttpServletResponse();
            filter.doFilter(req, res, new MockFilterChain());
            assertThat(res.getStatus()).isEqualTo(200);
        }

        MockHttpServletRequest third = post("/api/v1/auth/login", "198.51.100.50");
        third.addHeader("X-Forwarded-For", "203.0.113.99");
        third.addHeader("X-Real-IP", "203.0.113.99");
        third.addHeader("Forwarded", "for=203.0.113.99");
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(third, res, new MockFilterChain());
        assertThat(res.getStatus()).isEqualTo(429);
        assertThat(filter.bucketCount()).isEqualTo(1);
    }

    @Test
    void rl16_rl17_rl18_rl19_bc11_bc12_loginGoogleAndRegisterScopesEnforceLimitsWithProblemDetails() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 1, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver);

        // Login and Google share the login bucket.
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.30").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/google", "127.0.0.1", "203.0.113.30").getStatus()).isEqualTo(200);
        MockHttpServletResponse googleThrottled = send(filter, "/api/v1/auth/google", "127.0.0.1", "203.0.113.30");
        assertThat(googleThrottled.getStatus()).isEqualTo(429);
        assertThat(googleThrottled.getHeader("Retry-After")).isEqualTo("60");
        assertThat(googleThrottled.getHeader("Cache-Control")).isEqualTo("no-store");
        assertThat(googleThrottled.getContentType()).contains("application/problem+json");
        assertThat(googleThrottled.getContentAsString())
                .contains("\"code\":\"RATE_LIMIT_EXCEEDED\"")
                .contains("\"instance\":\"/api/v1/auth/google\"");

        // Register uses its own bucket independently of login/google.
        assertThat(send(filter, "/api/v1/auth/register", "127.0.0.1", "203.0.113.30").getStatus()).isEqualTo(200);
        MockHttpServletResponse registerThrottled = send(filter, "/api/v1/auth/register", "127.0.0.1", "203.0.113.30");
        assertThat(registerThrottled.getStatus()).isEqualTo(429);
        assertThat(registerThrottled.getContentAsString())
                .contains("\"code\":\"RATE_LIMIT_EXCEEDED\"")
                .contains("\"instance\":\"/api/v1/auth/register\"");
    }

    @Test
    void rl21_windowExpirationResetsBucketAndUpdatesRetryAfter() throws Exception {
        MutableClock clock = new MutableClock(START);
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(true, 1, 1, 60, mapper, clock, resolver);

        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.40").getStatus()).isEqualTo(200);

        clock.advanceSeconds(25);
        MockHttpServletResponse blocked = send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.40");
        assertThat(blocked.getStatus()).isEqualTo(429);
        assertThat(blocked.getHeader("Retry-After")).isEqualTo("35");

        clock.advanceSeconds(35);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.40").getStatus()).isEqualTo(200);
    }

    @RepeatedTest(5)
    void rl22_bc08_concurrentRequestsOnSameBucketStrictlyEnforceQuotaWithoutOverrun() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 5, 5, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver, 10);

        int totalThreads = 20;
        CountDownLatch ready = new CountDownLatch(totalThreads);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(totalThreads);
        try {
            List<Future<Integer>> futures = new ArrayList<>();
            for (int i = 0; i < totalThreads; i++) {
                Callable<Integer> task = () -> {
                    ready.countDown();
                    assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
                    return send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.77").getStatus();
                };
                futures.add(pool.submit(task));
            }
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();

            int allowed = 0;
            int throttled = 0;
            for (Future<Integer> f : futures) {
                int status = f.get(10, TimeUnit.SECONDS);
                if (status == 200) allowed++;
                else if (status == 429) throttled++;
            }
            assertThat(allowed).isEqualTo(5);
            assertThat(throttled).isEqualTo(15);
            assertThat(filter.bucketCount()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @RepeatedTest(5)
    void bc07_concurrentDistinctClientInsertionsNeverExceedMaxBuckets() throws Exception {
        int maxBuckets = 5;
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 2, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver, maxBuckets);

        int totalThreads = 25;
        CountDownLatch ready = new CountDownLatch(totalThreads);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(totalThreads);
        try {
            List<Future<Integer>> futures = new ArrayList<>();
            for (int i = 0; i < totalThreads; i++) {
                String clientIp = "203.0.113." + (i + 1);
                Callable<Integer> task = () -> {
                    ready.countDown();
                    assertThat(start.await(5, TimeUnit.SECONDS)).isTrue();
                    return send(filter, "/api/v1/auth/login", "127.0.0.1", clientIp).getStatus();
                };
                futures.add(pool.submit(task));
            }
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();

            int allowed = 0;
            int throttled = 0;
            for (Future<Integer> f : futures) {
                int status = f.get(10, TimeUnit.SECONDS);
                if (status == 200) allowed++;
                else if (status == 429) throttled++;
            }
            assertThat(allowed).isEqualTo(maxBuckets);
            assertThat(throttled).isEqualTo(totalThreads - maxBuckets);
            assertThat(filter.bucketCount()).isEqualTo(maxBuckets);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void bc01_bc02_bc03_bc04_bc09_bc10_capacityFullPreservesLiveBucketsRejectsNewClientsWithValidRetryAfter()
            throws Exception {
        MutableClock clock = new MutableClock(START);
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(true, 2, 2, 60, mapper, clock, resolver, 3);

        // Bucket 1 (t=0): throttled client exhausts quota (2/2).
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.1").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.1").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.1").getStatus()).isEqualTo(429);

        // Bucket 2 (t=10): existing client with remaining quota (1/2).
        clock.advanceSeconds(10);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2").getStatus()).isEqualTo(200);

        // Bucket 3 (t=15): fills capacity (3/3).
        clock.advanceSeconds(5);
        assertThat(send(filter, "/api/v1/auth/register", "127.0.0.1", "203.0.113.3").getStatus()).isEqualTo(200);
        assertThat(filter.bucketCount()).isEqualTo(3);

        // At t=25 (earliest expiry is t=60 -> 35s remaining): new client is rejected with 429 + Problem Details.
        clock.advanceSeconds(10);
        MockHttpServletResponse rejected = send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.99");
        assertThat(rejected.getStatus()).isEqualTo(429);
        assertThat(rejected.getHeader("Retry-After")).isEqualTo("35");
        assertThat(rejected.getHeader("Cache-Control")).isEqualTo("no-store");
        assertThat(rejected.getContentType()).contains("application/problem+json");
        assertThat(rejected.getContentAsString())
                .contains("\"status\":429")
                .contains("\"code\":\"RATE_LIMIT_EXCEEDED\"")
                .contains("\"instance\":\"/api/v1/auth/login\"");
        assertThat(filter.bucketCount()).isEqualTo(3);

        // BC02: Throttled client (Bucket 1) MUST remain throttled (429) on both login and google.
        MockHttpServletResponse stillThrottled = send(filter, "/api/v1/auth/google", "127.0.0.1", "203.0.113.1");
        assertThat(stillThrottled.getStatus()).isEqualTo(429);
        assertThat(stillThrottled.getHeader("Retry-After")).isEqualTo("35");

        // BC03: Existing client with remaining quota (Bucket 2) continues normally, then hits 429 on 3rd request.
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2").getStatus()).isEqualTo(429);
        assertThat(filter.bucketCount()).isEqualTo(3);

        // BC09: Just before earliest expiry (t=59), Retry-After is 1s.
        clock.advanceSeconds(34);
        MockHttpServletResponse nearExpiry = send(filter, "/api/v1/auth/register", "127.0.0.1", "203.0.113.100");
        assertThat(nearExpiry.getStatus()).isEqualTo(429);
        assertThat(nearExpiry.getHeader("Retry-After")).isEqualTo("1");
    }

    @Test
    void bc05_bc06_bc15_cleanupEvictsOnlyExpiredBucketsAdmitsNewClientAndPreservesUnexpiredThrottledBucket()
            throws Exception {
        MutableClock clock = new MutableClock(START);
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(true, 1, 1, 60, mapper, clock, resolver, 2);

        // Bucket A created at t=0 (expires at t=60).
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.1").getStatus()).isEqualTo(200);

        // Bucket B created and throttled at t=30 (expires at t=90).
        clock.advanceSeconds(30);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2").getStatus()).isEqualTo(429);
        assertThat(filter.bucketCount()).isEqualTo(2);

        // Advance to t=60: Bucket A is expired, Bucket B is still live (30s remaining).
        clock.advanceSeconds(30);

        // New client C triggers cleanup: Bucket A is evicted, C is admitted, Bucket B is preserved.
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.3").getStatus()).isEqualTo(200);
        assertThat(filter.bucketCount()).isEqualTo(2);

        // BC15: Bucket B was NOT lost during cleanup and must still return 429 with Retry-After=30.
        MockHttpServletResponse bucketB = send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.2");
        assertThat(bucketB.getStatus()).isEqualTo(429);
        assertThat(bucketB.getHeader("Retry-After")).isEqualTo("30");

        // Another new client D is rejected with Retry-After=30 (earliest remaining live bucket is B at t=90).
        MockHttpServletResponse clientD = send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113.4");
        assertThat(clientD.getStatus()).isEqualTo(429);
        assertThat(clientD.getHeader("Retry-After")).isEqualTo("30");
    }

    @Test
    void bc02_defaultMaxBucketsCapacityPreservesThrottledBucketUnderFlood() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                true, 2, 2, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver);

        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "198.51.100.1").getStatus()).isEqualTo(200);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "198.51.100.1").getStatus()).isEqualTo(429);

        for (int i = 0; i < AuthRateLimitFilter.DEFAULT_MAX_BUCKETS + 5; i++) {
            String ip = "10." + ((i >> 16) & 0xFF) + "." + ((i >> 8) & 0xFF) + "." + (i & 0xFF);
            int status = send(filter, "/api/v1/auth/login", "127.0.0.1", ip).getStatus();
            if (i < AuthRateLimitFilter.DEFAULT_MAX_BUCKETS - 1) {
                assertThat(status).isEqualTo(200);
            } else {
                assertThat(status).isEqualTo(429);
            }
        }

        assertThat(filter.bucketCount()).isEqualTo(AuthRateLimitFilter.DEFAULT_MAX_BUCKETS);
        assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "198.51.100.1").getStatus()).isEqualTo(429);
    }

    @Test
    void rl23_bc14_disabledRateLimitAllowsUnlimitedRequestsWithoutCreatingBuckets() throws Exception {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        AuthRateLimitFilter filter = new AuthRateLimitFilter(
                false, 1, 1, 60, mapper, Clock.fixed(START, ZoneOffset.UTC), resolver, 2);

        for (int i = 0; i < 5; i++) {
            assertThat(send(filter, "/api/v1/auth/login", "127.0.0.1", "203.0.113." + (i + 1)).getStatus())
                    .isEqualTo(200);
        }
        assertThat(filter.bucketCount()).isZero();
    }

    private MockHttpServletResponse send(AuthRateLimitFilter filter, String path, String remoteAddr, String realIp)
            throws Exception {
        MockHttpServletRequest req = post(path, remoteAddr);
        if (realIp != null) {
            req.addHeader("X-Real-IP", realIp);
        }
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(req, res, new MockFilterChain());
        return res;
    }

    private MockHttpServletRequest post(String path, String remoteAddr) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        request.setRequestURI(path);
        request.setRemoteAddr(remoteAddr);
        return request;
    }

    private static final class MutableClock extends Clock {
        private final AtomicReference<Instant> current;

        MutableClock(Instant initial) {
            this.current = new AtomicReference<>(initial);
        }

        void advanceSeconds(long seconds) {
            current.updateAndGet(now -> now.plusSeconds(seconds));
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return current.get();
        }
    }
}
