package com.clinicmanagement.security;

import com.clinicmanagement.exception.ApiProblems;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.time.Clock;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

/**
 * In-memory fixed-window rate limiter for public authentication endpoints.
 * Protects BCrypt(12) login/registration against brute-force and CPU exhaustion
 * with a bounded, fail-closed bucket admission policy.
 */
public class AuthRateLimitFilter extends OncePerRequestFilter {
    private static final String LOGIN_PATH = "/api/v1/auth/login";
    private static final String GOOGLE_LOGIN_PATH = "/api/v1/auth/google";
    private static final String REGISTER_PATH = "/api/v1/auth/register";
    static final int DEFAULT_MAX_BUCKETS = 10_000;

    private final boolean enabled;
    private final int loginMaxRequests;
    private final int registerMaxRequests;
    private final long windowSeconds;
    private final int maxBuckets;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final ClientIpResolver clientIpResolver;
    private final ConcurrentHashMap<String, WindowBucket> buckets = new ConcurrentHashMap<>();
    private final Object admissionLock = new Object();
    private long earliestExpiryEpochSeconds = Long.MAX_VALUE;

    public AuthRateLimitFilter(boolean enabled, int loginMaxRequests, int registerMaxRequests,
                               long windowSeconds, ObjectMapper objectMapper,
                               ClientIpResolver clientIpResolver) {
        this(enabled, loginMaxRequests, registerMaxRequests, windowSeconds, objectMapper,
                Clock.systemUTC(), clientIpResolver, DEFAULT_MAX_BUCKETS);
    }

    public AuthRateLimitFilter(boolean enabled, int loginMaxRequests, int registerMaxRequests,
                               long windowSeconds, ObjectMapper objectMapper) {
        this(enabled, loginMaxRequests, registerMaxRequests, windowSeconds, objectMapper,
                Clock.systemUTC(), ClientIpResolver.directOnly(), DEFAULT_MAX_BUCKETS);
    }

    AuthRateLimitFilter(boolean enabled, int loginMaxRequests, int registerMaxRequests,
                        long windowSeconds, ObjectMapper objectMapper, Clock clock,
                        ClientIpResolver clientIpResolver) {
        this(enabled, loginMaxRequests, registerMaxRequests, windowSeconds, objectMapper,
                clock, clientIpResolver, DEFAULT_MAX_BUCKETS);
    }

    AuthRateLimitFilter(boolean enabled, int loginMaxRequests, int registerMaxRequests,
                        long windowSeconds, ObjectMapper objectMapper, Clock clock,
                        ClientIpResolver clientIpResolver, int maxBuckets) {
        this.enabled = enabled;
        this.loginMaxRequests = Math.max(1, loginMaxRequests);
        this.registerMaxRequests = Math.max(1, registerMaxRequests);
        this.windowSeconds = Math.max(1L, windowSeconds);
        this.maxBuckets = Math.max(1, maxBuckets);
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.clientIpResolver = clientIpResolver;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        if (!enabled || !HttpMethod.POST.matches(request.getMethod())) {
            filterChain.doFilter(request, response);
            return;
        }

        String path = request.getRequestURI();
        int limit;
        String scope;
        if (LOGIN_PATH.equals(path) || GOOGLE_LOGIN_PATH.equals(path)) {
            limit = loginMaxRequests;
            scope = "login";
        } else if (REGISTER_PATH.equals(path)) {
            limit = registerMaxRequests;
            scope = "register";
        } else {
            filterChain.doFilter(request, response);
            return;
        }

        long nowEpochSeconds = clock.instant().getEpochSecond();
        String clientIp = clientIpResolver.resolve(request);
        String key = scope + ":" + clientIp;

        long retryAfter = tryConsume(key, limit, nowEpochSeconds);
        if (retryAfter > 0) {
            response.setHeader(HttpHeaders.RETRY_AFTER, String.valueOf(retryAfter));
            ApiProblems.write(response, objectMapper, HttpStatus.TOO_MANY_REQUESTS,
                    "RATE_LIMIT_EXCEEDED",
                    "Too many authentication requests. Please try again later.",
                    path);
            return;
        }

        filterChain.doFilter(request, response);
    }

    int bucketCount() {
        synchronized (admissionLock) {
            return buckets.size();
        }
    }

    private long tryConsume(String key, int limit, long nowEpochSeconds) {
        long existingResult = tryConsumeExisting(key, limit, nowEpochSeconds);
        if (existingResult >= 0L) {
            return existingResult;
        }

        // All bucket insertions and expired-bucket removals serialize on admissionLock,
        // keeping size checks atomic without holding any lock during downstream I/O or BCrypt.
        synchronized (admissionLock) {
            long rechecked = tryConsumeExisting(key, limit, nowEpochSeconds);
            if (rechecked >= 0L) {
                return rechecked;
            }

            if (buckets.size() >= maxBuckets) {
                if (nowEpochSeconds >= earliestExpiryEpochSeconds) {
                    evictExpiredLocked(nowEpochSeconds);
                }
                if (buckets.size() >= maxBuckets) {
                    long remaining = earliestExpiryEpochSeconds == Long.MAX_VALUE
                            ? windowSeconds
                            : earliestExpiryEpochSeconds - nowEpochSeconds;
                    return Math.max(1L, Math.min(windowSeconds, remaining));
                }
            }

            buckets.put(key, new WindowBucket(nowEpochSeconds, 1));
            long expiry = nowEpochSeconds + windowSeconds;
            if (expiry < earliestExpiryEpochSeconds) {
                earliestExpiryEpochSeconds = expiry;
            }
            return 0L;
        }
    }

    // Returns -1 if absent, 0 if allowed, or >0 Retry-After seconds if throttled.
    private long tryConsumeExisting(String key, int limit, long nowEpochSeconds) {
        long[] result = {-1L};
        buckets.computeIfPresent(key, (ignored, existing) -> {
            if (nowEpochSeconds - existing.windowStartEpochSeconds >= windowSeconds) {
                result[0] = 0L;
                return new WindowBucket(nowEpochSeconds, 1);
            }
            if (existing.count >= limit) {
                long remaining = windowSeconds - (nowEpochSeconds - existing.windowStartEpochSeconds);
                result[0] = Math.max(1L, remaining);
                return existing;
            }
            result[0] = 0L;
            return new WindowBucket(existing.windowStartEpochSeconds, existing.count + 1);
        });
        return result[0];
    }

    private void evictExpiredLocked(long nowEpochSeconds) {
        long nextEarliest = Long.MAX_VALUE;
        for (Map.Entry<String, WindowBucket> entry : buckets.entrySet()) {
            WindowBucket bucket = entry.getValue();
            if (nowEpochSeconds - bucket.windowStartEpochSeconds >= windowSeconds) {
                // Value-matched remove preserves a bucket concurrently refreshed on the fast path.
                if (!buckets.remove(entry.getKey(), bucket)) {
                    WindowBucket refreshed = buckets.get(entry.getKey());
                    if (refreshed != null) {
                        nextEarliest = Math.min(nextEarliest, refreshed.windowStartEpochSeconds + windowSeconds);
                    }
                }
            } else {
                nextEarliest = Math.min(nextEarliest, bucket.windowStartEpochSeconds + windowSeconds);
            }
        }
        earliestExpiryEpochSeconds = nextEarliest;
    }

    private record WindowBucket(long windowStartEpochSeconds, int count) {
    }
}
