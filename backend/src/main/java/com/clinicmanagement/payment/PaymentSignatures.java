package com.clinicmanagement.payment;

import com.clinicmanagement.exception.ManagementException;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.*;
import java.time.format.*;
import java.util.*;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.*;
import vn.payos.crypto.CryptoProviderImpl;

public final class PaymentSignatures {
    private PaymentSignatures() { }
    public static String hash(String value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    public static Instant timestamp(String value) {
        return LocalDateTime.parse(value, DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss")
                .withResolverStyle(ResolverStyle.STRICT)).atZone(ZoneId.of("Asia/Ho_Chi_Minh")).toInstant();
    }
    public static PaymentProvider.Transfer verify(byte[] body, String key, ObjectMapper mapper) {
        try {
            JsonNode root=mapper.readTree(body), data=root.path("data");
            if (!data.isObject()) throw invalid();
            Map<?,?> signed=mapper.convertValue(data,Map.class);
            String expected=new CryptoProviderImpl().createSignatureFromObj(signed,key);
            String supplied=root.path("signature").asText();
            if (!supplied.matches("[a-f0-9]{64}") || !MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII),supplied.getBytes(StandardCharsets.US_ASCII))) throw invalid();
            long order=integer(data,"orderCode"), amount=integer(data,"amount");
            String link=text(data,"paymentLinkId",64), reference=text(data,"reference",128);
            String currency=text(data,"currency",3);
            if (order<=0 || order>9007199254740991L || amount<0 || !"VND".equals(currency) || !"00".equals(data.path("code").asText())) throw invalid();
            Instant at=timestamp(data.path("transactionDateTime").asText());
            if(at.isBefore(Instant.parse("1000-01-01T00:00:00Z")) || !at.isBefore(Instant.parse("+10000-01-01T00:00:00Z"))) throw invalid();
            return new PaymentProvider.Transfer(order,link,reference,amount,currency,at);
        } catch (RuntimeException e) { throw invalid(); }
    }
    private static long integer(JsonNode data,String key) {
        var n=data.path(key);
        if (!n.isIntegralNumber() || !n.canConvertToLong()) throw invalid();
        return n.longValue();
    }
    private static String text(JsonNode data,String key,int max) {
        var n=data.path(key);String value=n.asText();
        if (!n.isTextual() || !value.matches("[A-Za-z0-9_-]{1,"+max+"}")) throw invalid();
        return value;
    }
    public static ManagementException invalid() {
        return new ManagementException(HttpStatus.BAD_REQUEST,"VALIDATION_FAILED","Invalid payment webhook.");
    }
}
