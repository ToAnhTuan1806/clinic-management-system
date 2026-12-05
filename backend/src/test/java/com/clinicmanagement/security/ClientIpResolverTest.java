package com.clinicmanagement.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.mock.web.MockHttpServletRequest;

class ClientIpResolverTest {

    @Test
    void rl01_directRequestWithoutForwardedHeadersUsesPeerAddress() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(false, "");
        MockHttpServletRequest request = requestFrom("198.51.100.42");

        assertThat(resolver.resolve(request)).isEqualTo("198.51.100.42");
    }

    @Test
    void rl02_rl03_rl04_directRequestIgnoresSpoofedForwardedHeadersByDefault() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(false, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Forwarded-For", "203.0.113.10");
        request.addHeader("X-Real-IP", "203.0.113.11");
        request.addHeader("Forwarded", "for=203.0.113.12");

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @Test
    void rl05_trustedProxyWithValidClientIpResolvesForwardedClientIp() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1, ::1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", "203.0.113.10");

        assertThat(resolver.resolve(request)).isEqualTo("203.0.113.10");
    }

    @Test
    void rl06_untrustedProxyWithValidForwardedHeaderIsIgnored() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("198.51.100.99");
        request.addHeader("X-Real-IP", "203.0.113.10");
        request.addHeader("X-Forwarded-For", "203.0.113.10");
        request.addHeader("Forwarded", "for=203.0.113.10");

        assertThat(resolver.resolve(request)).isEqualTo("198.51.100.99");
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void rl07_trustedProxyMissingOrBlankForwardedHeaderFallsBackToPeer(String headerValue) {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        if (headerValue != null) {
            request.addHeader("X-Real-IP", headerValue);
        }

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "not-an-ip",
            "999.1.1.1",
            "203.0.113.10:443",
            "[2001:db8::1]",
            "010.0.0.1",
            "203.0.113.10/24",
            "fe80::1%eth0",
            "2001:db8:::1",
            ":2001:db8::1",
            "2001:db8::1:"
    })
    void rl08_malformedForwardedHeaderFallsBackSafelyToPeer(String malformed) {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", malformed);

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @Test
    void rl09_multiValueCommaSeparatedHeaderIsRejectedAndFallsBackToPeer() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", "203.0.113.10, 198.51.100.20");
        request.addHeader("X-Forwarded-For", "203.0.113.10, 198.51.100.20");

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @Test
    void rl10_duplicateForwardedHeadersFallBackSafelyToPeer() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", "203.0.113.10");
        request.addHeader("X-Real-IP", "198.51.100.20");

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @Test
    void rl11_ipv4ResolutionNormalizesValidLiterals() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", " 203.0.113.25 ");

        assertThat(resolver.resolve(request)).isEqualTo("203.0.113.25");
    }

    @Test
    void rl12_ipv6ResolutionNormalizesEquivalentFormsAndMappedIpv4() {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "::1");

        MockHttpServletRequest expanded = requestFrom("0:0:0:0:0:0:0:1");
        expanded.addHeader("X-Real-IP", "2001:0DB8:0000:0000:0000:0000:0000:0001");

        MockHttpServletRequest compressed = requestFrom("::1");
        compressed.addHeader("X-Real-IP", "2001:db8::1");

        MockHttpServletRequest mixed = requestFrom("0000::0001");
        mixed.addHeader("X-Real-IP", "2001:db8:0:0::1");

        String canonical = resolver.resolve(expanded);
        assertThat(canonical).isEqualTo("2001:db8:0:0:0:0:0:1");
        assertThat(resolver.resolve(compressed)).isEqualTo(canonical);
        assertThat(resolver.resolve(mixed)).isEqualTo(canonical);

        // IPv4-mapped IPv6 normalizes to the same canonical IPv4 key.
        MockHttpServletRequest mappedV4 = requestFrom("::1");
        mappedV4.addHeader("X-Real-IP", "::ffff:203.0.113.10");
        assertThat(resolver.resolve(mappedV4)).isEqualTo("203.0.113.10");
    }

    @ParameterizedTest
    @ValueSource(strings = {"localhost", "evil.example.invalid", "google.com", "proxy.internal"})
    void rl13_hostnamesAreRejectedWithoutDnsLookup(String hostname) {
        ClientIpResolver resolver = ClientIpResolver.fromConfig(true, "127.0.0.1");
        MockHttpServletRequest request = requestFrom("127.0.0.1");
        request.addHeader("X-Real-IP", hostname);

        assertThat(resolver.resolve(request)).isEqualTo("127.0.0.1");
    }

    @Test
    void rl24_defaultConfigIsFailSafeAndRejectsInvalidTrustConfiguration() {
        ClientIpResolver disabled = ClientIpResolver.fromConfig(false, "");
        assertThat(disabled.isTrustedProxyEnabled()).isFalse();
        assertThat(disabled.trustedProxyAddresses()).isEmpty();

        for (String invalid : new String[]{
                "", "   ", "*", "10.0.0.0/8", "0.0.0.0/0", "::/0",
                "localhost", "127.0.0.1,", "127.0.0.1,not-an-ip", "127.0.0.1:8080"
        }) {
            assertThatThrownBy(() -> ClientIpResolver.fromConfig(true, invalid))
                    .isInstanceOf(IllegalStateException.class);
        }
    }

    private MockHttpServletRequest requestFrom(String remoteAddr) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/api/v1/auth/login");
        request.setRemoteAddr(remoteAddr);
        return request;
    }
}
