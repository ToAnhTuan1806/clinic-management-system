package com.clinicmanagement.security;

import jakarta.servlet.http.HttpServletRequest;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * Resolves the canonical client IP for rate limiting without performing DNS lookups.
 * By default, forwarded headers are never trusted. When trusted-proxy mode is explicitly enabled,
 * a single-hop X-Real-IP literal is accepted only if the immediate peer is in the explicit allowlist.
 */
public final class ClientIpResolver {
    static final String FORWARDED_CLIENT_IP_HEADER = "X-Real-IP";
    private static final String UNKNOWN_CLIENT = "unknown";

    private final boolean trustedProxyEnabled;
    private final Set<String> trustedProxyAddresses;

    private ClientIpResolver(boolean trustedProxyEnabled, Set<String> trustedProxyAddresses) {
        this.trustedProxyEnabled = trustedProxyEnabled;
        this.trustedProxyAddresses = trustedProxyAddresses;
    }

    public static ClientIpResolver directOnly() {
        return new ClientIpResolver(false, Set.of());
    }

    public static ClientIpResolver fromConfig(boolean trustedProxyEnabled, String configuredAddresses) {
        if (!trustedProxyEnabled) {
            return directOnly();
        }
        if (configuredAddresses == null || configuredAddresses.isBlank()) {
            throw new IllegalStateException(
                    "TRUSTED_PROXY_ADDRESSES must contain explicit IP literals when TRUSTED_PROXY_ENABLED=true.");
        }
        Set<String> normalized = new LinkedHashSet<>();
        for (String raw : configuredAddresses.split(",", -1)) {
            String candidate = raw.trim();
            if (candidate.isEmpty() || candidate.contains("*") || candidate.contains("/")) {
                throw new IllegalStateException(
                        "TRUSTED_PROXY_ADDRESSES must contain explicit IPv4 or IPv6 literals only.");
            }
            String canonical = normalizeIpLiteral(candidate);
            if (canonical == null) {
                throw new IllegalStateException(
                        "TRUSTED_PROXY_ADDRESSES must contain explicit IPv4 or IPv6 literals only.");
            }
            normalized.add(canonical);
        }
        return new ClientIpResolver(true, Set.copyOf(normalized));
    }

    public String resolve(HttpServletRequest request) {
        String peer = normalizeIpLiteral(request.getRemoteAddr());
        if (peer == null) {
            return UNKNOWN_CLIENT;
        }
        if (!trustedProxyEnabled || !trustedProxyAddresses.contains(peer)) {
            return peer;
        }

        Enumeration<String> headerValues = request.getHeaders(FORWARDED_CLIENT_IP_HEADER);
        if (headerValues == null || !headerValues.hasMoreElements()) {
            return peer;
        }
        String firstValue = headerValues.nextElement();
        if (headerValues.hasMoreElements()) {
            // Ambiguous duplicate forwarded headers fall back safely to the immediate peer.
            return peer;
        }
        String clientIp = normalizeIpLiteral(firstValue);
        return clientIp != null ? clientIp : peer;
    }

    boolean isTrustedProxyEnabled() {
        return trustedProxyEnabled;
    }

    Set<String> trustedProxyAddresses() {
        return trustedProxyAddresses;
    }

    static String normalizeIpLiteral(String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 45) {
            return null;
        }
        byte[] bytes = trimmed.indexOf(':') >= 0
                ? parseIpv6Bytes(trimmed)
                : parseIpv4Bytes(trimmed);
        if (bytes == null) {
            return null;
        }
        try {
            // InetAddress.getByAddress never triggers DNS and maps ::ffff:a.b.c.d to IPv4.
            return InetAddress.getByAddress(bytes).getHostAddress();
        } catch (UnknownHostException exception) {
            return null;
        }
    }

    private static byte[] parseIpv4Bytes(String input) {
        String[] parts = input.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        byte[] bytes = new byte[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3 || (part.length() > 1 && part.charAt(0) == '0')) {
                return null;
            }
            int value = 0;
            for (int j = 0; j < part.length(); j++) {
                char c = part.charAt(j);
                if (c < '0' || c > '9') {
                    return null;
                }
                value = value * 10 + (c - '0');
            }
            if (value > 255) {
                return null;
            }
            bytes[i] = (byte) value;
        }
        return bytes;
    }

    private static byte[] parseIpv6Bytes(String input) {
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            boolean hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            if (!hex && c != ':' && c != '.') {
                return null;
            }
        }
        if ((input.startsWith(":") && !input.startsWith("::"))
                || (input.endsWith(":") && !input.endsWith("::"))) {
            return null;
        }

        String[] halves = input.split("::", -1);
        if (halves.length > 2) {
            return null;
        }

        int[] leftGroups = parseIpv6Side(halves[0], halves.length == 1);
        if (leftGroups == null) {
            return null;
        }

        int[] full = new int[8];
        if (halves.length == 1) {
            if (leftGroups.length != 8) {
                return null;
            }
            System.arraycopy(leftGroups, 0, full, 0, 8);
        } else {
            int[] rightGroups = parseIpv6Side(halves[1], true);
            if (rightGroups == null || leftGroups.length + rightGroups.length >= 8) {
                return null;
            }
            System.arraycopy(leftGroups, 0, full, 0, leftGroups.length);
            System.arraycopy(rightGroups, 0, full, 8 - rightGroups.length, rightGroups.length);
        }

        byte[] bytes = new byte[16];
        for (int i = 0; i < 8; i++) {
            bytes[i * 2] = (byte) ((full[i] >> 8) & 0xFF);
            bytes[i * 2 + 1] = (byte) (full[i] & 0xFF);
        }
        return bytes;
    }

    private static int[] parseIpv6Side(String side, boolean allowIpv4Tail) {
        if (side.isEmpty()) {
            return new int[0];
        }
        String[] parts = side.split(":", -1);
        int[] groups = new int[parts.length + 1];
        int count = 0;
        for (int i = 0; i < parts.length; i++) {
            String part = parts[i];
            if (part.isEmpty()) {
                return null;
            }
            if (part.indexOf('.') >= 0) {
                if (!allowIpv4Tail || i != parts.length - 1) {
                    return null;
                }
                byte[] v4 = parseIpv4Bytes(part);
                if (v4 == null) {
                    return null;
                }
                groups[count++] = ((v4[0] & 0xFF) << 8) | (v4[1] & 0xFF);
                groups[count++] = ((v4[2] & 0xFF) << 8) | (v4[3] & 0xFF);
            } else {
                if (part.length() > 4) {
                    return null;
                }
                int value = 0;
                for (int j = 0; j < part.length(); j++) {
                    int digit = Character.digit(part.charAt(j), 16);
                    if (digit < 0) {
                        return null;
                    }
                    value = (value << 4) | digit;
                }
                groups[count++] = value;
            }
        }
        return Arrays.copyOf(groups, count);
    }
}
