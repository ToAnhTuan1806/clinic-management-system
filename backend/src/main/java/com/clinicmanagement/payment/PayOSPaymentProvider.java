package com.clinicmanagement.payment;

import java.time.Instant;
import java.time.Duration;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.concurrent.TimeUnit;
import tools.jackson.databind.ObjectMapper;
import vn.payos.PayOS;
import vn.payos.exception.APIException;
import vn.payos.model.v2.paymentRequests.*;

public final class PayOSPaymentProvider implements PaymentProvider {
    private final PayOS client;
    private final String channel,checksum,returnUrl,cancelUrl;
    private final ObjectMapper mapper;
    public PayOSPaymentProvider(PayOS client,String channel,String checksum,String returnUrl,String cancelUrl,ObjectMapper mapper) {
        this.client=client;this.channel=channel;this.checksum=checksum;this.returnUrl=returnUrl;this.cancelUrl=cancelUrl;this.mapper=mapper;
    }
    public String name() { return "PAYOS"; }
    public String channel() { return channel; }
    public static okhttp3.OkHttpClient transport() {
        return new okhttp3.OkHttpClient.Builder().retryOnConnectionFailure(false)
                .connectTimeout(10,TimeUnit.SECONDS).readTimeout(10,TimeUnit.SECONDS).writeTimeout(10,TimeUnit.SECONDS).callTimeout(10,TimeUnit.SECONDS)
                .addInterceptor(chain->{
                    var response=chain.proceed(chain.request());
                    if(response.code()!=429) return response;
                    String header=response.header("Retry-After");response.close();long delay=300;
                    if(header!=null) try {
                        delay=header.matches("[0-9]{1,9}")?Long.parseLong(header):Math.max(0,Duration.between(Instant.now(),ZonedDateTime.parse(header,DateTimeFormatter.RFC_1123_DATE_TIME).toInstant()).getSeconds()+1);
                    } catch(RuntimeException ignored) { /* Malformed provider hint uses conservative backoff. */ }
                    throw new Unavailable(delay);
                }).build();
    }
    public void validate(long amount,Instant deadline) {
        // Conservative exact-integer bound; widen only after merchant-specific amount limits are accepted.
        if(amount<=0 || amount>Integer.MAX_VALUE || deadline.getEpochSecond()>Integer.MAX_VALUE || deadline.getEpochSecond()<=0)
            throw new IllegalArgumentException("Provider amount or expiration is unsupported.");
    }
    public Link create(long code,long amount,Instant deadline) {
        validate(amount,deadline);
        try {
            var link=client.paymentRequests().create(CreatePaymentLinkRequest.builder().orderCode(code).amount(amount)
                    .description("ClinicOS").returnUrl(returnUrl).cancelUrl(cancelUrl).expiredAt(deadline.getEpochSecond()).build());
            if(!"VND".equals(link.getCurrency()) || link.getOrderCode()!=code || link.getAmount()!=amount) throw new Unavailable();
            return new Link(code,link.getPaymentLinkId(),amount,link.getQrCode(),link.getCheckoutUrl(),false,List.of());
        } catch(Unavailable e) { throw e; }
        catch(RuntimeException e) { throw new Unavailable(); }
    }
    public Link get(long code) {
        try {
            var link=client.paymentRequests().get(code);
            if(link.getOrderCode()!=code || link.getId()==null || link.getTransactions()==null) throw new Unavailable();
            var transfers=link.getTransactions().stream().map(t -> new Transfer(code,link.getId(),t.getReference(),t.getAmount(),"VND",PaymentSignatures.timestamp(t.getTransactionDateTime()))).toList();
            return new Link(code,link.getId(),link.getAmount(),null,null,link.getStatus()==PaymentLinkStatus.CANCELLED,transfers);
        } catch(APIException e) {
            // Provider error bodies are not signed proof of absence; never authorize another create from them.
            throw new Unavailable();
        } catch(Unavailable e) { throw e; }
        catch(RuntimeException e) { throw new Unavailable(); }
    }
    public void cancel(long code) {
        try { client.paymentRequests().cancel(code,"Hold closed"); }
        catch(Unavailable e) { throw e; }
        catch(RuntimeException e) { throw new Unavailable(); }
    }
    public Transfer verify(byte[] body) { return PaymentSignatures.verify(body,checksum,mapper); }
}
